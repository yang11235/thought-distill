// 生成扩展图标（16 / 32 / 48 / 128 PNG）。
// 不依赖任何第三方图形库：纯 Node 实现超采样绘制 + 手写 PNG 编码（zlib deflate）。
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const SIZES = [16, 32, 48, 128];
const SS = 4; // 每个像素 4x4 超采样，抗锯齿

// ---------- PNG 编码 ----------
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
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- 图形 ----------
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (edge0, edge1, x) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** 圆角矩形 SDF：< 0 在内部 */
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** 线段 SDF */
function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/** 返回该点在单位坐标系 [0,1]^2 下的 RGBA（非预乘） */
function shade(u, v) {
  // 背景：圆角方块 + 对角渐变（靛蓝 -> 紫罗兰）
  const d = sdRoundRect(u, v, 0.5, 0.5, 0.46, 0.46, 0.22);
  const aa = 0.012;
  const bgAlpha = 1 - smoothstep(-aa, aa, d);
  if (bgAlpha <= 0) return [0, 0, 0, 0];

  const t = clamp01((u + v) / 2);
  let r = mix(0x63, 0x8b, t);
  let g = mix(0x66, 0x5c, t);
  let b = mix(0xf1, 0xf6, t);

  // 顶部高光
  const gloss = clamp01(1 - v / 0.55) * 0.10;
  r = mix(r, 255, gloss);
  g = mix(g, 255, gloss);
  b = mix(b, 255, gloss);

  // 白色“文本行” + 对勾（阅读即筛选）
  const w = 0.105; // 笔画半宽
  const feather = 0.018;
  const cov = (dist) => 1 - smoothstep(w - feather, w + feather, dist);

  const bar = 1 - smoothstep(-feather, feather, sdRoundRect(u, v, 0.5, 0.285, 0.22, 0.048, 0.048));
  const c1 = cov(sdSegment(u, v, 0.285, 0.555, 0.435, 0.705));
  const c2 = cov(sdSegment(u, v, 0.435, 0.705, 0.735, 0.395));
  const glyph = Math.max(bar, c1, c2);

  r = mix(r, 255, glyph);
  g = mix(g, 255, glyph);
  b = mix(b, 255, glyph);

  return [r, g, b, bgAlpha * 255];
}

function render(size) {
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
          const [pr, pg, pb, pa] = shade(u, v);
          // 预乘累加，避免边缘发黑
          const af = pa / 255;
          r += pr * af;
          g += pg * af;
          b += pb * af;
          a += af;
        }
      }
      const n = SS * SS;
      const outA = a / n;
      const i = (y * size + x) * 4;
      buf[i] = outA > 0 ? Math.round(r / a) : 0;
      buf[i + 1] = outA > 0 ? Math.round(g / a) : 0;
      buf[i + 2] = outA > 0 ? Math.round(b / a) : 0;
      buf[i + 3] = Math.round(outA * 255);
    }
  }
  return buf;
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = encodePng(size, size, render(size));
  const file = resolve(OUT_DIR, `icon${size}.png`);
  writeFileSync(file, png);
  console.log(`generated ${file} (${png.length} bytes)`);
}
