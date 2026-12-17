/*
 * MediaHarbor - MPEG-TS helpers.
 *
 * Many HLS streams split video and audio into separate renditions
 * (#EXT-X-MEDIA:TYPE=AUDIO). Each side is a regular transport stream with its
 * own PAT/PMT, so they cannot simply be concatenated. This module inspects
 * transport streams and combines a video-only TS with an audio-only TS into a
 * single program by rewriting PAT/PMT and interleaving PES packets by
 * timestamp. Pure functions, no browser APIs, unit-testable in Node.
 */
(function (root) {
  'use strict';

  const PKT = 188;
  const SYNC = 0x47;
  const TS_WRAP = 0x200000000; // 2^33, PTS/DTS wrap period in 90 kHz ticks
  const TABLE_INTERVAL = 45000; // re-emit PAT/PMT about every 0.5 s

  const AUDIO_STREAM_TYPES = new Set([
    0x03, // MPEG-1 audio
    0x04, // MPEG-2 audio
    0x0f, // AAC ADTS
    0x11, // AAC LATM
    0x1c, // MPEG-4 audio
    0x81, // AC-3
    0x87, // E-AC-3
  ]);
  const VIDEO_STREAM_TYPES = new Set([
    0x01, // MPEG-1 video
    0x02, // MPEG-2 video
    0x10, // MPEG-4 visual
    0x1b, // H.264 / AVC
    0x24, // H.265 / HEVC
    0x42, // AVS
    0xea, // VC-1
  ]);

  function isAudioType(streamType) {
    return AUDIO_STREAM_TYPES.has(streamType);
  }

  function isVideoType(streamType) {
    return VIDEO_STREAM_TYPES.has(streamType);
  }

  /** MPEG-2 CRC-32 (poly 0x04C11DB7, init 0xFFFFFFFF, MSB-first, no final XOR). */
  function crc32Mpeg2(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i] << 24;
      for (let j = 0; j < 8; j++) {
        if (crc & 0x80000000) crc = (crc << 1) ^ 0x04c11db7;
        else crc = crc << 1;
      }
    }
    return crc >>> 0;
  }

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return new Uint8Array(input || 0);
  }

  /** Offset of the first 188-byte aligned sync byte, or -1 if this is not a TS. */
  function syncOffset(bytes) {
    const b = toBytes(bytes);
    if (b.length < PKT) return -1;
    for (let off = 0; off < PKT && off + PKT <= b.length; off++) {
      if (b[off] !== SYNC) continue;
      let ok = true;
      for (let p = off + PKT; p < b.length; p += PKT) {
        if (b[p] !== SYNC) {
          ok = false;
          break;
        }
      }
      if (ok) return off;
    }
    return -1;
  }

  function isTransportStream(bytes) {
    return syncOffset(bytes) >= 0;
  }

  function pidOf(b, o) {
    return ((b[o + 1] & 0x1f) << 8) | b[o + 2];
  }

  function pusiOf(b, o) {
    return (b[o + 1] & 0x40) !== 0;
  }

  function afcOf(b, o) {
    return (b[o + 3] >> 4) & 0x03;
  }

  /** Offset of the payload inside the packet, or -1 when there is no payload. */
  function payloadOffset(b, o) {
    const afc = afcOf(b, o);
    if (!(afc & 1)) return -1;
    let p = o + 4;
    if (afc & 2) {
      const afl = b[o + 4];
      p += 1 + afl;
    }
    return p < o + PKT ? p : -1;
  }

  function parsePat(b, p) {
    const s = p + 1 + b[p];
    if (b[s] !== 0x00) return null;
    const sectionLength = ((b[s + 1] & 0x0f) << 8) | b[s + 2];
    const end = s + 3 + sectionLength - 4;
    const out = [];
    for (let i = s + 8; i + 4 <= end && i + 4 <= s + PKT; i += 4) {
      const programNumber = (b[i] << 8) | b[i + 1];
      const pid = ((b[i + 2] & 0x1f) << 8) | b[i + 3];
      out.push({ programNumber, pid });
    }
    return out;
  }

  function parsePmt(b, p) {
    const s = p + 1 + b[p];
    if (b[s] !== 0x02) return null;
    const sectionLength = ((b[s + 1] & 0x0f) << 8) | b[s + 2];
    const end = s + 3 + sectionLength - 4;
    if (end > s + PKT || end < s + 16) return null;
    const programNumber = (b[s + 3] << 8) | b[s + 4];
    const pcrPid = ((b[s + 8] & 0x1f) << 8) | b[s + 9];
    const programInfoLength = ((b[s + 10] & 0x0f) << 8) | b[s + 11];
    const streams = [];
    let i = s + 12 + programInfoLength;
    while (i + 5 <= end) {
      const streamType = b[i];
      const pid = ((b[i + 1] & 0x1f) << 8) | b[i + 2];
      const esInfoLength = ((b[i + 3] & 0x0f) << 8) | b[i + 4];
      if (i + 5 + esInfoLength > end) break;
      streams.push({
        streamType,
        pid,
        descriptors: b.slice(i + 5, i + 5 + esInfoLength),
      });
      i += 5 + esInfoLength;
    }
    return { programNumber, pcrPid, streams };
  }

  /**
   * Inspect a transport stream: first program, its PMT PID, PCR PID and
   * elementary streams. Throws if the input is not a TS with a PMT.
   */
  function inspectStream(input) {
    const b = toBytes(input);
    const start = syncOffset(b);
    if (start < 0) throw new Error('Not an MPEG-TS stream');
    let programNumber = 1;
    let pmtPid = -1;
    let pcrPid = -1;
    let streams = null;
    for (let o = start; o + PKT <= b.length; o += PKT) {
      const pid = pidOf(b, o);
      if (pid === 0 && pusiOf(b, o)) {
        const p = payloadOffset(b, o);
        if (p < 0) continue;
        const entries = parsePat(b, p);
        if (!entries) continue;
        const prog = entries.find((e) => e.programNumber !== 0);
        if (prog) {
          programNumber = prog.programNumber;
          pmtPid = prog.pid;
        }
      } else if (pmtPid >= 0 && pid === pmtPid && pusiOf(b, o)) {
        const p = payloadOffset(b, o);
        if (p < 0) continue;
        const pmt = parsePmt(b, p);
        if (pmt) {
          pcrPid = pmt.pcrPid;
          streams = pmt.streams;
          programNumber = pmt.programNumber || programNumber;
          break;
        }
      }
    }
    if (!streams) throw new Error('PMT not found in transport stream');
    return {
      start,
      programNumber,
      pmtPid,
      pcrPid,
      streams,
      hasVideo: streams.some((s) => isVideoType(s.streamType)),
      hasAudio: streams.some((s) => isAudioType(s.streamType)),
    };
  }

  function hasAudioStream(input) {
    try {
      return inspectStream(input).hasAudio;
    } catch (e) {
      return false;
    }
  }

  function buildPatSection(programNumber, pmtPid, transportStreamId) {
    const body = [
      0x00,
      0xb0,
      0x00,
      ((transportStreamId || 1) >> 8) & 0xff,
      (transportStreamId || 1) & 0xff,
      0xc1, // version 0, current_next_indicator 1
      0x00,
      0x00,
      (programNumber >> 8) & 0xff,
      programNumber & 0xff,
      0xe0 | ((pmtPid >> 8) & 0x1f),
      pmtPid & 0xff,
    ];
    const sectionLength = body.length - 3 + 4;
    body[1] = 0xb0 | ((sectionLength >> 8) & 0x0f);
    body[2] = sectionLength & 0xff;
    const crc = crc32Mpeg2(Uint8Array.from(body));
    body.push((crc >>> 24) & 0xff, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff);
    return Uint8Array.from(body);
  }

  function buildPmtSection(programNumber, pcrPid, streams) {
    const body = [
      0x02,
      0xb0,
      0x00,
      (programNumber >> 8) & 0xff,
      programNumber & 0xff,
      0xc1,
      0x00,
      0x00,
      0xe0 | ((pcrPid >> 8) & 0x1f),
      pcrPid & 0xff,
      0xf0,
      0x00, // program_info_length = 0
    ];
    for (const s of streams) {
      const d = s.descriptors || [];
      body.push(
        s.streamType & 0xff,
        0xe0 | ((s.pid >> 8) & 0x1f),
        s.pid & 0xff,
        0xf0 | ((d.length >> 8) & 0x0f),
        d.length & 0xff
      );
      for (let i = 0; i < d.length; i++) body.push(d[i]);
    }
    const sectionLength = body.length - 3 + 4;
    body[1] = 0xb0 | ((sectionLength >> 8) & 0x0f);
    body[2] = sectionLength & 0xff;
    const crc = crc32Mpeg2(Uint8Array.from(body));
    body.push((crc >>> 24) & 0xff, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff);
    return Uint8Array.from(body);
  }

  function buildTablePacket(pid, section, cc) {
    const pkt = new Uint8Array(PKT);
    pkt.fill(0xff);
    pkt[0] = SYNC;
    pkt[1] = 0x40 | ((pid >> 8) & 0x1f);
    pkt[2] = pid & 0xff;
    pkt[3] = 0x10 | (cc & 0x0f); // payload only
    pkt[4] = 0; // pointer_field
    pkt.set(section, 5);
    return pkt;
  }

  function readTimestamp(b, q) {
    const hi = (b[q] >> 1) & 0x07;
    const mid = (b[q + 1] << 7) | (b[q + 2] >> 1);
    const lo = (b[q + 3] << 7) | (b[q + 4] >> 1);
    return hi * 1073741824 + mid * 32768 + lo;
  }

  /** Read PTS (and DTS when present) from a PES header at payload offset p. */
  function readPesTimestamps(b, p, packetEnd) {
    if (p < 0 || p + 9 > packetEnd) return null;
    if (b[p] !== 0x00 || b[p + 1] !== 0x00 || b[p + 2] !== 0x01) return null;
    const flags = (b[p + 7] >> 6) & 0x03;
    if (flags !== 2 && flags !== 3) return null;
    if (p + 14 > packetEnd) return null;
    const pts = readTimestamp(b, p + 9);
    let dts = null;
    if (flags === 3 && p + 19 <= packetEnd) dts = readTimestamp(b, p + 14);
    return { pts, dts };
  }

  /**
   * Split the packets of the selected PIDs into PES groups (one PES packet
   * each). Groups keep the original packet order of the stream.
   */
  function extractGroups(b, start, pidSet) {
    const list = [];
    const open = new Map();
    const close = (pid) => {
      const g = open.get(pid);
      if (g) {
        list.push(g);
        open.delete(pid);
      }
    };
    for (let o = start; o + PKT <= b.length; o += PKT) {
      const pid = pidOf(b, o);
      if (!pidSet.has(pid)) continue;
      if (pusiOf(b, o)) {
        close(pid);
        let pts = null;
        let dts = null;
        const p = payloadOffset(b, o);
        if (p >= 0) {
          const ts = readPesTimestamps(b, p, o + PKT);
          if (ts) {
            pts = ts.pts;
            dts = ts.dts;
          }
        }
        open.set(pid, { pid, pts, dts, runs: [{ from: o, to: o + PKT }] });
      } else {
        const g = open.get(pid);
        if (!g) continue;
        const last = g.runs[g.runs.length - 1];
        if (last.to === o) last.to = o + PKT;
        else g.runs.push({ from: o, to: o + PKT });
      }
    }
    for (const pid of Array.from(open.keys())) close(pid);
    return list;
  }

  function pickFreePid(used, start) {
    for (let pid = start; pid < 0x1fff; pid++) {
      if (pid === 0 || used.has(pid)) continue;
      return pid;
    }
    throw new Error('No free PID available');
  }

  /**
   * Combine a video TS and an audio TS (from separate HLS renditions) into one
   * single-program transport stream. Video packets keep their PIDs and decode
   * order; audio PIDs are remapped when they collide and audio PES groups are
   * interleaved by timestamp.
   */
  function combineTransportStreams(videoInput, audioInput) {
    const vBytes = toBytes(videoInput);
    const aBytes = toBytes(audioInput);
    const v = inspectStream(vBytes);
    const a = inspectStream(aBytes);
    if (!v.streams.length) throw new Error('No elementary streams in video stream');
    if (!a.streams.length) throw new Error('No elementary streams in audio stream');

    const vStreams = v.streams;
    const aTyped = a.streams.filter((s) => isAudioType(s.streamType));
    const aStreams = aTyped.length ? aTyped : a.streams;

    const used = new Set([0, 0x1fff]);
    for (const s of vStreams) used.add(s.pid);
    let pmtPid = v.pmtPid;
    if (pmtPid <= 0 || pmtPid === 0x1fff || vStreams.some((s) => s.pid === pmtPid)) {
      pmtPid = pickFreePid(used, 0x1000);
    }
    used.add(pmtPid);
    let pcrPid = v.pcrPid;
    if (pcrPid <= 0 || pcrPid === 0x1fff || !vStreams.some((s) => s.pid === pcrPid)) {
      pcrPid = vStreams[0].pid;
    }

    const audioMap = new Map();
    const outStreams = [];
    for (const s of vStreams) {
      outStreams.push({ streamType: s.streamType, pid: s.pid, descriptors: Array.from(s.descriptors || []) });
    }
    for (const s of aStreams) {
      let np = s.pid;
      if (used.has(np)) np = pickFreePid(used, 0x0100);
      used.add(np);
      audioMap.set(s.pid, np);
      outStreams.push({ streamType: s.streamType, pid: np, descriptors: Array.from(s.descriptors || []) });
    }

    const vPidSet = new Set(vStreams.map((s) => s.pid));
    const aPidSet = new Set(aStreams.map((s) => s.pid));
    const videoGroups = extractGroups(vBytes, v.start, vPidSet);
    const audioGroups = extractGroups(aBytes, a.start, aPidSet);
    if (!videoGroups.length) throw new Error('No PES packets in video stream');
    if (!audioGroups.length) throw new Error('No PES packets in audio stream');

    // Timeline: use DTS when present (decode order is monotonic), otherwise
    // PTS. Timestamps are measured relative to the first video frame and
    // unwrapped into (-half wrap, +half wrap] so a stream crossing the 33-bit
    // PTS wrap point keeps its order and relative A/V alignment.
    let origin = 0;
    let haveOrigin = false;
    for (const g of videoGroups) {
      const ts = g.dts != null ? g.dts : g.pts;
      if (ts != null) {
        origin = ts;
        haveOrigin = true;
        break;
      }
    }
    const unwrapRel = (ts) => {
      if (!haveOrigin) return 0;
      let d = (ts - origin) % TS_WRAP;
      if (d < 0) d += TS_WRAP;
      if (d >= TS_WRAP / 2) d -= TS_WRAP;
      return d;
    };
    let minRel = 0;
    const assignRel = (groups) => {
      let last = 0;
      for (const g of groups) {
        const ts = g.dts != null ? g.dts : g.pts;
        if (ts != null) last = unwrapRel(ts);
        g.rel = last;
        if (g.rel < minRel) minRel = g.rel;
      }
    };
    assignRel(videoGroups);
    assignRel(audioGroups);
    if (minRel < 0) {
      // Audio may legitimately start slightly before the first video frame.
      for (const g of videoGroups) g.rel -= minRel;
      for (const g of audioGroups) g.rel -= minRel;
    }

    // Audio groups are independent frames: order them by timestamp.
    const audioSorted = audioGroups
      .map((g, idx) => ({ g, idx }))
      .sort((x, y) => x.g.rel - y.g.rel || x.idx - y.idx)
      .map((x) => x.g);

    // Build the emission plan: video groups stay in decode order; each video
    // group is preceded by all audio groups that are due by its timestamp.
    const plan = [];
    let ai = 0;
    for (const vg of videoGroups) {
      while (ai < audioSorted.length && audioSorted[ai].rel <= vg.rel) {
        const ag = audioSorted[ai++];
        plan.push({ group: ag, src: aBytes, newPid: audioMap.get(ag.pid) || ag.pid, rel: ag.rel });
      }
      plan.push({ group: vg, src: vBytes, newPid: vg.pid, rel: vg.rel });
    }
    while (ai < audioSorted.length) {
      const ag = audioSorted[ai++];
      plan.push({ group: ag, src: aBytes, newPid: audioMap.get(ag.pid) || ag.pid, rel: ag.rel });
    }

    // Count packets (tables are re-emitted every TABLE_INTERVAL ticks).
    let groupPackets = 0;
    for (const item of plan) {
      for (const run of item.group.runs) groupPackets += (run.to - run.from) / PKT;
    }
    let tableCount = 0;
    let lastTableRel = -1;
    for (const item of plan) {
      if (lastTableRel < 0 || item.rel - lastTableRel >= TABLE_INTERVAL) {
        tableCount += 2; // PAT + PMT
        lastTableRel = item.rel;
      }
    }
    const out = new Uint8Array((groupPackets + tableCount) * PKT);

    const patSection = buildPatSection(v.programNumber || 1, pmtPid, 1);
    const pmtSection = buildPmtSection(v.programNumber || 1, pcrPid, outStreams);
    let pos = 0;
    let patCc = 0;
    let pmtCc = 0;
    let nextTableRel = -1;
    const emitTables = () => {
      out.set(buildTablePacket(0, patSection, patCc), pos);
      patCc = (patCc + 1) & 0x0f;
      pos += PKT;
      out.set(buildTablePacket(pmtPid, pmtSection, pmtCc), pos);
      pmtCc = (pmtCc + 1) & 0x0f;
      pos += PKT;
    };

    for (const item of plan) {
      if (nextTableRel < 0 || item.rel - nextTableRel >= TABLE_INTERVAL) {
        emitTables();
        nextTableRel = item.rel;
      }
      const { group, src, newPid } = item;
      for (const run of group.runs) {
        const len = run.to - run.from;
        out.set(src.subarray(run.from, run.to), pos);
        if (newPid !== group.pid) {
          for (let o = pos; o < pos + len; o += PKT) {
            out[o + 1] = (out[o + 1] & 0xe0) | ((newPid >> 8) & 0x1f);
            out[o + 2] = newPid & 0xff;
          }
        }
        pos += len;
      }
    }
    return out.subarray(0, pos);
  }

  const api = {
    crc32Mpeg2,
    syncOffset,
    isTransportStream,
    inspectStream,
    hasAudioStream,
    combineTransportStreams,
    isAudioType,
    isVideoType,
    buildPatSection,
    buildPmtSection,
  };

  root.MHTS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
