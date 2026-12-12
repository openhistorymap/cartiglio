import test from 'node:test';
import assert from 'node:assert/strict';
import { stringifyFeatureCollection, roundNum, sortedJSON } from '../core/format.js';
import { parseDate, toDecimalYear, osmDate, activeAt, validateDates } from '../core/time.js';

test('GeoJSON output is stable, sorted, rounded and valid JSON in both layouts', () => {
  const fc = { type: 'FeatureCollection', name: 'x', features: [
    { type: 'Feature', id: 'b', properties: { z: 1, a: { y: 2, x: 1 } }, geometry: { type: 'LineString', coordinates: [[1.123456789, -0.00000001], [2, 3]] } },
    { type: 'Feature', id: 'a', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[2, 2], [3, 2], [3, 3], [2, 2]]]] } },
  ] };
  for (const layout of ['vertex', 'feature']) {
    const s = stringifyFeatureCollection(fc, { precision: 6, layout });
    const back = JSON.parse(s);
    assert.equal(back.features.length, 2);
    assert.deepEqual(back.features[0].geometry.coordinates[0], [1.123457, 0]);
    assert.equal(stringifyFeatureCollection(back, { precision: 6, layout }), s, 'idempotent');
    assert.ok(s.endsWith('\n'));
    assert.deepEqual(back.features.map((f) => f.id), ['b', 'a'], 'order kept');
  }
  const v = stringifyFeatureCollection(fc, { precision: 6, layout: 'vertex' }).split('\n');
  assert.ok(v.includes('[2,3]'), 'one position per line');
  assert.ok(v[1].startsWith('{"type":"Feature","id":"b","properties":{"a":{"x":1,"y":2},"z":1}'), 'keys sorted, id first');
  assert.equal(roundNum(-0.0000001, 6), 0);
  assert.equal(sortedJSON({ b: 1, a: [3, { d: 1, c: 2 }] }), '{"a":[3,{"c":2,"d":1}],"b":1}');
});

test('dates follow OHM: YYYY[-MM[-DD]], negative years, open ends', () => {
  assert.deepEqual(parseDate('1745'), { y: 1745, m: 1, d: 1, prec: 'y' });
  assert.equal(parseDate('1745-13'), null);
  assert.equal(parseDate('1745-02-30'), null);
  assert.equal(toDecimalYear('-0043'), -43);
  assert.equal(osmDate('298'), '0298');
  assert.equal(osmDate('-43'), '-0043');
  assert.ok(activeAt({ start_date: '1700', end_date: '1800' }, 1750));
  assert.ok(!activeAt({ start_date: '1700', end_date: '1800' }, 1800));
  assert.ok(activeAt({ end_date: '1800' }, -500));
  assert.deepEqual(validateDates({ start_date: '1800', end_date: '1700' }), ['end_date is before start_date']);
});
