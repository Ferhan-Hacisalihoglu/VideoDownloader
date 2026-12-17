'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('../lib/ts.js');

const {
  PKT,
  WRAP,
  VIDEO_STREAMS,
  AUDIO_STREAMS,
  AUDIO_DESCRIPTORS,
  buildTs,
  isSyncEverywhere,
  pesStarts,
  packetsOf,
} = require('./ts-fixtures.cjs');

/* ------------------------- tests ------------------------- */

test('crc32Mpeg2 matches the standard check value', () => {
  assert.equal(ts.crc32Mpeg2(Buffer.from('123456789')), 0x0376e6e7);
});

test('isTransportStream / syncOffset / inspectStream detect PAT, PMT and streams', () => {
  const video = buildTs({ streams: VIDEO_STREAMS, frames: [{ pts: 90000, dts: 87300, payload: Buffer.from('VDATA') }] });
  const audio = buildTs({ streams: AUDIO_STREAMS, frames: [{ pts: 90000, streamId: 0xc0, payload: Buffer.from('ADATA') }] });

  assert.equal(ts.isTransportStream(video), true);
  assert.equal(ts.isTransportStream(audio), true);
  assert.equal(ts.isTransportStream(Buffer.from('not a transport stream at all')), false);
  assert.equal(ts.syncOffset(Buffer.concat([Buffer.from([1, 2, 3]), video])), 3);
  assert.throws(() => ts.inspectStream(Buffer.from('junk'.repeat(100))), /Not an MPEG-TS/);

  // Leading junk before the first sync byte is tolerated.
  const shifted = Buffer.concat([Buffer.from([0xaa, 0xbb]), video]);
  assert.equal(ts.syncOffset(shifted), 2);

  const vi = ts.inspectStream(video);
  assert.equal(vi.pmtPid, 0x1000);
  assert.equal(vi.pcrPid, 0x100);
  assert.equal(vi.hasVideo, true);
  assert.equal(vi.hasAudio, false);
  assert.deepEqual(vi.streams.map((s) => [s.streamType, s.pid]), [[0x1b, 0x100]]);

  const ai = ts.inspectStream(audio);
  assert.equal(ai.hasAudio, true);
  assert.equal(ai.hasVideo, false);
  assert.deepEqual(Array.from(ai.streams[0].descriptors), AUDIO_DESCRIPTORS);
  assert.equal(ts.hasAudioStream(audio), true);
  assert.equal(ts.hasAudioStream(video), false);
  assert.equal(ts.hasAudioStream(Buffer.from('junk')), false);
});

test('combineTransportStreams muxes video + audio, remaps colliding PIDs and interleaves by time', () => {
  // Video uses PTS != DTS (B-frames): interleaving must use DTS.
  const video = buildTs({
    streams: VIDEO_STREAMS,
    frames: [
      { pts: 1000, dts: 800, streamId: 0xe0, payload: Buffer.from('V0'), packets: 2 },
      { pts: 4000, dts: 3800, streamId: 0xe0, payload: Buffer.from('V1') },
      { pts: 7000, dts: 6800, streamId: 0xe0, payload: Buffer.from('V2'), packets: 3 },
    ],
  });
  const audio = buildTs({
    streams: AUDIO_STREAMS,
    frames: [
      { pts: 500, streamId: 0xc0, payload: Buffer.from('A0') },
      { pts: 2000, streamId: 0xc0, payload: Buffer.from('A1'), packets: 2 },
      { pts: 5000, streamId: 0xc0, payload: Buffer.from('A2') },
      { pts: 8000, streamId: 0xc0, payload: Buffer.from('A3') },
    ],
  });

  const out = ts.combineTransportStreams(video, audio);
  assert.equal(out instanceof Uint8Array, true);
  assert.equal(isSyncEverywhere(out), true);

  const info = ts.inspectStream(out);
  assert.equal(info.programNumber, 1);
  assert.equal(info.pmtPid, 0x1000);
  assert.equal(info.pcrPid, 0x100);
  assert.deepEqual(
    info.streams.map((s) => ({ streamType: s.streamType, pid: s.pid })),
    [
      { streamType: 0x1b, pid: 0x100 },
      { streamType: 0x0f, pid: 0x101 },
    ]
  );
  assert.deepEqual(Array.from(info.streams[1].descriptors), AUDIO_DESCRIPTORS);
  assert.equal(info.hasVideo, true);
  assert.equal(info.hasAudio, true);

  // First packets are the rebuilt PAT and PMT.
  assert.equal((out[1] & 0x1f) << 8 | out[2], 0x0000);
  assert.equal((out[PKT + 1] & 0x1f) << 8 | out[PKT + 2], 0x1000);

  // PAT and PMT sections carry valid MPEG-2 CRCs.
  for (const off of [0, PKT]) {
    const sectionStart = off + 5;
    const sectionLength = ((out[sectionStart + 1] & 0x0f) << 8) | out[sectionStart + 2];
    const total = 3 + sectionLength;
    const withoutCrc = Buffer.from(out.subarray(sectionStart, sectionStart + total - 4));
    const expected = ts.crc32Mpeg2(withoutCrc);
    const stored = Buffer.from(out.subarray(sectionStart + total - 4, sectionStart + total)).readUInt32BE(0);
    assert.equal(stored, expected >>> 0);
  }

  // Elementary stream bytes are preserved (audio PID rewritten 0x100 -> 0x101).
  const vIn = packetsOf(video, 0x100, null);
  const aIn = packetsOf(audio, 0x100, 0x101);
  const vOut = packetsOf(out, 0x100, null);
  const aOut = packetsOf(out, 0x101, null);
  assert.ok(vOut.equals(vIn), 'video packets must be preserved byte for byte');
  assert.ok(aOut.equals(aIn), 'audio packets must be preserved except for the PID rewrite');

  // Interleaving order follows timestamps: audio 500, video DTS 800, audio 2000, ...
  const events = pesStarts(out, [0x100, 0x101]);
  assert.deepEqual(events, [
    { pid: 0x101, ts: 500 },
    { pid: 0x100, ts: 800 },
    { pid: 0x101, ts: 2000 },
    { pid: 0x100, ts: 3800 },
    { pid: 0x101, ts: 5000 },
    { pid: 0x100, ts: 6800 },
    { pid: 0x101, ts: 8000 },
  ]);
});

test('combineTransportStreams keeps non-colliding audio PIDs and tolerates leading junk', () => {
  const video = buildTs({
    streams: [{ streamType: 0x1b, pid: 0x100 }],
    frames: [{ pts: 1000, streamId: 0xe0, payload: Buffer.from('V') }],
  });
  const audio = buildTs({
    streams: [{ streamType: 0x0f, pid: 0x101, descriptors: AUDIO_DESCRIPTORS }],
    frames: [{ pts: 1000, streamId: 0xc0, payload: Buffer.from('A') }],
  });
  const out = ts.combineTransportStreams(video, audio);
  const info = ts.inspectStream(out);
  assert.deepEqual(info.streams.map((s) => s.pid), [0x100, 0x101]);
  assert.equal(packetsOf(out, 0x101, null).equals(packetsOf(audio, 0x101, null)), true);

  // A real-world TS may be presented as an ArrayBuffer or have junk before sync.
  const shifted = new Uint8Array(Buffer.concat([Buffer.from([0, 1, 2, 3, 4]), audio]));
  const out2 = ts.combineTransportStreams(video.buffer.slice(video.byteOffset, video.byteOffset + video.byteLength), shifted);
  assert.equal(ts.inspectStream(out2).hasAudio, true);
});

test('combineTransportStreams handles timestamps that wrap around the 33-bit PTS clock', () => {
  // The stream starts 30000 ticks (1/3 s) before the 33-bit clock wraps, so
  // later frames have numerically smaller raw timestamps.
  const base = WRAP - 30000;
  const at = (rel) => base + rel; // encodeTimestamp wraps values >= WRAP
  const video = buildTs({
    streams: VIDEO_STREAMS,
    frames: [
      { pts: at(0), streamId: 0xe0, payload: Buffer.from('V0') },
      { pts: at(30000), streamId: 0xe0, payload: Buffer.from('V1') },
      { pts: at(60000), streamId: 0xe0, payload: Buffer.from('V2') },
    ],
  });
  const audio = buildTs({
    streams: AUDIO_STREAMS,
    frames: [
      { pts: at(10000), streamId: 0xc0, payload: Buffer.from('A0') },
      { pts: at(40000), streamId: 0xc0, payload: Buffer.from('A1') },
    ],
  });
  // Sanity check that the synthetic input really crosses the wrap point.
  const rawAudio = pesStarts(audio, [0x100]).map((e) => e.ts);
  assert.ok(rawAudio[0] > rawAudio[1], 'audio timestamps must wrap in the input');

  const out = ts.combineTransportStreams(video, audio);
  const events = pesStarts(out, [0x100, 0x101]);
  assert.deepEqual(
    events.map((e) => e.pid),
    [0x100, 0x101, 0x100, 0x101, 0x100],
    'video@0, audio@+10000, video@+30000, audio@+40000, video@+60000'
  );
  const rels = events.map((e) => ((e.ts - (base % WRAP) + WRAP) % WRAP));
  assert.deepEqual(rels, [0, 10000, 30000, 40000, 60000]);
});

test('combineTransportStreams re-emits PAT/PMT throughout long streams', () => {
  const frames = [];
  const audioFrames = [];
  for (let i = 0; i < 40; i++) {
    frames.push({ pts: 1000 + i * 3754, streamId: 0xe0, payload: Buffer.from('V' + i) });
    if (i % 2 === 0) audioFrames.push({ pts: 1000 + i * 3754 + 500, streamId: 0xc0, payload: Buffer.from('A' + i) });
  }
  const video = buildTs({ streams: VIDEO_STREAMS, frames });
  const audio = buildTs({ streams: AUDIO_STREAMS, frames: audioFrames });
  const out = ts.combineTransportStreams(video, audio);

  let patCount = 0;
  let pmtCount = 0;
  for (let o = 0; o + PKT <= out.length; o += PKT) {
    const pid = ((out[o + 1] & 0x1f) << 8) | out[o + 2];
    if (pid === 0) patCount++;
    else if (pid === 0x1000) pmtCount++;
  }
  // 40 video frames at 23.976 fps span ~1.67 s -> at least 4 PAT/PMT pairs.
  assert.equal(patCount, pmtCount);
  assert.ok(patCount >= 4, 'expected periodic PAT/PMT, got ' + patCount);
  const info = ts.inspectStream(out);
  assert.deepEqual(info.streams.map((s) => s.pid), [0x100, 0x101]);
  assert.equal(packetsOf(out, 0x100, null).equals(packetsOf(video, 0x100, null)), true);
  assert.equal(packetsOf(out, 0x101, null).equals(packetsOf(audio, 0x100, 0x101)), true);
});

test('combineTransportStreams rejects invalid inputs', () => {
  const video = buildTs({ streams: VIDEO_STREAMS, frames: [{ pts: 1000, streamId: 0xe0 }] });
  assert.throws(() => ts.combineTransportStreams(Buffer.from('junk'.repeat(100)), video), /Not an MPEG-TS/);
  assert.throws(() => ts.combineTransportStreams(video, Buffer.from('junk'.repeat(100))), /Not an MPEG-TS/);
  // A TS with PAT/PMT but no PES packets cannot be combined.
  const empty = buildTs({ streams: VIDEO_STREAMS, frames: [] });
  assert.throws(() => ts.combineTransportStreams(video, empty), /No PES packets/);
});
