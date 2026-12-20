/*
 * MediaHarbor - WebM / Matroska helpers.
 *
 * YouTube's 1440p/4K/8K adaptive streams are WebM (VP9/AV1 video + Opus
 * audio). This module combines a video-only WebM and an audio-only WebM into
 * one playable WebM:
 *  - keeps the video EBML header and Info,
 *  - merges both TrackEntry elements into one Tracks element, renumbering the
 *    audio track to 2 and giving it a distinct TrackUID,
 *  - renumbers the audio track number inside every SimpleBlock / Block,
 *  - sorts the clusters of both streams by cluster timecode.
 *
 * It does not re-encode anything. Pure functions, no browser APIs,
 * unit-testable in Node.
 */
(function (root) {
  'use strict';

  const ID = {
    EBML: '1A45DFA3',
    Segment: '18538067',
    Info: '1549A966',
    Tracks: '1654AE6B',
    TrackEntry: 'AE',
    TrackNumber: 'D7',
    TrackUID: '73C5',
    TrackType: '83',
    Cluster: '1F43B675',
    Timecode: 'E7',
    SimpleBlock: 'A3',
    BlockGroup: 'A0',
    Block: 'A1',
  };

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new TypeError('Expected binary data');
  }

  function hexBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  const ID_BYTES = {};
  for (const key of Object.keys(ID)) ID_BYTES[ID[key]] = hexBytes(ID[key]);

  function readVint(bytes, pos, end, keepMarker) {
    if (pos >= end) throw new Error('Truncated EBML element');
    const first = bytes[pos];
    if (!first) throw new Error('Invalid EBML vint');
    let length = 1;
    let mask = 0x80;
    while (!(first & mask)) {
      length++;
      mask >>= 1;
      if (length > 8) throw new Error('Invalid EBML vint');
    }
    if (pos + length > end) throw new Error('Truncated EBML vint');
    let value = keepMarker ? first : first & (mask - 1);
    let unknown = !keepMarker && (first & (mask - 1)) === mask - 1;
    for (let i = 1; i < length; i++) {
      const b = bytes[pos + i];
      value = value * 256 + b;
      if (b !== 0xff) unknown = false;
    }
    return { length, value, unknown };
  }

  function encodeVintSize(value) {
    let n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error('Invalid EBML size');
    n = Math.floor(n);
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
    throw new Error('EBML size too large');
  }

  function encodeTrackVint(value) {
    // Track numbers in blocks are EBML vints with a marker bit.
    const n = Number(value) || 1;
    return encodeVintSize(n);
  }

  function readElement(bytes, pos, end) {
    const idInfo = readVint(bytes, pos, end, true);
    const idEnd = pos + idInfo.length;
    const type = bytesToHex(bytes, pos, idEnd);
    const sizeInfo = readVint(bytes, idEnd, end, false);
    const dataStart = idEnd + sizeInfo.length;
    if (dataStart > end) throw new Error('Truncated EBML element');
    let dataEnd;
    if (sizeInfo.unknown) {
      dataEnd = end;
    } else {
      dataEnd = dataStart + sizeInfo.value;
      if (dataEnd > end) throw new Error('Truncated EBML element data');
    }
    return {
      type,
      start: pos,
      idEnd,
      dataStart,
      dataEnd,
      end: dataEnd,
      unknown: sizeInfo.unknown,
    };
  }

  function bytesToHex(bytes, start, end) {
    let out = '';
    for (let i = start; i < end; i++) {
      const h = bytes[i].toString(16);
      out += h.length === 1 ? '0' + h : h;
    }
    return out.toUpperCase();
  }

  function parseElements(bytes, start, end) {
    const out = [];
    let pos = start;
    while (pos < end) {
      const el = readElement(bytes, pos, end);
      out.push(el);
      if (el.end <= pos) throw new Error('Invalid EBML element size');
      pos = el.end;
      // An unknown-size master element (Segment/Cluster) swallows the rest.
      if (el.unknown && (el.type === ID.Segment || el.type === ID.Cluster)) break;
    }
    return out;
  }

  function readUint(bytes, start, end) {
    let v = 0n;
    for (let i = start; i < end; i++) v = (v << 8n) | BigInt(bytes[i]);
    return v;
  }

  function uintBytes(value) {
    let v = BigInt(value);
    if (v < 0n) throw new Error('Invalid unsigned integer');
    if (v === 0n) return new Uint8Array([0]);
    const out = [];
    while (v > 0n) {
      out.unshift(Number(v & 0xffn));
      v >>= 8n;
    }
    return new Uint8Array(out);
  }

  function concatParts(parts) {
    let total = 0;
    for (const p of parts) total += p.byteLength;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.byteLength;
    }
    return out;
  }

  function makeElement(idHex, parts) {
    const payload = concatParts(parts);
    const idBytes = ID_BYTES[idHex];
    const sizeBytes = encodeVintSize(payload.byteLength);
    const out = new Uint8Array(idBytes.length + sizeBytes.length + payload.byteLength);
    out.set(idBytes, 0);
    out.set(sizeBytes, idBytes.length);
    out.set(payload, idBytes.length + sizeBytes.length);
    return out;
  }

  /** Header bytes for an element whose payload is supplied as separate parts. */
  function elementHeader(idHex, payloadLength) {
    const idBytes = ID_BYTES[idHex];
    const sizeBytes = encodeVintSize(payloadLength);
    const out = new Uint8Array(idBytes.length + sizeBytes.length);
    out.set(idBytes, 0);
    out.set(sizeBytes, idBytes.length);
    return out;
  }

  function findChild(bytes, el, type) {
    const kids = parseElements(bytes, el.dataStart, el.dataEnd);
    return kids.find((k) => k.type === type) || null;
  }

  function readDocument(input) {
    const bytes = toBytes(input);
    if (!bytes.byteLength) throw new Error('Empty WebM input');
    const top = parseElements(bytes, 0, bytes.byteLength);
    const header = top.find((e) => e.type === ID.EBML);
    const segment = top.find((e) => e.type === ID.Segment);
    if (!header || !segment) throw new Error('Not a WebM file (missing EBML header or Segment)');
    const children = parseElements(bytes, segment.dataStart, segment.dataEnd);
    const info = children.find((e) => e.type === ID.Info) || null;
    const tracks = children.find((e) => e.type === ID.Tracks) || null;
    const clusters = children.filter((e) => e.type === ID.Cluster);
    if (!tracks) throw new Error('WebM is missing Tracks');
    const trackEntries = parseElements(bytes, tracks.dataStart, tracks.dataEnd).filter((e) => e.type === ID.TrackEntry);
    if (trackEntries.length !== 1) throw new Error('Expected exactly one track per WebM stream');
    return { bytes, header, segment, info, tracks, trackEntries, clusters };
  }

  function readTrackMeta(bytes, entry) {
    const kids = parseElements(bytes, entry.dataStart, entry.dataEnd);
    let number = null;
    let uid = null;
    let type = null;
    for (const k of kids) {
      if (k.type === ID.TrackNumber) number = readUint(bytes, k.dataStart, k.dataEnd);
      else if (k.type === ID.TrackUID) uid = readUint(bytes, k.dataStart, k.dataEnd);
      else if (k.type === ID.TrackType) type = readUint(bytes, k.dataStart, k.dataEnd);
    }
    return { kids, number, uid, type };
  }

  function buildTrackEntry(bytes, entry, meta, newNumber, newUid) {
    const parts = [];
    for (const kid of meta.kids) {
      if (kid.type === ID.TrackNumber) {
        parts.push(makeElement(ID.TrackNumber, [uintBytes(newNumber)]));
      } else if (kid.type === ID.TrackUID && newUid != null) {
        parts.push(makeElement(ID.TrackUID, [uintBytes(newUid)]));
      } else {
        parts.push(bytes.subarray(kid.start, kid.end));
      }
    }
    return makeElement(ID.TrackEntry, parts);
  }

  function blockTrackParts(bytes, payloadStart, payloadEnd, newTrack) {
    // SimpleBlock/Block payload starts with a track-number vint.
    const track = readVint(bytes, payloadStart, payloadEnd, false);
    const restLen = payloadEnd - (payloadStart + track.length);
    const vint = encodeTrackVint(newTrack);
    const payloadLen = vint.length + restLen;
    return {
      payloadLen,
      parts: [vint, bytes.subarray(payloadStart + track.length, payloadEnd)],
    };
  }

  function patchBlockGroup(bytes, el, newTrack) {
    const kids = parseElements(bytes, el.dataStart, el.dataEnd);
    const childParts = [];
    for (const kid of kids) {
      if (kid.type === ID.Block) {
        const b = blockTrackParts(bytes, kid.dataStart, kid.dataEnd, newTrack);
        childParts.push(elementHeader(ID.Block, b.payloadLen), ...b.parts);
      } else {
        childParts.push(bytes.subarray(kid.start, kid.end));
      }
    }
    return childParts;
  }

  function collectCluster(bytes, el, patchTrack, newTrack) {
    let timecode = 0;
    if (!patchTrack) {
      const tc = findChild(bytes, el, ID.Timecode);
      if (tc) timecode = Number(readUint(bytes, tc.dataStart, tc.dataEnd));
      return { timecode, parts: [bytes.subarray(el.start, el.end)] };
    }
    // Rebuilding the cluster lets us patch block track numbers without
    // copying the frame payloads (they stay views into the input buffer).
    const kids = parseElements(bytes, el.dataStart, el.dataEnd);
    const childParts = [];
    let contentLength = 0;
    for (const kid of kids) {
      let parts;
      if (kid.type === ID.Timecode) {
        timecode = Number(readUint(bytes, kid.dataStart, kid.dataEnd));
        parts = [bytes.subarray(kid.start, kid.end)];
      } else if (kid.type === ID.SimpleBlock) {
        const b = blockTrackParts(bytes, kid.dataStart, kid.dataEnd, newTrack);
        parts = [elementHeader(ID.SimpleBlock, b.payloadLen), ...b.parts];
      } else if (kid.type === ID.BlockGroup) {
        const body = patchBlockGroup(bytes, kid, newTrack);
        let len = 0;
        for (const p of body) len += p.byteLength;
        parts = [elementHeader(ID.BlockGroup, len), ...body];
      } else {
        parts = [bytes.subarray(kid.start, kid.end)];
      }
      for (const p of parts) {
        contentLength += p.byteLength;
        childParts.push(p);
      }
    }
    return { timecode, parts: [elementHeader(ID.Cluster, contentLength), ...childParts] };
  }

  /**
   * Combine video-only and audio-only WebM streams into one WebM.
   * Returns an array of Uint8Array parts (suitable for new Blob(parts)).
   */
  function muxWebmParts(videoInput, audioInput) {
    const v = readDocument(videoInput);
    const a = readDocument(audioInput);

    const vMeta = readTrackMeta(v.bytes, v.trackEntries[0]);
    const aMeta = readTrackMeta(a.bytes, a.trackEntries[0]);
    if (vMeta.type === 2n || aMeta.type === 1n) {
      throw new Error('Expected video first and audio second');
    }
    const videoTrackNumber = Number(vMeta.number) || 1;
    const newAudioNumber = videoTrackNumber === 1 ? 2 : 1;
    const videoUid = vMeta.uid != null ? vMeta.uid : 1n;
    let audioUid = aMeta.uid != null ? aMeta.uid : 1n;
    if (audioUid === videoUid) audioUid = videoUid + 1n;

    const videoEntry = v.bytes.subarray(v.trackEntries[0].start, v.trackEntries[0].end);
    const audioEntry = buildTrackEntry(a.bytes, a.trackEntries[0], aMeta, newAudioNumber, audioUid);
    const tracks = makeElement(ID.Tracks, [videoEntry, audioEntry]);

    const infoEl = v.info || a.info;
    if (!infoEl) throw new Error('WebM is missing Info');
    const infoBytes = (v.info ? v.bytes : a.bytes).subarray(infoEl.start, infoEl.end);

    const clusters = [];
    let order = 0;
    for (const c of v.clusters) {
      const out = collectCluster(v.bytes, c, false, 0);
      clusters.push({ timecode: out.timecode, stream: 0, order: order++, parts: out.parts });
    }
    for (const c of a.clusters) {
      const out = collectCluster(a.bytes, c, true, newAudioNumber);
      clusters.push({ timecode: out.timecode, stream: 1, order: order++, parts: out.parts });
    }
    if (!clusters.some((c) => c.stream === 0)) throw new Error('Video WebM has no clusters');
    if (!clusters.some((c) => c.stream === 1)) throw new Error('Audio WebM has no clusters');
    clusters.sort((x, y) => x.timecode - y.timecode || x.stream - y.stream || x.order - y.order);

    let segmentPayload = infoBytes.byteLength + tracks.byteLength;
    for (const c of clusters) for (const p of c.parts) segmentPayload += p.byteLength;

    const headerBytes = v.bytes.subarray(v.header.start, v.header.end);
    const segmentHeader = elementHeader(ID.Segment, segmentPayload);
    const parts = [headerBytes, segmentHeader, infoBytes, tracks];
    for (const c of clusters) for (const p of c.parts) parts.push(p);
    return parts;
  }

  function muxWebm(videoInput, audioInput) {
    return concatParts(muxWebmParts(videoInput, audioInput));
  }

  class BlobWindowReader {
    constructor(blob) {
      this.blob = blob;
      this.size = blob.size;
      this.start = 0;
      this.end = 0;
      this.data = new Uint8Array(0);
    }

    async bytesAt(pos, length) {
      if (length <= 0) return new Uint8Array(0);
      if (pos < 0 || pos + length > this.size) throw new Error('Truncated EBML element');
      if (pos >= this.start && pos + length <= this.end) {
        return this.data.subarray(pos - this.start, pos - this.start + length);
      }
      const WINDOW = 256 * 1024;
      let want = Math.max(length, WINDOW);
      if (pos + want > this.size) want = this.size - pos;
      const buf = new Uint8Array(await this.blob.slice(pos, pos + want).arrayBuffer());
      this.start = pos;
      this.end = pos + buf.length;
      this.data = buf;
      return buf.subarray(0, length);
    }
  }

  async function readElementAsync(reader, pos, limit) {
    if (pos >= limit) throw new Error('Truncated EBML element');
    const head = await reader.bytesAt(pos, Math.min(16, limit - pos));
    const idInfo = readVint(head, 0, head.length, true);
    if (idInfo.length >= head.length) throw new Error('Truncated EBML element header');
    const sizeInfo = readVint(head, idInfo.length, head.length, false);
    const dataStart = pos + idInfo.length + sizeInfo.length;
    if (dataStart > limit) throw new Error('Truncated EBML element header');
    let dataEnd;
    if (sizeInfo.unknown) {
      dataEnd = limit;
    } else {
      dataEnd = dataStart + sizeInfo.value;
      if (dataEnd > limit) throw new Error('Truncated EBML element data');
    }
    return {
      type: bytesToHex(head, 0, idInfo.length),
      start: pos,
      idEnd: pos + idInfo.length,
      dataStart,
      dataEnd,
      end: dataEnd,
      unknown: sizeInfo.unknown,
    };
  }

  function asBlob(input) {
    if (input && typeof input.slice === 'function' && typeof input.size === 'number') return input;
    const bytes = toBytes(input);
    return new Blob([bytes]);
  }

  async function byteRange(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }

  async function readDocumentBlob(input) {
    const blob = asBlob(input);
    if (!blob.size) throw new Error('Empty WebM input');
    const reader = new BlobWindowReader(blob);
    let header = null;
    let segment = null;
    let pos = 0;
    while (pos < blob.size) {
      const el = await readElementAsync(reader, pos, blob.size);
      if (el.type === ID.EBML) header = el;
      else if (el.type === ID.Segment) {
        segment = el;
        break;
      }
      if (el.end <= pos) throw new Error('Invalid EBML element size');
      pos = el.end;
      if (el.unknown) break;
    }
    if (!header || !segment) throw new Error('Not a WebM file (missing EBML header or Segment)');

    const segEnd = segment.dataEnd;
    const children = [];
    pos = segment.dataStart;
    while (pos < segEnd) {
      const el = await readElementAsync(reader, pos, segEnd);
      children.push(el);
      if (el.end <= pos) throw new Error('Invalid EBML element size');
      pos = el.end;
      if (el.unknown && el.type === ID.Cluster) break;
    }
    const info = children.find((e) => e.type === ID.Info) || null;
    const tracks = children.find((e) => e.type === ID.Tracks) || null;
    const clusters = children.filter((e) => e.type === ID.Cluster);
    if (!tracks) throw new Error('WebM is missing Tracks');

    const tracksBytes = await byteRange(blob, tracks.dataStart, tracks.dataEnd);
    const trackEntries = parseElements(tracksBytes, 0, tracksBytes.length).filter((e) => e.type === ID.TrackEntry);
    if (trackEntries.length !== 1) throw new Error('Expected exactly one track per WebM stream');
    const meta = readTrackMeta(tracksBytes, trackEntries[0]);
    return { blob, reader, header, segment, info, tracksBytes, trackEntries, meta, clusters };
  }

  async function readClusterTimecode(reader, cluster) {
    let pos = cluster.dataStart;
    while (pos < cluster.dataEnd) {
      const kid = await readElementAsync(reader, pos, cluster.dataEnd);
      if (kid.type === ID.Timecode) {
        const b = await reader.bytesAt(kid.dataStart, kid.dataEnd - kid.dataStart);
        return Number(readUint(b, 0, b.length));
      }
      if (kid.end <= pos) break;
      pos = kid.end;
    }
    return 0;
  }

  async function rebuildAudioCluster(blob, cluster, newTrack) {
    const bytes = await byteRange(blob, cluster.start, cluster.end);
    const local = {
      type: ID.Cluster,
      start: 0,
      idEnd: cluster.idEnd - cluster.start,
      dataStart: cluster.dataStart - cluster.start,
      dataEnd: bytes.length,
      end: bytes.length,
      unknown: false,
    };
    const out = collectCluster(bytes, local, true, newTrack);
    return { timecode: out.timecode, bytes: concatParts(out.parts) };
  }

  /**
   * Combine video-only and audio-only WebM Blobs into one WebM Blob without
   * loading either stream fully into JS memory. Video clusters are referenced
   * as Blob slices; audio clusters (small) are patched one cluster at a time.
   */
  async function muxWebmBlobs(videoInput, audioInput) {
    const v = await readDocumentBlob(videoInput);
    const a = await readDocumentBlob(audioInput);
    if (v.meta.type === 2n || a.meta.type === 1n) {
      throw new Error('Expected video first and audio second');
    }
    const videoTrackNumber = Number(v.meta.number) || 1;
    const newAudioNumber = videoTrackNumber === 1 ? 2 : 1;
    const videoUid = v.meta.uid != null ? v.meta.uid : 1n;
    let audioUid = a.meta.uid != null ? a.meta.uid : 1n;
    if (audioUid === videoUid) audioUid = videoUid + 1n;

    const videoEntry = v.tracksBytes.subarray(v.trackEntries[0].start, v.trackEntries[0].end);
    const audioEntry = buildTrackEntry(a.tracksBytes, a.trackEntries[0], a.meta, newAudioNumber, audioUid);
    const tracks = makeElement(ID.Tracks, [videoEntry, audioEntry]);

    const infoEl = v.info || a.info;
    if (!infoEl) throw new Error('WebM is missing Info');
    const infoBlob = (v.info ? v.blob : a.blob).slice(infoEl.start, infoEl.end);

    const clusters = [];
    let order = 0;
    for (const c of v.clusters) {
      const timecode = await readClusterTimecode(v.reader, c);
      clusters.push({
        timecode,
        stream: 0,
        order: order++,
        part: v.blob.slice(c.start, c.end),
      });
    }
    for (const c of a.clusters) {
      const rebuilt = await rebuildAudioCluster(a.blob, c, newAudioNumber);
      clusters.push({
        timecode: rebuilt.timecode,
        stream: 1,
        order: order++,
        part: rebuilt.bytes,
      });
    }
    if (!clusters.some((c) => c.stream === 0)) throw new Error('Video WebM has no clusters');
    if (!clusters.some((c) => c.stream === 1)) throw new Error('Audio WebM has no clusters');
    clusters.sort((x, y) => x.timecode - y.timecode || x.stream - y.stream || x.order - y.order);

    let segmentPayload = infoBlob.size + tracks.byteLength;
    for (const c of clusters) segmentPayload += c.part.size != null ? c.part.size : c.part.byteLength;

    const parts = [
      v.blob.slice(v.header.start, v.header.end),
      elementHeader(ID.Segment, segmentPayload),
      infoBlob,
      tracks,
    ];
    for (const c of clusters) parts.push(c.part);
    return new Blob(parts, { type: 'video/webm' });
  }

  const api = {
    parseElements,
    muxWebmParts,
    muxWebm,
    muxWebmBlobs,
  };

  root.MHWebM = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
