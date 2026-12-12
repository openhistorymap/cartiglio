// The arc-node model. Features are stored as plain GeoJSON whose shared boundaries use exactly the
// same (rounded) coordinates; a vertex is identified by its coordinate key. From that, this module
// derives the planar structure the way TopoJSON does: junctions are the points where the
// neighbourhood changes (or where a line ends), lines and rings are cut at junctions into arcs, and
// arcs used twice are stored once (a reversed use is ~index). Assembling the arcs gives the GeoJSON
// back. Edits that move, insert or delete a vertex act on every feature that uses it (see edit.js),
// so shared edges stay shared and the derived arcs stay shared.

export const keyOf = (p, precision = 7) => p[0].toFixed(precision) + ',' + p[1].toFixed(precision);

const DEPTH = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };

// Every linear part of a geometry: { coords, closed, path } where path locates it in coordinates.
export function linearParts(geom) {
  const out = [];
  if (!geom) return out;
  const c = geom.coordinates;
  switch (geom.type) {
    case 'LineString': out.push({ coords: c, closed: false, path: [] }); break;
    case 'MultiLineString': c.forEach((l, i) => out.push({ coords: l, closed: false, path: [i] })); break;
    case 'Polygon': c.forEach((r, i) => out.push({ coords: r, closed: true, path: [i] })); break;
    case 'MultiPolygon': c.forEach((p, i) => p.forEach((r, k) => out.push({ coords: r, closed: true, path: [i, k] }))); break;
    default: break;
  }
  return out;
}

export function buildTopology(features, { precision = 7 } = {}) {
  const K = (p) => keyOf(p, precision);
  // 1. neighbourhoods
  const neigh = new Map(); // key -> Set of "a|b" (sorted pair)
  const junction = new Set();
  const lines = [];
  features.forEach((f, fi) => {
    for (const part of linearParts(f.geometry)) {
      let pts = part.coords;
      if (part.closed && pts.length > 1 && K(pts[0]) === K(pts[pts.length - 1])) pts = pts.slice(0, -1);
      const keys = pts.map(K);
      lines.push({ fi, part, pts, keys });
      const n = keys.length;
      for (let i = 0; i < n; i++) {
        let a, b;
        if (part.closed) { a = keys[(i - 1 + n) % n]; b = keys[(i + 1) % n]; }
        else {
          if (i === 0 || i === n - 1) junction.add(keys[i]);
          a = keys[i - 1] ?? '^'; b = keys[i + 1] ?? '$';
        }
        const pair = a < b ? a + '|' + b : b + '|' + a;
        let s = neigh.get(keys[i]);
        if (!s) neigh.set(keys[i], (s = new Set()));
        s.add(pair);
      }
    }
  });
  for (const [k, s] of neigh) if (s.size > 1) junction.add(k);

  // 2. cut and 3. deduplicate
  const arcs = [];
  const index = new Map(); // key sequence -> arc index
  const addArc = (pts, keys) => {
    const fwd = keys.join(';');
    if (index.has(fwd)) return index.get(fwd);
    const rev = keys.slice().reverse().join(';');
    if (index.has(rev)) return ~index.get(rev);
    arcs.push(pts.map((p) => [p[0], p[1]]));
    index.set(fwd, arcs.length - 1);
    return arcs.length - 1;
  };
  const refs = features.map(() => []);
  for (const L of lines) {
    const { pts, keys, part } = L;
    let partRefs = [];
    if (part.closed) {
      const n = keys.length;
      let start = keys.findIndex((k) => junction.has(k));
      if (start < 0) {
        // a ring with no junction: one closed arc, rotated to a canonical start and direction
        let m = 0;
        for (let i = 1; i < n; i++) if (keys[i] < keys[m]) m = i;
        const rot = (arr) => arr.slice(m).concat(arr.slice(0, m));
        const rp = rot(pts), rk = rot(keys);
        const rk2 = [rk[0]].concat(rk.slice(1).reverse());
        const fwdKey = rk.concat([rk[0]]).join(';'), revKey = rk2.concat([rk2[0]]).join(';');
        if (index.has(fwdKey)) partRefs = [index.get(fwdKey)];
        else if (index.has(revKey)) partRefs = [~index.get(revKey)];
        else {
          arcs.push(rp.concat([rp[0]]).map((p) => [p[0], p[1]]));
          index.set(fwdKey, arcs.length - 1);
          partRefs = [arcs.length - 1];
        }
      } else {
        const rp = pts.slice(start).concat(pts.slice(0, start)), rk = keys.slice(start).concat(keys.slice(0, start));
        rp.push(rp[0]); rk.push(rk[0]);
        let s = 0;
        for (let i = 1; i < rk.length; i++) {
          if (junction.has(rk[i])) { partRefs.push(addArc(rp.slice(s, i + 1), rk.slice(s, i + 1))); s = i; }
        }
      }
    } else {
      let s = 0;
      for (let i = 1; i < keys.length; i++) {
        if (junction.has(keys[i])) { partRefs.push(addArc(pts.slice(s, i + 1), keys.slice(s, i + 1))); s = i; }
      }
    }
    refs[L.fi].push({ path: part.path, closed: part.closed, arcs: partRefs });
  }
  return { arcs, refs, junctions: junction, precision };
}

const arcCoords = (arcs, r) => (r >= 0 ? arcs[r] : arcs[~r].slice().reverse());

export function partFromArcs(arcs, refList) {
  const out = [];
  refList.forEach((r, i) => {
    const c = arcCoords(arcs, r);
    out.push(...(i === 0 ? c : c.slice(1)));
  });
  return out;
}

// Rebuild each feature's geometry from (possibly modified) arcs.
export function assemble(features, topo) {
  return features.map((f, fi) => {
    const parts = topo.refs[fi];
    if (!parts.length) return f;
    const g = JSON.parse(JSON.stringify(f.geometry));
    for (const p of parts) {
      const coords = partFromArcs(topo.arcs, p.arcs);
      if (g.type === 'LineString') g.coordinates = coords;
      else if (g.type === 'MultiLineString' || g.type === 'Polygon') g.coordinates[p.path[0]] = coords;
      else if (g.type === 'MultiPolygon') g.coordinates[p.path[0]][p.path[1]] = coords;
    }
    return { ...f, geometry: g };
  });
}

// Which features use each arc (by index) – the arc's left/right neighbours for polygons.
export function arcUsers(topo) {
  const users = topo.arcs.map(() => []);
  topo.refs.forEach((parts, fi) => parts.forEach((p) => p.arcs.forEach((r) => users[r >= 0 ? r : ~r].push({ fi, reversed: r < 0 }))));
  return users;
}

// Chaikin corner cutting; open arcs keep their end points (the junctions), closed arcs are cut all
// round. Applied to arcs, shared edges get the same smoothing on both sides.
export function chaikin(coords, iterations = 2, closed = false) {
  let pts = coords;
  for (let it = 0; it < iterations; it++) {
    const out = [];
    const n = pts.length;
    if (closed) {
      const ring = pts.slice(0, -1);
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      out.push(out[0]);
    } else {
      if (n < 3) return pts;
      out.push(pts[0]);
      for (let i = 0; i < n - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        if (i > 0) out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        if (i < n - 2) out.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      out.push(pts[n - 1]);
    }
    pts = out;
  }
  return pts;
}

// Douglas–Peucker that keeps the first and last point.
export function simplifyLine(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = -1, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Simplify or smooth every arc with fn(coords, closed) and reassemble: the arc-level operations
// keep junctions fixed, so neighbouring polygons stay glued.
export function mapArcs(features, fn, { precision = 7 } = {}) {
  const topo = buildTopology(features, { precision });
  topo.arcs = topo.arcs.map((a) => {
    const closed = a.length > 3 && keyOf(a[0], precision) === keyOf(a[a.length - 1], precision);
    return fn(a, closed);
  });
  return assemble(features, topo);
}

// Signed area of a ring in its own units (positive = counter-clockwise with y up).
export function ringArea(r) {
  let s = 0;
  for (let i = 0, n = r.length - 1; i < n; i++) s += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return s / 2;
}

export function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Group rings into polygons: counter-clockwise (y up) rings are outers, the others holes that go
// into the smallest outer containing them. Returns an array of polygons (arrays of rings) with the
// right-hand rule of RFC 7946 (outer counter-clockwise, holes clockwise).
export function ringsToPolygons(rings) {
  const outers = [], holes = [];
  for (const r of rings) (ringArea(r) > 0 ? outers : holes).push(r);
  const polys = outers.map((o) => ({ area: Math.abs(ringArea(o)), rings: [o] }));
  for (const h of holes) {
    const p = h[0];
    let best = null;
    for (const poly of polys) if (pointInRing(p, poly.rings[0]) && (!best || poly.area < best.area)) best = poly;
    if (best) best.rings.push(h);
  }
  return polys.map((p) => p.rings);
}

// Quality check: points of one feature lying on a segment of another without being a vertex there
// (a T-junction: the two boundaries do not share that stretch exactly).
export function tJunctions(features, { precision = 7, tol } = {}) {
  const eps = tol ?? 2 * 10 ** -precision;
  const verts = new Map();
  features.forEach((f, fi) => linearParts(f.geometry).forEach((p) => p.coords.forEach((c) => verts.set(keyOf(c, precision), c))));
  const out = [];
  features.forEach((f, fi) => linearParts(f.geometry).forEach((part) => {
    const keys = new Set(part.coords.map((c) => keyOf(c, precision)));
    for (let i = 0; i < part.coords.length - 1; i++) {
      const a = part.coords[i], b = part.coords[i + 1];
      const minx = Math.min(a[0], b[0]) - eps, maxx = Math.max(a[0], b[0]) + eps, miny = Math.min(a[1], b[1]) - eps, maxy = Math.max(a[1], b[1]) + eps;
      for (const [k, v] of verts) {
        if (keys.has(k) || v[0] < minx || v[0] > maxx || v[1] < miny || v[1] > maxy) continue;
        if (distToSegment(v, a, b) < eps) out.push({ feature: fi, at: v });
      }
    }
  }));
  return out;
}

export function distToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
  let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function projectOnSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
  let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return { t, point: [a[0] + t * dx, a[1] + t * dy] };
}
