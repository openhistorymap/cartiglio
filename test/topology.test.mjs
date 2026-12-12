import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTopology, assemble, keyOf, tJunctions, mapArcs, chaikin } from '../core/topology.js';
import { Topo } from '../core/edit.js';
import { History } from '../core/history.js';
import { World } from '../core/world.js';
import { classPolygons } from '../core/marching.js';

const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];

function twoRegions() {
  const w = new World();
  w.kind = 'fantasy';
  w.manifest = { precision: 6, helpers: {} };
  w.layers.set('regions', { name: 'regions', path: 'regions.geojson', dirty: false, fc: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'A', properties: { name: 'A' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 0.5], [1, 1], [0, 1], [0, 0]]] } },
    { type: 'Feature', id: 'B', properties: { name: 'B' }, geometry: { type: 'Polygon', coordinates: [[[1, 0], [2, 0], [2, 1], [1, 1], [1, 0.5], [1, 0]]] } },
  ] } });
  return w;
}

// the coordinates of the edge two polygons share, as a set of keys
const sharedKeys = (fa, fb) => {
  const ka = new Set(fa.geometry.coordinates[0].map((p) => keyOf(p, 6)));
  return fb.geometry.coordinates[0].slice(0, -1).map((p) => keyOf(p, 6)).filter((k) => ka.has(k));
};

test('buildTopology finds the shared border once, used in both directions', () => {
  const w = twoRegions();
  const t = buildTopology(w.features('regions'), { precision: 6 });
  const refsA = t.refs[0][0].arcs, refsB = t.refs[1][0].arcs;
  const shared = refsA.map((r) => (r < 0 ? ~r : r)).filter((a) => refsB.map((r) => (r < 0 ? ~r : r)).includes(a));
  assert.equal(shared.length, 1, 'one shared arc');
  assert.equal(t.arcs[shared[0]].length, 3, 'with the middle vertex');
  const back = assemble(w.features('regions'), t);
  for (let i = 0; i < 2; i++) {
    const a = back[i].geometry.coordinates[0].map((p) => keyOf(p, 6)).slice(0, -1).sort();
    const b = w.features('regions')[i].geometry.coordinates[0].map((p) => keyOf(p, 6)).slice(0, -1).sort();
    assert.deepEqual(a, b, 'assembling gives the same rings');
  }
});

test('shared edges stay shared after moving, inserting and deleting vertices, and undo restores them', () => {
  const w = twoRegions();
  const topo = new Topo(w);
  const h = new History(w);
  h.begin('move');
  topo.moveVertex(keyOf([1, 0.5], 6), [1.2, 0.55], { history: h });
  h.commit();
  let [A, B] = w.features('regions');
  assert.deepEqual(sharedKeys(A, B).sort(), [keyOf([1, 0], 6), keyOf([1.2, 0.55], 6), keyOf([1, 1], 6)].sort());
  topo.insertVertex(keyOf([1.2, 0.55], 6), keyOf([1, 1], 6), [1.1, 0.8]);
  [A, B] = w.features('regions');
  assert.equal(sharedKeys(A, B).length, 4);
  assert.equal(tJunctions(w.features('regions'), { precision: 6 }).length, 0);
  const del = topo.deleteVertex(keyOf([1.1, 0.8], 6));
  assert.ok(del.ok);
  [A, B] = w.features('regions');
  assert.equal(sharedKeys(A, B).length, 3);
  // ring vertices of both stay closed
  for (const f of [A, B]) { const r = f.geometry.coordinates[0]; assert.deepEqual(r[0], r[r.length - 1]); }
  h.undo();
  [A, B] = w.features('regions');
  assert.ok(sharedKeys(A, B).includes(keyOf([1, 0.5], 6)), 'undo puts the vertex back for both');
});

test('moving a ring start vertex keeps the ring closed for both neighbours', () => {
  const w = twoRegions();
  new Topo(w).moveVertex(keyOf([1, 0], 6), [1.05, -0.1]);
  for (const f of w.features('regions')) {
    const r = f.geometry.coordinates[0];
    assert.deepEqual(r[0], r[r.length - 1]);
    assert.ok(r.some((p) => p[0] === 1.05 && p[1] === -0.1));
  }
});

test('a new polygon is clipped by its neighbours and noded onto them: no overlap, no T-junction', () => {
  const w = twoRegions();
  const topo = new Topo(w);
  const [c] = topo.addPolygon('regions', sq(0.5, 0.5, 2.5, 2), { id: 'C', properties: { name: 'C' } });
  assert.ok(c);
  const T = globalThis.turf;
  for (const f of w.features('regions').slice(0, 2)) {
    const x = T.intersect(T.featureCollection([f, c]));
    assert.ok(!x || T.area(x) < 1, `no overlap with ${f.id}`);
  }
  assert.equal(tJunctions(w.features('regions'), { precision: 6 }).length, 0, 'every shared stretch has the same vertices');
  const t = buildTopology(w.features('regions'), { precision: 6 });
  const used = new Map();
  t.refs.forEach((parts) => parts.forEach((p) => p.arcs.forEach((r) => { const a = r < 0 ? ~r : r; used.set(a, (used.get(a) || 0) + 1); })));
  assert.ok([...used.values()].filter((n) => n === 2).length >= 2, 'C shares arcs with A and B');
});

test('class polygons share every edge, and arc smoothing keeps them glued', () => {
  const W = 12, H = 10;
  const cls = new Int32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) cls[j * W + i] = i < 4 ? 0 : j < 5 ? 1 : (i + j) % 7 === 0 ? 0 : 2;
  const polys = classPolygons(cls, W, H);
  let feats = [];
  for (const [c, ps] of polys) ps.forEach((rings, k) => feats.push({ type: 'Feature', id: `${c}-${k}`, properties: {}, geometry: { type: 'Polygon', coordinates: rings } }));
  // total area equals the grid
  const area = feats.reduce((a, f) => a + f.geometry.coordinates.reduce((s, r, i) => { let t = 0; for (let q = 0; q < r.length - 1; q++) t += r[q][0] * r[q + 1][1] - r[q + 1][0] * r[q][1]; return s + Math.abs(t / 2) * (i ? -1 : 1); }, 0), 0);
  assert.equal(area, W * H);
  assert.equal(tJunctions(feats, { precision: 6 }).length, 0);
  feats = mapArcs(feats, (a, closed) => chaikin(a, 2, closed), { precision: 9 });
  assert.equal(tJunctions(feats, { precision: 9 }).length, 0, 'still no T-junctions after smoothing');
});
