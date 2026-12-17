'use strict';

/*
 * Synthetic MPEG-TS builders shared by the unit tests (tests/ts.test.cjs) and
 * the background integration tests (tests/background.test.cjs).
 */

const assert = require('node:assert/strict');
const ts = require('../lib/ts.js');

const PKT = 188;
const WRAP = 0x200000000;

function tablePacket(pid, section, cc = 0) {
  const pkt = Buffer.alloc(PKT, 0xff);
  pkt[0] = 0x47;
  pkt[1] = 0x40 | ((pid >> 8) & 0x1f); // PUSI set
  pkt[2] = pid & 0xff;
  pkt[3] = 0x10 | (cc & 0x0f); // payload only
  pkt[4] = 0; // pointer field
  section.copy(pkt, 5);
  return pkt;
}

function sectionWithCrc(body) {
  const sectionLength = body.length - 3 + 4;
  body[1] = 0xb0 | ((sectionLength >> 8) & 0x0f);
  body[2] = sectionLength & 0xff;
  const crc = ts.crc32Mpeg2(body);
  const full = Buffer.alloc(body.length + 4);
  body.copy(full, 0);
  full.writeUInt32BE(crc >>> 0, body.length);
  return full;
}

function patSection(programNumber, pmtPid) {
  return sectionWithCrc(
    Buffer.from([
      0x00, 0, 0,
      0x00, 0x01, // transport_stream_id
      0xc1, 0x00, 0x00,
      (programNumber >> 8) & 0xff, programNumber & 0xff,
      0xe0 | ((pmtPid >> 8) & 0x1f), pmtPid & 0xff,
    ])
  );
}

function pmtSection(programNumber, pcrPid, streams) {
  const parts = [
    Buffer.from([
      0x02, 0, 0,
      (programNumber >> 8) & 0xff, programNumber & 0xff,
      0xc1, 0x00, 0x00,
      0xe0 | ((pcrPid >> 8) & 0x1f), pcrPid & 0xff,
      0xf0, 0x00,
    ]),
  ];
  for (const s of streams) {
    const desc = Buffer.from(s.descriptors || []);
    parts.push(
      Buffer.from([
        s.streamType & 0xff,
        0xe0 | ((s.pid >> 8) & 0x1f), s.pid & 0xff,
        0xf0 | ((desc.length >> 8) & 0x0f), desc.length & 0xff,
      ])
    );
    parts.push(desc);
  }
  return sectionWithCrc(Buffer.concat(parts));
}

function tsHeader(pid, pusi, cc) {
  return Buffer.from([0x47, (pusi ? 0x40 : 0x00) | ((pid >> 8) & 0x1f), pid & 0xff, 0x10 | (cc & 0x0f)]);
}

function encodeTimestamp(prefix, value) {
  const v = ((value % WRAP) + WRAP) % WRAP;
  const hi = Math.floor(v / 1073741824) & 0x07; // bits 32..30
  const mid = Math.floor(v / 32768) & 0x7fff; // bits 29..15
  const lo = v & 0x7fff; // bits 14..0
  return Buffer.from([
    (prefix << 4) | (hi << 1) | 1,
    (mid >> 7) & 0xff,
    ((mid & 0x7f) << 1) | 1,
    (lo >> 7) & 0xff,
    ((lo & 0x7f) << 1) | 1,
  ]);
}

/** Build one PES packet split over `packets` TS packets (payload padded). */
function pesPackets(pid, ccStart, { pts, dts = null, streamId = 0xe0, payload = Buffer.alloc(0), packets = 1 }) {
  const hasDts = dts != null;
  const header = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x01, streamId, 0x00, 0x00, 0x80, hasDts ? 0xc0 : 0x80, hasDts ? 10 : 5]),
    encodeTimestamp(hasDts ? 0x3 : 0x2, pts),
    ...(hasDts ? [encodeTimestamp(0x1, dts)] : []),
  ]);
  const body = Buffer.concat([header, payload]);
  const perPacket = 184 * packets;
  assert.ok(body.length <= perPacket, 'PES body must fit in the requested packets');
  const padded = Buffer.alloc(perPacket, 0xff);
  body.copy(padded, 0);
  const out = [];
  for (let i = 0; i < packets; i++) {
    out.push(Buffer.concat([tsHeader(pid, i === 0, ccStart + i), padded.subarray(i * 184, (i + 1) * 184)]));
  }
  return out;
}

/**
 * Build a synthetic single-program TS (PAT + PMT + PES packets).
 * frames: [{ pts, dts?, payload?, packets?, streamId?, pid? }]
 */
function buildTs({ programNumber = 1, pmtPid = 0x1000, pcrPid = 0x100, streams, frames }) {
  const parts = [
    tablePacket(0x0000, patSection(programNumber, pmtPid)),
    tablePacket(pmtPid, pmtSection(programNumber, pcrPid, streams)),
  ];
  const cc = new Map();
  for (const f of frames) {
    const pid = f.pid != null ? f.pid : streams[0].pid;
    const start = cc.get(pid) || 0;
    const pkts = pesPackets(pid, start, f);
    cc.set(pid, (start + pkts.length) & 0x0f);
    for (const p of pkts) parts.push(p);
  }
  return Buffer.concat(parts);
}

const VIDEO_STREAMS = [{ streamType: 0x1b, pid: 0x100, descriptors: [] }];
const AUDIO_DESCRIPTORS = [0x0a, 0x04, 0x74, 0x75, 0x72, 0x00];
const AUDIO_STREAMS = [{ streamType: 0x0f, pid: 0x100, descriptors: AUDIO_DESCRIPTORS }];

function isSyncEverywhere(buf) {
  if (buf.length === 0 || buf.length % PKT !== 0) return false;
  for (let o = 0; o < buf.length; o += PKT) if (buf[o] !== 0x47) return false;
  return true;
}

function readTsAt(buf, q) {
  return (
    ((buf[q] >> 1) & 0x07) * 1073741824 +
    ((buf[q + 1] << 7) | (buf[q + 2] >> 1)) * 32768 +
    ((buf[q + 3] << 7) | (buf[q + 4] >> 1))
  );
}

/** List PES start events (PUSI packets) of the given PIDs with their decoding timestamp. */
function pesStarts(buf, pids) {
  const events = [];
  for (let o = 0; o + PKT <= buf.length; o += PKT) {
    const pid = ((buf[o + 1] & 0x1f) << 8) | buf[o + 2];
    if (!pids.includes(pid) || !(buf[o + 1] & 0x40)) continue;
    let p = o + 4;
    const afc = (buf[o + 3] >> 4) & 3;
    if (afc & 2) p += 1 + buf[o + 4];
    const flags = buf[p + 7] >> 6;
    const tsVal = flags === 3 ? readTsAt(buf, p + 14) : readTsAt(buf, p + 9);
    events.push({ pid, ts: tsVal });
  }
  return events;
}

/** Concatenate the raw packets of one PID (optionally rewriting the PID). */
function packetsOf(buf, pid, remapPid) {
  const out = [];
  for (let o = 0; o + PKT <= buf.length; o += PKT) {
    const p = ((buf[o + 1] & 0x1f) << 8) | buf[o + 2];
    if (p !== pid) continue;
    const copy = Buffer.from(buf.subarray(o, o + PKT));
    if (remapPid != null) {
      copy[1] = (copy[1] & 0xe0) | ((remapPid >> 8) & 0x1f);
      copy[2] = remapPid & 0xff;
    }
    out.push(copy);
  }
  return Buffer.concat(out);
}

module.exports = {
  PKT,
  WRAP,
  VIDEO_STREAMS,
  AUDIO_STREAMS,
  AUDIO_DESCRIPTORS,
  tablePacket,
  patSection,
  pmtSection,
  encodeTimestamp,
  buildTs,
  isSyncEverywhere,
  pesStarts,
  packetsOf,
};
