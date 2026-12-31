/*
 * MediaHarbor - MP4 helpers.
 *
 * YouTube-style adaptive streams deliver video and audio as two fragmented
 * MP4 files (ftyp + moov + moof/mdat fragments). This module combines a
 * video-only fMP4 and an audio-only fMP4 into one regular, non-fragmented
 * (faststart) MP4 program:
 *  - reads the sample tables from every moof/traf/tfhd/tfdt/trun box,
 *  - builds standard stts/ctts/stss/stsc/stsz/stco tables for each track,
 *  - merges both tracks into one moov (audio track gets its own track ID),
 *  - rescales audio track durations/edit lists to the movie timescale,
 *  - sets mvhd.duration to the longest track,
 *  - interleaves the media bytes by decode time in a single mdat after moov.
 *
 * A regular MP4 plays reliably in every player, whereas the combined
 * fragmented layout was mishandled by some players (VLC dropped most audio
 * and video frames as "too late" while playing the fMP4 output).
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

  function copyRange(bytes, start, end) {
    const out = new Uint8Array(end - start);
    out.set(bytes.subarray(start, end));
    return out;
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

  function patchMvhd(bytes, mvhd, duration, nextTrackId) {
    const copy = copyRange(bytes, mvhd.start, mvhd.end);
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

  function readS32(b, off) {
    return (b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3];
  }

  function boxFlagsU24(bytes, start) {
    return ((bytes[start + 9] << 16) | (bytes[start + 10] << 8) | bytes[start + 11]) >>> 0;
  }

  function readTrexDefaults(bytes, moov, trackId) {
    const def = { sdi: 1, duration: 0, size: 0, flags: 0 };
    const mvex = findBox(childBoxes(bytes, moov), 'mvex');
    if (!mvex) return def;
    for (const kid of childBoxes(bytes, mvex)) {
      if (kid.type !== 'trex') continue;
      if (readU32(bytes, kid.start + 12) !== trackId) continue;
      return {
        sdi: readU32(bytes, kid.start + 16) || 1,
        duration: readU32(bytes, kid.start + 20),
        size: readU32(bytes, kid.start + 24),
        flags: readU32(bytes, kid.start + 28),
      };
    }
    return def;
  }

  /**
   * Read the sample table encoded by moof/traf/tfhd/tfdt/trun/mdat boxes.
   * Returns the samples in decode order plus contiguous chunks (one per trun)
   * that point back into the input buffer.
   */
  function collectSamples(bytes, topBoxes, trackInfo, moov) {
    const trex = readTrexDefaults(bytes, moov, trackInfo.trackId);
    const samples = [];
    const chunks = [];

    for (let i = 0; i < topBoxes.length; i++) {
      const moof = topBoxes[i];
      if (moof.type !== 'moof') continue;

      let fallbackMdatStart = null;
      for (let j = i + 1; j < topBoxes.length; j++) {
        if (topBoxes[j].type === 'moof') break;
        if (topBoxes[j].type === 'mdat') {
          fallbackMdatStart = topBoxes[j].dataStart;
          break;
        }
      }

      const moofKids = parseBoxesRange(bytes, moof.dataStart, moof.end);
      let prevTrafDataEnd = null;
      for (const traf of moofKids) {
        if (traf.type !== 'traf') continue;
        const trafKids = parseBoxesRange(bytes, traf.dataStart, traf.end);
        const tfhd = findBox(trafKids, 'tfhd');
        if (!tfhd) throw new Error('MP4 track fragment is missing tfhd');
        const tfFlags = boxFlagsU24(bytes, tfhd.start);
        let p = tfhd.start + 12;
        const trackId = readU32(bytes, p);
        p += 4;
        let baseDataOffset = null;
        let sdi = trex.sdi || 1;
        let defaultDuration = trex.duration;
        let defaultSize = trex.size;
        let defaultFlags = trex.flags;
        if (tfFlags & 0x1) {
          baseDataOffset = readU64(bytes, p);
          p += 8;
        }
        if (tfFlags & 0x2) {
          sdi = readU32(bytes, p) || 1;
          p += 4;
        }
        if (tfFlags & 0x8) {
          defaultDuration = readU32(bytes, p);
          p += 4;
        }
        if (tfFlags & 0x10) {
          defaultSize = readU32(bytes, p);
          p += 4;
        }
        if (tfFlags & 0x20) {
          defaultFlags = readU32(bytes, p);
          p += 4;
        }
        if (trackId !== trackInfo.trackId) continue;
        const defaultBaseIsMoof = (tfFlags & 0x20000) !== 0;
        const base =
          baseDataOffset != null
            ? baseDataOffset
            : defaultBaseIsMoof || prevTrafDataEnd == null
              ? moof.start
              : prevTrafDataEnd;
        let cursor = null;
        let usedFallback = 0;

        for (const trun of trafKids) {
          if (trun.type !== 'trun') continue;
          const version = bytes[trun.start + 8];
          const flags = boxFlagsU24(bytes, trun.start);
          const count = readU32(bytes, trun.start + 12);
          let q = trun.start + 16;
          let dataOffset = null;
          if (flags & 0x1) {
            dataOffset = readS32(bytes, q);
            q += 4;
          }
          let firstSampleFlags = null;
          if (flags & 0x4) {
            firstSampleFlags = readU32(bytes, q);
            q += 4;
          }
          const dataPos =
            dataOffset != null
              ? base + dataOffset
              : cursor != null
                ? cursor
                : fallbackMdatStart != null
                  ? fallbackMdatStart + usedFallback
                  : base + moof.size + usedFallback;
          let srcCursor = dataPos;
          const chunkStart = samples.length;
          let chunkSize = 0;
          for (let s = 0; s < count; s++) {
            let duration = defaultDuration;
            let size = defaultSize;
            let sampleFlags = defaultFlags;
            let cto = 0;
            if (flags & 0x100) {
              duration = readU32(bytes, q);
              q += 4;
            }
            if (flags & 0x200) {
              size = readU32(bytes, q);
              q += 4;
            }
            if (flags & 0x400) {
              sampleFlags = readU32(bytes, q);
              q += 4;
            }
            if (flags & 0x800) {
              cto = version === 1 ? readS32(bytes, q) : readU32(bytes, q);
              q += 4;
            }
            if (s === 0 && firstSampleFlags != null && !(flags & 0x400)) sampleFlags = firstSampleFlags;
            if (!(duration > 0)) throw new Error('MP4 fragment has no sample duration');
            if (!(size >= 0) || srcCursor < 0 || srcCursor + size > bytes.length) {
              throw new Error('MP4 fragment sample data out of bounds');
            }
            samples.push({ duration, size, flags: sampleFlags >>> 0, cto, srcOffset: srcCursor });
            srcCursor += size;
            chunkSize += size;
          }
          cursor = srcCursor;
          if (dataOffset == null && cursor != null) usedFallback = srcCursor - (fallbackMdatStart != null ? fallbackMdatStart : base + moof.size);
          prevTrafDataEnd = srcCursor;
          if (count > 0) {
            chunks.push({
              startSampleIndex: chunkStart,
              count,
              sdi,
              srcOffset: dataPos,
              size: chunkSize,
              source: bytes,
              time: 0,
            });
          }
        }
      }
    }
    return { samples, chunks };
  }

  function attachChunkTimes(data, timescale, stream) {
    const { samples, chunks } = data;
    let sampleIndex = 0;
    let cumulative = 0;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      while (sampleIndex < chunk.startSampleIndex) {
        cumulative += samples[sampleIndex].duration;
        sampleIndex++;
      }
      chunk.time = timescale > 0 ? cumulative / timescale : i * 1e-6;
      chunk.stream = stream;
      chunk.order = i;
      for (let k = 0; k < chunk.count; k++) {
        if (sampleIndex >= samples.length) throw new Error('MP4 fragment sample count mismatch');
        cumulative += samples[sampleIndex].duration;
        sampleIndex++;
      }
    }
    while (sampleIndex < samples.length) {
      cumulative += samples[sampleIndex].duration;
      sampleIndex++;
    }
  }

  function buildStts(samples) {
    const runs = [];
    for (const s of samples) {
      if (runs.length && runs[runs.length - 1].duration === s.duration) runs[runs.length - 1].count++;
      else runs.push({ count: 1, duration: s.duration });
    }
    const payload = new Uint8Array(8 + runs.length * 8);
    writeU32(payload, 4, runs.length);
    let off = 8;
    for (const run of runs) {
      writeU32(payload, off, run.count);
      writeU32(payload, off + 4, run.duration);
      off += 8;
    }
    return makeBox('stts', [payload]);
  }

  function buildCtts(samples) {
    let any = false;
    let anyNegative = false;
    for (const s of samples) {
      if (s.cto) any = true;
      if (s.cto < 0) anyNegative = true;
    }
    if (!any) return null;
    const runs = [];
    for (const s of samples) {
      if (runs.length && runs[runs.length - 1].offset === s.cto) runs[runs.length - 1].count++;
      else runs.push({ count: 1, offset: s.cto });
    }
    const payload = new Uint8Array(8 + runs.length * 8);
    payload[0] = anyNegative ? 1 : 0;
    writeU32(payload, 4, runs.length);
    let off = 8;
    for (const run of runs) {
      writeU32(payload, off, run.count);
      writeU32(payload, off + 4, run.offset);
      off += 8;
    }
    return makeBox('ctts', [payload]);
  }

  function buildStss(samples, handler) {
    if (handler !== 'vide') return null;
    const sync = [];
    for (let i = 0; i < samples.length; i++) {
      // ISO sample_flags bit 16 marks non-sync samples; when flags carry no
      // information every sample is treated as a sync sample (stss omitted).
      if ((samples[i].flags & 0x00010000) === 0) sync.push(i + 1);
    }
    if (!sync.length || sync.length === samples.length) return null;
    const payload = new Uint8Array(8 + sync.length * 4);
    writeU32(payload, 4, sync.length);
    let off = 8;
    for (const n of sync) {
      writeU32(payload, off, n);
      off += 4;
    }
    return makeBox('stss', [payload]);
  }

  function buildStsc(chunks) {
    const entries = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const count = chunk.count;
      const sdi = chunk.sdi || 1;
      const prev = entries[entries.length - 1];
      if (prev && prev.count === count && prev.sdi === sdi) continue;
      entries.push({ first: i + 1, count, sdi });
    }
    const payload = new Uint8Array(8 + entries.length * 12);
    writeU32(payload, 4, entries.length);
    let off = 8;
    for (const e of entries) {
      writeU32(payload, off, e.first);
      writeU32(payload, off + 4, e.count);
      writeU32(payload, off + 8, e.sdi);
      off += 12;
    }
    return makeBox('stsc', [payload]);
  }

  function buildStsz(samples) {
    const payload = new Uint8Array(12 + samples.length * 4);
    writeU32(payload, 8, samples.length);
    let off = 12;
    for (const s of samples) {
      writeU32(payload, off, s.size);
      off += 4;
    }
    return makeBox('stsz', [payload]);
  }

  function buildChunkOffsetBox(chunks, co64) {
    const payload = new Uint8Array(8 + chunks.length * (co64 ? 8 : 4));
    writeU32(payload, 4, chunks.length);
    let off = 8;
    for (const chunk of chunks) {
      if (co64) {
        writeU64(payload, off, chunk.relOffset);
        off += 8;
      } else {
        writeU32(payload, off, chunk.relOffset);
        off += 4;
      }
    }
    return makeBox(co64 ? 'co64' : 'stco', [payload]);
  }

  function buildSampleBoxes(samples, chunks, handler, co64) {
    const boxes = [buildStts(samples)];
    const ctts = buildCtts(samples);
    if (ctts) boxes.push(ctts);
    const stss = buildStss(samples, handler);
    if (stss) boxes.push(stss);
    boxes.push(buildStsc(chunks), buildStsz(samples), buildChunkOffsetBox(chunks, co64));
    return boxes;
  }

  function patchElstBox(bytes, elstBox, scale) {
    if (elstBox.start + 16 > elstBox.end) throw new Error('Truncated MP4 elst');
    const copy = copyRange(bytes, elstBox.start, elstBox.end);
    const version = bytes[elstBox.start + 8];
    const count = readU32(bytes, elstBox.start + 12);
    const entrySize = version === 1 ? 20 : 12;
    if (elstBox.start + 16 + count * entrySize > elstBox.end) throw new Error('Truncated MP4 elst');
    let sum = 0;
    let off = 16;
    for (let i = 0; i < count; i++) {
      if (version === 1) {
        const dur = readU64(bytes, elstBox.start + off);
        if (dur > 0) {
          const scaled = Math.round(dur * scale);
          writeU64(copy, off, scaled);
          sum += scaled;
        }
      } else {
        const dur = readU32(bytes, elstBox.start + off);
        if (dur > 0) {
          const scaled = Math.round(dur * scale);
          if (scaled > 0xffffffff) throw new Error('MP4 edit duration overflow');
          writeU32(copy, off, scaled);
          sum += scaled;
        }
      }
      off += entrySize;
    }
    return { bytes: copy, sum };
  }

  function rebuildEdts(bytes, edtsBox, scale) {
    const parts = [];
    let sum = 0;
    let hasElst = false;
    for (const kid of childBoxes(bytes, edtsBox)) {
      if (kid.type === 'elst') {
        const patched = patchElstBox(bytes, kid, scale);
        parts.push(patched.bytes);
        sum += patched.sum;
        hasElst = true;
      } else {
        parts.push(copyRange(bytes, kid.start, kid.end));
      }
    }
    return { box: makeBox('edts', parts), sum, hasElst };
  }

  function rebuildStbl(bytes, stblBox, sampleBoxes) {
    const oldTables = new Set(['stts', 'ctts', 'stss', 'stsc', 'stsz', 'stz2', 'stco', 'co64']);
    const head = [];
    const tail = [];
    for (const kid of childBoxes(bytes, stblBox)) {
      if (oldTables.has(kid.type)) continue;
      if (kid.type === 'stsd' && !head.length && !tail.length) head.push(copyRange(bytes, kid.start, kid.end));
      else tail.push(copyRange(bytes, kid.start, kid.end));
    }
    return makeBox('stbl', [...head, ...sampleBoxes, ...tail]);
  }

  function rebuildMinf(bytes, minfBox, sampleBoxes) {
    const parts = [];
    let sawStbl = false;
    for (const kid of childBoxes(bytes, minfBox)) {
      if (kid.type === 'stbl') {
        parts.push(rebuildStbl(bytes, kid, sampleBoxes));
        sawStbl = true;
      } else {
        parts.push(copyRange(bytes, kid.start, kid.end));
      }
    }
    if (!sawStbl) throw new Error('MP4 track is missing stbl');
    return makeBox('minf', parts);
  }

  function patchTkhdBox(bytes, tkhdBox, trackId, duration) {
    const copy = copyRange(bytes, tkhdBox.start, tkhdBox.end);
    const version = bytes[tkhdBox.start + 8];
    const idRel = trackIdOffsetInTkhd(version);
    const durRel = tkhdDurationOffset(version);
    if (tkhdBox.start + durRel + (version === 1 ? 8 : 4) > tkhdBox.end) throw new Error('Truncated MP4 tkhd');
    writeU32(copy, idRel, trackId);
    if (version === 1) {
      writeU64(copy, durRel, duration);
    } else {
      if (duration > 0xffffffff) throw new Error('MP4 track duration overflow');
      writeU32(copy, durRel, duration);
    }
    return copy;
  }

  function patchMdhdBox(bytes, mdhdBox, duration) {
    const copy = copyRange(bytes, mdhdBox.start, mdhdBox.end);
    const version = bytes[mdhdBox.start + 8];
    const durRel = mdhdDurationOffset(version);
    if (mdhdBox.start + durRel + (version === 1 ? 8 : 4) > mdhdBox.end) throw new Error('Truncated MP4 mdhd');
    if (version === 1) {
      writeU64(copy, durRel, duration);
    } else {
      if (duration > 0xffffffff) throw new Error('MP4 media duration overflow');
      writeU32(copy, durRel, duration);
    }
    return copy;
  }

  function rebuildTrak(bytes, info, newTrackId, outputMovieTimescale, inputMovieTimescale, mediaDuration, sampleBoxes) {
    const trakKids = childBoxes(bytes, info.trak);
    const scale = inputMovieTimescale && outputMovieTimescale ? outputMovieTimescale / inputMovieTimescale : 1;
    let elstSum = 0;
    let hasElst = false;
    let trackDuration = 0;

    const parts = [];
    for (const kid of trakKids) {
      if (kid.type === 'tkhd') {
        parts.push({ type: 'tkhd', box: kid });
      } else if (kid.type === 'edts') {
        const rebuilt = rebuildEdts(bytes, kid, scale);
        elstSum += rebuilt.sum;
        if (rebuilt.hasElst) hasElst = true;
        parts.push({ type: 'edts', bytes: rebuilt.box });
      } else if (kid.type === 'mdia') {
        const mdiaParts = [];
        for (const m of childBoxes(bytes, kid)) {
          if (m.type === 'mdhd') {
            mdiaParts.push(patchMdhdBox(bytes, m, mediaDuration));
          } else if (m.type === 'minf') {
            mdiaParts.push(rebuildMinf(bytes, m, sampleBoxes));
          } else {
            mdiaParts.push(copyRange(bytes, m.start, m.end));
          }
        }
        parts.push({ type: 'mdia', bytes: makeBox('mdia', mdiaParts) });
      } else {
        parts.push({ type: 'copy', bytes: copyRange(bytes, kid.start, kid.end) });
      }
    }
    if (hasElst && elstSum > 0) {
      trackDuration = elstSum;
    } else if (info.timescale > 0 && mediaDuration > 0) {
      trackDuration = Math.round((mediaDuration * outputMovieTimescale) / info.timescale);
    } else if (info.tkhdDuration > 0) {
      trackDuration = Math.round(info.tkhdDuration * scale);
    }

    const outParts = [];
    for (const p of parts) {
      if (p.type === 'tkhd') outParts.push(patchTkhdBox(bytes, p.box, newTrackId, trackDuration));
      else outParts.push(p.bytes);
    }
    return { bytes: makeBox('trak', outParts), durationMovie: trackDuration };
  }

  function makeMdatHeader(payloadSize) {
    const total = payloadSize + 8;
    if (total <= 0xffffffff) {
      const h = new Uint8Array(8);
      writeU32(h, 0, total);
      h[4] = 0x6d;
      h[5] = 0x64;
      h[6] = 0x61;
      h[7] = 0x74;
      return h;
    }
    const h = new Uint8Array(16);
    writeU32(h, 0, 1);
    h[4] = 0x6d;
    h[5] = 0x64;
    h[6] = 0x61;
    h[7] = 0x74;
    writeU64(h, 8, payloadSize + 16);
    return h;
  }

  function addBaseToChunkOffsets(moovBytes, base) {
    const moov = findBox(parseBoxesRange(moovBytes, 0, moovBytes.length), 'moov');
    if (!moov) throw new Error('MP4 is missing moov');
    for (const trak of childBoxes(moovBytes, moov)) {
      if (trak.type !== 'trak') continue;
      for (const mdia of childBoxes(moovBytes, trak)) {
        if (mdia.type !== 'mdia') continue;
        for (const minf of childBoxes(moovBytes, mdia)) {
          if (minf.type !== 'minf') continue;
          for (const stbl of childBoxes(moovBytes, minf)) {
            if (stbl.type !== 'stbl') continue;
            for (const table of childBoxes(moovBytes, stbl)) {
              if (table.type !== 'stco' && table.type !== 'co64') continue;
              const co64 = table.type === 'co64';
              const count = readU32(moovBytes, table.start + 12);
              let off = table.start + 16;
              if (off + count * (co64 ? 8 : 4) > table.end) throw new Error('Truncated MP4 chunk offsets');
              for (let i = 0; i < count; i++) {
                if (co64) {
                  writeU64(moovBytes, off, readU64(moovBytes, off) + base);
                  off += 8;
                } else {
                  const value = readU32(moovBytes, off) + base;
                  if (value > 0xffffffff) throw new Error('MP4 chunk offset overflow');
                  writeU32(moovBytes, off, value);
                  off += 4;
                }
              }
            }
          }
        }
      }
    }
    return moovBytes;
  }

  /**
   * Combine video-only and audio-only fragmented MP4 files into one regular
   * (non-fragmented, faststart) MP4. Built from the fragments' trun sample
   * tables so every player (including VLC's fragmented demux path) sees
   * standard stts/ctts/stss/stsc/stsz/stco tables; media bytes are referenced
   * without copying and interleaved by decode time in one mdat chunk run.
   */
  function muxMp4Parts(videoInput, audioInput) {
    const v = toBytes(videoInput);
    const a = toBytes(audioInput);
    if (!v.byteLength || !a.byteLength) throw new Error('Empty MP4 input');

    const vTop = parseBoxesRange(v, 0, v.byteLength);
    const aTop = parseBoxesRange(a, 0, a.byteLength);
    const vMoov = findBox(vTop, 'moov');
    const aMoov = findBox(aTop, 'moov');
    if (!vMoov || !aMoov) throw new Error('MP4 is missing moov');
    const vMoovKids = childBoxes(v, vMoov);
    if (!findBox(vMoovKids, 'mvex')) throw new Error('MP4 is not fragmented (missing mvex)');

    const vInfo = readTrackInfo(v, vMoov);
    const aInfo = readTrackInfo(a, aMoov);
    let audioTrackId = aInfo.trackId;
    if (audioTrackId === vInfo.trackId) audioTrackId = Math.max(vInfo.trackId, aInfo.trackId) + 1;
    const nextTrackId = Math.max(vInfo.trackId, audioTrackId) + 1;

    const vMovie = readMovieTimescale(v, vMoov);
    const aMovie = readMovieTimescale(a, aMoov);
    const outputMovieTimescale = vMovie.timescale;
    if (!outputMovieTimescale) throw new Error('MP4 has invalid mvhd timescale');
    if (!vInfo.timescale || !aInfo.timescale) throw new Error('MP4 has invalid media timescale');

    const vData = collectSamples(v, vTop, vInfo, vMoov);
    const aData = collectSamples(a, aTop, aInfo, aMoov);
    if (!vData.samples.length) throw new Error('Video MP4 has no fragments');
    if (!aData.samples.length) throw new Error('Audio MP4 has no fragments');

    attachChunkTimes(vData, vInfo.timescale, 0);
    attachChunkTimes(aData, aInfo.timescale, 1);

    const allChunks = vData.chunks.concat(aData.chunks);
    allChunks.sort((x, y) => x.time - y.time || x.stream - y.stream || x.order - y.order);
    let mediaSize = 0;
    for (const chunk of allChunks) {
      chunk.relOffset = mediaSize;
      mediaSize += chunk.size;
    }
    const vChunksOut = allChunks.filter((c) => c.stream === 0);
    const aChunksOut = allChunks.filter((c) => c.stream === 1);

    let vMediaDuration = 0;
    for (const s of vData.samples) vMediaDuration += s.duration;
    let aMediaDuration = 0;
    for (const s of aData.samples) aMediaDuration += s.duration;

    // Standard MP4 brands; 'dash' from the source ftyp would wrongly signal a
    // segmented/DASH file to players that special-case that brand.
    const brands = ['isom', 'iso2', 'avc1', 'mp41'];
    const ftypPayload = new Uint8Array(brands.length * 4);
    for (let b = 0; b < brands.length; b++) {
      for (let i = 0; i < 4; i++) ftypPayload[b * 4 + i] = brands[b].charCodeAt(i);
    }
    writeU32(ftypPayload, 4, 512);
    const ftyp = makeBox('ftyp', [ftypPayload]);

    const buildMoov = (co64) => {
      const vBoxes = buildSampleBoxes(vData.samples, vChunksOut, vInfo.handler, co64);
      const vTrak = rebuildTrak(
        v,
        vInfo,
        vInfo.trackId,
        outputMovieTimescale,
        vMovie.timescale,
        vMediaDuration,
        vBoxes
      );
      const aBoxes = buildSampleBoxes(aData.samples, aChunksOut, aInfo.handler, co64);
      const aTrak = rebuildTrak(
        a,
        aInfo,
        audioTrackId,
        outputMovieTimescale,
        aMovie.timescale,
        aMediaDuration,
        aBoxes
      );
      const movieDuration = Math.max(vTrak.durationMovie, aTrak.durationMovie);
      const mvhd = patchMvhd(v, vMovie.mvhd, movieDuration, nextTrackId);
      const parts = [];
      let wroteTracks = false;
      for (const kid of vMoovKids) {
        if (kid.type === 'mvex') continue;
        if (kid.type === 'trak') {
          if (!wroteTracks) {
            parts.push(vTrak.bytes, aTrak.bytes);
            wroteTracks = true;
          }
          continue;
        }
        if (kid.type === 'mvhd') parts.push(mvhd);
        else parts.push(copyRange(v, kid.start, kid.end));
      }
      if (!wroteTracks) parts.push(vTrak.bytes, aTrak.bytes);
      return makeBox('moov', parts);
    };

    let co64 = false;
    let moov = buildMoov(false);
    let mdatHeader = makeMdatHeader(mediaSize);
    if (ftyp.byteLength + moov.byteLength + mdatHeader.byteLength + mediaSize > 0xffffffff) {
      co64 = true;
      moov = buildMoov(true);
      mdatHeader = makeMdatHeader(mediaSize);
    }
    const base = ftyp.byteLength + moov.byteLength + mdatHeader.byteLength;
    moov = addBaseToChunkOffsets(copyRange(moov, 0, moov.length), base);

    const parts = [ftyp, moov, mdatHeader];
    for (const chunk of allChunks) {
      parts.push(chunk.source.subarray(chunk.srcOffset, chunk.srcOffset + chunk.size));
    }
    return parts;
  }

  function muxMp4(videoInput, audioInput) {
    const parts = muxMp4Parts(videoInput, audioInput);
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
    muxMp4Parts,
    muxMp4,
  };

  root.MHMP4 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
