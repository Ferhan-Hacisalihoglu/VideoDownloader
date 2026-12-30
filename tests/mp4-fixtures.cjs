'use strict';

/* Builds tiny synthetic fragmented MP4 streams for unit/integration tests. */

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(Number(n) >>> 0, 0);
  return b;
}

function box(type, ...parts) {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]);
}

function fullBox(type, version, flags, ...parts) {
  const vf = Buffer.from([version & 0xff, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
  return box(type, vf, ...parts);
}

function ftyp() {
  return box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1'));
}

function mvhd(nextTrackId, timescale = 12800, duration = 0) {
  const payload = Buffer.alloc(96);
  payload.writeUInt32BE(timescale, 8); // timescale at box offset 20
  payload.writeUInt32BE(duration, 12); // duration at box offset 24
  payload.writeUInt32BE(nextTrackId, 92); // next_track_ID at box offset 104
  return fullBox('mvhd', 0, 0, payload);
}

function tkhd(trackId, duration = 0) {
  const payload = Buffer.alloc(80);
  payload.writeUInt32BE(trackId, 8); // track_ID at box offset 20
  payload.writeUInt32BE(duration, 16); // duration at box offset 28
  return fullBox('tkhd', 0, 0, payload);
}

function mdhd(timescale, duration = 0) {
  const payload = Buffer.alloc(20);
  payload.writeUInt32BE(timescale, 8); // timescale at box offset 20
  payload.writeUInt32BE(duration, 12); // duration at box offset 24
  return fullBox('mdhd', 0, 0, payload);
}

function elst(entries) {
  const parts = [u32(entries.length)];
  for (const [segmentDuration, mediaTime] of entries) {
    parts.push(u32(segmentDuration), u32(mediaTime), Buffer.alloc(4));
  }
  return fullBox('elst', 0, 0, ...parts);
}

function hdlr(handler) {
  return fullBox('hdlr', 0, 0, Buffer.alloc(4), Buffer.from(handler, 'latin1'), Buffer.alloc(12), Buffer.from('\0', 'latin1'));
}

function trex(trackId) {
  const payload = Buffer.alloc(20);
  payload.writeUInt32BE(trackId, 0); // track_ID at box offset 12
  payload.writeUInt32BE(1, 4);
  return fullBox('trex', 0, 0, payload);
}

function makeInit({
  trackId = 1,
  handler = 'vide',
  timescale = 90000,
  movieTimescale = 12800,
  movieDuration = 0,
  trackDuration = 0,
  elstEntries = null,
} = {}) {
  const trakParts = [tkhd(trackId, trackDuration)];
  if (elstEntries) trakParts.push(box('edts', elst(elstEntries)));
  trakParts.push(box('mdia', mdhd(timescale, trackDuration), hdlr(handler)));
  const trak = box('trak', ...trakParts);
  const moov = box('moov', mvhd(trackId + 1, movieTimescale, movieDuration), box('mvex', trex(trackId)), trak);
  return Buffer.concat([ftyp(), moov]);
}

function makeFragment({ trackId = 1, seq = 1, decodeTime = 0, payload = Buffer.alloc(0) } = {}) {
  const tfhd = fullBox('tfhd', 0, 0x020000, u32(trackId)); // default-base-is-moof
  const tfdtBody = Buffer.alloc(8);
  tfdtBody.writeBigUInt64BE(BigInt(decodeTime), 0);
  const tfdt = fullBox('tfdt', 1, 0, tfdtBody);
  const trun = fullBox('trun', 0, 0, u32(payload.length));
  const traf = box('traf', tfhd, tfdt, trun);
  const moof = box('moof', fullBox('mfhd', 0, 0, u32(seq)), traf);
  const mdat = box('mdat', payload);
  return Buffer.concat([moof, mdat]);
}

/**
 * Build a complete fMP4 file from an init segment and fragment descriptors.
 * fragments: [{ seq, decodeTime, payload }]
 */
function buildFmp4({ trackId = 1, handler = 'vide', timescale = 90000, fragments = [], ...initOptions } = {}) {
  const parts = [makeInit({ trackId, handler, timescale, ...initOptions })];
  fragments.forEach((f, idx) => {
    const payload = Buffer.isBuffer(f.payload) ? f.payload : Buffer.from(String(f.payload || ''));
    parts.push(
      makeFragment({
        trackId,
        seq: f.seq == null ? idx + 1 : f.seq,
        decodeTime: f.decodeTime || 0,
        payload,
      })
    );
  });
  return Buffer.concat(parts);
}

module.exports = { box, fullBox, u32, makeInit, makeFragment, buildFmp4 };
