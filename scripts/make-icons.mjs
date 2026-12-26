// Makes the installable-app icons in public/icons from public/favicon.png.
//
//   node scripts/make-icons.mjs
//
// No image dependency is added for this: it uses fast-png, which is already
// in node_modules because jspdf depends on it. Run it again only when the
// logo changes; the PNGs it writes are committed.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode, encode } from "fast-png";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = decode(readFileSync(join(root, "public", "favicon.png")));
if (src.channels !== 4 || src.depth !== 8) throw new Error("favicon.png must be 8-bit RGBA");

const PAPER = [0xff, 0xff, 0xff]; // the logo file has a white ground, so the padding matches it

/** Area-averaged resize of the RGBA source to size x size (premultiplied, so edges stay clean). */
function resize(size) {
  const out = new Float64Array(size * size * 4);
  const sx = src.width / size, sy = src.height / size;
  for (let y = 0; y < size; y++) {
    const y0 = y * sy, y1 = (y + 1) * sy;
    for (let x = 0; x < size; x++) {
      const x0 = x * sx, x1 = (x + 1) * sx;
      let r = 0, g = 0, b = 0, a = 0, w = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
        const wy = Math.min(yy + 1, y1) - Math.max(yy, y0);
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
          const wx = Math.min(xx + 1, x1) - Math.max(xx, x0);
          const i = (Math.min(yy, src.height - 1) * src.width + Math.min(xx, src.width - 1)) * 4;
          const k = wx * wy, al = src.data[i + 3] / 255;
          r += src.data[i] * al * k; g += src.data[i + 1] * al * k; b += src.data[i + 2] * al * k;
          a += al * k; w += k;
        }
      }
      const o = (y * size + x) * 4;
      out[o] = a ? r / a : 0; out[o + 1] = a ? g / a : 0; out[o + 2] = a ? b / a : 0; out[o + 3] = a / w;
    }
  }
  return out;
}

/**
 * A square icon. `scale` is how much of the canvas the logo fills (maskable
 * icons keep it inside the central safe zone); `background` makes it opaque.
 */
function icon(size, { scale = 1, background = null } = {}) {
  const inner = Math.round(size * scale);
  const logo = resize(inner);
  const off = Math.floor((size - inner) / 2);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      const lx = x - off, ly = y - off;
      const inside = lx >= 0 && ly >= 0 && lx < inner && ly < inner;
      const i = inside ? (ly * inner + lx) * 4 : -1;
      const a = inside ? logo[i + 3] : 0;
      if (background) {
        for (let c = 0; c < 3; c++) data[o + c] = Math.round((inside ? logo[i + c] : 0) * a + background[c] * (1 - a));
        data[o + 3] = 255;
      } else {
        for (let c = 0; c < 3; c++) data[o + c] = inside ? Math.round(logo[i + c]) : 0;
        data[o + 3] = Math.round(a * 255);
      }
    }
  }
  return encode({ width: size, height: size, data, channels: 4, depth: 8 });
}

const outDir = join(root, "public", "icons");
mkdirSync(outDir, { recursive: true });
const files = {
  "icon-192.png": icon(192),
  "icon-512.png": icon(512),
  // Maskable: the launcher may crop to a circle, so the logo sits in the middle 70%.
  "icon-maskable-192.png": icon(192, { scale: 0.7, background: PAPER }),
  "icon-maskable-512.png": icon(512, { scale: 0.7, background: PAPER }),
  // iOS does not honour transparency on home-screen icons.
  "apple-touch-icon.png": icon(180, { scale: 0.84, background: PAPER }),
};
for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(outDir, name), bytes);
  console.log(`${name}  ${bytes.length} bytes`);
}
