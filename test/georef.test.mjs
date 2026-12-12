import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTransformer, suggestType, toMerc, fromMerc } from '../core/georef.js';
import { parseAnnotation, toAnnotation } from '../core/allmaps.js';
import { parseInfo, imageUrl, resolveImage } from '../core/iiif.js';
import { rng } from '../core/prng.js';

// A synthetic scan 4000×3000 px of an area near Bologna, drawn rotated, scaled and bent (the kind of
// distortion an 18th-century survey has): the true pixel → lon/lat mapping is known.
const W = 4000, H = 3000;
function truth([x, y]) {
  const u = x / W, v = y / H;
  const bend = 0.0012 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI * 1.3) + 0.0006 * u * v;
  const lon = 11.30 + 0.07 * u + 0.012 * v + bend;
  const lat = 44.51 - 0.05 * v + 0.009 * u - 0.5 * bend;
  return [lon, lat];
}
const metres = (a, b) => { const p = toMerc(a), q = toMerc(b); return Math.hypot(p[0] - q[0], p[1] - q[1]) * Math.cos((a[1] * Math.PI) / 180); };

test('affine recovers a pure affine map exactly', () => {
  // affine in Web Mercator metres, where the fit is made
  const o = toMerc([11.3, 44.5]);
  const lin = ([x, y]) => fromMerc([o[0] + 1.1 * x + 0.2 * y, o[1] - 0.9 * y + 0.1 * x]);
  const gcps = [[100, 100], [3900, 200], [2000, 2800], [300, 2500]].map((p) => ({ resource: p, geo: lin(p) }));
  const t = makeTransformer(gcps, 'affine');
  for (const p of [[0, 0], [1234, 987], [3999, 2999]]) assert.ok(metres(t.toGeo(p), lin(p)) < 0.05);
  const back = t.toPixel(lin([1500, 1500]));
  assert.ok(Math.hypot(back[0] - 1500, back[1] - 1500) < 0.5);
});

test('on a distorted scan the thin-plate spline beats the affine fit, and both invert', () => {
  const r = rng(11);
  const gcps = [];
  for (let k = 0; k < 24; k++) { const p = [80 + r() * (W - 160), 80 + r() * (H - 160)]; gcps.push({ resource: p, geo: truth(p) }); }
  const aff = makeTransformer(gcps, 'affine'), tps = makeTransformer(gcps, 'thinPlateSpline');
  assert.ok(tps.rmse < 0.01, 'the spline goes through its control points');
  assert.ok(aff.rmse > 10, `the affine fit cannot (rmse ${aff.rmse.toFixed(1)} m)`);
  // held-out points
  let ea = 0, et = 0, n = 0;
  for (let k = 0; k < 200; k++) {
    const p = [200 + r() * (W - 400), 200 + r() * (H - 400)];
    ea += metres(aff.toGeo(p), truth(p)) ** 2; et += metres(tps.toGeo(p), truth(p)) ** 2; n++;
  }
  ea = Math.sqrt(ea / n); et = Math.sqrt(et / n);
  assert.ok(et < ea / 4, `spline ${et.toFixed(1)} m vs affine ${ea.toFixed(1)} m`);
  assert.ok(et < 15, `the spline is within 15 m over a ${Math.round(metres(truth([0, 0]), truth([W, 0])))} m wide sheet (${et.toFixed(2)} m)`);
  // the inverse brings a place back to its pixel
  const p = [1700, 1300];
  const q = tps.toPixel(truth(p));
  assert.ok(Math.hypot(q[0] - p[0], q[1] - p[1]) < 3);
  assert.equal(suggestType(gcps), 'thinPlateSpline');
  assert.ok(tps.loo > 0 && aff.loo > tps.loo);
});

test('Allmaps georeference annotations are read and written', () => {
  const ann = {
    '@context': ['http://iiif.io/api/extension/georef/1/context.json', 'http://iiif.io/api/presentation/3/context.json'],
    type: 'AnnotationPage',
    items: [{
      id: 'https://annotations.allmaps.org/maps/x', type: 'Annotation', motivation: 'georeferencing',
      target: { type: 'SpecificResource', source: { id: 'https://example.org/iiif/map1', type: 'ImageService2', height: 3000, width: 4000 },
        selector: { type: 'SvgSelector', value: '<svg width="4000" height="3000"><polygon points="10,10 3990,10 3990,2990 10,2990" /></svg>' } },
      body: { type: 'FeatureCollection', transformation: { type: 'thinPlateSpline' }, features: [
        { type: 'Feature', properties: { resourceCoords: [100, 200] }, geometry: { type: 'Point', coordinates: [11.3, 44.5] } },
        { type: 'Feature', properties: { resourceCoords: [3000, 200] }, geometry: { type: 'Point', coordinates: [11.36, 44.51] } },
        { type: 'Feature', properties: { resourceCoords: [1500, 2500] }, geometry: { type: 'Point', coordinates: [11.33, 44.47] } },
      ] },
    }],
  };
  const a = parseAnnotation(ann);
  assert.equal(a.service.id, 'https://example.org/iiif/map1');
  assert.equal(a.gcps.length, 3);
  assert.equal(a.type, 'thinPlateSpline');
  assert.equal(a.mask.length, 4);
  const back = parseAnnotation(toAnnotation({ service: a.service, mask: a.mask, gcps: a.gcps, type: a.type }));
  assert.deepEqual(back.gcps, a.gcps);
  assert.deepEqual(back.mask, a.mask);
  assert.equal(back.type, 'thinPlateSpline');
});

test('IIIF: info.json v2 and v3, level 0 sizes, manifests and relative ids', async () => {
  const v2 = parseInfo({ '@context': 'http://iiif.io/api/image/2/context.json', '@id': 'https://x.org/iiif/a', width: 8000, height: 6000, profile: ['http://iiif.io/api/image/2/level2.json'] });
  assert.equal(imageUrl(v2, 2000).url, 'https://x.org/iiif/a/full/2000,/0/default.jpg');
  const v3 = parseInfo({ '@context': 'http://iiif.io/api/image/3/context.json', id: 'https://x.org/iiif/b', type: 'ImageService3', width: 1000, height: 800, profile: 'level0', sizes: [{ width: 500, height: 400 }, { width: 1000, height: 800 }] });
  assert.equal(imageUrl(v3, 900).url, 'https://x.org/iiif/b/full/500,400/0/default.jpg');
  const responses = {
    'https://x.org/manifest.json': { '@context': 'http://iiif.io/api/presentation/3/context.json', type: 'Manifest', label: { en: ['A map'] }, items: [{ items: [{ items: [{ body: { service: [{ id: 'https://x.org/iiif/c', type: 'ImageService3' }] } }] }] }] },
    'https://x.org/iiif/c/info.json': { '@context': 'http://iiif.io/api/image/3/context.json', id: 'https://x.org/iiif/c', type: 'ImageService3', width: 100, height: 100, profile: 'level1' },
    'http://127.0.0.1:9/demo/iiif/m/info.json': { '@context': 'http://iiif.io/api/image/2/context.json', '@id': 'm', width: 10, height: 10, profile: ['http://iiif.io/api/image/2/level0.json'] },
  };
  const fakeFetch = async (u) => ({ headers: { get: () => 'application/json' }, json: async () => responses[u] });
  const r = await resolveImage('https://x.org/manifest.json', fakeFetch);
  assert.equal(r.kind, 'iiif');
  assert.equal(r.service.id, 'https://x.org/iiif/c');
  const r2 = await resolveImage('http://127.0.0.1:9/demo/iiif/m/info.json', fakeFetch);
  assert.equal(r2.service.id, 'http://127.0.0.1:9/demo/iiif/m', 'a relative id resolves against the info.json URL');
});
