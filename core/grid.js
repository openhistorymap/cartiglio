// Regular lon/lat grids (EPSG:4326, rows north to south, like a GeoTIFF) and the raster helpers
// the terrain and procedural code share: rasterising polygons and lines, exact Euclidean distance
// transforms, sampling and blurring.

export const M_PER_DEG = 111195.08; // mean Earth radius 6371008.8 m

export function makeGrid(bbox, width, height) {
  const [west, south, east, north] = bbox;
  return { west, south, east, north, width, height, dx: (east - west) / width, dy: (north - south) / height };
}

// A grid over bbox with about `cells` cells, square in metres at the middle latitude.
export function gridFor(bbox, cells = 512 * 512) {
  const [w, s, e, n] = bbox;
  const k = Math.cos(((s + n) / 2) * Math.PI / 180);
  const aspect = ((e - w) * k) / (n - s);
  const height = Math.max(8, Math.round(Math.sqrt(cells / aspect)));
  const width = Math.max(8, Math.round(height * aspect));
  return makeGrid(bbox, width, height);
}

export const sameGrid = (a, b) => a && b && a.width === b.width && a.height === b.height && a.west === b.west && a.east === b.east && a.south === b.south && a.north === b.north;

// Fractional grid coordinates: the centre of cell (i, j) is (i + 0.5, j + 0.5).
export function toGrid(g, lon, lat) {
  return [(lon - g.west) / g.dx, (g.north - lat) / g.dy];
}
export function toLonLat(g, x, y) {
  return [g.west + x * g.dx, g.north - y * g.dy];
}

// Cell size in metres (x at the grid's middle latitude, y exact).
export function cellMeters(g) {
  const k = Math.cos(((g.south + g.north) / 2) * Math.PI / 180);
  return { mx: g.dx * M_PER_DEG * k, my: g.dy * M_PER_DEG };
}

// Even-odd scanline fill at cell centres of every ring of every polygon. `value` may be a number
// or a function(feature) → number; returns the array it filled.
export function rasterizePolygons(g, features, out = new Uint8Array(g.width * g.height), value = 1) {
  for (const f of features) {
    const geom = f.geometry || f;
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    const v = typeof value === 'function' ? value(f) : value;
    for (const rings of polys) {
      const edges = [];
      let ymin = Infinity, ymax = -Infinity;
      for (const ring of rings) {
        for (let k = 0; k < ring.length - 1; k++) {
          const [x0, y0] = toGrid(g, ring[k][0], ring[k][1]);
          const [x1, y1] = toGrid(g, ring[k + 1][0], ring[k + 1][1]);
          if (y0 === y1) continue;
          edges.push([x0, y0, x1, y1]);
          ymin = Math.min(ymin, y0, y1); ymax = Math.max(ymax, y0, y1);
        }
      }
      const j0 = Math.max(0, Math.floor(ymin - 0.5)), j1 = Math.min(g.height - 1, Math.ceil(ymax));
      const xs = [];
      for (let j = j0; j <= j1; j++) {
        const yc = j + 0.5;
        xs.length = 0;
        for (const [x0, y0, x1, y1] of edges) {
          if ((y0 <= yc && y1 > yc) || (y1 <= yc && y0 > yc)) xs.push(x0 + ((yc - y0) / (y1 - y0)) * (x1 - x0));
        }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const i0 = Math.max(0, Math.ceil(xs[k] - 0.5)), i1 = Math.min(g.width - 1, Math.floor(xs[k + 1] - 0.5));
          for (let i = i0; i <= i1; i++) {
            out[j * g.width + i] = v;
          }
        }
      }
    }
  }
  return out;
}

// Visit the cells along a polyline (positions in lon/lat), sampled every half cell. fn(i, j, t,
// segIndex, along) where t is the fraction along the segment.
export function walkLine(g, coords, fn) {
  for (let s = 0; s < coords.length - 1; s++) {
    const [x0, y0] = toGrid(g, coords[s][0], coords[s][1]);
    const [x1, y1] = toGrid(g, coords[s + 1][0], coords[s + 1][1]);
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
    for (let k = 0; k <= n; k++) {
      if (k === n && s < coords.length - 2) continue;
      const t = k / n;
      const i = Math.floor(x0 + (x1 - x0) * t), j = Math.floor(y0 + (y1 - y0) * t);
      if (i >= 0 && j >= 0 && i < g.width && j < g.height) fn(i, j, t, s);
    }
  }
}

// 1D squared distance transform (Felzenszwalb & Huttenlocher) with sample spacing `h`.
function edt1d(f, n, h, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    for (;;) {
      const p = v[k];
      s = ((f[q] + (q * h) ** 2) - (f[p] + (p * h) ** 2)) / (2 * h * (q - p));
      if (s <= z[k] && k > 0) k--; else break;
    }
    if (s <= z[k]) { v[0] = q; z[0] = -Infinity; z[1] = Infinity; k = 0; continue; }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q * h) k++;
    d[q] = (q * h - v[k] * h) ** 2 + f[v[k]];
  }
}

// Exact Euclidean distance (in metres, with cell sizes mx, my) from every cell to the nearest cell
// where `isTarget(idx)` is true. Infinity when there is no target.
export function distanceTransform(W, H, isTarget, mx = 1, my = 1) {
  const INF = 1e20;
  const grid = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = isTarget(i) ? 0 : INF;
  const n = Math.max(W, H);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let i = 0; i < W; i++) {
    for (let j = 0; j < H; j++) f[j] = grid[j * W + i];
    edt1d(f, H, my, d, v, z);
    for (let j = 0; j < H; j++) grid[j * W + i] = d[j];
  }
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) f[i] = grid[j * W + i];
    edt1d(f, W, mx, d, v, z);
    for (let i = 0; i < W; i++) grid[j * W + i] = d[i];
  }
  const out = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = grid[i] >= INF / 2 ? Infinity : Math.sqrt(grid[i]);
  return out;
}

// Bilinear sample at fractional grid coordinates (cell centres at i + 0.5).
export function sample(g, data, x, y) {
  const fx = Math.min(Math.max(x - 0.5, 0), g.width - 1), fy = Math.min(Math.max(y - 0.5, 0), g.height - 1);
  const i = Math.min(Math.floor(fx), g.width - 2), j = Math.min(Math.floor(fy), g.height - 2);
  const tx = fx - i, ty = fy - j, W = g.width;
  const a = data[j * W + i], b = data[j * W + i + 1], c = data[(j + 1) * W + i], d = data[(j + 1) * W + i + 1];
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
}
export const sampleLonLat = (g, data, lon, lat) => { const [x, y] = toGrid(g, lon, lat); return sample(g, data, x, y); };

// Separable box blur, `r` cells, `passes` times (three passes approximate a Gaussian).
export function blur(data, W, H, r = 1, passes = 1) {
  let src = Float32Array.from(data);
  const tmp = new Float32Array(W * H);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const ii = i + k; if (ii >= 0 && ii < W) { s += src[j * W + ii]; c++; } }
        tmp[j * W + i] = s / c;
      }
    }
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const jj = j + k; if (jj >= 0 && jj < H) { s += tmp[jj * W + i]; c++; } }
        src[j * W + i] = s / c;
      }
    }
  }
  return src;
}

// Resample a raster from one grid to another (bilinear); used when the terrain grid changes.
export function resample(gFrom, data, gTo) {
  const out = new Float32Array(gTo.width * gTo.height);
  for (let j = 0; j < gTo.height; j++) {
    for (let i = 0; i < gTo.width; i++) {
      const [lon, lat] = toLonLat(gTo, i + 0.5, j + 0.5);
      out[j * gTo.width + i] = sampleLonLat(gFrom, data, lon, lat);
    }
  }
  return out;
}
