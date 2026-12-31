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

function readI32(buf, off) {
  return buf.readInt32BE(off);
}

function parseTrack(out, trak, mdia, mdhd) {
  const tkhd = trak.find((b) => b.type === 'tkhd');
  const edts = trak.find((b) => b.type === 'edts');
  const mdiaKids = boxesIn(out, mdia.dataStart, mdia.end);
  const hdlr = mdiaKids.find((b) => b.type === 'hdlr');
  const minf = mdiaKids.find((b) => b.type === 'minf');
  const stbl = boxesIn(out, minf.dataStart, minf.end).find((b) => b.type === 'stbl');
  const tables = boxesIn(out, stbl.dataStart, stbl.end);
  const byType = (type) => tables.find((b) => b.type === type) || null;
  const tkhdV = out[tkhd.start + 8];
  const mdhdV = out[mdhd.start + 8];
  const info = {
    trackId: readU32(out, tkhd.start + (tkhdV === 1 ? 28 : 20)),
    tkhdDuration: tkhdV === 1 ? Number(out.readBigUInt64BE(tkhd.start + 36)) : readU32(out, tkhd.start + 28),
    tkhdVersion: tkhdV,
    mdhdVersion: mdhdV,
    timescale: readU32(out, mdhd.start + (mdhdV === 1 ? 28 : 20)),
    mdhdDuration: mdhdV === 1 ? Number(out.readBigUInt64BE(mdhd.start + 32)) : readU32(out, mdhd.start + 24),
    handler: out.toString('latin1', hdlr.dataStart + 8, hdlr.dataStart + 12),
    tables,
    byType,
    elst: null,
  };
  if (edts) {
    const elst = boxesIn(out, edts.dataStart, edts.end).find((b) => b.type === 'elst');
    const v = out[elst.start + 8];
    const count = readU32(out, elst.start + 12);
    const entries = [];
    for (let i = 0; i < count; i++) {
      const off = elst.start + 16 + i * (v === 1 ? 20 : 12);
      entries.push({
        duration: v === 1 ? Number(out.readBigUInt64BE(off)) : readU32(out, off),
        mediaTime: v === 1 ? Number(out.readBigInt64BE(off + 8)) : readI32(out, off + 4),
      });
    }
    info.elst = { version: v, entries };
  }

  const stts = byType('stts');
  const sttsEntries = [];
  for (let i = 0; i < readU32(out, stts.start + 12); i++) {
    sttsEntries.push([readU32(out, stts.start + 16 + i * 8), readU32(out, stts.start + 20 + i * 8)]);
  }
  const stsz = byType('stsz');
  const uniformSize = readU32(out, stsz.start + 12);
  const sampleCount = readU32(out, stsz.start + 16);
  const sizes = [];
  for (let i = 0; i < sampleCount; i++) {
    sizes.push(uniformSize || readU32(out, stsz.start + 20 + i * 4));
  }
  const stsc = byType('stsc');
  const stscEntries = [];
  for (let i = 0; i < readU32(out, stsc.start + 12); i++) {
    stscEntries.push({
      firstChunk: readU32(out, stsc.start + 16 + i * 12),
      samplesPerChunk: readU32(out, stsc.start + 20 + i * 12),
      sdi: readU32(out, stsc.start + 24 + i * 12),
    });
  }
  const stco = byType('stco') || byType('co64');
  const chunkOffsets = [];
  const co64 = stco.type === 'co64';
  for (let i = 0; i < readU32(out, stco.start + 12); i++) {
    chunkOffsets.push(co64 ? Number(out.readBigUInt64BE(stco.start + 16 + i * 8)) : readU32(out, stco.start + 16 + i * 4));
  }

  const durations = [];
  for (const [count, delta] of sttsEntries) for (let i = 0; i < count; i++) durations.push(delta);

  const ctts = byType('ctts');
  let ctos = new Array(sampleCount).fill(0);
  if (ctts) {
    const v = out[ctts.start + 8];
    ctos = [];
    for (let i = 0; i < readU32(out, ctts.start + 12); i++) {
      const count = readU32(out, ctts.start + 16 + i * 8);
      const offset = v === 1 ? readI32(out, ctts.start + 20 + i * 8) : readU32(out, ctts.start + 20 + i * 8);
      for (let k = 0; k < count; k++) ctos.push(offset);
    }
  }

  const stss = byType('stss');
  const syncSamples = [];
  if (stss) {
    for (let i = 0; i < readU32(out, stss.start + 12); i++) syncSamples.push(readU32(out, stss.start + 16 + i * 4));
  }

  const samples = [];
  let sampleIndex = 0;
  let scEntry = 0;
  for (let chunk = 0; chunk < chunkOffsets.length; chunk++) {
    while (scEntry + 1 < stscEntries.length && stscEntries[scEntry + 1].firstChunk <= chunk + 1) scEntry++;
    const entry = stscEntries[scEntry];
    let offset = chunkOffsets[chunk];
    for (let k = 0; k < entry.samplesPerChunk; k++) {
      const size = sizes[sampleIndex];
      samples.push({
        data: out.subarray(offset, offset + size).toString('latin1'),
        size,
        offset,
        duration: durations[sampleIndex],
        cto: ctos[sampleIndex],
        sync: stss ? syncSamples.includes(sampleIndex + 1) : true,
      });
      offset += size;
      sampleIndex++;
    }
  }
  assert.equal(sampleIndex, sampleCount, 'chunk tables cover every sample');
  info.samples = samples;
  info.durations = durations;
  info.ctos = ctos;
  info.syncSamples = syncSamples;
  return info;
}

function inspect(out) {
  const top = boxesIn(out, 0, out.length);
  const moov = top.find((b) => b.type === 'moov');
  const mdat = top.find((b) => b.type === 'mdat');
  const moovKids = boxesIn(out, moov.dataStart, moov.end);
  const mvhd = moovKids.find((b) => b.type === 'mvhd');
  const mvhdV = out[mvhd.start + 8];
  const tracks = [];
  for (const trak of moovKids.filter((b) => b.type === 'trak')) {
    const trakKids = boxesIn(out, trak.dataStart, trak.end);
    const mdia = trakKids.find((b) => b.type === 'mdia');
    const mdhd = boxesIn(out, mdia.dataStart, mdia.end).find((b) => b.type === 'mdhd');
    tracks.push(parseTrack(out, trakKids, mdia, mdhd));
  }
  return {
    top,
    moov,
    moovKids,
    mdat,
    mvhd,
    mvhdVersion: mvhdV,
    mvhdTimescale: readU32(out, mvhd.start + (mvhdV === 1 ? 28 : 20)),
    mvhdDuration: mvhdV === 1 ? Number(out.readBigUInt64BE(mvhd.start + 32)) : readU32(out, mvhd.start + 24),
    nextTrackId: readU32(out, mvhd.start + (mvhdV === 1 ? 116 : 104)),
    tracks,
  };
}

function muxInputs(videoTrack = 1, audioTrack = 1) {
  const video = buildFmp4({
    trackId: videoTrack,
    handler: 'vide',
    timescale: 90000,
    movieTimescale: 12800,
    fragments: [
      { seq: 1, decodeTime: 0, duration: 180000, payload: 'VIDEO-FRAG-0' },
      { seq: 2, decodeTime: 180000, duration: 180000, payload: 'VIDEO-FRAG-1' },
    ],
  });
  const audio = buildFmp4({
    trackId: audioTrack,
    handler: 'soun',
    timescale: 48000,
    movieTimescale: 48000,
    fragments: [
      { seq: 1, decodeTime: 0, duration: 48000, payload: 'AUDIO-FRAG-0' },
      { seq: 2, decodeTime: 48000, duration: 48000, payload: 'AUDIO-FRAG-1' },
      { seq: 3, decodeTime: 96000, duration: 48000, payload: 'AUDIO-FRAG-2' },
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

test('muxMp4 builds a regular faststart MP4 with interleaved sample tables', () => {
  const { video, audio } = muxInputs(1, 1);
  const parts = mp4.muxMp4Parts(video, audio);
  assert.ok(parts.length > 0);
  assert.ok(parts.every((p) => p instanceof Uint8Array));
  const out = Buffer.from(mp4.muxMp4(video, audio));

  const info = inspect(out);
  assert.deepEqual(info.top.map((b) => b.type), ['ftyp', 'moov', 'mdat'], 'ftyp + moov + single mdat');
  assert.equal(info.moov.end, info.mdat.start, 'moov is immediately followed by mdat (faststart)');
  assert.deepEqual(info.moovKids.map((b) => b.type), ['mvhd', 'trak', 'trak'], 'no mvex in the regular MP4');
  assert.equal(info.mvhdTimescale, 12800, 'video movie timescale is kept');
  assert.equal(info.nextTrackId, 3, 'next_track_ID should be max track id + 1');
  assert.equal(info.mvhdDuration, 51200, '4s video = 51200 ticks in the 12800 movie timescale');
  assert.equal(info.tracks.length, 2);
  assert.deepEqual(info.tracks.map((t) => t.trackId), [1, 2], 'colliding audio track must be renumbered');
  assert.deepEqual(info.tracks.map((t) => t.handler), ['vide', 'soun']);

  const videoTrack = info.tracks[0];
  const audioTrack = info.tracks[1];
  assert.equal(videoTrack.tkhdDuration, 51200);
  assert.equal(videoTrack.mdhdDuration, 360000);
  assert.equal(audioTrack.tkhdDuration, 38400, 'audio tkhd.duration is in movie timescale ticks');
  assert.equal(audioTrack.mdhdDuration, 144000, 'audio mdhd.duration stays in audio timescale');

  // Samples are interleaved by decode time, video before audio at ties:
  // V0(0s), A0(0s), A1(1s), V1(2s), A2(2s).
  assert.equal(out.toString('latin1', info.mdat.dataStart, info.mdat.end), 'VIDEO-FRAG-0AUDIO-FRAG-0AUDIO-FRAG-1VIDEO-FRAG-1AUDIO-FRAG-2');
  assert.deepEqual(videoTrack.samples.map((s) => s.data), ['VIDEO-FRAG-0', 'VIDEO-FRAG-1']);
  assert.deepEqual(audioTrack.samples.map((s) => s.data), ['AUDIO-FRAG-0', 'AUDIO-FRAG-1', 'AUDIO-FRAG-2']);
  for (const s of [...videoTrack.samples, ...audioTrack.samples]) {
    assert.ok(s.offset >= info.mdat.dataStart && s.offset + s.size <= info.mdat.end, 'chunk offsets point into mdat');
  }
  assert.ok(info.moov.dataStart > info.top[0].end, 'ftyp precedes moov');
});

test('muxMp4 keeps distinct track IDs and reads tfdt version 0/1 and trun data offsets', () => {
  const video = buildFmp4({
    trackId: 4,
    handler: 'vide',
    timescale: 90000,
    movieTimescale: 12800,
    fragments: [
      { seq: 1, decodeTime: 0, duration: 90000, payload: 'V0' },
      { seq: 2, decodeTime: 90000, duration: 90000, payload: 'V1', tfdtVersion: 0 },
    ],
  });
  const audio = buildFmp4({
    trackId: 2,
    handler: 'soun',
    timescale: 48000,
    movieTimescale: 48000,
    fragments: [
      { seq: 1, decodeTime: 0, duration: 48000, payload: 'A0' },
      { seq: 2, decodeTime: 48000, duration: 48000, payload: 'A1', tfdtVersion: 0 },
    ],
  });
  const out = Buffer.from(mp4.muxMp4(video, audio));
  const info = inspect(out);
  assert.deepEqual(info.tracks.map((t) => t.trackId), [4, 2]);
  assert.equal(info.nextTrackId, 5);
  assert.deepEqual(info.tracks[0].samples.map((s) => s.data), ['V0', 'V1']);
  assert.deepEqual(info.tracks[1].samples.map((s) => s.data), ['A0', 'A1']);
  assert.equal(info.mvhdDuration, 25600, '2s at 12800 timescale');
});

test('muxMp4 rescales audio duration and edit lists to the movie timescale', () => {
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
    movieDuration: 12345,
    trackDuration: 12345,
    elstEntries: [[videoDuration, 512]],
    fragments: [
      { seq: 1, decodeTime: 0, duration: videoDuration / 2, payload: 'V-0' },
      { seq: 2, decodeTime: videoDuration / 2, duration: videoDuration / 2, payload: 'V-1' },
    ],
  });
  const audio = buildFmp4({
    trackId: 1,
    handler: 'soun',
    timescale: audioInputTimescale,
    movieTimescale: audioInputTimescale,
    movieDuration: 999,
    trackDuration: 999,
    elstEntries: [[audioDurationTicks, 1024]],
    fragments: [
      { seq: 1, decodeTime: 0, duration: audioDurationTicks / 2, payload: 'A-0' },
      { seq: 2, decodeTime: audioDurationTicks / 2, duration: audioDurationTicks / 2, payload: 'A-1' },
    ],
  });

  const out = Buffer.from(mp4.muxMp4(video, audio));
  const info = inspect(out);
  assert.equal(info.mvhdTimescale, movieTimescale, 'movie timescale is kept');
  assert.equal(
    info.mvhdDuration,
    Math.max(videoDuration, expectedAudioDuration),
    'mvhd.duration covers the longest track in movie timescale ticks'
  );
  assert.ok(expectedAudioDuration > videoDuration, 'fixture makes audio the longest track');

  const [videoTrack, audioTrack] = info.tracks;
  assert.equal(audioTrack.trackId, 2, 'audio track ID renumbered');
  assert.equal(audioTrack.tkhdDuration, expectedAudioDuration, 'audio tkhd.duration is in movie timescale ticks');
  assert.equal(audioTrack.mdhdDuration, audioDurationTicks, 'audio mdhd.duration stays in media timescale');
  assert.ok(audioTrack.elst, 'audio edit list is kept');
  assert.deepEqual(audioTrack.elst.entries, [{ duration: expectedAudioDuration, mediaTime: 1024 }]);

  assert.equal(videoTrack.tkhdDuration, videoDuration);
  assert.equal(videoTrack.mdhdDuration, videoDuration);
  assert.deepEqual(videoTrack.elst.entries, [{ duration: videoDuration, mediaTime: 512 }]);
});

test('muxMp4 handles version 1 mvhd/tkhd/mdhd/elst boxes', () => {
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
    const stbl = box('stbl', fullBox('stsd', 0, 0, u32(0)));
    const trak = box('trak', tkhd, box('edts', elst), box('mdia', mdhd, hdlr, box('minf', stbl)));
    const trex = fullBox('trex', 0, 0, u32(trackId), u32(1), Buffer.alloc(12));
    const moov = box('moov', mvhd, box('mvex', trex), trak);

    const tfhd = fullBox('tfhd', 0, 0x020000, u32(trackId));
    const tfdt = fullBox('tfdt', 1, 0, Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]));
    const buildMoof = (dataOffset) =>
      box(
        'moof',
        fullBox('mfhd', 0, 0, u32(1)),
        box(
          'traf',
          tfhd,
          tfdt,
          fullBox('trun', 0, 0x000701, u32(1), u32(dataOffset), u32(mdhdDuration), u32(payload.length), u32(0))
        )
      );
    const moof = buildMoof(buildMoof(0).length + 8);
    const fragment = Buffer.concat([moof, box('mdat', payload)]);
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
  const out = Buffer.from(mp4.muxMp4(video, audio));
  const info = inspect(out);
  const expectedAudioDuration = Math.round((441000 * 12800) / 44100);
  assert.equal(info.mvhdVersion, 1, 'mvhd version 1 preserved');
  assert.equal(info.mvhdDuration, 200000, 'mvhd.duration is the longest track');
  assert.equal(info.nextTrackId, 3);

  const [videoTrack, audioTrack] = info.tracks;
  assert.equal(audioTrack.tkhdVersion, 1);
  assert.equal(audioTrack.mdhdVersion, 1);
  assert.equal(audioTrack.tkhdDuration, expectedAudioDuration);
  assert.equal(audioTrack.mdhdDuration, 441000);
  assert.equal(audioTrack.elst.version, 1);
  assert.deepEqual(audioTrack.elst.entries, [{ duration: expectedAudioDuration, mediaTime: 1024 }]);
  assert.equal(videoTrack.tkhdDuration, 200000);
  assert.deepEqual(videoTrack.elst.entries, [{ duration: 200000, mediaTime: 512 }]);
});

test('muxMp4 writes stts, ctts, stss and stsz from fragment sample tables', () => {
  const video = buildFmp4({
    trackId: 1,
    handler: 'vide',
    timescale: 90000,
    movieTimescale: 12800,
    fragments: [
      {
        seq: 1,
        decodeTime: 0,
        samples: [
          { payload: 'K0', duration: 3000, flags: 0, cto: 6000 },
          { payload: 'P1', duration: 3000, flags: 0x00010000, cto: 0 },
          { payload: 'B2', duration: 3000, flags: 0x00010000, cto: 3000 },
          { payload: 'B3', duration: 3000, flags: 0x00010000, cto: 0 },
        ],
      },
      {
        seq: 2,
        decodeTime: 12000,
        samples: [
          { payload: 'K4', duration: 3000, flags: 0, cto: 6000 },
          { payload: 'P5', duration: 3000, flags: 0x00010000, cto: 0 },
        ],
      },
    ],
  });
  const audio = buildFmp4({
    trackId: 1,
    handler: 'soun',
    timescale: 44100,
    movieTimescale: 44100,
    fragments: [
      {
        seq: 1,
        decodeTime: 0,
        samples: [
          { payload: 'AA', duration: 1024, flags: 0, cto: null },
          { payload: 'AB', duration: 1024, flags: 0, cto: null },
        ],
      },
      {
        seq: 2,
        decodeTime: 2048,
        samples: [
          { payload: 'AC', duration: 1024, flags: 0, cto: null },
          { payload: 'AD', duration: 1024, flags: 0, cto: null },
        ],
      },
    ],
  });
  const out = Buffer.from(mp4.muxMp4(video, audio));
  const info = inspect(out);
  const [videoTrack, audioTrack] = info.tracks;

  assert.deepEqual(videoTrack.samples.map((s) => s.data), ['K0', 'P1', 'B2', 'B3', 'K4', 'P5']);
  assert.deepEqual(videoTrack.durations, [3000, 3000, 3000, 3000, 3000, 3000]);
  assert.deepEqual(videoTrack.ctos, [6000, 0, 3000, 0, 6000, 0]);
  assert.deepEqual(videoTrack.syncSamples, [1, 5], 'only sync samples go into stss');
  assert.deepEqual(videoTrack.samples.map((s) => s.sync), [true, false, false, false, true, false]);
  assert.equal(videoTrack.byType('ctts').start + 8 <= videoTrack.byType('ctts').end, true);
  assert.equal(out[videoTrack.byType('ctts').start + 8], 0, 'positive cto uses ctts version 0');
  assert.equal(videoTrack.tkhdDuration, Math.round((18000 * 12800) / 90000));

  assert.deepEqual(audioTrack.samples.map((s) => s.data), ['AA', 'AB', 'AC', 'AD']);
  assert.deepEqual(audioTrack.durations, [1024, 1024, 1024, 1024]);
  assert.equal(audioTrack.byType('ctts'), null, 'audio without cto has no ctts');
  assert.equal(audioTrack.byType('stss'), null, 'audio has no stss');
  assert.equal(audioTrack.mdhdDuration, 4096);
  // Sorted by decode time: V[0..3](0..12000), A[0..3](0..2048), V[4..5](12000)...
  // so the mdat payload starts with the video samples then audio samples.
  assert.equal(out.toString('latin1', info.mdat.dataStart, info.mdat.dataStart + 8), 'K0P1B2B3');
});

test('muxMp4 writes ctts version 1 when a composition offset is negative', () => {
  const video = buildFmp4({
    trackId: 1,
    handler: 'vide',
    timescale: 90000,
    movieTimescale: 12800,
    fragments: [
      {
        seq: 1,
        decodeTime: 0,
        samples: [
          { payload: 'A', duration: 3000, flags: 0, cto: -3000 },
          { payload: 'B', duration: 3000, flags: 0, cto: 3000 },
        ],
      },
    ],
  });
  const audio = buildFmp4({
    trackId: 1,
    handler: 'soun',
    timescale: 44100,
    movieTimescale: 44100,
    fragments: [{ seq: 1, decodeTime: 0, duration: 1024, payload: 'C' }],
  });
  const out = Buffer.from(mp4.muxMp4(video, audio));
  const info = inspect(out);
  const ctts = info.tracks[0].byType('ctts');
  assert.equal(out[ctts.start + 8], 1, 'ctts version 1 for signed offsets');
  assert.deepEqual(info.tracks[0].ctos, [-3000, 3000]);
});

test('muxMp4 preserves non-table stbl boxes (stsd) and keeps stsd before new tables', () => {
  const { video, audio } = muxInputs();
  const out = Buffer.from(mp4.muxMp4(video, audio));
  const info = inspect(out);
  for (const track of info.tracks) {
    assert.equal(track.tables[0].type, 'stsd', 'stsd stays first in stbl');
    const types = track.tables.map((b) => b.type);
    assert.ok(types.includes('stts') && types.includes('stsc') && types.includes('stsz') && types.includes('stco'));
  }
});

test('muxMp4 rejects invalid or non-fragmented inputs', () => {
  const { video, audio } = muxInputs();
  assert.throws(() => mp4.muxMp4(new Uint8Array(0), audio), /Empty/);
  assert.throws(() => mp4.muxMp4(video, new Uint8Array(0)), /Empty/);
  assert.throws(() => mp4.muxMp4(box('ftyp', Buffer.from('isom')), audio), /moov/);

  const { buildFmp4: build } = require('./mp4-fixtures.cjs');
  const valid = build({ trackId: 1, handler: 'vide', timescale: 90000, fragments: [{ payload: 'X' }] });
  const moov = boxesIn(valid, 0, valid.length).find((b) => b.type === 'moov');
  const moovKids = boxesIn(valid, moov.dataStart, moov.end);
  const noMvex = Buffer.concat([
    valid.subarray(0, moov.start),
    box('moov', ...moovKids.filter((k) => k.type !== 'mvex').map((k) => valid.subarray(k.start, k.end))),
    valid.subarray(moov.end),
  ]);
  assert.throws(() => mp4.muxMp4(noMvex, audio), /mvex|fragmented/);
  assert.throws(() => mp4.muxMp4(video, Buffer.from([0, 0, 0, 20, 102, 114, 101, 101])), /Truncated|Invalid/);

  const zeroDuration = build({ trackId: 1, handler: 'vide', timescale: 90000, fragments: [{ seq: 1, duration: 0, payload: 'X' }] });
  assert.throws(() => mp4.muxMp4(zeroDuration, audio), /no sample duration/);
});
