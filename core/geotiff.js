// A small, deterministic Cloud-Optimised GeoTIFF writer for the DEM (Float32, one band, EPSG:4326,
// 256×256 tiles, DEFLATE with the floating-point predictor, internal overviews, IFDs before the
// data as COG requires), and reading through the vendored geotiff.js.
import { pako, GeoTIFF } from './libs.js';

const TILE = 256;

function predictor3(tile, tw, th) {
  // per row: split the float bytes into planes, most significant first, then difference bytes
  const out = new Uint8Array(tw * th * 4);
  const le = new Uint8Array(tile.buffer, tile.byteOffset, tile.byteLength);
  for (let r = 0; r < th; r++) {
    const base = r * tw * 4;
    for (let i = 0; i < tw; i++) for (let p = 0; p < 4; p++) out[base + p * tw + i] = le[(r * tw + i) * 4 + (3 - p)];
    for (let k = tw * 4 - 1; k > 0; k--) out[base + k] = (out[base + k] - out[base + k - 1]) & 255;
  }
  return out;
}

function downsample(data, W, H) {
  const w = Math.ceil(W / 2), h = Math.ceil(H / 2);
  const out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let s = 0, n = 0;
      for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
        const x = 2 * i + di, y = 2 * j + dj;
        if (x < W && y < H) { s += data[y * W + x]; n++; }
      }
      out[j * w + i] = Math.round((s / n) * 10) / 10;
    }
  }
  return { data: out, W: w, H: h };
}

function tilesOf(data, W, H) {
  const tx = Math.ceil(W / TILE), ty = Math.ceil(H / TILE);
  const tiles = [];
  for (let r = 0; r < ty; r++) {
    for (let c = 0; c < tx; c++) {
      const t = new Float32Array(TILE * TILE);
      for (let j = 0; j < TILE; j++) {
        const y = r * TILE + j;
        for (let i = 0; i < TILE; i++) {
          const x = c * TILE + i;
          t[j * TILE + i] = x < W && y < H ? data[y * W + x] : 0;
        }
      }
      tiles.push(pako().deflate(predictor3(t, TILE, TILE), { level: 9 }));
    }
  }
  return tiles;
}

// grid: { west, north, dx, dy, width, height }; data: Float32Array rows north→south.
export function writeCOG(grid, data) {
  const levels = [{ data, W: grid.width, H: grid.height }];
  while (levels[levels.length - 1].W > TILE || levels[levels.length - 1].H > TILE) {
    const l = levels[levels.length - 1];
    levels.push(downsample(l.data, l.W, l.H));
  }
  const tiled = levels.map((l) => tilesOf(l.data, l.W, l.H));
  const ghost = new TextEncoder().encode('GDAL_STRUCTURAL_METADATA_SIZE=000080 bytes\nLAYOUT=IFDS_BEFORE_DATA\nBLOCK_ORDER=ROW_MAJOR\nKNOWN_INCOMPATIBLE_EDITION=NO\n ');
  // fix the declared size to the real one
  const ghostText = new TextDecoder().decode(ghost).replace('000080', String(ghost.length - 43).padStart(6, '0'));
  const ghostBytes = new TextEncoder().encode(ghostText);

  // build IFD entries per level; offsets filled in later
  const SHORT = 3, LONG = 4, DOUBLE = 12, ASCII = 2;
  const ifds = levels.map((l, k) => {
    const n = tiled[k].length;
    const e = [];
    if (k > 0) e.push([254, LONG, [1]]);
    e.push([256, LONG, [l.W]], [257, LONG, [l.H]], [258, SHORT, [32]], [259, SHORT, [8]], [262, SHORT, [1]], [277, SHORT, [1]], [284, SHORT, [1]], [317, SHORT, [3]],
      [322, SHORT, [TILE]], [323, SHORT, [TILE]], [324, LONG, new Array(n).fill(0)], [325, LONG, tiled[k].map((t) => t.length)], [339, SHORT, [3]]);
    if (k === 0) {
      e.push([33550, DOUBLE, [grid.dx, grid.dy, 0]], [33922, DOUBLE, [0, 0, 0, grid.west, grid.north, 0]],
        [34735, SHORT, [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326]]);
    }
    return e;
  });
  const size = (type, count) => ({ 2: 1, 3: 2, 4: 4, 12: 8 }[type] * count);
  // layout: header (8) + ghost + IFDs (each with out-of-line values) + tile data
  let pos = 8 + ghostBytes.length;
  const ifdPos = [], extraPos = [];
  for (const e of ifds) {
    if (pos % 2) pos++;
    ifdPos.push(pos);
    pos += 2 + e.length * 12 + 4;
    const ex = [];
    for (const [, type, vals] of e) {
      const s = size(type, vals.length);
      if (s > 4) { if (pos % 2) pos++; ex.push(pos); pos += s; } else ex.push(-1);
    }
    extraPos.push(ex);
  }
  // tile data: smallest overview first, full resolution last
  const tileOffsets = levels.map(() => []);
  for (let k = levels.length - 1; k >= 0; k--) for (const t of tiled[k]) { tileOffsets[k].push(pos); pos += t.length; }
  ifds.forEach((e, k) => { e.find((x) => x[0] === 324)[2] = tileOffsets[k]; });

  const buf = new ArrayBuffer(pos);
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  u8[0] = 0x49; u8[1] = 0x49; dv.setUint16(2, 42, true); dv.setUint32(4, ifdPos[0], true);
  u8.set(ghostBytes, 8);
  const writeVals = (off, type, vals) => {
    vals.forEach((v, i) => {
      if (type === SHORT) dv.setUint16(off + 2 * i, v, true);
      else if (type === LONG) dv.setUint32(off + 4 * i, v, true);
      else if (type === DOUBLE) dv.setFloat64(off + 8 * i, v, true);
      else if (type === ASCII) u8[off + i] = v;
    });
  };
  ifds.forEach((e, k) => {
    let p = ifdPos[k];
    dv.setUint16(p, e.length, true); p += 2;
    e.forEach(([tag, type, vals], n) => {
      dv.setUint16(p, tag, true); dv.setUint16(p + 2, type, true); dv.setUint32(p + 4, vals.length, true);
      if (extraPos[k][n] >= 0) { dv.setUint32(p + 8, extraPos[k][n], true); writeVals(extraPos[k][n], type, vals); }
      else writeVals(p + 8, type, vals);
      p += 12;
    });
    dv.setUint32(p, k + 1 < ifds.length ? ifdPos[k + 1] : 0, true);
  });
  for (let k = 0; k < levels.length; k++) tiled[k].forEach((t, n) => u8.set(t, tileOffsets[k][n]));
  return new Uint8Array(buf);
}

// Read a single-band GeoTIFF (ours, or an imported Copernicus/SRTM tile) into a grid and data.
export async function readGeoTIFF(bytes) {
  const ab = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const tiff = await GeoTIFF().fromArrayBuffer(ab);
  const img = await tiff.getImage(0);
  const [west, south, east, north] = img.getBoundingBox();
  const width = img.getWidth(), height = img.getHeight();
  const [r] = await img.readRasters();
  const data = r instanceof Float32Array ? r : Float32Array.from(r);
  const nodata = img.getGDALNoData();
  return { grid: { west, south, east, north, width, height, dx: (east - west) / width, dy: (north - south) / height }, data, nodata };
}
