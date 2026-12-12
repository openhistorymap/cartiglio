// A deterministic PNG encoder (8-bit grey, RGB or RGBA; the "Up" filter; DEFLATE via pako) and
// a decoder for the same subset, used for terrain-RGB tiles and the painted masks kept in the repo.
import { pako } from './libs.js';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes, crc = 0) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const CHANNELS = { 0: 1, 2: 3, 6: 4 };

export function encodePNG(pixels, width, height, colorType = 6) {
  const ch = CHANNELS[colorType];
  const stride = width * ch;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = y === 0 ? 0 : 2; // None for the first row, Up after
    for (let x = 0; x < stride; x++) {
      const v = pixels[y * stride + x];
      raw[y * (stride + 1) + 1 + x] = y === 0 ? v : (v - pixels[(y - 1) * stride + x]) & 255;
    }
  }
  const idat = pako().deflate(raw, { level: 9 });
  const chunks = [];
  const chunk = (type, data) => {
    const b = new Uint8Array(12 + data.length);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
    b.set(data, 8);
    dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
    chunks.push(b);
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  chunk('IHDR', ihdr);
  chunk('IDAT', idat);
  chunk('IEND', new Uint8Array(0));
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  const total = 8 + chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  out.set(sig, 0);
  let p = 8;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

export function decodePNG(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8, width = 0, height = 0, colorType = 0;
  const idat = [];
  while (p < bytes.length) {
    const len = dv.getUint32(p), type = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
    const data = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { width = dv.getUint32(p + 8); height = dv.getUint32(p + 12); colorType = bytes[p + 17]; if (bytes[p + 16] !== 8 || bytes[p + 20]) throw new Error('only 8-bit non-interlaced PNG'); }
    else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const all = new Uint8Array(idat.reduce((a, d) => a + d.length, 0));
  let q = 0;
  for (const d of idat) { all.set(d, q); q += d.length; }
  const raw = pako().inflate(all);
  const ch = CHANNELS[colorType];
  if (!ch) throw new Error('unsupported PNG colour type ' + colorType);
  const stride = width * ch, out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= ch ? out[y * stride + x - ch] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= ch && y ? out[(y - 1) * stride + x - ch] : 0;
      let pred = 0;
      if (f === 1) pred = a; else if (f === 2) pred = b; else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = (v + pred) & 255;
    }
  }
  return { width, height, channels: ch, data: out };
}

// Raster (0..1 floats) to an 8-bit grey PNG and back: how painted masks are stored.
export function rasterToPNG(values, width, height, scale = 255) {
  const px = new Uint8Array(width * height);
  for (let i = 0; i < px.length; i++) px[i] = Math.max(0, Math.min(255, Math.round(values[i] * scale)));
  return encodePNG(px, width, height, 0);
}
export function pngToRaster(bytes, scale = 255) {
  const { width, height, channels, data } = decodePNG(bytes);
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = data[i * channels] / scale;
  return { width, height, data: out };
}
