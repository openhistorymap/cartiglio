// The terrain model. A DEM is built from:
//  - the coast (land polygons): 0 m at the shoreline, land rising inland, optional bathymetry;
//  - peaks and ridge lines with heights: hard constraints (their cells get exactly that height);
//  - painted height: soft guidance (blended in by the brush's weight);
//  - fractal noise for natural relief, faded out near the coast and the constraints;
// then hydrologically conditioned: rivers carve valleys along a strictly descending profile, lakes
// are flat at their level, and every other sink is filled (Priority-Flood + ε, Barnes et al. 2014),
// so water always finds the sea, a lake or the map edge. Only arithmetic and Math.sqrt are used, and
// the result is rounded to 0.1 m, so the same inputs give the same bytes.
import { cellMeters, distanceTransform, rasterizePolygons, toGrid, walkLine, blur } from './grid.js';
import { fbm, seedOf } from './prng.js';
import { distToSegment } from './topology.js';

export const DEM_DEFAULTS = {
  baseRise: 45,        // land height in m at 1 km from the coast grows as baseRise * sqrt(km)
  spread: 15,          // horizontal metres of mountain flank per metre of height
  noise: 0.35,         // relief noise strength (0 = none)
  noiseScale: 18,      // noise feature size in cells
  smooth: 2,           // smoothing passes before the noise
  bathymetry: false,   // model the sea floor below 0 m
  seaDepth: 400,       // m, the deepest sea floor with bathymetry
  shelf: 30,           // km to reach half the sea depth
  valleyCells: 4,      // half-width of a river valley at its source, in cells
  valleyGrow: 2.5,     // how much wider the valley is at the mouth
  riverDrop: 0.02,     // m: the least drop between two river cells
  fillEps: 0.001,      // m: the gradient Priority-Flood gives to filled flats
};

const smoothstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const falloff = (t) => (t >= 1 ? 0 : (1 - t * t) * (1 - t * t));

// A binary min-heap of cell indices keyed by elevation (ties by index, for determinism).
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.v.length; }
  less(a, b) { return this.k[a] < this.k[b] || (this.k[a] === this.k[b] && this.v[a] < this.v[b]); }
  swap(a, b) { [this.k[a], this.k[b]] = [this.k[b], this.k[a]]; [this.v[a], this.v[b]] = [this.v[b], this.v[a]]; }
  push(key, val) {
    this.k.push(key); this.v.push(val);
    let i = this.v.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (this.less(i, p)) { this.swap(i, p); i = p; } else break; }
  }
  pop() {
    const top = this.v[0], n = this.v.length - 1;
    this.swap(0, n); this.k.pop(); this.v.pop();
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < n && this.less(l, m)) m = l;
      if (r < n && this.less(r, m)) m = r;
      if (m === i) break;
      this.swap(i, m); i = m;
    }
    return top;
  }
}

const N8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

// Order rivers so that a river is carved after the one it flows into.
export function riverOrder(rivers, grid) {
  const ends = rivers.map((r) => toGrid(grid, ...r.coords[r.coords.length - 1]));
  const segs = rivers.map((r) => r.coords.map((c) => toGrid(grid, c[0], c[1])));
  const parent = rivers.map((r, i) => {
    if (r.downstream) { const k = rivers.findIndex((s) => s.id === r.downstream); if (k >= 0 && k !== i) return k; }
    const e = ends[i];
    let best = -1, bd = 1.5;
    segs.forEach((pts, k) => {
      if (k === i) return;
      for (let q = 0; q + 1 < pts.length; q++) {
        const d = distToSegment(e, pts[q], pts[q + 1]);
        if (d < bd) { bd = d; best = k; }
      }
    });
    return best;
  });
  const order = [], state = new Uint8Array(rivers.length);
  const visit = (i) => {
    if (state[i]) return;
    state[i] = 1;
    if (parent[i] >= 0) visit(parent[i]);
    order.push(i);
  };
  rivers.forEach((_, i) => visit(i));
  return order;
}

// The cells a polyline crosses, in order, without consecutive repeats.
export function lineCells(grid, coords) {
  const cells = [];
  walkLine(grid, coords, (i, j) => {
    const idx = j * grid.width + i;
    if (cells[cells.length - 1] !== idx) cells.push(idx);
  });
  return cells;
}

// The cells each river carves, in carving order: a river stops at the first cell that belongs to a
// river carved before it (the junction), so a tributary never rewrites its trunk.
export function riverCells(grid, rivers) {
  const owner = new Int32Array(grid.width * grid.height).fill(-1);
  const out = [];
  for (const ri of riverOrder(rivers, grid)) {
    let cells = lineCells(grid, rivers[ri].coords);
    const k = cells.findIndex((c, n) => n > 0 && owner[c] >= 0 && owner[c] !== ri);
    if (k > 0) cells = cells.slice(0, k + 1);
    for (let n = 0; n < cells.length - (k > 0 ? 1 : 0); n++) if (owner[cells[n]] < 0) owner[cells[n]] = ri;
    out.push({ index: ri, cells, joins: k > 0 });
  }
  return out;
}

export function buildDEM(input) {
  const o = { ...DEM_DEFAULTS, ...(input.options || {}) };
  const g = input.grid, W = g.width, H = g.height, N = W * H;
  const seed = seedOf(input.seed ?? 1);
  const { mx, my } = cellMeters(g);
  const cell = Math.sqrt(mx * my);

  // land and lakes
  const land = input.land || rasterizePolygons(g, input.landFeatures || []);
  const lakeId = new Int32Array(N).fill(-1);
  (input.lakes || []).forEach((lk, k) => {
    const m = rasterizePolygons(g, [lk]);
    for (let i = 0; i < N; i++) if (m[i] && land[i]) lakeId[i] = k;
  });

  const dLand = distanceTransform(W, H, (i) => !land[i], mx, my); // inland distance to the sea
  const dSea = distanceTransform(W, H, (i) => land[i], mx, my);   // offshore distance to land

  // hard constraints: peaks and ridges
  const fixed = new Float32Array(N).fill(NaN);
  const M = new Float32Array(N);
  const E = new Float32Array(N); // the height of the constraint that shapes each cell
  const sources = [];
  for (const p of input.peaks || []) sources.push({ coords: [[p.lon, p.lat]], eles: [p.ele] });
  for (const r of input.ridges || []) sources.push({ coords: r.coords.map((c) => [c[0], c[1]]), eles: r.coords.map((c) => (c.length > 2 && Number.isFinite(c[2]) ? c[2] : r.ele)) });
  for (const s of sources) {
    const pts = s.coords.map((c) => toGrid(g, c[0], c[1]));
    const segs = pts.length === 1 ? [[0, 0]] : pts.slice(1).map((_, k) => [k, k + 1]);
    for (const [a, b] of segs) {
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const ea = s.eles[a], eb = s.eles[b];
      const emax = Math.max(ea, eb);
      const rad = Math.max(3, (emax * o.spread) / cell);
      const i0 = Math.max(0, Math.floor(Math.min(ax, bx) - rad)), i1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + rad));
      const j0 = Math.max(0, Math.floor(Math.min(ay, by) - rad)), j1 = Math.min(H - 1, Math.ceil(Math.max(ay, by) + rad));
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const px = i + 0.5, py = j + 0.5;
          let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = ax + t * dx, qy = ay + t * dy;
          const ddx = (px - qx) * mx, ddy = (py - qy) * my;
          const d = Math.sqrt(ddx * ddx + ddy * ddy) / cell;
          const e = ea + (eb - ea) * t;
          const r = Math.max(3, (e * o.spread) / cell);
          const v = e * falloff(d / r);
          const idx = j * W + i;
          if (v > M[idx]) { M[idx] = v; E[idx] = e; }
        }
      }
      // the cells on the line itself are fixed
      const n = Math.max(1, Math.ceil(Math.sqrt(L2) * 2));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const i = Math.floor(ax + dx * t), j = Math.floor(ay + dy * t);
        if (i < 0 || j < 0 || i >= W || j >= H) continue;
        const idx = j * W + i;
        const e = ea + (eb - ea) * t;
        if (!(fixed[idx] >= e)) fixed[idx] = e;
      }
    }
  }
  const isFixed = (i) => fixed[i] === fixed[i];
  const dFixed = distanceTransform(W, H, isFixed, mx, my);

  // base field
  let h = new Float32Array(N);
  const P = input.painted, PW = input.paintedWeight;
  for (let i = 0; i < N; i++) {
    if (!land[i]) continue;
    let v = o.baseRise * Math.sqrt(dLand[i] / 1000);
    // mountain flanks come down to the shore over the last few kilometres
    const m = M[i] * smoothstep(dLand[i] / 6000);
    if (m > v) v = m;
    if (P && PW && PW[i] > 0) v += (P[i] - v) * Math.min(1, PW[i]) * 0.85;
    h[i] = v;
  }
  // smoothing, keeping the sea and the constraints in place
  for (let s = 0; s < o.smooth; s++) {
    const b = blur(h, W, H, 1, 1);
    for (let i = 0; i < N; i++) if (land[i] && !isFixed(i)) h[i] = b[i];
  }
  // noise
  if (o.noise > 0) {
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const idx = j * W + i;
        if (!land[idx] || isFixed(idx)) continue;
        const fade = Math.min(1, dLand[idx] / (3 * cell + 1500)) * Math.min(1, dFixed[idx] / (3 * cell));
        const n = fbm(seed, i / o.noiseScale, j / o.noiseScale, 5, 0.5);
        const ridged = 1 - Math.abs(fbm(seed ^ 0x5f3759df, i / (o.noiseScale * 0.6), j / (o.noiseScale * 0.6), 4, 0.5)) * 2;
        const amp = o.noise * (30 + 0.22 * h[idx]);
        h[idx] += fade * (amp * n + o.noise * 0.12 * M[idx] * ridged);
      }
    }
  }
  for (let i = 0; i < N; i++) {
    if (land[i]) {
      // relief noise never lifts a flank above the ridge or peak it belongs to
      if (E[i] > 0 && h[i] > E[i] - 1) h[i] = E[i] - 1;
      if (isFixed(i)) h[i] = fixed[i];
      if (h[i] < 0.5) h[i] = 0.5;
    } else if (o.bathymetry) {
      const km = dSea[i] / 1000;
      h[i] = -Math.max(1, (o.seaDepth * km) / (km + o.shelf));
    } else h[i] = -1;
  }

  // rivers: carve a strictly descending channel and a valley around it
  const rivers = (input.rivers || []).filter((r) => r.coords && r.coords.length > 1);
  const channel = new Uint8Array(N);
  const conflicts = [];
  for (const { index: ri, cells } of riverCells(g, rivers)) {
    const r = rivers[ri];
    if (cells.length < 2) continue;
    const n = cells.length;
    const p = new Float64Array(n);
    p[0] = h[cells[0]];
    for (let k = 1; k < n; k++) p[k] = Math.min(p[k - 1] - o.riverDrop, h[cells[k]]);
    // the end: the sea, a lake or the river it joins keeps its height; the profile meets it
    const end = cells[n - 1];
    p[n - 1] = Math.min(p[n - 1], h[end]);
    if (channel[end] || lakeId[end] >= 0 || !land[end]) p[n - 1] = h[end];
    for (let k = n - 2; k >= 0; k--) {
      // strictly descending to the end, and never below the sea on land
      p[k] = Math.max(p[k], p[k + 1] + o.riverDrop, land[cells[k]] ? 0.1 : -Infinity);
    }
    // valley
    const R0 = o.valleyCells, R1 = o.valleyCells * o.valleyGrow;
    const carved = new Map();
    for (let k = 0; k < n; k++) {
      const R = R0 + (R1 - R0) * (k / (n - 1));
      const ci = cells[k] % W, cj = (cells[k] / W) | 0;
      const rr = Math.ceil(R);
      for (let dj = -rr; dj <= rr; dj++) {
        for (let di = -rr; di <= rr; di++) {
          const i = ci + di, j = cj + dj;
          if (i < 0 || j < 0 || i >= W || j >= H) continue;
          const idx = j * W + i;
          if (!land[idx] || channel[idx] || lakeId[idx] >= 0) continue;
          const d = Math.sqrt(di * di + dj * dj) / R;
          if (d >= 1) continue;
          const target = p[k] + (h[idx] - p[k]) * smoothstep(d);
          const prev = carved.get(idx);
          if (prev === undefined || target < prev) carved.set(idx, target);
        }
      }
    }
    for (const [idx, v] of carved) if (v < h[idx]) h[idx] = v;
    for (let k = 0; k < n; k++) {
      const idx = cells[k];
      if (k === n - 1 && (channel[idx] || lakeId[idx] >= 0 || !land[idx])) break;
      if (isFixed(idx)) conflicts.push({ river: r.id ?? ri, cell: idx, fixed: fixed[idx], carved: p[k] });
      h[idx] = p[k];
      channel[idx] = 1;
    }
  }

  // lakes: flat at their level (given, or the lowest point of their shore)
  const lakeLevels = (input.lakes || []).map((lk, k) => {
    const given = Number(lk.properties?.ele);
    if (Number.isFinite(given)) return given;
    let lo = Infinity;
    for (let idx = 0; idx < N; idx++) {
      if (lakeId[idx] !== k) continue;
      const i = idx % W, j = (idx / W) | 0;
      for (const [di, dj] of N8) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
        const n2 = jj * W + ii;
        if (lakeId[n2] !== k && land[n2] && h[n2] < lo) lo = h[n2];
      }
    }
    return lo === Infinity ? 1 : lo;
  });
  for (let i = 0; i < N; i++) if (lakeId[i] >= 0) h[i] = lakeLevels[lakeId[i]];

  // Priority-Flood + ε: from the sea, the lakes and the map edge inwards
  const done = new Uint8Array(N);
  const heap = new Heap();
  let filled = 0;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const idx = j * W + i;
      if (!land[idx] || lakeId[idx] >= 0 || i === 0 || j === 0 || i === W - 1 || j === H - 1) { done[idx] = 1; heap.push(h[idx], idx); }
    }
  }
  while (heap.size) {
    const c = heap.pop();
    const ci = c % W, cj = (c / W) | 0;
    for (const [di, dj] of N8) {
      const i = ci + di, j = cj + dj;
      if (i < 0 || j < 0 || i >= W || j >= H) continue;
      const n2 = j * W + i;
      if (done[n2]) continue;
      done[n2] = 1;
      if (h[n2] <= h[c]) { h[n2] = h[c] + o.fillEps; filled++; }
      heap.push(h[n2], n2);
    }
  }

  const demFloat = h;
  const dem = new Float32Array(N);
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < N; i++) {
    const v = Math.round(h[i] * 10) / 10;
    dem[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { grid: g, dem, demFloat, land, lakeId, lakeLevels, channel, fixed, stats: { min, max, filled, conflicts } };
}

// D8 steepest descent from a cell until the sea, a lake, the map edge or a cell where stop(idx) is
// true. Returns the list of cell indices.
export function flowPath(grid, h, land, start, { lakeId, stop, maxSteps = 100000 } = {}) {
  const W = grid.width, H = grid.height;
  const { mx, my } = cellMeters(grid);
  const path = [start];
  let c = start;
  const seen = new Set([c]);
  for (let s = 0; s < maxSteps; s++) {
    if (!land[c] || (lakeId && lakeId[c] >= 0)) break;
    if (s > 0 && stop && stop(c)) break;
    const ci = c % W, cj = (c / W) | 0;
    if (ci === 0 || cj === 0 || ci === W - 1 || cj === H - 1) break;
    let best = -1, bs = 0;
    for (const [di, dj] of N8) {
      const n2 = (cj + dj) * W + ci + di;
      const dist = Math.sqrt((di * mx) ** 2 + (dj * my) ** 2);
      const slope = (h[c] - h[n2]) / dist;
      if (slope > bs || (slope === bs && slope > 0 && n2 < best)) { bs = slope; best = n2; }
    }
    if (best < 0 || seen.has(best)) break;
    seen.add(best);
    path.push(best);
    c = best;
  }
  return path;
}
