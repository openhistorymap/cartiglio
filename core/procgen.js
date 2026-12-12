// Procedural helpers. Each one turns painted rasters or a click into ordinary vector features that
// can then be edited like any other; none of them runs unless asked. Deterministic: same inputs and
// seed, same features, same ids.
import { isoPolygons, classPolygons } from './marching.js';
import { blur, toGrid, toLonLat, rasterizePolygons, walkLine, cellMeters, makeGrid } from './grid.js';
import { hashInts, hashString, unit, seedOf } from './prng.js';
import { chaikin, simplifyLine, mapArcs, ringArea, keyOf, projectOnSegment } from './topology.js';
import { flowPath, lineCells } from './dem.js';
import { roundNum } from './format.js';
import { derivedId } from './ids.js';
import { turf } from './libs.js';

const roundRing = (r, p) => r.map((c) => [roundNum(c[0], p), roundNum(c[1], p)]);
const closeRing = (r) => { const a = r[0], b = r[r.length - 1]; return a[0] === b[0] && a[1] === b[1] ? r : r.concat([[a[0], a[1]]]); };

// ---- coastline -------------------------------------------------------------------------------

// Midpoint displacement keyed by the segment's end points, so a segment is always displaced the
// same way whatever ring or start it belongs to.
function fractalize(ring, seed, roughness, levels) {
  let pts = ring.slice(0, -1);
  for (let lv = 0; lv < levels; lv++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      out.push(a);
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.35) continue;
      const ka = hashString(a[0].toFixed(4) + ',' + a[1].toFixed(4)), kb = hashString(b[0].toFixed(4) + ',' + b[1].toFixed(4));
      const r = unit(hashInts(seed, Math.min(ka, kb), Math.max(ka, kb), lv)) * 2 - 1;
      const sgn = ka < kb ? 1 : -1;
      const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
      const d = r * sgn * roughness * 0.22 * L;
      out.push([(a[0] + b[0]) / 2 + nx * d, (a[1] + b[1]) / 2 + ny * d]);
    }
    pts = out;
  }
  pts.push(pts[0]);
  return pts;
}

// Painted land (0..1 raster on `grid`) → land polygons, an ocean polygon sharing every coastline
// vertex, and lakes (water painted inside land).
export function coastFromMask(mask, grid, { seed = 1, roughness = 0.5, levels = 3, precision = 6, minCells = 3 } = {}) {
  const s = seedOf(seed);
  const W = grid.width, H = grid.height;
  const m = blur(mask, W, H, 1, 1);
  const polys = isoPolygons(m, W, H, 0.5);
  const land = [], lakes = [];
  const holesForOcean = [];
  polys.forEach((rings) => {
    const area = Math.abs(ringArea(rings[0]));
    if (area < minCells) return;
    const out = rings.map((r, k) => {
      if (k > 0 && Math.abs(ringArea(r)) < minCells) return null;
      const simple = simplifyLine(r, 0.6);
      const fr = fractalize(simple.length >= 4 ? simple : r, s, roughness, levels);
      return closeRing(roundRing(fr.map(([x, y]) => toLonLat(grid, x, y)), precision));
    }).filter(Boolean);
    // isoPolygons returns y-down rings; in lon/lat (y up) outers must be counter-clockwise
    const fixed = out.map((r, k) => {
      const a = ringArea(r);
      return (k === 0 ? a < 0 : a > 0) ? r.slice().reverse() : r;
    });
    land.push(fixed);
  });
  // deterministic order: by the outer ring's first vertex
  land.sort((a, b) => a[0][0][0] - b[0][0][0] || a[0][0][1] - b[0][0][1]);
  const landFeatures = land.map((rings, i) => ({
    type: 'Feature', id: derivedId('l', s, 'land', i, rings[0][0].join(',')),
    properties: { place: 'island' }, geometry: { type: 'Polygon', coordinates: rings },
  }));
  land.forEach((rings, i) => {
    holesForOcean.push(rings[0].slice().reverse());
    rings.slice(1).forEach((h, k) => lakes.push({
      type: 'Feature', id: derivedId('w', s, 'lake', i, k, h[0].join(',')),
      properties: { natural: 'water', water: 'lake', class: 'lake' }, geometry: { type: 'Polygon', coordinates: [h.slice().reverse()] },
    }));
  });
  const p = precision;
  const [w, so, e, n] = [grid.west - grid.dx, grid.south - grid.dy, grid.east + grid.dx, grid.north + grid.dy].map((v) => roundNum(v, p));
  const ocean = {
    type: 'Feature', id: derivedId('o', s, 'ocean'),
    properties: { natural: 'water', water: 'sea', class: 'ocean' },
    geometry: { type: 'Polygon', coordinates: [[[w, so], [e, so], [e, n], [w, n], [w, so]], ...holesForOcean] },
  };
  return { land: landFeatures, ocean, lakes };
}

// ---- biomes and forests ----------------------------------------------------------------------

export const BIOMES = [
  { key: 'glacier', tags: { natural: 'glacier' }, color: '#f4f6f6' },
  { key: 'tundra', tags: { natural: 'heath', biome: 'tundra' }, color: '#b9b9a0' },
  { key: 'taiga', tags: { natural: 'wood', leaf_type: 'needleleaved', biome: 'taiga' }, color: '#5f7d5a' },
  { key: 'steppe', tags: { natural: 'grassland', biome: 'steppe' }, color: '#c9c189' },
  { key: 'grassland', tags: { natural: 'grassland', biome: 'temperate_grassland' }, color: '#b5c77d' },
  { key: 'shrubland', tags: { natural: 'scrub', biome: 'shrubland' }, color: '#a9a86a' },
  { key: 'temperate_forest', tags: { natural: 'wood', leaf_type: 'broadleaved', biome: 'temperate_forest' }, color: '#6f9a5a' },
  { key: 'temperate_rainforest', tags: { natural: 'wood', leaf_type: 'mixed', biome: 'temperate_rainforest' }, color: '#4b7d4f' },
  { key: 'desert', tags: { natural: 'sand', biome: 'desert' }, color: '#e3cf98' },
  { key: 'savanna', tags: { natural: 'grassland', biome: 'savanna' }, color: '#cdbb6a' },
  { key: 'tropical_seasonal_forest', tags: { natural: 'wood', biome: 'tropical_seasonal_forest' }, color: '#6c9a3f' },
  { key: 'tropical_rainforest', tags: { natural: 'wood', biome: 'tropical_rainforest' }, color: '#2f7a3b' },
];
const B = Object.fromEntries(BIOMES.map((b, i) => [b.key, i]));

// rain and warmth are 0..1; elevation in metres.
export function classifyBiome(rain, warmth, ele = 0, { snowline = 2600 } = {}) {
  const T = -8 + warmth * 36 - (6.5 * Math.max(0, ele)) / 1000;
  const P = rain * 3500;
  if (ele > snowline || T < -5) return B.glacier;
  if (T < 2) return B.tundra;
  if (T < 8) return P < 350 ? B.steppe : B.taiga;
  if (T < 18) {
    if (P < 300) return B.desert;
    if (P < 700) return B.grassland;
    if (P < 1000 && T > 14) return B.shrubland;
    return P < 2200 ? B.temperate_forest : B.temperate_rainforest;
  }
  if (P < 350) return B.desert;
  if (P < 1000) return B.savanna;
  return P < 2200 ? B.tropical_seasonal_forest : B.tropical_rainforest;
}

function majority(classes, W, H, passes, skip) {
  let src = classes;
  for (let p = 0; p < passes; p++) {
    const out = Int32Array.from(src);
    const count = new Map();
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const c0 = src[j * W + i];
        if (c0 === skip) continue;
        count.clear();
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
          const c = src[jj * W + ii];
          if (c !== skip) count.set(c, (count.get(c) || 0) + 1);
        }
        let best = c0, bn = count.get(c0) || 0;
        for (const [c, n] of [...count].sort((a, b) => a[0] - b[0])) if (n > bn) { best = c; bn = n; }
        out[j * W + i] = best;
      }
    }
    src = out;
  }
  return src;
}

// Class raster → features with shared, smoothed edges (smoothing is done per arc, so neighbours
// stay glued), optionally clipped to the land polygons.
function classFeatures(classes, grid, { tagsFor, idPrefix, seed, precision, skip = -1, clipTo, smooth = 2 }) {
  const polys = classPolygons(classes, grid.width, grid.height, skip);
  let feats = [];
  for (const c of [...polys.keys()].sort((a, b) => a - b)) {
    polys.get(c).forEach((rings, k) => {
      const ll = rings.map((r) => r.map(([x, y]) => toLonLat(grid, x, y)));
      feats.push({ type: 'Feature', id: derivedId(idPrefix, seed, c, k, ll[0][0].map((v) => v.toFixed(5)).join(',')), properties: { ...tagsFor(c) }, geometry: { type: 'Polygon', coordinates: ll } });
    });
  }
  const tol = Math.min(grid.dx, grid.dy) * 0.01;
  feats = mapArcs(feats, (a, closed) => {
    const s = simplifyLine(a, tol);
    return chaikin(closed && s.length < 4 ? a : s, smooth, closed);
  }, { precision: 9 });
  if (clipTo && clipTo.length) {
    const T = turf();
    const landU = clipTo.length === 1 ? clipTo[0] : T.union(T.featureCollection(clipTo));
    feats = feats.map((f) => {
      const x = T.intersect(T.featureCollection([f, landU]));
      return x ? { ...f, geometry: x.geometry } : null;
    }).filter(Boolean);
  }
  return feats.map((f) => ({ ...f, geometry: roundGeom(f.geometry, precision) }));
}

function roundGeom(g, p) {
  if (g.type === 'Polygon') return { type: 'Polygon', coordinates: g.coordinates.map((r) => closeRing(roundRing(r, p))) };
  if (g.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: g.coordinates.map((pl) => pl.map((r) => closeRing(roundRing(r, p)))) };
  return g;
}

// rain, warmth: 0..1 rasters on `grid`; land: Uint8 mask on the grid; dem: metres on the grid (or
// null). Returns biome polygon features with OSM-style tags.
export function biomesFromClimate({ grid, rain, warmth, land, dem, seed = 1, precision = 6, snowline = 2600, landFeatures, smoothPasses = 2 }) {
  const W = grid.width, H = grid.height;
  const cls = new Int32Array(W * H).fill(-1);
  for (let i = 0; i < W * H; i++) if (land[i]) cls[i] = classifyBiome(rain[i], warmth[i], dem ? dem[i] : 0, { snowline });
  const smoothCls = majority(cls, W, H, smoothPasses, -1);
  return classFeatures(smoothCls, grid, {
    tagsFor: (c) => ({ ...BIOMES[c].tags }), idPrefix: 'b', seed: seedOf(seed), precision, clipTo: landFeatures,
  });
}

export function forestsFromDensity({ grid, density, land, seed = 1, precision = 6, threshold = 0.5, landFeatures }) {
  const W = grid.width, H = grid.height;
  const d = blur(density, W, H, 1, 1);
  const cls = new Int32Array(W * H).fill(-1);
  for (let i = 0; i < W * H; i++) if (land[i] && d[i] >= threshold) cls[i] = d[i] >= 0.8 ? 1 : 0;
  const smoothCls = majority(cls, W, H, 1, -1);
  return classFeatures(smoothCls, grid, {
    tagsFor: (c) => ({ natural: 'wood', 'wood:density': c === 1 ? 'dense' : 'open' }), idPrefix: 'v', seed: seedOf(seed), precision, clipTo: landFeatures,
  });
}

// ---- rivers ----------------------------------------------------------------------------------

const lineLengthKm = (coords) => {
  let s = 0;
  for (let i = 1; i < coords.length; i++) {
    const k = Math.cos(((coords[i][1] + coords[i - 1][1]) / 2) * Math.PI / 180);
    s += Math.hypot((coords[i][0] - coords[i - 1][0]) * k, coords[i][1] - coords[i - 1][1]) * 111.195;
  }
  return s;
};

// Split a line feature at vertex index k (0 < k < n-1): the upstream part keeps the id.
export function splitRiver(f, k, newId) {
  const c = f.geometry.coordinates;
  const up = { ...f, properties: { ...f.properties, downstream: newId }, geometry: { type: 'LineString', coordinates: c.slice(0, k + 1) } };
  const down = { ...f, id: newId, properties: { ...f.properties }, geometry: { type: 'LineString', coordinates: c.slice(k) } };
  if (f.properties.downstream === undefined) delete down.properties.downstream;
  return [up, down];
}

// Widths from the upstream length (km) of each reach: a directed network through "downstream".
export function riverWidths(rivers) {
  const byId = new Map(rivers.map((r) => [r.id, r]));
  const up = new Map(rivers.map((r) => [r.id, lineLengthKm(r.geometry.coordinates)]));
  const order = [];
  const seen = new Set();
  const visit = (r) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    for (const s of rivers) if (s.properties.downstream === r.id) visit(s);
    order.push(r);
  };
  rivers.forEach(visit);
  const total = new Map();
  for (const r of order) {
    let t = up.get(r.id);
    for (const s of rivers) if (s.properties.downstream === r.id) t += total.get(s.id) || 0;
    total.set(r.id, t);
  }
  return rivers.map((r) => {
    const km = total.get(r.id) || 0;
    const width = Math.round((2 + 3.2 * Math.sqrt(km)) * 10) / 10;
    return { ...r, properties: { ...r.properties, waterway: km > 12 ? 'river' : 'stream', width } };
  });
}

// Drop a spring at lon/lat: trace the water downhill on the DEM to the sea, a lake, the map edge or
// another river, smooth it, join it to the river it meets (splitting that river at the junction),
// cut it into reaches so it can widen, and recompute widths. Returns the new rivers array.
export function springRiver({ grid, dem, land, lakeId, rivers = [], lon, lat, seed = 1, precision = 6, date }) {
  const W = grid.width, H = grid.height;
  const [x, y] = toGrid(grid, lon, lat);
  const i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= W || j >= H) throw new Error('the spring is outside the terrain grid');
  const start = j * W + i;
  if (!land[start]) throw new Error('the spring is in the sea');
  const owner = new Int32Array(W * H).fill(-1);
  rivers.forEach((r, k) => walkLine(grid, r.geometry.coordinates, (ii, jj) => { owner[jj * W + ii] = k; }));
  const path = flowPath(grid, dem, land, start, { lakeId, stop: (c) => owner[c] >= 0 });
  if (path.length < 3) throw new Error('the spring is too close to the sea or a river');
  let coords = path.map((c) => toLonLat(grid, (c % W) + 0.5, ((c / W) | 0) + 0.5));
  coords[0] = [lon, lat];
  const last = path[path.length - 1];
  let out = rivers.slice();
  let downstream = null;
  if (owner[last] >= 0) {
    // join: the nearest point on that river becomes a shared vertex
    const k = owner[last];
    const rc = rivers[k].geometry.coordinates.slice();
    const p = coords[coords.length - 1];
    let best = null;
    for (let q = 0; q + 1 < rc.length; q++) {
      const pr = projectOnSegment(p, rc[q], rc[q + 1]);
      const d = Math.hypot(pr.point[0] - p[0], pr.point[1] - p[1]);
      if (!best || d < best.d) best = { d, q, t: pr.t, point: pr.point };
    }
    let at;
    const jp = best.point.map((v) => roundNum(v, precision));
    if (best.t <= 0.02) at = best.q; else if (best.t >= 0.98) at = best.q + 1;
    else { rc.splice(best.q + 1, 0, jp); at = best.q + 1; }
    const jpt = rc[at];
    coords[coords.length - 1] = jpt;
    if (at > 0 && at < rc.length - 1) {
      const nid = derivedId('r', seedOf(seed), rivers[k].id, 'reach', at);
      const [u, dn] = splitRiver({ ...rivers[k], geometry: { type: 'LineString', coordinates: rc } }, at, nid);
      out.splice(k, 1, u, dn);
      downstream = nid;
    } else if (at === rc.length - 1) downstream = rivers[k].properties.downstream ?? null;
    else downstream = rivers[k].id;
  }
  // smooth, keeping the ends, then simplify a little
  const cellDeg = Math.min(grid.dx, grid.dy);
  coords = simplifyLine(chaikin(coords, 2, false), cellDeg * 0.25).map((c) => [roundNum(c[0], precision), roundNum(c[1], precision)]);
  const id0 = derivedId('r', seedOf(seed), 'spring', lon.toFixed(6), lat.toFixed(6));
  const props = { waterway: 'stream' };
  if (date) props.start_date = date;
  // reaches: up to three, so the river widens on its way down
  const n = coords.length, parts = n >= 12 ? 3 : n >= 7 ? 2 : 1;
  const cuts = [0];
  for (let p = 1; p < parts; p++) cuts.push(Math.round((p * (n - 1)) / parts));
  cuts.push(n - 1);
  const reaches = [];
  for (let p = 0; p < parts; p++) {
    reaches.push({ type: 'Feature', id: p === 0 ? id0 : derivedId('r', id0, 'reach', p), properties: { ...props }, geometry: { type: 'LineString', coordinates: coords.slice(cuts[p], cuts[p + 1] + 1) } });
  }
  reaches.forEach((r, p) => {
    const ds = p + 1 < reaches.length ? reaches[p + 1].id : downstream;
    if (ds) r.properties.downstream = ds;
  });
  const mouth = !land[last] ? 'sea' : lakeId && lakeId[last] >= 0 ? 'lake' : owner[last] >= 0 ? 'river' : 'edge';
  out = riverWidths(out.concat(reaches));
  return { rivers: out, created: reaches.map((r) => r.id), mouth };
}

// ---- roads -------------------------------------------------------------------------------------

// Least-cost route between two points over the DEM: steep slopes cost more, the sea is closed,
// crossing a river costs a bridge. Returns LineString coordinates from `a` to `b`, exactly.
export function routeRoad({ grid, dem, land, riverMask, a, b, slopeWeight = 25, bridgeCost = 8, precision = 6 }) {
  const W = grid.width, H = grid.height;
  const { mx, my } = cellMeters(grid);
  const cellOf = (p) => { const [x, y] = toGrid(grid, p[0], p[1]); return Math.min(H - 1, Math.max(0, Math.floor(y))) * W + Math.min(W - 1, Math.max(0, Math.floor(x))); };
  const s = cellOf(a), t = cellOf(b);
  const g = new Float64Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1);
  const open = [];
  const push = (f, c) => { open.push([f, c]); let i = open.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (open[p][0] > open[i][0] || (open[p][0] === open[i][0] && open[p][1] > open[i][1])) { [open[p], open[i]] = [open[i], open[p]]; i = p; } else break; } };
  const pop = () => { const top = open[0], last = open.pop(); if (open.length) { open[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; const lt = (x, y) => open[x][0] < open[y][0] || (open[x][0] === open[y][0] && open[x][1] < open[y][1]); if (l < open.length && lt(l, m)) m = l; if (r < open.length && lt(r, m)) m = r; if (m === i) break; [open[m], open[i]] = [open[i], open[m]]; i = m; } } return top; };
  const tx = t % W, ty = (t / W) | 0;
  const hfun = (c) => Math.hypot(((c % W) - tx) * mx, (((c / W) | 0) - ty) * my);
  g[s] = 0; push(hfun(s), s);
  const N8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  let iter = 0;
  while (open.length && iter++ < W * H * 4) {
    const [, c] = pop();
    if (c === t) break;
    const ci = c % W, cj = (c / W) | 0;
    for (const [di, dj] of N8) {
      const ii = ci + di, jj = cj + dj;
      if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
      const n = jj * W + ii;
      if (!land[n] && n !== t) continue;
      const dist = Math.hypot(di * mx, dj * my);
      const slope = Math.abs(dem[n] - dem[c]) / dist;
      let cost = dist * (1 + slopeWeight * slope * slope * 100);
      if (riverMask && riverMask[n] && !riverMask[c]) cost += bridgeCost * dist;
      const ng = g[c] + cost;
      if (ng < g[n]) { g[n] = ng; from[n] = c; push(ng + hfun(n), n); }
    }
  }
  if (from[t] < 0 && s !== t) return null;
  const cells = [];
  for (let c = t; c >= 0; c = from[c]) { cells.push(c); if (c === s) break; }
  cells.reverse();
  let coords = cells.map((c) => toLonLat(grid, (c % W) + 0.5, ((c / W) | 0) + 0.5));
  coords[0] = a; coords[coords.length - 1] = b;
  coords = simplifyLine(chaikin(coords, 2, false), Math.min(grid.dx, grid.dy) * 0.3);
  coords[0] = a; coords[coords.length - 1] = b;
  return coords.map((c) => [roundNum(c[0], precision), roundNum(c[1], precision)]);
}

// A raster of the cells rivers pass through (for bridges and springs).
export function riverMaskOf(grid, rivers) {
  const m = new Uint8Array(grid.width * grid.height);
  for (const r of rivers) walkLine(grid, r.geometry.coordinates, (i, j) => { m[j * grid.width + i] = 1; });
  return m;
}

export { makeGrid, rasterizePolygons, lineCells };
