import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDEM, riverCells, flowPath } from '../core/dem.js';
import { contours, CONTOUR_OFFSET } from '../core/contours.js';
import { toGrid, sample, rasterizePolygons } from '../core/grid.js';
import { springRiver } from '../core/procgen.js';
import { writeCOG, readGeoTIFF } from '../core/geotiff.js';
import { stringifyFeatureCollection } from '../core/format.js';
import { island, maxAbs } from './helpers.mjs';

const cellAt = (g, lon, lat) => { const [x, y] = toGrid(g, lon, lat); return Math.floor(y) * g.width + Math.floor(x); };

function build(extra = {}) {
  const I = island();
  return { I, r: buildDEM({ grid: I.grid, landFeatures: [I.land], lakes: [I.lake], peaks: I.peaks, ridges: I.ridges, seed: 42, ...extra }) };
}

test('the DEM honours the coast, the peaks and the ridges', () => {
  const { I, r } = build();
  const g = I.grid;
  assert.equal(r.dem[cellAt(g, 0.45, 0.45)], 2400, 'the peak has its height');
  // ridge vertices with their own heights, and the lines between them interpolated
  // (a cell holds a short stretch of the ridge: its height is the highest point of that stretch)
  assert.ok(Math.abs(r.dem[cellAt(g, 0.35, 0.6)] - 1600) < 40);
  assert.ok(Math.abs(r.dem[cellAt(g, 0.25, 0.55)] - 1200) < 40);
  assert.ok(Math.abs(r.dem[cellAt(g, 0.7, 0.525)] - 1100) < 1);
  // coast: land above 0, sea at or below 0, and land cells next to the sea low
  let landMin = Infinity, seaMax = -Infinity;
  for (let i = 0; i < r.dem.length; i++) { if (r.land[i]) landMin = Math.min(landMin, r.dem[i]); else seaMax = Math.max(seaMax, r.dem[i]); }
  assert.ok(landMin > 0, `land above sea level (min ${landMin})`);
  assert.ok(seaMax <= 0, 'sea at or below 0 m');
  // the 0 m line follows the coast: every land cell next to the sea is within a few hundred metres of 0
  const W = g.width;
  let coastMax = 0;
  for (let i = 0; i < r.dem.length; i++) if (r.land[i] && (!r.land[i - 1] || !r.land[i + 1] || !r.land[i - W] || !r.land[i + W])) coastMax = Math.max(coastMax, r.dem[i]);
  assert.ok(coastMax < 300, `coastal cells stay low (${coastMax} m)`);
  // the peak is the highest point
  assert.equal(r.stats.max, 2400);
});

test('painted height pulls the terrain towards it (soft guidance)', () => {
  const I = island();
  const g = I.grid, N = g.width * g.height;
  const painted = new Float32Array(N).fill(0), weight = new Float32Array(N);
  const c = cellAt(g, 0.2, 0.25);
  for (let dj = -6; dj <= 6; dj++) for (let di = -6; di <= 6; di++) { painted[c + dj * g.width + di] = 900; weight[c + dj * g.width + di] = 1; }
  const a = buildDEM({ grid: g, landFeatures: [I.land], seed: 3 });
  const b = buildDEM({ grid: g, landFeatures: [I.land], seed: 3, painted, paintedWeight: weight });
  assert.ok(b.dem[c] > a.dem[c] + 300, `${a.dem[c]} → ${b.dem[c]}`);
  assert.ok(b.dem[c] < 1000);
});

test('rivers always flow downhill, lakes are flat, and there are no other sinks', () => {
  const rivers = [
    { id: 'r1', coords: [[0.42, 0.42], [0.5, 0.3], [0.55, 0.15], [0.56, 0.05]] },
    { id: 'r2', coords: [[0.3, 0.5], [0.4, 0.35], [0.5, 0.3]] }, // a tributary joining r1
  ];
  const { I, r } = build({ rivers });
  const g = I.grid;
  for (const rc of riverCells(g, rivers)) {
    const f = rc.cells.map((c) => r.demFloat[c]), s = rc.cells.map((c) => r.dem[c]);
    for (let k = 1; k < f.length; k++) {
      assert.ok(f[k] < f[k - 1], `river ${rivers[rc.index].id} descends at cell ${k}: ${f[k - 1]} → ${f[k]}`);
      assert.ok(s[k] <= s[k - 1], 'and the stored DEM never rises along it');
    }
  }
  // the lake is flat
  const lakeCells = [...r.lakeId.keys()].filter((i) => r.lakeId[i] === 0);
  assert.ok(lakeCells.length > 10);
  assert.equal(new Set(lakeCells.map((i) => r.dem[i])).size, 1);
  // every land cell drains: D8 from anywhere reaches the sea, a lake or the edge
  for (let i = 0; i < r.dem.length; i += 37) {
    if (!r.land[i]) continue;
    const p = flowPath(g, r.demFloat, r.land, i, { lakeId: r.lakeId });
    const end = p[p.length - 1], ei = end % g.width, ej = (end / g.width) | 0;
    assert.ok(!r.land[end] || r.lakeId[end] >= 0 || ei === 0 || ej === 0 || ei === g.width - 1 || ej === g.height - 1, `cell ${i} drains`);
  }
});

test('"drop a spring" traces a river to the sea that descends once carved', () => {
  const { I, r } = build();
  const g = I.grid;
  const out = springRiver({ grid: g, dem: r.demFloat, land: r.land, lakeId: r.lakeId, rivers: [], lon: 0.4, lat: 0.5, seed: 9 });
  assert.ok(out.created.length >= 1);
  assert.equal(out.mouth, 'sea');
  // a chain of reaches, each flowing into the next, getting wider
  const reaches = out.rivers;
  for (let k = 0; k + 1 < reaches.length; k++) {
    assert.equal(reaches[k].properties.downstream, reaches[k + 1].id);
    assert.deepEqual(reaches[k].geometry.coordinates.at(-1), reaches[k + 1].geometry.coordinates[0]);
    assert.ok(reaches[k + 1].properties.width >= reaches[k].properties.width);
  }
  const rivers = reaches.map((f) => ({ id: f.id, downstream: f.properties.downstream, coords: f.geometry.coordinates }));
  const r2 = buildDEM({ grid: g, landFeatures: [I.land], lakes: [I.lake], peaks: I.peaks, ridges: I.ridges, seed: 42, rivers });
  for (const rc of riverCells(g, rivers)) {
    for (let k = 1; k < rc.cells.length; k++) assert.ok(r2.demFloat[rc.cells[k]] < r2.demFloat[rc.cells[k - 1]]);
  }
  // a second spring joins the first river and splits it at the junction
  const out2 = springRiver({ grid: g, dem: r2.demFloat, land: r2.land, lakeId: r2.lakeId, rivers: reaches, lon: 0.62, lat: 0.45, seed: 9 });
  assert.ok(['river', 'sea'].includes(out2.mouth));
  if (out2.mouth === 'river') {
    const trib = out2.rivers.find((f) => f.id === out2.created.at(-1));
    const down = out2.rivers.find((f) => f.id === trib.properties.downstream);
    assert.ok(down, 'the tributary points to the reach below the junction');
    assert.deepEqual(trib.geometry.coordinates.at(-1), down.geometry.coordinates[0], 'joined at a shared vertex');
  }
});

test('contours are consistent with the DEM', () => {
  const { I, r } = build();
  const g = I.grid;
  const fc = contours(g, r.dem, { interval: 200, precision: 8, simplify: 0 });
  assert.ok(fc.features.length > 5);
  for (const f of fc.features) {
    const lv = f.properties.ele + CONTOUR_OFFSET;
    for (const [lon, lat] of f.geometry.coordinates) {
      const [x, y] = toGrid(g, lon, lat);
      const v = sample(g, r.dem, x, y);
      assert.ok(Math.abs(v - lv) < 0.05, `vertex at ${f.properties.ele} m samples ${v}`);
    }
  }
  // index contours every fifth line
  assert.ok(fc.features.some((f) => f.properties['contour:index'] === 'yes' && f.properties.ele === 1000));
  // contour count is monotone: higher levels enclose less
  const len = (e) => fc.features.filter((f) => f.properties.ele === e).reduce((a, f) => a + f.geometry.coordinates.length, 0);
  assert.ok(len(200) > len(2000));
});

test('regeneration is deterministic: same inputs, same bytes; another seed, other bytes', () => {
  const rivers = [{ id: 'r1', coords: [[0.42, 0.42], [0.5, 0.3], [0.55, 0.15], [0.56, 0.05]] }];
  const a = build({ rivers }).r, b = build({ rivers }).r;
  assert.equal(maxAbs(a.dem, b.dem), 0);
  const ta = writeCOG(a.grid, a.dem), tb = writeCOG(b.grid, b.dem);
  assert.deepEqual(ta, tb, 'identical GeoTIFF bytes');
  const ca = stringifyFeatureCollection(contours(a.grid, a.dem, { interval: 100 }), { layout: 'feature' });
  const cb = stringifyFeatureCollection(contours(b.grid, b.dem, { interval: 100 }), { layout: 'feature' });
  assert.equal(ca, cb, 'identical contours');
  const c = build({ rivers, seed: 43 }).r;
  assert.ok(maxAbs(a.dem, c.dem) > 1, 'the seed changes the relief noise');
});

test('the DEM GeoTIFF reads back exactly, with georeferencing and overviews', async () => {
  const { r } = build();
  const bytes = writeCOG(r.grid, r.dem);
  const back = await readGeoTIFF(bytes);
  assert.equal(back.grid.width, r.grid.width);
  assert.ok(Math.abs(back.grid.west - r.grid.west) < 1e-12 && Math.abs(back.grid.north - r.grid.north) < 1e-12);
  assert.equal(maxAbs(back.data, r.dem), 0);
  const tiff = await globalThis.GeoTIFF.fromArrayBuffer(bytes.buffer);
  assert.ok((await tiff.getImageCount()) >= 1);
  const img = await tiff.getImage(0);
  assert.equal(img.getTileWidth(), 256);
  assert.equal(img.getGeoKeys().GeographicTypeGeoKey, 4326);
});
