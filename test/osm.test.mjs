import test from 'node:test';
import assert from 'node:assert/strict';
import { toOsmChange, toJOSM } from '../core/osm.js';
import { parseXML } from './helpers.mjs';

const src = 'https://commons.wikimedia.org/wiki/File:Monari_1745.jpg';
const features = [
  { id: 'p1', properties: { name: 'Porta Galliera', historic: 'city_gate', start_date: '1661', source: src }, geometry: { type: 'Point', coordinates: [11.3459, 44.5043] } },
  { id: 'w1', properties: { barrier: 'city_wall', start_date: '1327', end_date: '1902' }, geometry: { type: 'LineString', coordinates: [[11.34, 44.50], [11.3459, 44.5043], [11.35, 44.505]] } },
  // two parishes sharing a border, one with a courtyard hole
  { id: 'a', properties: { boundary: 'religious_administration', name: 'A', start_date: '1745' }, geometry: { type: 'Polygon', coordinates: [[[11.33, 44.49], [11.34, 44.49], [11.34, 44.495], [11.34, 44.5], [11.33, 44.5], [11.33, 44.49]]] } },
  { id: 'b', properties: { landuse: 'farmland', start_date: '1745', end_date: '1800' }, geometry: { type: 'Polygon', coordinates: [[[11.34, 44.49], [11.35, 44.49], [11.35, 44.5], [11.34, 44.5], [11.34, 44.495], [11.34, 44.49]], [[11.344, 44.494], [11.344, 44.496], [11.346, 44.496], [11.346, 44.494], [11.344, 44.494]]] } },
  { id: 'c', properties: { building: 'church', name: 'S. Petronio', start_date: '1390', 'start_date:edtf': '1390/1663' }, geometry: { type: 'Polygon', coordinates: [[[11.342, 44.492], [11.343, 44.492], [11.343, 44.493], [11.342, 44.492]]] } },
];

function check(root, wrapper) {
  const top = root.children[0];
  assert.equal(top.name, wrapper);
  const els = wrapper === 'osmChange' ? top.children[0].children : top.children;
  if (wrapper === 'osmChange') assert.equal(top.children[0].name, 'create');
  const ids = new Set(), nodes = new Set(), ways = new Set();
  let seenWay = false, seenRel = false;
  for (const e of els) {
    const key = e.name + e.attrs.id;
    assert.ok(!ids.has(key), 'unique ids');
    ids.add(key);
    assert.ok(Number(e.attrs.id) < 0, 'new elements have negative ids');
    if (e.name === 'node') {
      assert.ok(!seenWay && !seenRel, 'nodes come first');
      assert.match(e.attrs.lat, /^-?\d+\.\d{7}$/);
      assert.ok(Math.abs(Number(e.attrs.lat)) <= 90 && Math.abs(Number(e.attrs.lon)) <= 180);
      nodes.add(e.attrs.id);
    } else if (e.name === 'way') {
      seenWay = true;
      assert.ok(!seenRel, 'ways before relations');
      const nds = e.children.filter((c) => c.name === 'nd');
      assert.ok(nds.length >= 2);
      for (const nd of nds) assert.ok(nodes.has(nd.attrs.ref), 'way nodes exist');
      ways.add(e.attrs.id);
    } else if (e.name === 'relation') {
      seenRel = true;
      for (const m of e.children.filter((c) => c.name === 'member')) {
        assert.equal(m.attrs.type, 'way');
        assert.ok(ways.has(m.attrs.ref));
        assert.ok(['outer', 'inner'].includes(m.attrs.role));
      }
    } else assert.fail('unexpected element ' + e.name);
    for (const t of e.children.filter((c) => c.name === 'tag')) assert.ok(t.attrs.k && t.attrs.v !== undefined && t.attrs.k.length <= 255 && t.attrs.v.length <= 255);
  }
  return els;
}

test('osmChange: well-formed, ordered, every reference resolved, shared borders shared', () => {
  const { xml, data } = toOsmChange(features, { source: src, sourceName: 'Monari, Città di Bologna, 1745', comment: 'Bologna 1745 from Monari' });
  const els = check(parseXML(xml), 'osmChange');
  const tagsOf = (e) => Object.fromEntries(e.children.filter((c) => c.name === 'tag').map((t) => [t.attrs.k, t.attrs.v]));
  // the gate node is also a node of the wall (one node per place)
  const gate = els.find((e) => e.name === 'node' && tagsOf(e).name === 'Porta Galliera');
  const wall = els.find((e) => e.name === 'way' && tagsOf(e).barrier === 'city_wall');
  assert.ok(wall.children.some((c) => c.name === 'nd' && c.attrs.ref === gate.attrs.id));
  // dates in OSM form, source on every tagged element
  assert.equal(tagsOf(wall).start_date, '1327');
  for (const e of els) { const t = tagsOf(e); if (Object.keys(t).length && t.type !== undefined || (Object.keys(t).length && !t.type)) assert.equal(t.source, src); }
  // the church: a simple closed way
  const church = els.find((e) => tagsOf(e).building === 'church');
  assert.equal(church.name, 'way');
  const nds = church.children.filter((c) => c.name === 'nd');
  assert.equal(nds[0].attrs.ref, nds.at(-1).attrs.ref, 'closed');
  // the two areas that share a border are relations, using one common way for it
  const rels = els.filter((e) => e.name === 'relation');
  assert.equal(rels.length, 2);
  const members = rels.map((r) => new Set(r.children.filter((c) => c.name === 'member').map((m) => m.attrs.ref)));
  assert.ok([...members[0]].some((m) => members[1].has(m)), 'a way shared by both');
  assert.equal(tagsOf(rels[0]).type, 'boundary');
  assert.equal(tagsOf(rels[1]).type, 'multipolygon');
  assert.ok(rels[1].children.some((c) => c.attrs.role === 'inner'), 'the hole is an inner member');
  assert.equal(data.relations.length, 2);
  assert.deepEqual(data.warnings, []);
  const long = toOsmChange([{ id: 'x', properties: { name: 'x', source: 'https://example.org/' + 'a'.repeat(300) }, geometry: { type: 'Point', coordinates: [11, 44] } }]);
  assert.equal(long.data.warnings[0].key, 'source', 'values over 255 characters are reported');
});

test('JOSM .osm with the same data', () => {
  const { xml } = toJOSM(features, { source: src });
  const root = parseXML(xml);
  assert.equal(root.children[0].attrs.upload, 'true');
  check(root, 'osm');
});
