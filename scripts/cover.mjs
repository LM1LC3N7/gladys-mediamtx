// Generates cover.png (800x534) for gladys-mediamtx: plain Node, no dependency.
// Four camera views on a wall of screens (one of them cut) and a bitrate curve,
// on a dark blue gradient. `_lots/logo-cover.sh` then adds assets/logo.png.
// Usage: node scripts/cover.mjs cover.png
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 800;
const H = 534;
const px = Buffer.alloc(W * H * 3);
const set = (x, y, [r, g, b], a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = px[i] * (1 - a) + r * a;
  px[i + 1] = px[i + 1] * (1 - a) + g * a;
  px[i + 2] = px[i + 2] * (1 - a) + b * a;
};
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const t = (x / W + y / H) / 2; // dark blue gradient
    set(x, y, [18 + 20 * t, 30 + 40 * t, 70 + 50 * t]);
  }
}
const white = [255, 255, 255];
const dark = [22, 40, 70];
const orange = [245, 160, 80];
const red = [235, 70, 70];
const glass = [170, 210, 240];
const disc = (cx, cy, r, color, alpha = 1) => {
  for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y += 1) {
    for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x += 1) {
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
// Rounded rectangle, anti-aliased corners.
const box = (x0, y0, x1, y1, r, color, alpha = 1) => {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const cx = Math.min(Math.max(x, x0 + r), x1 - r);
      const cy = Math.min(Math.max(y, y0 + r), y1 - r);
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
const line = (x0, y0, x1, y1, width, color) => {
  const minX = Math.floor(Math.min(x0, x1) - width);
  const maxX = Math.ceil(Math.max(x0, x1) + width);
  const minY = Math.floor(Math.min(y0, y1) - width);
  const maxY = Math.ceil(Math.max(y0, y1) + width);
  const len2 = (x1 - x0) ** 2 + (y1 - y0) ** 2;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / len2));
      const d = Math.hypot(x - (x0 + t * (x1 - x0)), y - (y0 + t * (y1 - y0)));
      const a = Math.max(0, Math.min(1, width / 2 - d + 0.5));
      if (a > 0) set(x, y, color, a);
    }
  }
};

// Soft halo.
disc(400, 270, 250, white, 0.06);

// A wall of four screens.
const screen = (x, y, live) => {
  box(x, y, x + 200, y + 126, 14, white);
  box(x + 8, y + 8, x + 192, y + 118, 8, dark);
  if (live) {
    // A hill, a sun, a live dot.
    disc(x + 150, y + 42, 13, orange);
    for (let i = 0; i < 168; i += 1) {
      const h = 22 + 16 * Math.sin(i / 26 + x / 90) + 8 * Math.sin(i / 11);
      box(x + 16 + i, Math.round(y + 110 - h), x + 17 + i, y + 110, 0, glass, 0.85);
    }
    disc(x + 26, y + 26, 7, red);
  } else {
    line(x + 70, y + 36, x + 130, y + 90, 10, glass);
    line(x + 130, y + 36, x + 70, y + 90, 10, glass);
  }
};
screen(300, 190, true);
screen(520, 190, true);
screen(300, 336, false);
screen(520, 336, true);

// The server and its bitrate curve.
box(84, 236, 250, 426, 18, white);
box(96, 248, 238, 414, 10, dark);
const points = [0, 30, 18, 52, 40, 74, 60, 88];
for (let i = 1; i < points.length; i += 1) {
  line(108 + (i - 1) * 17, 390 - points[i - 1], 108 + i * 17, 390 - points[i], 7, orange);
}
disc(227, 302, 8, white);

// PNG encoding.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y += 1) {
  raw[y * (W * 3 + 1)] = 0;
  px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(process.argv[2] ?? 'cover.png', png);
console.log('cover', png.length, 'bytes');
