/*
 * Generates the MediaHarbor PNG icons (no dependencies).
 * Usage: node scripts/make-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'icons');
const SIZES = [16, 32, 48, 96, 128];
const SS = 4; // supersampling per axis

/* ---------- PNG encoding ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* ---------- geometry helpers (normalized 0..1 coordinates) ---------- */

function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r + 1e-12;
}

function inTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function inRoundedTriangle(x, y, ax, ay, bx, by, cx, cy, r) {
  // Triangle shrunk slightly + rounded corners approximated by distance to edges
  if (inTriangle(x, y, ax, ay, bx, by, cx, cy)) return true;
  // expand via capsules along edges
  const edges = [
    [ax, ay, bx, by],
    [bx, by, cx, cy],
    [cx, cy, ax, ay],
  ];
  for (const [x1, y1, x2, y2] of edges) {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const len2 = vx * vx + vy * vy;
    let t = ((x - x1) * vx + (y - y1) * vy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = x1 + t * vx;
    const py = y1 + t * vy;
    const dx = x - px;
    const dy = y - py;
    if (dx * dx + dy * dy <= r * r) return true;
  }
  return false;
}

/* ---------- icon drawing ---------- */

const BG_FROM = [99, 102, 241]; // indigo
const BG_TO = [14, 165, 233]; // sky blue
const WHITE = [255, 255, 255];

function sampleColor(u, v) {
  // Background rounded square
  if (!inRoundedRect(u, v, 0.03, 0.03, 0.97, 0.97, 0.21)) return [0, 0, 0, 0];
  let r = BG_FROM[0] + (BG_TO[0] - BG_FROM[0]) * ((u + v) / 2);
  let g = BG_FROM[1] + (BG_TO[1] - BG_FROM[1]) * ((u + v) / 2);
  let b = BG_FROM[2] + (BG_TO[2] - BG_FROM[2]) * ((u + v) / 2);

  // Arrow shaft
  const shaft = inRoundedRect(u, v, 0.415, 0.17, 0.585, 0.55, 0.05);
  // Arrow head
  const head = inRoundedTriangle(u, v, 0.255, 0.45, 0.745, 0.45, 0.5, 0.735, 0.025);
  // Tray
  const tray = inRoundedRect(u, v, 0.24, 0.795, 0.76, 0.875, 0.04);

  if (shaft || head || tray) {
    r = WHITE[0];
    g = WHITE[1];
    b = WHITE[2];
  }
  return [r, g, b, 255];
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / size;
          const v = (y + (sy + 0.5) / SS) / size;
          const c = sampleColor(u, v);
          const alpha = c[3] / 255;
          r += c[0] * alpha;
          g += c[1] * alpha;
          b += c[2] * alpha;
          a += alpha;
        }
      }
      const n = SS * SS;
      const outA = a / n;
      const idx = (y * size + x) * 4;
      if (outA > 0) {
        buf[idx] = Math.round(r / a);
        buf[idx + 1] = Math.round(g / a);
        buf[idx + 2] = Math.round(b / a);
        buf[idx + 3] = Math.round(outA * 255);
      }
    }
  }
  return buf;
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = encodePng(size, size, renderIcon(size));
  const target = join(OUT_DIR, `icon-${size}.png`);
  writeFileSync(target, png);
  console.log(`wrote ${target} (${png.length} bytes)`);
}
