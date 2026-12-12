// Export to OpenStreetMap XML for OpenHistoricalMap: an osmChange file (<create> only, negative
// ids) and the same data as a JOSM .osm file. Nothing is uploaded: a person opens the file in JOSM
// (or another editor), reviews it and uploads it to OHM with their own account.
//
// Shared edges stay shared: points become nodes, one node per distinct coordinate; lines become
// ways; a polygon becomes a closed way, or a multipolygon/boundary relation when it has holes,
// several parts, or edges it shares with another polygon (the shared edge is one way used by both
// relations, as in OSM).
import { buildTopology, keyOf, linearParts } from './topology.js';
import { osmDate } from './time.js';
import { INTERNAL_KEYS } from './schema.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');

export function osmTags(props = {}, { source, sourceName } = {}) {
  const tags = {};
  for (const [k, v] of Object.entries(props)) {
    if (INTERNAL_KEYS.has(k) || k.startsWith('_') || v === null || v === undefined || v === '' || typeof v === 'object') continue;
    tags[k] = typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v);
  }
  for (const k of ['start_date', 'end_date']) if (tags[k]) tags[k] = osmDate(tags[k]) ?? tags[k];
  if (source && !tags.source) tags.source = source;
  if (sourceName && !tags['source:name']) tags['source:name'] = sourceName;
  return tags;
}

export function buildOSM(features, { source, sourceName, precision = 7 } = {}) {
  const K = (p) => keyOf(p, precision);
  const nodes = [], ways = [], relations = [];
  const nodeByKey = new Map();
  let nid = 0, wid = 0, rid = 0;
  const node = (p, tags) => {
    const k = K(p);
    if (!tags && nodeByKey.has(k)) return nodeByKey.get(k);
    if (tags && nodeByKey.has(k)) {
      const n = nodeByKey.get(k);
      if (!Object.keys(n.tags).length) { n.tags = tags; return n; }
    }
    const n = { id: --nid, lat: p[1], lon: p[0], tags: tags || {} };
    nodes.push(n);
    if (!nodeByKey.has(k)) nodeByKey.set(k, n);
    return n;
  };
  const tagsOf = (f) => osmTags(f.properties, { source, sourceName });

  // the arcs of all areas, to find shared edges
  const areas = features.filter((f) => f.geometry && /Polygon/.test(f.geometry.type));
  const topo = buildTopology(areas, { precision });
  const arcUse = new Map();
  topo.refs.forEach((parts) => parts.forEach((p) => p.arcs.forEach((r) => { const a = r >= 0 ? r : ~r; arcUse.set(a, (arcUse.get(a) || 0) + 1); })));
  const arcWay = new Map();
  const wayForArc = (a) => {
    if (!arcWay.has(a)) {
      const w = { id: --wid, nodes: topo.arcs[a].map((p) => node(p).id), tags: {} };
      ways.push(w);
      arcWay.set(a, w);
    }
    return arcWay.get(a);
  };

  for (const f of features) {
    const g = f.geometry;
    if (!g) continue;
    if (g.type === 'Point') node(g.coordinates, tagsOf(f));
    else if (g.type === 'MultiPoint') g.coordinates.forEach((p) => node(p, tagsOf(f)));
  }
  for (const f of features) {
    const g = f.geometry;
    if (!g || !/LineString/.test(g.type)) continue;
    for (const part of linearParts(g)) ways.push({ id: --wid, nodes: part.coords.map((p) => node(p).id), tags: tagsOf(f) });
  }
  areas.forEach((f, fi) => {
    const parts = topo.refs[fi];
    const tags = tagsOf(f);
    const shared = parts.some((p) => p.arcs.some((r) => arcUse.get(r >= 0 ? r : ~r) > 1));
    if (parts.length === 1 && !shared) {
      const ring = linearParts(f.geometry)[0].coords;
      ways.push({ id: --wid, nodes: ring.map((p) => node(p).id), tags });
      return;
    }
    const members = [];
    const ringsInfo = linearParts(f.geometry);
    parts.forEach((p, k) => {
      const role = ringsInfo[k].path[ringsInfo[k].path.length - 1] === 0 ? 'outer' : 'inner';
      for (const r of p.arcs) members.push({ type: 'way', ref: wayForArc(r >= 0 ? r : ~r).id, role });
    });
    const type = tags.boundary ? 'boundary' : 'multipolygon';
    relations.push({ id: --rid, members, tags: { type, ...tags } });
  });
  // OSM limits keys and values to 255 characters: report the ones that are longer
  const warnings = [];
  for (const el of [...nodes, ...ways, ...relations]) {
    for (const [k, v] of Object.entries(el.tags)) if (k.length > 255 || v.length > 255) warnings.push({ id: el.id, key: k, length: v.length });
  }
  return { nodes, ways, relations, warnings };
}

function elementsXML(data, { precision = 7, changeset } = {}) {
  const cs = changeset ? ` changeset="${changeset}"` : '';
  const tagXML = (tags, ind) => Object.keys(tags).sort().map((k) => `${ind}<tag k="${esc(k)}" v="${esc(tags[k])}"/>`).join('\n');
  const out = [];
  for (const n of data.nodes) {
    const t = Object.keys(n.tags).length;
    const head = `    <node id="${n.id}"${cs} lat="${n.lat.toFixed(precision)}" lon="${n.lon.toFixed(precision)}"`;
    out.push(t ? `${head}>\n${tagXML(n.tags, '      ')}\n    </node>` : `${head}/>`);
  }
  for (const w of data.ways) {
    const body = w.nodes.map((r) => `      <nd ref="${r}"/>`).join('\n');
    const tags = Object.keys(w.tags).length ? '\n' + tagXML(w.tags, '      ') : '';
    out.push(`    <way id="${w.id}"${cs}>\n${body}${tags}\n    </way>`);
  }
  for (const r of data.relations) {
    const body = r.members.map((m) => `      <member type="${m.type}" ref="${m.ref}" role="${m.role}"/>`).join('\n');
    out.push(`    <relation id="${r.id}"${cs}>\n${body}\n${tagXML(r.tags, '      ')}\n    </relation>`);
  }
  return out.join('\n');
}

export function toOsmChange(features, opts = {}) {
  const data = buildOSM(features, opts);
  const gen = esc(opts.generator || 'Cartiglio');
  const comment = opts.comment ? `<!-- suggested changeset tags: comment=${esc(opts.comment)}; source=${esc(opts.source || '')} -->\n` : '';
  return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n${comment}<osmChange version="0.6" generator="${gen}">\n  <create>\n${elementsXML(data, opts)}\n  </create>\n</osmChange>\n`, data };
}

export function toJOSM(features, opts = {}) {
  const data = buildOSM(features, opts);
  const gen = esc(opts.generator || 'Cartiglio');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6" generator="${gen}" upload="true">\n${elementsXML(data, opts).replace(/^ {2}/gm, '')}\n</osm>\n`;
  return { xml, data };
}
