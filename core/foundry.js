// A frame of a map as a Foundry VTT scene description (core/ofm-scene.js): buildings' outlines
// and city walls as walls, gates as doors (and doors where a street runs into a building), the
// water's edge as walls that stop feet but not eyes, torches at the gates, fields, woods, water
// and streets for the drawn background, places named in notes. Pure: no DOM, no MapLibre.
//
// The frame is a lon/lat box, projected as the map shows it (Web Mercator, scaled to metres at
// the frame's middle), so the map's own picture of that box lies exactly under the walls. The
// grid's square is the smallest of 5 ft, 3, 5, 10, 25, 50, 100, 250, 500 m (… 10 km) that keeps the
// scene within MAX_SQUARES a side: 5-foot squares for a street, larger for a town or a region.

import { activeAt } from './time.js';
import { SCENE_FORMAT, mergeWalls, r3 } from './ofm-scene.js';

export const MAX_SQUARES = 160;
export const SCALES = [{ distance: 5, units: 'ft', m: 1.524 }, ...[3, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000].map((m) => ({ distance: m, units: 'm', m }))];
export const DOOR_M = 1.2; // a door cut where a street meets a building
export const GATE_M = 4; // a city gate's opening
const R_EARTH = 6378137;

export const LIGHTS = {
  torch: { bright_m: 6, dim_m: 12, color: '#ff9b40', kind: 'torch' },
  lantern: { bright_m: 4.5, dim_m: 9, color: '#ffd08a', kind: 'lantern' },
};

const merc = (lat) => R_EARTH * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/** The frame's size in metres and the scale that fits it. */
export function frameScale(bbox, scale = null) {
  const [w, s, e, n] = bbox;
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180); // Mercator metres → ground metres here
  const widthM = (((e - w) * Math.PI) / 180) * R_EARTH * k;
  const heightM = (merc(n) - merc(s)) * k;
  const pick = scale ?? SCALES.find((c) => Math.max(widthM, heightM) / c.m <= MAX_SQUARES) ?? SCALES.at(-1);
  return { widthM, heightM, k, scale: pick, size: [r3(widthM / pick.m), r3(heightM / pick.m)] };
}

// The rectangle's lines clipped (Liang-Barsky), in grid units.
function clipSeg(a, b, W, H) {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0]], [dx, W - a[0]], [-dy, a[1]], [dy, H - a[1]]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
}

// A ring clipped to the rectangle (Sutherland-Hodgman).
function clipRing(ring, W, H) {
  let pts = ring;
  const edges = [[(p) => p[0] >= 0, (a, b) => [0, a[1] + ((b[1] - a[1]) * (0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= W, (a, b) => [W, a[1] + ((b[1] - a[1]) * (W - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= 0, (a, b) => [a[0] + ((b[0] - a[0]) * (0 - a[1])) / (b[1] - a[1]), 0]],
    [(p) => p[1] <= H, (a, b) => [a[0] + ((b[0] - a[0]) * (H - a[1])) / (b[1] - a[1]), H]]];
  for (const [inside, cut] of edges) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (inside(b)) { if (!inside(a)) out.push(cut(a, b)); out.push(b); } else if (inside(a)) out.push(cut(a, b));
    }
    pts = out;
    if (!pts.length) break;
  }
  return pts.length >= 3 ? pts : null;
}

// Where segment ab crosses segment cd: the fraction along ab, or null.
function cross(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

// Cuts openings (fractions [from, to] along it) out of a segment: the pieces left, and the openings.
function cutSegment(a, b, holes) {
  const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const hs = holes.map(([x, y]) => [Math.max(0, x), Math.min(1, y)]).filter(([x, y]) => y > x).sort((p, q) => p[0] - q[0]);
  const keep = [], open = [];
  let t = 0;
  for (const [x, y] of hs) {
    if (x > t) keep.push([at(t), at(x)]);
    open.push([at(Math.max(x, t)), at(y)]);
    t = Math.max(t, y);
  }
  if (t < 1) keep.push([at(t), at(1)]);
  return { keep, open };
}

const rings = (g) => (g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : []);
const outers = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);
const lines = (g) => (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'Polygon' || g.type === 'MultiPolygon' ? rings(g) : []);

/** What a feature is, for the scene. */
export function roleOf(p = {}, layer = '') {
  if (p.building || layer === 'buildings') return 'building';
  if (p.barrier === 'city_wall' || p.barrier === 'wall' || layer === 'walls') return 'wall';
  if (p.historic === 'city_gate' || p.barrier === 'gate') return 'gate';
  if (p.natural === 'water' || p.waterway === 'riverbank' || layer === 'oceans' || (layer === 'water' && !p.waterway)) return 'water';
  if (p.waterway || layer === 'rivers') return 'river';
  if (p.highway || layer === 'roads') return 'road';
  if (p.natural === 'wood' || p.landuse === 'forest' || layer === 'forests') return 'forest';
  if (p.landuse === 'farmland' || p.landuse === 'meadow') return 'field';
  if (p.leisure === 'garden' || p.leisure === 'park' || p.landuse === 'grass') return 'grass';
  if (p.place === 'square' || p.highway === 'pedestrian') return 'plaza';
  if (layer === 'land') return 'land';
  return null;
}

const ROAD_M = { motorway: 12, trunk: 10, primary: 8, secondary: 7, tertiary: 6, residential: 5, unclassified: 5, pedestrian: 6, living_street: 4, service: 3, footway: 2, path: 1.5, track: 3 };

/**
 * The scene description of a frame of a map.
 * @param world  a World (core/world.js): its layers' feature collections
 * @param opts   { bbox: [w, s, e, n], date (a decimal year, or null for every date), scale (one
 *               of SCALES, else the one that fits), title, link }
 */
export function toFoundryScene(world, { bbox, date = null, scale = null, title = null, link = null } = {}) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !(bbox[0] < bbox[2] && bbox[1] < bbox[3])) throw new Error('No frame to export.');
  const F = frameScale(bbox, scale);
  const [W, H] = F.size;
  if (W > 400 || H > 400) throw new Error('The frame is too large for a scene.');
  const [w0, , , n0] = bbox;
  const mPerUnit = F.scale.m;
  const yN = merc(n0);
  const P = ([lon, lat]) => [((((lon - w0) * Math.PI) / 180) * R_EARTH * F.k) / mPerUnit, ((yN - merc(lat)) * F.k) / mPerUnit];
  const inFrame = ([x, y]) => x >= 0 && y >= 0 && x <= W && y <= H;

  const floors = [], lineList = [], walls = [], lights = [], props = [], notes = [];
  const buildings = [], streets = [], cityWalls = [], gates = [];
  const layerOrder = ['land', 'landuse', 'boundaries', 'biomes', 'forests', 'oceans', 'water', 'rivers', 'roads', 'buildings', 'walls', 'places', 'locations'];
  const names = [...world.layers.keys()].sort((a, b) => (layerOrder.indexOf(a) + 99) % 99 - (layerOrder.indexOf(b) + 99) % 99);
  for (const name of names) {
    if (name === 'contours' || name === 'regions' || name === 'nobility') continue;
    for (const f of world.layers.get(name).fc.features || []) {
      if (!f?.geometry || (date !== null && !activeAt(f.properties || {}, date))) continue;
      const p = f.properties || {};
      const role = roleOf(p, name);
      const g = f.geometry;
      if (g.type === 'Point') {
        const pt = P(g.coordinates);
        if (!inFrame(pt)) continue;
        if (role === 'gate') gates.push({ pt, name: p.name });
        if (p.man_made === 'tower') props.push({ x: r3(pt[0]), y: r3(pt[1]), w: 4 / mPerUnit, h: 4 / mPerUnit, rot: 0, kind: 'tower' });
        if (p.name) notes.push({ x: r3(pt[0]), y: r3(pt[1]), text: String(p.name) });
        continue;
      }
      if (role === 'building') {
        for (const poly of outers(g)) {
          const ring = poly[0].map(P);
          buildings.push(poly.map((r) => r.map(P)));
          const c = clipRing(ring, W, H);
          if (c) floors.push({ role: 'stone', poly: c.map(([x, y]) => [r3(x), r3(y)]) });
        }
      } else if (role === 'wall') {
        for (const l of lines(g)) cityWalls.push(l.map(P));
      } else if (role === 'road' || role === 'river') {
        for (const l of lines(g)) {
          const pts = l.map(P);
          if (role === 'road') streets.push(pts);
          const widthM = role === 'river' ? 6 : ROAD_M[p.highway] ?? 4;
          for (let i = 0; i + 1 < pts.length; i++) {
            const s = clipSeg(pts[i], pts[i + 1], W, H);
            if (s) lineList.push({ role: role === 'road' ? 'road' : 'river', pts: s.map(([x, y]) => [r3(x), r3(y)]), width: r3(Math.max(0.15, widthM / mPerUnit)) });
          }
        }
      } else if (role) {
        const floorRole = { water: 'water', forest: 'forest', field: 'field', grass: 'grass', plaza: 'plaza', land: 'grass' }[role];
        for (const poly of outers(g)) {
          const c = clipRing(poly[0].map(P), W, H);
          if (c) floors.push({ role: floorRole, poly: c.map(([x, y]) => [r3(x), r3(y)]) });
          if (role === 'water') {
            for (const r of poly) {
              const pts = r.map(P);
              for (let i = 0; i + 1 < pts.length; i++) {
                const s = clipSeg(pts[i], pts[i + 1], W, H);
                if (s) walls.push({ c: [...s[0], ...s[1]].map(r3), kind: 'water' });
              }
            }
          }
        }
      }
    }
  }

  // Buildings: their outlines, with a door where a street runs into them.
  const doorT = DOOR_M / mPerUnit;
  for (const poly of buildings) {
    for (const ring of poly) {
      for (let i = 0; i + 1 < ring.length; i++) {
        const a = ring[i], b = ring[i + 1];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!len) continue;
        const holes = [];
        for (const st of streets) for (let j = 0; j + 1 < st.length; j++) {
          const t = cross(a, b, st[j], st[j + 1]);
          if (t !== null) holes.push([t - doorT / 2 / len, t + doorT / 2 / len]);
        }
        const { keep, open } = cutSegment(a, b, holes);
        for (const [p, q] of keep) { const s = clipSeg(p, q, W, H); if (s) walls.push({ c: [...s[0], ...s[1]].map(r3), kind: 'wall' }); }
        for (const [p, q] of open) { const s = clipSeg(p, q, W, H); if (s) walls.push({ c: [...s[0], ...s[1]].map(r3), kind: 'door' }); }
      }
    }
  }
  // City walls: a gate where a gate point sits on them (or a street passes through), torches by it.
  const gateT = GATE_M / mPerUnit;
  for (const wl of cityWalls) {
    for (let i = 0; i + 1 < wl.length; i++) {
      const a = wl[i], b = wl[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!len) continue;
      const holes = [];
      for (const g of gates) {
        const t = ((g.pt[0] - a[0]) * (b[0] - a[0]) + (g.pt[1] - a[1]) * (b[1] - a[1])) / (len * len);
        const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        if (t >= -0.01 && t <= 1.01 && Math.hypot(q[0] - g.pt[0], q[1] - g.pt[1]) * mPerUnit < 3) holes.push([t - gateT / 2 / len, t + gateT / 2 / len]);
      }
      for (const st of streets) for (let j = 0; j + 1 < st.length; j++) {
        const t = cross(a, b, st[j], st[j + 1]);
        if (t !== null && !holes.some(([x, y]) => t >= x && t <= y)) holes.push([t - gateT / 2 / len, t + gateT / 2 / len]);
      }
      const { keep, open } = cutSegment(a, b, holes);
      for (const [p, q] of keep) { const s = clipSeg(p, q, W, H); if (s) walls.push({ c: [...s[0], ...s[1]].map(r3), kind: 'wall' }); }
      for (const [p, q] of open) {
        const s = clipSeg(p, q, W, H);
        if (!s) continue;
        walls.push({ c: [...s[0], ...s[1]].map(r3), kind: 'door' });
        const mid = [(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2];
        lights.push({ x: r3(mid[0]), y: r3(mid[1]), ...LIGHTS.torch });
      }
    }
  }

  return {
    format: SCENE_FORMAT,
    source: 'cartiglio',
    title: title || world.manifest?.name || 'Cartiglio map',
    ref: bbox.map((v) => Math.round(v * 1e6) / 1e6).join(','),
    link,
    grid: { type: 'square', distance: F.scale.distance, units: F.scale.units },
    size: F.size,
    bbox,
    date,
    ground: world.kind === 'historical' ? 'earth' : 'grass',
    floors,
    lines: lineList,
    walls: mergeWalls(walls),
    lights,
    props,
    notes,
  };
}
