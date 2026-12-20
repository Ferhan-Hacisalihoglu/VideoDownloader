'use strict';

/*
 * Synthetic WebM/Matroska fixture builder for muxer unit tests.
 * Produces simple single-track video-only or audio-only WebM streams with
 * known cluster timecodes, SimpleBlocks and (optionally) BlockGroups.
 */

function uintBytes(value, minLength = 0) {
  let v = BigInt(value);
  const out = [];
  while (v > 0n) {
    out.unshift(Number(v & 0xffn));
    v >>= 8n;
  }
  if (!out.length) out.push(0);
  while (out.length < minLength) out.unshift(0);
  return Uint8Array.from(out);
}

function vintSize(value) {
  const n = Number(value);
  for (let length = 1; length <= 8; length++) {
    const max = Math.pow(2, 7 * length) - 2;
    if (n < max) {
      const out = new Uint8Array(length);
      let v = n;
      for (let i = length - 1; i >= 0; i--) {
        out[i] = v % 256;
        v = Math.floor(v / 256);
      }
      out[0] |= 0x80 >> (length - 1);
      return out;
    }
  }
  throw new Error('vint too large');
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function concat(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function el(idHex, parts) {
  const payload = concat(parts);
  return concat([fromHex(idHex), vintSize(payload.length), payload]);
}

function uintEl(idHex, value, minLength = 0) {
  return el(idHex, [uintBytes(value, minLength)]);
}

function strEl(idHex, value) {
  return el(idHex, [Uint8Array.from(Buffer.from(String(value), 'utf8'))]);
}

function blockPayload(trackNumber, relativeTimecode, flags, data) {
  const rel = new Uint8Array(2);
  const t = relativeTimecode & 0xffff;
  rel[0] = (t >> 8) & 0xff;
  rel[1] = t & 0xff;
  return concat([vintSize(trackNumber), rel, Uint8Array.of(flags), Uint8Array.from(data)]);
}

function buildTrackEntry(opts) {
  const parts = [
    uintEl('D7', opts.trackNumber || 1),
    uintEl('73C5', opts.trackUid != null ? opts.trackUid : opts.trackNumber || 1),
    uintEl('83', opts.trackType),
    strEl('86', opts.codecId),
  ];
  if (opts.codecPrivate) parts.push(el('63A2', [Uint8Array.from(opts.codecPrivate)]));
  if (opts.trackType === 1) {
    parts.push(
      el('E0', [
        uintEl('B0', opts.width || 640),
        uintEl('BA', opts.height || 360),
      ])
    );
  } else {
    parts.push(el('E1', [uintEl('9F', opts.channels || 2)]));
  }
  return el('AE', parts);
}

function buildWebm(opts) {
  const o = opts || {};
  const trackType = o.trackType || 1;
  const infoParts = [uintEl('2AD7B1', o.timecodeScale || 1000000)];
  if (o.duration != null) infoParts.push(el('4489', [Uint8Array.from([0x40, 0x00, 0x00, 0x00])]));
  const info = el('1549A966', infoParts);
  const tracks = el('1654AE6B', [buildTrackEntry({ ...o, trackType })]);
  const clusters = [];
  for (const cluster of o.clusters || []) {
    const body = [uintEl('E7', cluster.timecode)];
    for (const block of cluster.blocks) {
      if (block.blockGroup) {
        body.push(
          el('A0', [
            el('A1', [blockPayload(block.trackNumber, block.relativeTimecode || 0, block.flags || 0, block.data)]),
          ])
        );
      } else {
        body.push(
          el('A3', [blockPayload(block.trackNumber, block.relativeTimecode || 0, block.flags || 0, block.data)])
        );
      }
    }
    clusters.push(el('1F43B675', body));
  }
  const header = el('1A45DFA3', [
    uintEl('4286', 1),
    uintEl('42F7', 1),
    uintEl('42F2', 4),
    uintEl('42F3', 8),
    strEl('4282', 'webm'),
    uintEl('4287', 2),
    uintEl('4285', 2),
  ]);
  const segment = el('18538067', [info, tracks, ...clusters]);
  return Buffer.from(concat([header, segment]));
}

module.exports = { buildWebm };
