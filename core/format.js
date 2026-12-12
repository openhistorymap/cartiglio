// The on-disk GeoJSON format: stable, sorted and with fixed precision, so that a commit's diff
// shows only what really changed. See FORMAT.md.
//
//  - top level: "type" first, then other members sorted, then "features" last;
//  - a feature: "type", "id", "properties" (keys sorted, recursively), "geometry", then any other
//    members sorted;
//  - coordinates rounded to `precision` decimals (no "-0", no trailing zeros);
//  - layout "vertex": one feature per line, and for lines and polygons one position per line, so a
//    moved vertex is a one-line diff; layout "feature": one feature per line (compact; used for
//    regenerated layers such as contours);
//  - features keep their order (new ones are appended); the file ends with a newline.

export function roundNum(x, precision) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return x;
  const v = Number(x.toFixed(precision));
  return Object.is(v, -0) ? 0 : v;
}

export function roundPosition(p, precision) {
  return p.map((x) => roundNum(x, precision));
}

function mapPositions(coords, depth, fn) {
  if (depth === 0) return fn(coords);
  return coords.map((c) => mapPositions(c, depth - 1, fn));
}

const DEPTH = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };

export function roundGeometry(g, precision) {
  if (!g) return g;
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map((x) => roundGeometry(x, precision)) };
  return { type: g.type, coordinates: mapPositions(g.coordinates, DEPTH[g.type], (p) => roundPosition(p, precision)) };
}

// JSON with object keys sorted (arrays keep their order).
export function sortedJSON(v) {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(sortedJSON).join(',') + ']';
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + sortedJSON(v[k])).join(',') + '}';
}

const pos = (p) => '[' + p.map((x) => JSON.stringify(x)).join(',') + ']';

// Coordinates written with one position per line.
function coordsVertex(coords, depth) {
  if (depth === 0) return pos(coords);
  if (depth === 1) return '[\n' + coords.map(pos).join(',\n') + '\n]';
  // nested arrays: open brackets share a line with the first ring's opening
  return '[' + coords.map((c) => coordsVertex(c, depth - 1)).join(',') + ']';
}

function geometryText(g, layout) {
  if (!g) return 'null';
  if (g.type === 'GeometryCollection') return sortedJSON(g);
  const c = layout === 'feature' || g.type === 'Point' ? JSON.stringify(g.coordinates) : coordsVertex(g.coordinates, DEPTH[g.type]);
  return '{"type":' + JSON.stringify(g.type) + ',"coordinates":' + c + '}';
}

export function featureText(f, layout = 'vertex') {
  const parts = ['"type":"Feature"'];
  if (f.id !== undefined && f.id !== null) parts.push('"id":' + JSON.stringify(f.id));
  parts.push('"properties":' + sortedJSON(f.properties || {}));
  parts.push('"geometry":' + geometryText(f.geometry, layout));
  for (const k of Object.keys(f).filter((k) => !['type', 'id', 'properties', 'geometry'].includes(k)).sort()) {
    parts.push(JSON.stringify(k) + ':' + sortedJSON(f[k]));
  }
  return '{' + parts.join(',') + '}';
}

export function canonicalFeature(f, precision) {
  const out = { type: 'Feature' };
  if (f.id !== undefined && f.id !== null) out.id = f.id;
  out.properties = f.properties ? { ...f.properties } : {};
  out.geometry = roundGeometry(f.geometry, precision);
  for (const k of Object.keys(f)) if (!(k in out) && k !== 'bbox') out[k] = f[k];
  return out;
}

export function stringifyFeatureCollection(fc, { precision = 6, layout = 'vertex' } = {}) {
  const head = ['"type":"FeatureCollection"'];
  for (const k of Object.keys(fc).filter((k) => !['type', 'features', 'bbox'].includes(k)).sort()) {
    head.push(JSON.stringify(k) + ':' + sortedJSON(fc[k]));
  }
  const feats = (fc.features || []).map((f) => featureText(canonicalFeature(f, precision), layout));
  if (!feats.length) return '{' + head.join(',') + ',"features":[]}\n';
  return '{' + head.join(',') + ',"features":[\n' + feats.join(',\n') + '\n]}\n';
}

// Pretty, sorted JSON for manifests (timeline.json etc. are kept in the layout they came in; this
// is only for files the editor owns, such as cartographer.json and dem.json).
export function stringifyManifest(obj) {
  const walk = (v, ind) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    const pad = '  '.repeat(ind + 1), end = '  '.repeat(ind);
    if (Array.isArray(v)) {
      if (!v.length) return '[]';
      if (v.every((x) => x === null || typeof x !== 'object')) return '[' + v.map((x) => JSON.stringify(x)).join(', ') + ']';
      return '[\n' + v.map((x) => pad + walk(x, ind + 1)).join(',\n') + '\n' + end + ']';
    }
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    if (!keys.length) return '{}';
    return '{\n' + keys.map((k) => pad + JSON.stringify(k) + ': ' + walk(v[k], ind + 1)).join(',\n') + '\n' + end + '}';
  };
  return walk(obj, 0) + '\n';
}
