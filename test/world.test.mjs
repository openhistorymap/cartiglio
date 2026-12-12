import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorld, saveWorld, markSaved, newWorld, isDirty, wantedFile } from '../core/world.js';
import { Topo } from '../core/edit.js';
import { keyOf } from '../core/topology.js';
import { readFixture } from './helpers.mjs';

const dec = new TextDecoder();

test('an OFM world (maps-planetos) opens with its layers, manifest and style, and saving nothing writes nothing', async () => {
  const files = readFixture('planetos');
  const w = await loadWorld(files);
  assert.equal(w.kind, 'fantasy');
  assert.equal(w.timeline.name, 'Planetos');
  assert.equal(w.manifest.layout, 'ofm');
  for (const name of ['locations', 'regions', 'rivers', 'roads', 'mountains', 'oceans', 'nobility']) assert.ok(w.layers.has(name), name);
  assert.equal(w.layers.get('locations').fc.features.length, 25);
  // ids are derived from content, so they are the same on every load
  const w2 = await loadWorld(files);
  assert.deepEqual(w.features('roads').map((f) => f.id), w2.features('roads').map((f) => f.id));
  assert.deepEqual(saveWorld(w), [], 'nothing changed, nothing to commit');
  assert.ok(!isDirty(w));
  assert.ok(wantedFile('locations.geojson') && !wantedFile('raw/tiles/fsm/1/0/0.jpg') && wantedFile('cartographer/paint/land.png'));
});

test('editing one layer rewrites only that layer (plus the manifest), and the round trip keeps everything', async () => {
  const files = readFixture('planetos');
  const w = await loadWorld(files);
  const before = w.features('locations').map((f) => ({ ...f }));
  // move one place
  const f0 = w.features('locations')[0];
  const topo = new Topo(w);
  topo.movePoint('locations', f0.id, [-117.5, 76.3]);
  const out = saveWorld(w);
  assert.deepEqual(out.map((c) => c.path).sort(), ['cartographer.json', 'locations.geojson']);
  const loc = out.find((c) => c.path === 'locations.geojson').content;
  assert.ok(loc.split('\n').length >= 27, 'one feature per line');
  // read it back with the written files
  const files2 = new Map(files);
  for (const c of out) files2.set(c.path, new TextEncoder().encode(c.content));
  const r = await loadWorld(files2);
  const after = r.features('locations');
  assert.equal(after.length, before.length);
  after.forEach((f, i) => {
    assert.equal(f.id, before[i].id, 'ids kept');
    assert.deepEqual(f.properties, before[i].properties, 'properties untouched');
    if (i === 0) assert.deepEqual(f.geometry.coordinates, [-117.5, 76.3]);
    else f.geometry.coordinates.forEach((c, k) => assert.ok(Math.abs(c - before[i].geometry.coordinates[k]) < 1e-6));
  });
  assert.equal(r.manifest.kind, 'fantasy');
  // the other files are byte for byte the originals
  for (const p of ['regions.geojson', 'timeline.json', 'map.json', 'nobility.geojson']) assert.equal(dec.decode(files2.get(p)), dec.decode(files.get(p)));
  // a second save after markSaved is empty; saving again unchanged gives identical bytes
  markSaved(w, out);
  assert.deepEqual(saveWorld(w), []);
  const again = saveWorld(r, { force: true }).find((c) => c.path === 'locations.geojson').content;
  assert.equal(again, loc, 'stable output: the same features give the same bytes');
});

test('a new layer is added to the OFM style with a source and a timed entry', async () => {
  const w = await loadWorld(readFixture('planetos'));
  w.setFeatures('land', [{ type: 'Feature', id: 'l1', properties: { place: 'island', start_date: '1' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }]);
  w.markTimed('land');
  const out = saveWorld(w);
  const st = JSON.parse(out.find((c) => c.path === 'map.json').content);
  assert.equal(st.sources.land.data, 'https://statictiles.fantasymaps.org/planetos/land.geojson');
  assert.ok(st.layers.some((l) => l.id === 'land'));
  assert.deepEqual(st.metadata.ofm.timed, [{ source: 'land', field_from: 'start_date', field_to: 'end_date' }]);
  // the existing style text is kept as it was laid out (two-space indent): the diff is the additions
  const orig = dec.decode(readFixture('planetos').get('map.json'));
  assert.ok(out.find((c) => c.path === 'map.json').content.startsWith(orig.slice(0, 60)));
});

test('a new historical transcription and a new fantasy world produce their layouts', async () => {
  const h = newWorld({ kind: 'historical', name: 'Bologna 1745', bbox: [11.32, 44.48, 11.37, 44.51] });
  h.setFeatures('walls', [{ type: 'Feature', id: 'w1', properties: { barrier: 'city_wall', start_date: '1745' }, geometry: { type: 'LineString', coordinates: [[11.33, 44.49], [11.34, 44.5]] } }]);
  const out = saveWorld(h).map((c) => c.path).sort();
  assert.deepEqual(out, ['cartographer.json', 'layers/walls.geojson']);
  const f = newWorld({ kind: 'fantasy', name: 'Isola' });
  f.raster('land').data[5] = 1;
  f.raster('land').dirty = true;
  const paths = saveWorld(f).map((c) => c.path).sort();
  assert.deepEqual(paths, ['cartographer.json', 'cartographer/paint/land.png', 'map.json', 'timeline.json']);
  // the painted raster round-trips through its PNG
  const files = new Map(saveWorld(f).map((c) => [c.path, typeof c.content === 'string' ? new TextEncoder().encode(c.content) : c.content]));
  const g = await loadWorld(files);
  assert.equal(g.raster('land').data[5], 1);
  assert.equal(g.timeline.name, 'Isola');
});
