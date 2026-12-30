'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mp4 = require('../lib/mp4.js');
const { buildFmp4, box, fullBox, u32 } = require('./mp4-fixtures.cjs');

function boxesIn(buf, start, end) {
  const s = start == null ? 0 : start;
  const e = end == null ? buf.length : end;
  return mp4.parseBoxes(buf.subarray(s, e)).map((b) => ({
    ...b,
    start: b.start + s,
    end: b.end + s,
    dataStart: b.dataStart + s,
  }));
}

function readU32(buf, off) {
  return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
}

function muxInputs(videoTrack = 1, audioTrack = 1) {
  const video = buildFmp4({
    trackId: videoTrack,
    handler: 'vide',
    timescale: 90000,
    fragments: [
      { seq: 1, decodeTime: 0, payload: 'VIDEO-FRAG-0' },
      { seq: 2, decodeTime: 180000, payload: 'VIDEO-FRAG-1' },
    ],
  });
  const audio = buildFmp4({
    trackId: audioTrack,
    handler: 'soun',
    timescale: 48000,
    fragments: [
      { seq: 1, decodeTime: 0, payload: 'AUDIO-FRAG-0' },
      { seq: 2, decodeTime: 48000, payload: 'AUDIO-FRAG-1' },
      { seq: 3, decodeTime: 144000, payload: 'AUDIO-FRAG-2' },
    ],
  });
  return { video, audio };
}

test('parseBoxes reads 32-bit and 64-bit box headers and rejects truncation', () => {
  const nested = box('free', Buffer.from('hello'));
  const largeHeader = Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from('mdat', 'latin1')]);
  const size64 = Buffer.alloc(8);
  size64.writeBigUInt64BE(BigInt(16 + 3), 0);
  const large = Buffer.concat([largeHeader, size64, Buffer.from('abc')]);
  const bytes = Buffer.concat([nested, large]);
  const boxes = mp4.parseBoxes(bytes);
  assert.deepEqual(boxes.map((b) => b.type), ['free', 'mdat']);
  assert.equal(boxes[0].dataStart, 8);
  assert.equal(boxes[0].end, 8 + 5);
  assert.equal(boxes[1].headerSize, 16);
  assert.equal(boxes[1].end, bytes.length);
  assert.throws(() => mp4.parseBoxes(Buffer.from([0, 0, 0, 20, 102, 114, 101, 101])), /Truncated|Invalid/);
  assert.throws(() => mp4.parseBoxes(Buffer.from([0, 0, 0, 4, 102, 114, 101, 101])), /Invalid/);
});

test('muxFragmentedMp4 merges two tracks, patches IDs and interleaves fragments', () => {
  const { video, audio } = muxInputs(1, 1);
  const parts = mp4.muxFragmentedMp4Parts(video, audio);
  assert.ok(parts.length > 0);
  assert.ok(parts.every((p) => p instanceof Uint8Array));
  const out = Buffer.from(mp4.muxFragmentedMp4(video, audio));

  const top = boxesIn(out, 0, out.length);
  // ftyp + moov + 5 (moof, mdat) pairs
  assert.equal(top.length, 2 + 5 * 2);
  assert.equal(top[0].type, 'ftyp');
  assert.equal(top[1].type, 'moov');
  for (let i = 2; i < top.length; i += 2) {
    assert.equal(top[i].type, 'moof');
    assert.equal(top[i + 1].type, 'mdat');
  }

  const moov = top[1];
  assert.equal(moov.end, top[2].start, 'moov is followed directly by the first fragment');
  const moovKids = boxesIn(out, moov.dataStart, moov.end);
  assert.deepEqual(moovKids.map((b) => b.type), ['mvhd', 'trak', 'trak', 'mvex']);

  const mvhd = moovKids[0];
  assert.equal(out.readUInt32BE(mvhd.start + 104), 3, 'next_track_ID should be max track id + 1');

  const trackIds = [];
  const handlers = [];
  for (const trak of moovKids.filter((b) => b.type === 'trak')) {
    const trakKids = boxesIn(out, trak.dataStart, trak.end);
    const tkhd = trakKids.find((b) => b.type === 'tkhd');
    trackIds.push(out.readUInt32BE(tkhd.start + 20));
    const mdia = trakKids.find((b) => b.type === 'mdia');
    const mdiaKids = boxesIn(out, mdia.dataStart, mdia.end);
    const hdlr = mdiaKids.find((b) => b.type === 'hdlr');
    handlers.push(out.toString('latin1', hdlr.dataStart + 8, hdlr.dataStart + 12));
  }
  assert.deepEqual(trackIds, [1, 2], 'colliding audio track must be renumbered');
  assert.deepEqual(handlers, ['vide', 'soun']);

  const mvex = moovKids.find((b) => b.type === 'mvex');
  const trexIds = boxesIn(out, mvex.dataStart, mvex.end).map((t) => out.readUInt32BE(t.start + 12));
  assert.deepEqual(trexIds, [1, 2]);

  // Fragment order by normalized decode time, audio tfhd patched to track 2.
  const frags = [];
  let expectedSeq = 1;
  for (let i = 2; i < top.length; i += 2) {
    const moof = top[i];
    const mdat = top[i + 1];
    const moofKids = boxesIn(out, moof.dataStart, moof.end);
    const mfhd = moofKids.find((b) => b.type === 'mfhd');
    assert.equal(out.readUInt32BE(mfhd.start + 12), expectedSeq++, 'mfhd sequence numbers are renumbered');
    const traf = moofKids.find((b) => b.type === 'traf');
    const trafKids = boxesIn(out, traf.dataStart, traf.end);
    const tfhd = trafKids.find((b) => b.type === 'tfhd');
    frags.push({
      trackId: out.readUInt32BE(tfhd.start + 12),
      payload: out.toString('latin1', mdat.dataStart, mdat.end),
    });
  }
  assert.deepEqual(frags, [
    { trackId: 1, payload: 'VIDEO-FRAG-0' },
    { trackId: 2, payload: 'AUDIO-FRAG-0' },
    { trackId: 2, payload: 'AUDIO-FRAG-1' },
    { trackId: 1, payload: 'VIDEO-FRAG-1' },
    { trackId: 2, payload: 'AUDIO-FRAG-2' },
  ]);
});

test('muxFragmentedMp4 keeps distinct track IDs and handles larger decode times', () => {
  const { video, audio } = muxInputs(4, 2);
  const out = Buffer.from(mp4.muxFragmentedMp4(video, audio));
  const top = boxesIn(out, 0, out.length);
  const moov = top[1];
  const moovKids = boxesIn(out, moov.dataStart, moov.end);
  const trakIds = moovKids
    .filter((b) => b.type === 'trak')
    .map((trak) => {
      const tkhd = boxesIn(out, trak.dataStart, trak.end).find((b) => b.type === 'tkhd');
      return out.readUInt32BE(tkhd.start + 20);
    });
  assert.deepEqual(trakIds, [4, 2]);
  const mvhd = moovKids.find((b) => b.type === 'mvhd');
  assert.equal(out.readUInt32BE(mvhd.start + 104), 5);
  const mvex = moovKids.find((b) => b.type === 'mvex');
  assert.deepEqual(
    boxesIn(out, mvex.dataStart, mvex.end).map((t) => out.readUInt32BE(t.start + 12)),
    [4, 2]
  );
});

test('muxFragmentedMp4 rescales audio duration and edit lists to the movie timescale', () => {
  const movieTimescale = 12800;
  const audioInputTimescale = 44100;
  const videoDuration = 4473856;
  const audioDurationTicks = 15416320;
  const expectedAudioDuration = Math.round((audioDurationTicks * movieTimescale) / audioInputTimescale);

  const video = buildFmp4({
    trackId: 1,
    handler: 'vide',
    timescale: movieTimescale,
    movieTimescale,
    movieDuration: videoDuration,
    trackDuration: videoDuration,
    elstEntries: [[videoDuration, 512]],
    fragments: [
      { seq: 1, decodeTime: 0, payload: 'V-0' },
      { seq: 2, decodeTime: 128000, payload: 'V-1' },
    ],
  });
  const audio = buildFmp4({
    trackId: 1,
    handler: 'soun',
    timescale: audioInputTimescale,
    movieTimescale: audioInputTimescale,
    movieDuration: audioDurationTicks,
    trackDuration: audioDurationTicks,
    elstEntries: [[audioDurationTicks, 1024]],
    fragments: [
      { seq: 1, decodeTime: 0, payload: 'A-0' },
      { seq: 2, decodeTime: 441000, payload: 'A-1' },
    ],
  });

  const out = Buffer.from(mp4.muxFragmentedMp4(video, audio));
  const top = boxesIn(out, 0, out.length);
  const moov = top.find((b) => b.type === 'moov');
  const kids = boxesIn(out, moov.dataStart, moov.end);
  const mvhd = kids.find((b) => b.type === 'mvhd');
  assert.equal(readU32(out, mvhd.start + 20), movieTimescale, 'movie timescale is kept');
  assert.equal(
    readU32(out, mvhd.start + 24),
    Math.max(videoDuration, expectedAudioDuration),
    'mvhd.duration covers the longest track in movie timescale ticks'
  );

  const traks = kids.filter((b) => b.type === 'trak');
  assert.equal(traks.length, 2);
  const audioTrak = traks[1];
  const audioKids = boxesIn(out, audioTrak.dataStart, audioTrak.end);
  const audioTkhd = audioKids.find((b) => b.type === 'tkhd');
  assert.equal(readU32(out, audioTkhd.start + 20), 2, 'audio track ID renumbered');
  assert.equal(
    readU32(out, audioTkhd.start + 28),
    expectedAudioDuration,
    'audio tkhd.duration is in movie timescale ticks'
  );
  const audioEdts = audioKids.find((b) => b.type === 'edts');
  const audioElst = boxesIn(out, audioEdts.dataStart, audioEdts.end).find((b) => b.type === 'elst');
  assert.equal(readU32(out, audioElst.start + 16), expectedAudioDuration, 'audio edit duration is rescaled');
  assert.equal(readU32(out, audioElst.start + 20), 1024, 'elst media_time stays in media timescale');

  const videoKids = boxesIn(out, traks[0].dataStart, traks[0].end);
  const videoTkhd = videoKids.find((b) => b.type === 'tkhd');
  assert.equal(readU32(out, videoTkhd.start + 28), videoDuration);
  const videoEdts = videoKids.find((b) => b.type === 'edts');
  const videoElst = boxesIn(out, videoEdts.dataStart, videoEdts.end).find((b) => b.type === 'elst');
  assert.equal(readU32(out, videoElst.start + 16), videoDuration);
  assert.equal(readU32(out, videoElst.start + 20), 512);
});

test('muxFragmentedMp4 handles version 1 mvhd/tkhd/elst boxes', () => {
  function buildV1({ handler, trackId, timescale, movieTimescale, tkhdDuration, mdhdDuration, elstEntries, payload }) {
    const mvhdPayload = Buffer.alloc(108);
    mvhdPayload.writeUInt32BE(movieTimescale, 16);
    mvhdPayload.writeBigUInt64BE(BigInt(tkhdDuration), 20);
    mvhdPayload.writeUInt32BE(trackId + 1, 104);
    const mvhd = fullBox('mvhd', 1, 0, mvhdPayload);

    const tkhdPayload = Buffer.alloc(92);
    tkhdPayload.writeUInt32BE(trackId, 16);
    tkhdPayload.writeBigUInt64BE(BigInt(tkhdDuration), 24);
    const tkhd = fullBox('tkhd', 1, 0, tkhdPayload);

    const mdhdPayload = Buffer.alloc(32);
    mdhdPayload.writeUInt32BE(timescale, 16);
    mdhdPayload.writeBigUInt64BE(BigInt(mdhdDuration), 20);
    const mdhd = fullBox('mdhd', 1, 0, mdhdPayload);

    const elstParts = [u32(elstEntries.length)];
    for (const [segDur, mediaTime] of elstEntries) {
      const entry = Buffer.alloc(20);
      entry.writeBigUInt64BE(BigInt(segDur), 0);
      entry.writeBigInt64BE(BigInt(mediaTime), 8);
      elstParts.push(entry);
    }
    const elst = fullBox('elst', 1, 0, ...elstParts);
    const hdlr = fullBox('hdlr', 0, 0, Buffer.alloc(4), Buffer.from(handler, 'latin1'), Buffer.alloc(12), Buffer.from([0]));
    const trak = box('trak', tkhd, box('edts', elst), box('mdia', mdhd, hdlr));
    const trex = fullBox('trex', 0, 0, u32(trackId), u32(1), Buffer.alloc(12));
    const moov = box('moov', mvhd, box('mvex', trex), trak);

    const tfhd = fullBox('tfhd', 0, 0x020000, u32(trackId));
    const tfdt = fullBox('tfdt', 1, 0, Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]));
    const trun = fullBox('trun', 0, 0, u32(payload.length));
    const fragment = Buffer.concat([
      box('moof', fullBox('mfhd', 0, 0, u32(1)), box('traf', tfhd, tfdt, trun)),
      box('mdat', payload),
    ]);
    return Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')), moov, fragment]);
  }

  const video = buildV1({
    handler: 'vide',
    trackId: 1,
    timescale: 12800,
    movieTimescale: 12800,
    tkhdDuration: 200000,
    mdhdDuration: 200000,
    elstEntries: [[200000, 512]],
    payload: 'V1',
  });
  const audio = buildV1({
    handler: 'soun',
    trackId: 1,
    timescale: 44100,
    movieTimescale: 44100,
    tkhdDuration: 441000,
    mdhdDuration: 441000,
    elstEntries: [[441000, 1024]],
    payload: 'A1',
  });
  const out = Buffer.from(mp4.muxFragmentedMp4(video, audio));
  const top = boxesIn(out, 0, out.length);
  const moov = top.find((b) => b.type === 'moov');
  const kids = boxesIn(out, moov.dataStart, moov.end);
  const mvhd = kids.find((b) => b.type === 'mvhd');
  const expectedAudioDuration = Math.round((441000 * 12800) / 44100);
  assert.equal(out[mvhd.start + 8], 1, 'mvhd version 1 preserved');
  assert.equal(out.readBigUInt64BE(mvhd.start + 32), 200000n, 'mvhd.duration is the longest track');
  assert.equal(readU32(out, mvhd.start + 116), 3);

  const traks = kids.filter((b) => b.type === 'trak');
  const audioKids = boxesIn(out, traks[1].dataStart, traks[1].end);
  const audioTkhd = audioKids.find((b) => b.type === 'tkhd');
  assert.equal(out.readBigUInt64BE(audioTkhd.start + 36), BigInt(expectedAudioDuration));
  const audioElst = boxesIn(out, audioKids.find((b) => b.type === 'edts').dataStart, audioKids.find((b) => b.type === 'edts').end).find(
    (b) => b.type === 'elst'
  );
  assert.equal(out.readBigUInt64BE(audioElst.start + 16), BigInt(expectedAudioDuration));
  assert.equal(out.readBigInt64BE(audioElst.start + 24), 1024n);
});

test('muxFragmentedMp4 rejects invalid or non-fragmented inputs', () => {
  const { video, audio } = muxInputs();
  assert.throws(() => mp4.muxFragmentedMp4(new Uint8Array(0), audio), /Empty/);
  assert.throws(() => mp4.muxFragmentedMp4(video, new Uint8Array(0)), /Empty/);
  assert.throws(() => mp4.muxFragmentedMp4(box('ftyp', Buffer.from('isom')), audio), /moov/);

  const tkhdPayload = Buffer.alloc(80);
  tkhdPayload.writeUInt32BE(1, 8);
  const mdhdPayload = Buffer.alloc(20);
  mdhdPayload.writeUInt32BE(90000, 8);
  const trak = box(
    'trak',
    fullBox('tkhd', 0, 0, tkhdPayload),
    box(
      'mdia',
      fullBox('mdhd', 0, 0, mdhdPayload),
      fullBox('hdlr', 0, 0, Buffer.alloc(4), Buffer.from('vide', 'latin1'), Buffer.alloc(12), Buffer.from([0]))
    )
  );
  const noMvex = Buffer.concat([box('ftyp', Buffer.from('isom', 'latin1')), box('moov', fullBox('mvhd', 0, 0, Buffer.alloc(96)), trak)]);
  assert.throws(() => mp4.muxFragmentedMp4(noMvex, audio), /mvex|fragmented/);
  assert.throws(() => mp4.muxFragmentedMp4(video, Buffer.from([0, 0, 0, 20, 102, 114, 101, 101])), /Truncated|Invalid/);
});
