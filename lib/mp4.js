/*
 * MediaHarbor - fragmented MP4 (fMP4) helpers.
 *
 * YouTube-style adaptive streams deliver video and audio as two fragmented
 * MP4 files (ftyp + moov + moof/mdat fragments). This module combines a
 * video-only fMP4 and an audio-only fMP4 into a single fMP4 program:
 *  - merges both tracks into one moov (audio track gets its own track ID),
 *  - adds the audio trex to mvex,
 *  - rescales audio track durations/edit lists to the movie timescale,
 *  - sets mvhd.duration to the longest track,
 *  - patches every audio tfhd and every mfhd sequence number,
 *  - interleaves fragments by decode time (normalized with each track's mdhd
 *    timescale).
 *
 * It does not re-encode anything. Pure functions, no browser APIs,
 * unit-testable in Node.
 */
(function (root) {
  'use strict';

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new TypeError('Expected binary data');
  }

  function readU32(b, off) {
    return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
  }

  function readU64(b, off) {
    return readU32(b, off) * 4294967296 + readU32(b, off + 4);
  }

  function writeU32(b, off, value) {
    const v = Number(value) >>> 0;
    b[off] = (v >>> 24) & 0xff;
    b[off + 1] = (v >>> 16) & 0xff;
    b[off + 2] = (v >>> 8) & 0xff;
    b[off + 3] = v & 0xff;
  }

  function writeU64(b, off, value) {
    const n = Number(value);
    writeU32(b, off, Math.floor(n / 4294967296));
    writeU32(b, off + 4, n >>> 0);
  }

  /** Parse the boxes in bytes[start, end). Throws on truncated/invalid boxes. */
  function parseBoxesRange(bytes, start, end) {
    const b = toBytes(bytes);
    const from = start == null ? 0 : start;
    const to = end == null ? b.length : end;
    const out = [];
    let off = from;
    while (off < to) {
      if (off + 8 > to) throw new Error('Truncated MP4 box header');
      let size = readU32(b, off);
      const type = String.fromCharCode(b[off + 4], b[off + 5], b[off + 6], b[off + 7]);
      let header = 8;
      if (size === 1) {
        if (off + 16 > to) throw new Error('Truncated MP4 box size');
        size = readU64(b, off + 8);
        header = 16;
      } else if (size === 0) {
        size = to - off;
      }
      if (size < header || off + size > to) throw new Error('Invalid MP4 box size for ' + type);
      out.push({ type, start: off, end: off + size, size, headerSize: header, dataStart: off + header });
      off += size;
    }
    return out;
  }

  function parseBoxes(input) {
    const b = toBytes(input);
    return parseBoxesRange(b, 0, b.length);
  }

  function childBoxes(bytes, box) {
    return parseBoxesRange(bytes, box.dataStart, box.end);
  }

  function findBox(list, type) {
    return list.find((b) => b.type === type) || null;
  }

  function makeBox(type, parts) {
    let total = 8;
    for (const p of parts) total += p.byteLength;
    if (total > 0xffffffff) throw new Error('MP4 box too large');
    const out = new Uint8Array(total);
    writeU32(out, 0, total);
    out[4] = type.charCodeAt(0);
    out[5] = type.charCodeAt(1);
    out[6] = type.charCodeAt(2);
    out[7] = type.charCodeAt(3);
    let pos = 8;
    for (const p of parts) {
      out.set(p, pos);
      pos += p.byteLength;
    }
    return out;
  }

  function trackIdOffsetInTkhd(version) {
    return version === 1 ? 28 : 20;
  }

  function tkhdDurationOffset(version) {
    return version === 1 ? 36 : 28;
  }

  function timescaleOffsetInMdhd(version) {
    return version === 1 ? 28 : 20;
  }

  function mdhdDurationOffset(version) {
    return version === 1 ? 32 : 24;
  }

  function timescaleOffsetInMvhd(version) {
    return version === 1 ? 28 : 20;
  }

  function mvhdDurationOffset(version) {
    return version === 1 ? 32 : 24;
  }

  function mvhdNextTrackIdOffset(version) {
    // header(8) + fullbox(4) + dates + timescale + duration + rate(4)
    // + volume(2) + reserved(10) + matrix(36) + pre_defined(24)
    return version === 1 ? 116 : 104;
  }

  function readMovieTimescale(bytes, moov) {
    const mvhd = findBox(childBoxes(bytes, moov), 'mvhd');
    if (!mvhd) throw new Error('MP4 is missing mvhd');
    const version = bytes[mvhd.start + 8];
    return { mvhd, timescale: readU32(bytes, mvhd.start + timescaleOffsetInMvhd(version)) };
  }

  function readTrackInfo(bytes, moov) {
    const moovKids = childBoxes(bytes, moov);
    const trak = findBox(moovKids, 'trak');
    if (!trak) throw new Error('MP4 has no track');
    const trakKids = childBoxes(bytes, trak);
    const tkhd = findBox(trakKids, 'tkhd');
    const mdia = findBox(trakKids, 'mdia');
    if (!tkhd || !mdia) throw new Error('MP4 track is incomplete');
    const tkhdVersion = bytes[tkhd.start + 8];
    const trackId = readU32(bytes, tkhd.start + trackIdOffsetInTkhd(tkhdVersion));
    const tkhdDuration =
      tkhdVersion === 1 ? readU64(bytes, tkhd.start + tkhdDurationOffset(1)) : readU32(bytes, tkhd.start + tkhdDurationOffset(0));
    const edts = findBox(trakKids, 'edts');
    const mdiaKids = childBoxes(bytes, mdia);
    const mdhd = findBox(mdiaKids, 'mdhd');
    const hdlr = findBox(mdiaKids, 'hdlr');
    let timescale = 0;
    let mdhdDuration = 0;
    if (mdhd) {
      const v = bytes[mdhd.start + 8];
      timescale = readU32(bytes, mdhd.start + timescaleOffsetInMdhd(v));
      mdhdDuration = v === 1 ? readU64(bytes, mdhd.start + mdhdDurationOffset(1)) : readU32(bytes, mdhd.start + mdhdDurationOffset(0));
    }
    let handler = '';
    if (hdlr) {
      // fullbox header (4) + pre_defined (4) then handler_type (4)
      const p = hdlr.dataStart + 8;
      if (p + 4 <= hdlr.end) handler = String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
    }
    return { trak, tkhd, trackId, timescale, mdhdDuration, tkhdDuration, edts, handler };
  }

  /**
   * Copy one trak box, assign its new track ID, rescale its edit list and
   * tkhd duration to the output movie timescale, and return the new bytes
   * plus the track duration in output movie timescale.
   */
  function patchTrak(bytes, info, newId, outputMovieTimescale, inputMovieTimescale) {
    const copy = bytes.slice(info.trak.start, info.trak.end);
    const kids = parseBoxesRange(bytes, info.trak.dataStart, info.trak.end);

    let elstSum = 0;
    let hasElst = false;
    const scale = inputMovieTimescale && outputMovieTimescale ? outputMovieTimescale / inputMovieTimescale : 1;
    for (const kid of kids) {
      if (kid.type !== 'edts') continue;
      for (const sub of childBoxes(bytes, kid)) {
        if (sub.type !== 'elst') continue;
        if (sub.start + 16 > sub.end) throw new Error('Truncated MP4 elst');
        const version = bytes[sub.start + 8];
        const count = readU32(bytes, sub.start + 12);
        const entrySize = version === 1 ? 20 : 12;
        if (sub.start + 16 + count * entrySize > sub.end) throw new Error('Truncated MP4 elst');
        hasElst = true;
        let off = sub.start - info.trak.start + 16;
        for (let i = 0; i < count; i++) {
          if (version === 1) {
            const dur = readU64(copy, off);
            if (dur > 0) {
              const scaled = Math.round(dur * scale);
              writeU64(copy, off, scaled);
              elstSum += scaled;
            }
          } else {
            const dur = readU32(copy, off);
            if (dur > 0) {
              const scaled = Math.round(dur * scale);
              if (scaled > 0xffffffff) throw new Error('MP4 edit duration overflow');
              writeU32(copy, off, scaled);
              elstSum += scaled;
            }
          }
          off += entrySize;
        }
      }
    }

    // Track presentation duration in the output movie timescale.
    let durationMovie = 0;
    if (hasElst && elstSum > 0) {
      durationMovie = elstSum;
    } else if (info.mdhdDuration > 0 && info.timescale > 0) {
      durationMovie = Math.round((info.mdhdDuration * outputMovieTimescale) / info.timescale);
    } else if (info.tkhdDuration > 0) {
      durationMovie = Math.round(info.tkhdDuration * scale);
    }

    const tkhd = info.tkhd;
    const version = bytes[tkhd.start + 8];
    const relId = tkhd.start - info.trak.start + trackIdOffsetInTkhd(version);
    writeU32(copy, relId, newId);
    const relDur = tkhd.start - info.trak.start + tkhdDurationOffset(version);
    if (version === 1) {
      writeU64(copy, relDur, durationMovie);
    } else {
      if (durationMovie > 0xffffffff) throw new Error('MP4 track duration overflow');
      writeU32(copy, relDur, durationMovie);
    }
    return { bytes: copy, durationMovie };
  }

  function patchBoxU32(bytes, box, relOffset, value) {
    const copy = bytes.slice(box.start, box.end);
    writeU32(copy, relOffset, value);
    return copy;
  }

  function patchMvhd(bytes, mvhd, duration, nextTrackId) {
    const copy = bytes.slice(mvhd.start, mvhd.end);
    const version = bytes[mvhd.start + 8];
    const relDur = mvhdDurationOffset(version);
    if (version === 1) {
      writeU64(copy, relDur, duration);
    } else {
      if (duration > 0xffffffff) throw new Error('MP4 movie duration overflow');
      writeU32(copy, relDur, duration);
    }
    writeU32(copy, mvhdNextTrackIdOffset(version), nextTrackId);
    return copy;
  }

  function collectFragments(bytes, topBoxes, timescale, streamIndex, patchTrackId, newTrackId) {
    const out = [];
    let order = 0;
    for (let i = 0; i < topBoxes.length; i++) {
      const box = topBoxes[i];
      if (box.type !== 'moof') continue;
      const mdatParts = [];
      for (let j = i + 1; j < topBoxes.length && topBoxes[j].type !== 'moof'; j++) {
        if (topBoxes[j].type === 'mdat') mdatParts.push(bytes.subarray(topBoxes[j].start, topBoxes[j].end));
      }
      const moofCopy = bytes.slice(box.start, box.end);
      let mfhdRel = -1;
      let decodeTime = null;
      const moofKids = parseBoxesRange(bytes, box.dataStart, box.end);
      for (const kid of moofKids) {
        if (kid.type === 'mfhd') {
          // fullbox(4) then sequence_number(4)
          mfhdRel = kid.start - box.start + 12;
        } else if (kid.type === 'traf') {
          const trafKids = parseBoxesRange(bytes, kid.dataStart, kid.end);
          for (const tk of trafKids) {
            if (tk.type === 'tfhd') {
              if (patchTrackId) writeU32(moofCopy, tk.start - box.start + 12, newTrackId);
            } else if (tk.type === 'tfdt' && decodeTime == null) {
              const version = bytes[tk.start + 8];
              decodeTime = version === 1 ? readU64(bytes, tk.start + 12) : readU32(bytes, tk.start + 12);
            }
          }
        }
      }
      const time = decodeTime != null && timescale > 0 ? decodeTime / timescale : order * 1e-6;
      out.push({ time, streamIndex, order: order++, moofCopy, mfhdRel, mdatParts });
    }
    return out;
  }

  /**
   * Combine video-only and audio-only fragmented MP4 files into one fMP4.
   * Returns an array of Uint8Array parts (suitable for new Blob(parts)).
   * Media fragments reference the input buffers without copying their mdat.
   */
  function muxFragmentedMp4Parts(videoInput, audioInput) {
    const v = toBytes(videoInput);
    const a = toBytes(audioInput);
    if (!v.byteLength || !a.byteLength) throw new Error('Empty MP4 input');

    const vTop = parseBoxesRange(v, 0, v.byteLength);
    const aTop = parseBoxesRange(a, 0, a.byteLength);
    const vMoov = findBox(vTop, 'moov');
    const aMoov = findBox(aTop, 'moov');
    if (!vMoov || !aMoov) throw new Error('MP4 is missing moov');

    const vMoovKids = childBoxes(v, vMoov);
    const vMvex = findBox(vMoovKids, 'mvex');
    if (!vMvex) throw new Error('MP4 is not fragmented (missing mvex)');
    const aMoovKids = childBoxes(a, aMoov);

    const vInfo = readTrackInfo(v, vMoov);
    const aInfo = readTrackInfo(a, aMoov);
    let audioTrackId = aInfo.trackId;
    if (audioTrackId === vInfo.trackId) audioTrackId = Math.max(vInfo.trackId, aInfo.trackId) + 1;

    const vMovie = readMovieTimescale(v, vMoov);
    const aMovie = readMovieTimescale(a, aMoov);
    const outputMovieTimescale = vMovie.timescale;
    if (!outputMovieTimescale) throw new Error('MP4 has invalid mvhd timescale');

    const vTrak = patchTrak(v, vInfo, vInfo.trackId, outputMovieTimescale, vMovie.timescale);
    const aTrak = patchTrak(a, aInfo, audioTrackId, outputMovieTimescale, aMovie.timescale);
    const movieDuration = Math.max(vTrak.durationMovie, aTrak.durationMovie);
    const nextTrackId = Math.max(vInfo.trackId, audioTrackId) + 1;
    const newMvhd = patchMvhd(v, vMovie.mvhd, movieDuration, nextTrackId);

    const aMvex = findBox(aMoovKids, 'mvex');
    const mvexParts = [];
    for (const kid of childBoxes(v, vMvex)) {
      if (kid.type === 'trex') mvexParts.push(patchBoxU32(v, kid, 12, vInfo.trackId));
      else mvexParts.push(v.slice(kid.start, kid.end));
    }
    if (aMvex) {
      for (const kid of childBoxes(a, aMvex)) {
        if (kid.type === 'trex') mvexParts.push(patchBoxU32(a, kid, 12, audioTrackId));
      }
    }
    const newMvex = makeBox('mvex', mvexParts);

    const moovParts = [];
    for (const kid of vMoovKids) {
      if (kid.type === 'trak' || kid.type === 'mvex') continue;
      if (kid.type === 'mvhd') moovParts.push(newMvhd);
      else moovParts.push(v.slice(kid.start, kid.end));
    }
    moovParts.push(vTrak.bytes, aTrak.bytes, newMvex);
    const newMoov = makeBox('moov', moovParts);

    const parts = [];
    const vFtyp = findBox(vTop, 'ftyp');
    if (vFtyp) {
      parts.push(v.slice(vFtyp.start, vFtyp.end));
    } else {
      const ftypBody = new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d]);
      parts.push(makeBox('ftyp', [ftypBody]));
    }
    parts.push(newMoov);

    const vFrags = collectFragments(v, vTop, vInfo.timescale, 0, false, vInfo.trackId);
    const aFrags = collectFragments(a, aTop, aInfo.timescale, 1, true, audioTrackId);
    if (!vFrags.length) throw new Error('Video MP4 has no fragments');
    if (!aFrags.length) throw new Error('Audio MP4 has no fragments');
    const all = vFrags.concat(aFrags);
    all.sort((x, y) => x.time - y.time || x.streamIndex - y.streamIndex || x.order - y.order);

    let seq = 1;
    for (const frag of all) {
      if (frag.mfhdRel >= 0) writeU32(frag.moofCopy, frag.mfhdRel, seq++);
      parts.push(frag.moofCopy);
      for (const mdat of frag.mdatParts) parts.push(mdat);
    }
    return parts;
  }

  function muxFragmentedMp4(videoInput, audioInput) {
    const parts = muxFragmentedMp4Parts(videoInput, audioInput);
    let total = 0;
    for (const p of parts) total += p.byteLength;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const p of parts) {
      out.set(p, pos);
      pos += p.byteLength;
    }
    return out;
  }

  const api = {
    parseBoxes,
    muxFragmentedMp4Parts,
    muxFragmentedMp4,
  };

  root.MHMP4 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
