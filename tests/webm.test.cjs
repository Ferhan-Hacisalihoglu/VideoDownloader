'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const webm = require('../lib/webm.js');
const { buildWebm } = require('./webm-fixtures.cjs');

function sampleVideo() {
  return buildWebm({
    trackNumber: 1,
    trackUid: 11,
    trackType: 1,
    codecId: 'V_VP9',
    width: 3840,
    height: 2160,
    clusters: [
      { timecode: 1000, blocks: [{ trackNumber: 1, relativeTimecode: 0, flags: 0x80, data: Buffer.from('VIDEO-1') }] },
      { timecode: 0, blocks: [{ trackNumber: 1, relativeTimecode: 0, flags: 0x80, data: Buffer.from('VIDEO-0') }] },
    ],
  });
}

function sampleAudio() {
  return buildWebm({
    trackNumber: 1,
    trackUid: 11,
    trackType: 2,
    codecId: 'A_OPUS',
    codecPrivate: [0x4f, 0x70, 0x75, 0x73],
    channels: 2,
    clusters: [
      { timecode: 500, blocks: [{ trackNumber: 1, relativeTimecode: 20, flags: 0, data: Buffer.from('AUDIO-500') }] },
      {
        timecode: 0,
        blocks: [
          { trackNumber: 1, relativeTimecode: 0, flags: 0, data: Buffer.from('AUDIO-0') },
          { trackNumber: 1, relativeTimecode: 20, flags: 0, data: Buffer.from('AUDIO-BG'), blockGroup: true },
        ],
      },
      { timecode: 1000, blocks: [{ trackNumber: 1, relativeTimecode: 0, flags: 0, data: Buffer.from('AUDIO-1000') }] },
    ],
  });
}

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Expected bytes');
}

function children(bytes, el) {
  return webm.parseElements(bytes, el.dataStart, el.dataEnd);
}

function readUint(bytes, start, end) {
  let v = 0;
  for (let i = start; i < end; i++) v = v * 256 + bytes[i];
  return v;
}

function parseWebm(bytes) {
  const top = webm.parseElements(bytes, 0, bytes.length);
  const header = top.find((e) => e.type === '1A45DFA3');
  const segment = top.find((e) => e.type === '18538067');
  assert.ok(header, 'EBML header exists');
  assert.ok(segment, 'Segment exists');
  const kids = children(bytes, segment);
  const info = kids.find((e) => e.type === '1549A966');
  const tracks = kids.find((e) => e.type === '1654AE6B');
  const clusters = kids.filter((e) => e.type === '1F43B675');
  const trackEntries = tracks
    ? children(bytes, tracks).filter((e) => e.type === 'AE').map((entry) => {
        const fields = {};
        for (const kid of children(bytes, entry)) {
          if (kid.type === 'D7') fields.number = readUint(bytes, kid.dataStart, kid.dataEnd);
          else if (kid.type === '73C5') fields.uid = readUint(bytes, kid.dataStart, kid.dataEnd);
          else if (kid.type === '83') fields.type = readUint(bytes, kid.dataStart, kid.dataEnd);
          else if (kid.type === '86') fields.codecId = bytes.subarray(kid.dataStart, kid.dataEnd).toString();
          else if (kid.type === '63A2') fields.codecPrivate = bytes.subarray(kid.dataStart, kid.dataEnd);
        }
        return { fields, raw: bytes.subarray(entry.start, entry.end) };
      })
    : [];
  const clusterInfo = clusters.map((cluster) => {
    let timecode = 0;
    const blocks = [];
    for (const kid of children(bytes, cluster)) {
      if (kid.type === 'E7') timecode = readUint(bytes, kid.dataStart, kid.dataEnd);
      else if (kid.type === 'A3' || kid.type === 'A1') {
        const first = bytes[kid.dataStart];
        const trackNumber = first & 0x7f;
        const payload = kid.dataStart + 1 + 2 + 1;
        blocks.push({ trackNumber, data: bytes.subarray(payload, kid.dataEnd).toString() });
      } else if (kid.type === 'A0') {
        for (const inner of children(bytes, kid)) {
          if (inner.type === 'A1') {
            const first = bytes[inner.dataStart];
            const trackNumber = first & 0x7f;
            const payload = inner.dataStart + 1 + 2 + 1;
            blocks.push({ trackNumber, data: bytes.subarray(payload, inner.dataEnd).toString() });
          }
        }
      }
    }
    return { timecode, blocks };
  });
  return { header, segment, info, tracks, trackEntries, clusterInfo };
}

test('muxWebmParts combines VP9 video and Opus audio tracks and interleaves clusters', async () => {
  const video = sampleVideo();
  const audio = sampleAudio();
  const blob = await webm.muxWebmBlobs(new Blob([video]), new Blob([audio]));
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, 'video/webm');
  const out = Buffer.from(await blob.arrayBuffer());
  const doc = parseWebm(out);

  assert.equal(doc.trackEntries.length, 2);
  assert.deepEqual(
    doc.trackEntries.map((t) => [t.fields.number, t.fields.type, t.fields.codecId]),
    [
      [1, 1, 'V_VP9'],
      [2, 2, 'A_OPUS'],
    ]
  );
  assert.notEqual(doc.trackEntries[0].fields.uid, doc.trackEntries[1].fields.uid, 'track UIDs are distinct');
  assert.deepEqual([...doc.trackEntries[1].fields.codecPrivate], [0x4f, 0x70, 0x75, 0x73]);

  // Clusters sorted by timecode; at equal timecodes video comes first.
  // Inputs were deliberately out of order to verify sorting.
  assert.deepEqual(
    doc.clusterInfo.map((c) => c.timecode),
    [0, 0, 500, 1000, 1000]
  );
  assert.deepEqual(
    doc.clusterInfo.map((c) => c.blocks.map((b) => [b.trackNumber, b.data])),
    [
      [[1, 'VIDEO-0']],
      [
        [2, 'AUDIO-0'],
        [2, 'AUDIO-BG'],
      ],
      [[2, 'AUDIO-500']],
      [[1, 'VIDEO-1']],
      [[2, 'AUDIO-1000']],
    ]
  );
  // Video track entry is preserved byte for byte; audio params survive.
  const origVideo = parseWebm(video);
  assert.ok(doc.trackEntries[0].raw.equals(origVideo.trackEntries[0].raw));
});

test('muxWebmBlobs matches muxWebm byte for byte and accepts Uint8Array inputs', async () => {
  const video = sampleVideo();
  const audio = sampleAudio();
  const expected = Buffer.from(webm.muxWebm(video, audio));
  const fromBlobs = Buffer.from(await (await webm.muxWebmBlobs(new Blob([video]), new Blob([audio]))).arrayBuffer());
  assert.ok(fromBlobs.equals(expected));
  const fromBytes = Buffer.from(await (await webm.muxWebmBlobs(video, audio)).arrayBuffer());
  assert.ok(fromBytes.equals(expected));
});

test('muxWebmParts renumbers audio to track 1 when the video track is not track 1', async () => {
  const video = buildWebm({
    trackNumber: 3,
    trackUid: 30,
    trackType: 1,
    codecId: 'V_VP9',
    clusters: [{ timecode: 0, blocks: [{ trackNumber: 3, data: Buffer.from('V') }] }],
  });
  const audio = buildWebm({
    trackNumber: 1,
    trackUid: 10,
    trackType: 2,
    codecId: 'A_OPUS',
    clusters: [{ timecode: 0, blocks: [{ trackNumber: 1, data: Buffer.from('A') }] }],
  });
  const out = Buffer.from(webm.muxWebm(video, audio));
  const doc = parseWebm(out);
  assert.deepEqual(doc.trackEntries.map((t) => t.fields.number), [3, 1]);
  assert.deepEqual(
    doc.clusterInfo.map((c) => [c.blocks[0].trackNumber, c.blocks[0].data]),
    [
      [3, 'V'],
      [1, 'A'],
    ]
  );
});

test('muxWebmBlobs rejects empty, swapped and malformed inputs', async () => {
  const video = sampleVideo();
  const audio = sampleAudio();
  await assert.rejects(() => webm.muxWebmBlobs(audio, video), /video first/i);
  await assert.rejects(() => webm.muxWebmBlobs(new Blob([]), new Blob([audio])), /Empty/i);
  await assert.rejects(
    () => webm.muxWebmBlobs(new Blob([Buffer.from('not a webm')]), new Blob([audio])),
    /Truncated|missing EBML header or Segment/i
  );
  await assert.rejects(
    () => webm.muxWebmBlobs(new Blob([video.slice(0, 20)]), new Blob([audio])),
    /Truncated|missing/i
  );
});

test('muxWebmBlobs works with non-zero-based Blob slices', async () => {
  const video = sampleVideo();
  const audio = sampleAudio();
  // Build a composite Blob and slice it so the reader starts at a non-zero offset.
  const padding = 300 * 1024;
  const combined = new Blob([Buffer.alloc(padding, 0xff), video, Buffer.alloc(padding, 0xee)]);
  const videoSlice = combined.slice(padding, padding + video.length);
  const out = Buffer.from(await (await webm.muxWebmBlobs(videoSlice, new Blob([audio]))).arrayBuffer());
  const expected = Buffer.from(webm.muxWebm(video, audio));
  assert.ok(out.equals(expected));
});
