import test from 'node:test';
import assert from 'node:assert/strict';
import { coastFromMask, biomesFromClimate, forestsFromDensity, classifyBiome, BIOMES, routeRoad } from '../core/procgen.js';
import { makeGrid, rasterizePolygons } from '../core/grid.js';
import { keyOf, tJunctions, buildTopology } from '../core/topology.js';
import { stringifyFeatureCollection } from '../core/format.js';
import { buildDEM } from '../core/dem.js';

function paintedIsland(g) {
  const m = new Float32Array(g.width * g.height);
  for (let j = 0; j < g.height; j++) for (let i = 0; i < g.width; i++) {
    const dx = (i - g.width * 0.45) / (g.width * 0.3), dy = (j - g.height * 0.5) / (g.height * 0.3);
    if (dx * dx + dy * dy < 1) m[j * g.width + i] = 1;
    // a second islet and a lake
    if ((i - g.width * 0.85) ** 2 + (j - g.height * 0.2) ** 2 < 16) m[j * g.width + i] = 1;
    if ((i - g.width * 0.4) ** 2 + (j - g.height * 0.5) ** 2 < 9) m[j * g.width + i] = 0;
  }
  return m;
}

test('painted land becomes a fractal coastline, deterministic from the seed and the mask', () => {
  const g = makeGrid([-5, -4, 5, 4], 100, 80);
  const mask = paintedIsland(g);
  const a = coastFromMask(mask, g, { seed: 7 }), b = coastFromMask(mask, g, { seed: 7 }), c = coastFromMask(mask, g, { seed: 8 });
  const s = (x) => stringifyFeatureCollection({ type: 'FeatureCollection', features: [...x.land, x.ocean, ...x.lakes] });
  assert.equal(s(a), s(b));
  assert.notEqual(s(a), s(c));
  assert.equal(a.land.length, 2, 'island and islet');
  assert.equal(a.lakes.length, 1, 'the lake inside the island');
  // the coast has more vertices than the stair-step outline would after simplification (fractal detail)
  assert.ok(a.land[0].geometry.coordinates[0].length > 60);
  // land outer rings are exactly the ocean's holes (shared coastline), and the lake shares the land's hole
  const ring = (r) => r.slice(0, -1).map((p) => keyOf(p, 6)).sort().join(';');
  const holes = a.ocean.geometry.coordinates.slice(1).map(ring).sort();
  assert.deepEqual(a.land.map((f) => ring(f.geometry.coordinates[0])).sort(), holes);
  assert.equal(ring(a.lakes[0].geometry.coordinates[0]), ring(a.land.find((f) => f.geometry.coordinates.length > 1).geometry.coordinates[1]));
  // a valid polygon: turf finds no self-intersection
  for (const f of a.land) assert.equal(globalThis.turf.kinks(f).features.length, 0, 'no self-intersections');
  // painting more land elsewhere leaves the far coast unchanged (local edits, local diffs)
  const mask2 = mask.slice();
  for (let j = 70; j < 78; j++) for (let i = 2; i < 8; i++) mask2[j * g.width + i] = 1;
  const d = coastFromMask(mask2, g, { seed: 7 });
  const mainA = a.land.find((f) => f.geometry.coordinates.length > 1), mainD = d.land.find((f) => f.geometry.coordinates.length > 1);
  assert.equal(ring(mainA.geometry.coordinates[0]), ring(mainD.geometry.coordinates[0]));
});

test('rain and warmth give biome polygons that share their borders', () => {
  const g = makeGrid([-5, -4, 5, 4], 90, 72);
  const N = g.width * g.height;
  const mask = paintedIsland(g);
  const { land } = coastFromMask(mask, g, { seed: 1 });
  const landMask = rasterizePolygons(g, land);
  const rain = new Float32Array(N), warmth = new Float32Array(N);
  for (let j = 0; j < g.height; j++) for (let i = 0; i < g.width; i++) { rain[j * g.width + i] = i / g.width; warmth[j * g.width + i] = 1 - j / g.height; }
  const feats = biomesFromClimate({ grid: g, rain, warmth, land: landMask, seed: 1 });
  const kinds = new Set(feats.map((f) => f.properties.biome || f.properties.natural));
  assert.ok(kinds.size >= 4, `several biomes (${[...kinds]})`);
  assert.equal(tJunctions(feats, { precision: 6 }).length, 0, 'no T-junctions between biomes');
  // many arcs are used by two biomes (shared borders)
  const t = buildTopology(feats, { precision: 6 });
  const use = new Map();
  t.refs.forEach((parts) => parts.forEach((p) => p.arcs.forEach((r) => { const a = r < 0 ? ~r : r; use.set(a, (use.get(a) || 0) + 1); })));
  assert.ok([...use.values()].filter((n) => n === 2).length >= 3);
  // with the land clip, nothing lies in the sea
  const clipped = biomesFromClimate({ grid: g, rain, warmth, land: landMask, seed: 1, landFeatures: land });
  const T = globalThis.turf;
  const area = (fs) => fs.reduce((a, f) => a + T.area(f), 0);
  assert.ok(area(clipped) <= area(land) * 1.001);
  // the classifier: cold → glacier/tundra, hot and dry → desert, hot and wet → rainforest
  assert.equal(BIOMES[classifyBiome(0.5, 0.0)].key, 'glacier');
  assert.equal(BIOMES[classifyBiome(0.05, 0.9)].key, 'desert');
  assert.equal(BIOMES[classifyBiome(0.95, 0.95)].key, 'tropical_rainforest');
  assert.equal(BIOMES[classifyBiome(0.6, 0.6, 3500)].key, 'glacier', 'snow on the highest ground');
});

test('forest density gives forest polygons', () => {
  const g = makeGrid([-5, -4, 5, 4], 60, 48);
  const N = g.width * g.height;
  const land = new Uint8Array(N).fill(1);
  const density = new Float32Array(N);
  for (let j = 10; j < 30; j++) for (let i = 10; i < 40; i++) density[j * g.width + i] = j < 20 ? 0.9 : 0.6;
  const f = forestsFromDensity({ grid: g, density, land, seed: 2 });
  assert.ok(f.length >= 2);
  assert.ok(f.some((x) => x.properties['wood:density'] === 'dense') && f.some((x) => x.properties['wood:density'] === 'open'));
  assert.equal(tJunctions(f, { precision: 6 }).length, 0);
});

test('a road routed between two places starts and ends exactly on them and avoids the sea', () => {
  const g = makeGrid([0, 0, 1, 0.8], 100, 80);
  const landF = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0.1, 0.1], [0.9, 0.1], [0.9, 0.7], [0.1, 0.7], [0.1, 0.1]]] } };
  const bay = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0.45, 0.1], [0.55, 0.1], [0.55, 0.5], [0.45, 0.5], [0.45, 0.1]]] } };
  const land = rasterizePolygons(g, [landF]);
  const bayM = rasterizePolygons(g, [bay]);
  for (let i = 0; i < land.length; i++) if (bayM[i]) land[i] = 0;
  const r = buildDEM({ grid: g, land, seed: 1 });
  const a = [0.2, 0.2], b = [0.8, 0.2];
  const coords = routeRoad({ grid: g, dem: r.dem, land, a, b });
  assert.deepEqual(coords[0], a);
  assert.deepEqual(coords.at(-1), b);
  assert.ok(Math.max(...coords.map((c) => c[1])) > 0.48, 'goes round the bay');
});
