// Marching squares on a grid of values (cell centres at i + 0.5, j + 0.5 in grid units):
//  - isolines(): the lines where the field crosses a level (contour lines);
//  - isoRings(): closed rings around the region >= level (the grid is padded so every ring closes),
//    grouped into polygons with holes;
//  - classPolygons(): the exact cell-boundary polygons of a class raster (biomes, forests), which
//    neighbouring classes share edge for edge.
import { ringsToPolygons } from './topology.js';

// Unoriented segments per case, as pairs of edges: 0 top, 1 right, 2 bottom, 3 left.
// Corners: a = top-left (8), b = top-right (4), c = bottom-right (2), d = bottom-left (1).
const CASES = [
  [], [[3, 2]], [[2, 1]], [[3, 1]], [[0, 1]], null, [[0, 2]], [[3, 0]],
  [[3, 0]], [[0, 2]], null, [[0, 1]], [[3, 1]], [[2, 1]], [[3, 2]], [],
];

function trace(values, W, H, level, closedOnly) {
  const at = (i, j) => values[j * W + i];
  // point on edge e of cell (i, j); key identifies the grid edge so neighbours join exactly
  const edgePoint = (i, j, e) => {
    let i0, j0, i1, j1, key;
    if (e === 0) { i0 = i; j0 = j; i1 = i + 1; j1 = j; key = `h${i},${j}`; }
    else if (e === 2) { i0 = i; j0 = j + 1; i1 = i + 1; j1 = j + 1; key = `h${i},${j + 1}`; }
    else if (e === 3) { i0 = i; j0 = j; i1 = i; j1 = j + 1; key = `v${i},${j}`; }
    else { i0 = i + 1; j0 = j; i1 = i + 1; j1 = j + 1; key = `v${i + 1},${j}`; }
    const v0 = at(i0, j0), v1 = at(i1, j1);
    let t = v1 === v0 ? 0.5 : (level - v0) / (v1 - v0);
    t = Math.min(1, Math.max(0, t));
    return { key, p: [i0 + 0.5 + (i1 - i0) * t, j0 + 0.5 + (j1 - j0) * t] };
  };
  const segs = new Map(); // start key -> {from, to}
  const ends = new Set();
  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < W - 1; i++) {
      const a = at(i, j) >= level, b = at(i + 1, j) >= level, c = at(i + 1, j + 1) >= level, d = at(i, j + 1) >= level;
      const idx = (a << 3) | (b << 2) | (c << 1) | d;
      let pairs = CASES[idx];
      if (pairs === null) {
        const centre = (at(i, j) + at(i + 1, j) + at(i + 1, j + 1) + at(i, j + 1)) / 4 >= level;
        if (idx === 5) pairs = centre ? [[0, 3], [2, 1]] : [[3, 2], [0, 1]];
        else pairs = centre ? [[0, 1], [3, 2]] : [[3, 0], [2, 1]];
      }
      for (const [e1, e2] of pairs) {
        let A = edgePoint(i, j, e1), B = edgePoint(i, j, e2);
        // orient: the region >= level on the left of A→B, with y pointing down (screen sense)
        const mx = (A.p[0] + B.p[0]) / 2, my = (A.p[1] + B.p[1]) / 2;
        const dx = B.p[0] - A.p[0], dy = B.p[1] - A.p[1];
        // left normal in y-down coordinates is (dy, -dx)
        const corners = [[i, j, a], [i + 1, j, b], [i + 1, j + 1, c], [i, j + 1, d]];
        let score = 0;
        for (const [ci, cj, inside] of corners) {
          const side = (ci + 0.5 - mx) * dy + (cj + 0.5 - my) * -dx;
          score += (inside ? 1 : -1) * Math.sign(side) * (1 / (1e-9 + Math.hypot(ci + 0.5 - mx, cj + 0.5 - my)));
        }
        if (score < 0) [A, B] = [B, A];
        if (A.key === B.key) continue;
        segs.set(A.key, { from: A, to: B });
        ends.add(B.key);
      }
    }
  }
  const lines = [];
  const used = new Set();
  const follow = (startKey) => {
    const pts = [segs.get(startKey).from.p];
    let k = startKey;
    while (segs.has(k) && !used.has(k)) {
      used.add(k);
      const s = segs.get(k);
      pts.push(s.to.p);
      k = s.to.key;
    }
    return { pts, closed: k === startKey };
  };
  if (!closedOnly) for (const k of segs.keys()) if (!ends.has(k) && !used.has(k)) lines.push(follow(k));
  for (const k of segs.keys()) if (!used.has(k)) lines.push(follow(k));
  return lines;
}

// Contour lines at `level`: arrays of [x, y] grid positions, closed ones repeat their first point.
export function isolines(values, W, H, level) {
  return trace(values, W, H, level, false).filter((l) => l.pts.length > 1).map((l) => l.pts);
}

// Polygons (arrays of rings in grid coordinates, y down) of the region where values >= level.
export function isoPolygons(values, W, H, level) {
  const PW = W + 2, PH = H + 2;
  const padded = new Float32Array(PW * PH).fill(-Infinity);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) padded[(j + 1) * PW + i + 1] = values[j * W + i];
  // replace -Infinity by a finite low value so the interpolation stays sensible
  let lo = Infinity;
  for (const v of values) if (v < lo) lo = v;
  const low = Math.min(lo, level) - 1;
  for (let i = 0; i < padded.length; i++) if (padded[i] === -Infinity) padded[i] = low;
  const rings = trace(padded, PW, PH, level, true).filter((l) => l.closed && l.pts.length >= 4)
    .map((l) => l.pts.map(([x, y]) => [x - 1, y - 1]));
  // in y-down grid space the region is on the left, which is clockwise on screen; flip y to apply
  // the y-up orientation rule and flip back
  const up = rings.map((r) => r.map(([x, y]) => [x, -y]));
  return ringsToPolygons(up).map((poly) => poly.map((r) => r.map(([x, y]) => [x, -y])));
}

// Exact polygons of each class value of an integer raster (cells with value `skip` are left out).
// Rings run along cell edges (integer grid corners); returns Map(class -> polygons in grid units).
export function classPolygons(classes, W, H, skip = -1) {
  const at = (i, j) => (i < 0 || j < 0 || i >= W || j >= H ? skip : classes[j * W + i]);
  const byClass = new Map();
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const c = at(i, j);
      if (c === skip) continue;
      let out = byClass.get(c);
      if (!out) byClass.set(c, (out = new Map()));
      // edges with the cell on the left, walking in y-down grid space: counter-clockwise on screen
      // means, with y down: top edge goes right→left, left edge top→bottom, bottom left→right,
      // right edge bottom→top.
      const add = (x0, y0, x1, y1) => {
        const k = `${x0},${y0}`;
        let l = out.get(k);
        if (!l) out.set(k, (l = []));
        l.push([x1, y1]);
      };
      if (at(i, j - 1) !== c) add(i + 1, j, i, j);
      if (at(i - 1, j) !== c) add(i, j, i, j + 1);
      if (at(i, j + 1) !== c) add(i, j + 1, i + 1, j + 1);
      if (at(i + 1, j) !== c) add(i + 1, j + 1, i + 1, j);
    }
  }
  const result = new Map();
  for (const [c, edges] of byClass) {
    const rings = [];
    const take = (k, prev) => {
      const l = edges.get(k);
      if (!l || !l.length) return null;
      let pick = 0;
      if (l.length > 1 && prev) {
        // at a pinch point turn so that the two touching parts stay separate rings: prefer the
        // edge that turns right relative to the incoming direction (y-down)
        const [px, py] = k.split(',').map(Number);
        const din = [px - prev[0], py - prev[1]];
        let best = -Infinity;
        l.forEach((q, n) => {
          const dout = [q[0] - px, q[1] - py];
          const cross = din[0] * dout[1] - din[1] * dout[0];
          if (cross > best) { best = cross; pick = n; }
        });
      }
      return l.splice(pick, 1)[0];
    };
    for (const k0 of [...edges.keys()]) {
      while (edges.get(k0)?.length) {
        const start = k0.split(',').map(Number);
        const ring = [start];
        let prev = null, cur = start, k = k0;
        for (;;) {
          const nxt = take(k, prev);
          if (!nxt) break;
          prev = cur; cur = nxt;
          ring.push(nxt);
          k = `${nxt[0]},${nxt[1]}`;
          if (k === k0) break;
        }
        if (ring.length >= 4) rings.push(ring); // collinear points stay: they may be junctions
      }
    }
    const up = rings.map((r) => r.map(([x, y]) => [x, -y]));
    result.set(c, ringsToPolygons(up).map((poly) => poly.map((r) => r.map(([x, y]) => [x, -y === 0 ? 0 : -y]))));
  }
  return result;
}
