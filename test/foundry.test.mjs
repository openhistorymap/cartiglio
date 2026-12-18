// Export to Foundry: a frame of a map as a Foundry VTT scene (core/foundry.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toFoundryScene, frameScale, roleOf, SCALES, MAX_SQUARES } from '../core/foundry.js';
import { sceneCode, readSceneCode } from '../core/ofm-scene.js';

// A small walled town at about 44.5 N: metres → degrees there.
const LAT = 44.5;
const mLat = 1 / 111132;
const mLon = 1 / (111320 * Math.cos((LAT * Math.PI) / 180));
const at = (x, y) => [11 + x * mLon, LAT - y * mLat]; // x east, y south, in metres from the corner
const fc = (features) => ({ type: 'FeatureCollection', features });
const F = (geometry, properties) => ({ type: 'Feature', geometry, properties });
const box = (x0, y0, x1, y1) => [[at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1), at(x0, y0)]];

function town({ dated = false } = {}) {
  return {
    kind: 'historical',
    manifest: { name: 'Borgo' },
    layers: new Map([
      ['buildings', { fc: fc([
        F({ type: 'Polygon', coordinates: box(20, 20, 40, 35) }, { building: 'yes', ...(dated ? { start_date: '1500' } : {}) }),
      ]) }],
      ['walls', { fc: fc([F({ type: 'LineString', coordinates: [at(5, 60), at(95, 60)] }, { barrier: 'city_wall' })]) }],
      ['places', { fc: fc([
        F({ type: 'Point', coordinates: at(50, 60) }, { historic: 'city_gate', barrier: 'gate', name: 'Porta San Felice' }),
        F({ type: 'Point', coordinates: at(30, 27) }, { amenity: 'place_of_worship', name: 'San Pietro' }),
      ]) }],
      // a street from the gate into the building's south side
      ['roads', { fc: fc([F({ type: 'LineString', coordinates: [at(50, 70), at(50, 45), at(30, 45), at(30, 28)] }, { highway: 'residential' })]) }],
      ['water', { fc: fc([F({ type: 'Polygon', coordinates: box(70, 5, 90, 15) }, { natural: 'water' })]) }],
    ]),
  };
}
const BBOX = [...at(0, 80), ...at(100, 0)]; // w, s, e, n

test('the frame fits the grid: 5-foot squares for a street, larger for a region', () => {
  const f = frameScale(BBOX);
  assert.ok(Math.abs(f.widthM - 100) < 0.5 && Math.abs(f.heightM - 80) < 0.5, `${f.widthM} × ${f.heightM}`);
  assert.deepEqual(f.scale, SCALES[0]);
  assert.ok(Math.abs(f.size[0] - 100 / 1.524) < 0.1);
  const big = frameScale([10, 44, 11, 45]);
  assert.ok(big.size[0] <= MAX_SQUARES && big.size[1] <= MAX_SQUARES && big.scale.units === 'm');
});

test('buildings walled, a door where the street runs in, a gate in the city wall with torches', () => {
  const d = toFoundryScene(town(), { bbox: BBOX, title: 'Borgo' });
  assert.equal(d.format, 'ofm-scene/1');
  assert.equal(d.source, 'cartiglio');
  assert.deepEqual(d.grid, { type: 'square', distance: 5, units: 'ft' });
  const k = 1 / 1.524; // grid units a metre
  const doors = d.walls.filter((w) => w.kind === 'door');
  // the building's door: on its south side (y = 35 m) around x = 30 m
  assert.ok(doors.some((w) => Math.abs(w.c[1] - 35 * k) < 0.1 && Math.abs((w.c[0] + w.c[2]) / 2 - 30 * k) < 0.1), 'a door into the building');
  // the gate: on the wall (y = 60 m) around x = 50 m, four metres wide
  const gate = doors.find((w) => Math.abs(w.c[1] - 60 * k) < 0.1);
  assert.ok(gate && Math.abs((gate.c[0] + gate.c[2]) / 2 - 50 * k) < 0.2, 'the gate');
  assert.ok(Math.abs(Math.abs(gate.c[2] - gate.c[0]) - 4 * k) < 0.1);
  assert.ok(d.lights.length >= 1 && d.lights.every((l) => l.kind === 'torch'));
  assert.ok(d.walls.some((w) => w.kind === 'water'), 'the pond\'s edge');
  assert.ok(d.notes.some((n) => n.text === 'Porta San Felice'));
  assert.ok(d.floors.some((f) => f.role === 'water') && d.floors.some((f) => f.role === 'floor'));
  for (const w of d.walls) assert.ok(w.c.every((v) => v >= -1e-6 && v <= Math.max(...d.size) + 1e-6));
});

test('a date leaves out what was not there yet', () => {
  const d = toFoundryScene(town({ dated: true }), { bbox: BBOX, date: 1400 });
  assert.ok(!d.floors.some((f) => f.role === 'floor'), 'the building is later');
  const all = toFoundryScene(town({ dated: true }), { bbox: BBOX });
  assert.ok(all.floors.some((f) => f.role === 'floor'));
});

test('what features are, and a frame that is too large or missing', () => {
  assert.equal(roleOf({ building: 'yes' }), 'building');
  assert.equal(roleOf({ barrier: 'city_wall' }), 'wall');
  assert.equal(roleOf({ historic: 'city_gate' }), 'gate');
  assert.equal(roleOf({}, 'oceans'), 'water');
  assert.equal(roleOf({ waterway: 'river' }), 'river');
  assert.throws(() => toFoundryScene(town(), {}), /No frame/);
});

test('the share code goes there and back', async () => {
  const d = toFoundryScene(town(), { bbox: BBOX });
  assert.deepEqual(await readSceneCode(await sceneCode(d)), JSON.parse(JSON.stringify(d)));
});
