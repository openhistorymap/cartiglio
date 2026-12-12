// Editing with topology. A vertex is identified by its (rounded) coordinate: moving, inserting or
// deleting a vertex acts on every feature of the topology layers that has it, so a border shared by
// two regions, or a coastline shared by land and sea, moves as one. New polygons can be clipped
// against their neighbours (no overlaps) and noded onto them (no T-junctions), and snapping makes
// new vertices land exactly on existing ones.
import { keyOf, linearParts, distToSegment, projectOnSegment, ringArea } from './topology.js';
import { roundNum } from './format.js';
import { turf } from './libs.js';

function* positions(f) {
  const g = f.geometry;
  if (!g) return;
  if (g.type === 'Point') { yield { arr: null, i: -1, part: null, pos: g.coordinates, set: (p) => { g.coordinates = p; } }; return; }
  if (g.type === 'MultiPoint') { for (let i = 0; i < g.coordinates.length; i++) yield { arr: g.coordinates, i, pos: g.coordinates[i] }; return; }
  for (const part of linearParts(g)) for (let i = 0; i < part.coords.length; i++) yield { arr: part.coords, i, part, pos: part.coords[i] };
}

export class Topo {
  constructor(world) { this.world = world; }
  get precision() { return this.world.precision; }
  key(p) { return keyOf(p, this.precision); }
  round(p) { return [roundNum(p[0], this.precision), roundNum(p[1], this.precision)]; }

  layers(includePoints = false) {
    const ls = this.world.topologyLayers();
    if (includePoints) for (const l of this.world.layers.values()) if (!ls.includes(l)) ls.push(l);
    return ls;
  }

  // Every occurrence of a vertex: [{ layer, feature, arr, i, part }]
  occurrences(key, { includePoints = false } = {}) {
    const out = [];
    for (const l of this.layers(includePoints)) {
      for (const f of l.fc.features) {
        for (const o of positions(f)) if (this.key(o.pos) === key) out.push({ layer: l.name, feature: f, ...o });
      }
    }
    return out;
  }

  // Move a vertex everywhere it is used. Returns the touched { layer, id } list.
  moveVertex(key, to, { history, includePoints = false } = {}) {
    const p = this.round(to);
    const occ = this.occurrences(key, { includePoints });
    for (const o of occ) history?.touch(o.layer, o.feature.id);
    for (const o of occ) {
      if (o.arr === null) o.set(p.slice());
      else {
        o.arr[o.i] = p.slice();
        if (o.part?.closed) {
          const n = o.arr.length - 1;
          if (o.i === 0) o.arr[n] = p.slice();
          else if (o.i === n) o.arr[0] = p.slice();
        }
      }
      this.world.layer(o.layer).dirty = true;
    }
    return occ.map((o) => ({ layer: o.layer, id: o.feature.id }));
  }

  // Move a point feature. Line vertices at the same place (a road snapped to a town) follow it;
  // polygon vertices (a border that happens to pass there) do not.
  movePoint(layerName, id, to, { history } = {}) {
    const f = this.world.features(layerName).find((x) => x.id === id);
    if (!f || f.geometry?.type !== 'Point') return [];
    const key = this.key(f.geometry.coordinates);
    const p = this.round(to);
    const touched = [{ layer: layerName, id }];
    history?.touch(layerName, id);
    f.geometry.coordinates = p.slice();
    this.world.layer(layerName).dirty = true;
    for (const l of this.layers()) {
      for (const g of l.fc.features) {
        if (!/LineString/.test(g.geometry?.type || '')) continue;
        let hit = false;
        for (const part of linearParts(g.geometry)) part.coords.forEach((c, i) => { if (this.key(c) === key) { if (!hit) history?.touch(l.name, g.id); hit = true; part.coords[i] = p.slice(); } });
        if (hit) { touched.push({ layer: l.name, id: g.id }); l.dirty = true; }
      }
    }
    return touched;
  }

  // Insert a vertex on every segment a–b (in either direction).
  insertVertex(aKey, bKey, at, { history } = {}) {
    const p = this.round(at);
    const touched = [];
    for (const l of this.layers()) {
      for (const f of l.fc.features) {
        for (const part of linearParts(f.geometry)) {
          for (let i = part.coords.length - 2; i >= 0; i--) {
            const ka = this.key(part.coords[i]), kb = this.key(part.coords[i + 1]);
            if ((ka === aKey && kb === bKey) || (ka === bKey && kb === aKey)) {
              history?.touch(l.name, f.id);
              part.coords.splice(i + 1, 0, p.slice());
              touched.push({ layer: l.name, id: f.id });
              l.dirty = true;
            }
          }
        }
      }
    }
    return touched;
  }

  // Delete a vertex everywhere, unless a ring or line would become too short.
  deleteVertex(key, { history } = {}) {
    const occ = this.occurrences(key);
    for (const o of occ) {
      if (o.arr === null) return { ok: false, reason: 'point' };
      const min = o.part?.closed ? 5 : 3;
      if (o.arr.length < min) return { ok: false, reason: 'too few vertices' };
    }
    for (const o of occ) history?.touch(o.layer, o.feature.id);
    // remove from the end of each array so indices stay valid
    const byArr = new Map();
    for (const o of occ) { if (!byArr.has(o.arr)) byArr.set(o.arr, { o, idx: [] }); byArr.get(o.arr).idx.push(o.i); }
    for (const { o, idx } of byArr.values()) {
      for (const i of idx.sort((a, b) => b - a)) o.arr.splice(i, 1);
      if (o.part?.closed) { const a = o.arr; if (this.key(a[0]) !== this.key(a[a.length - 1])) a.push(a[0].slice()); }
      this.world.layer(o.layer).dirty = true;
    }
    return { ok: true, touched: occ.map((o) => ({ layer: o.layer, id: o.feature.id })) };
  }

  // Snap a position to a vertex or an edge within `tol` (degrees). Points snap to points too.
  snap(p, tol, { layers, excludeId, points = true, skipKey, edges = true } = {}) {
    let best = null;
    const ls = layers ? layers.map((n) => this.world.layers.get(n)).filter(Boolean) : this.layers(points);
    for (const l of ls) {
      for (const f of l.fc.features) {
        if (f.id === excludeId || !f.geometry) continue;
        for (const o of positions(f)) {
          if (skipKey && this.key(o.pos) === skipKey) continue;
          const d = Math.hypot(o.pos[0] - p[0], o.pos[1] - p[1]);
          if (d <= tol && (!best || best.kind !== 'vertex' || d < best.d)) best = { kind: 'vertex', d, pos: o.pos.slice(), key: this.key(o.pos), layer: l.name, id: f.id };
        }
      }
    }
    if (best || !edges) return best || { kind: 'none', pos: this.round(p) };
    for (const l of this.layers()) {
      if (layers && !layers.includes(l.name)) continue;
      for (const f of l.fc.features) {
        if (f.id === excludeId) continue;
        for (const part of linearParts(f.geometry)) {
          for (let i = 0; i + 1 < part.coords.length; i++) {
            const a = part.coords[i], b = part.coords[i + 1];
            const d = distToSegment(p, a, b);
            if (d <= tol && (!best || d < best.d)) best = { kind: 'edge', d, pos: this.round(projectOnSegment(p, a, b).point), aKey: this.key(a), bKey: this.key(b), layer: l.name, id: f.id };
          }
        }
      }
    }
    return best || { kind: 'none', pos: this.round(p) };
  }

  // Make every vertex of `features` that lies on an edge of another topology feature a vertex of
  // that edge too, and the other way round: shared stretches then have identical vertices.
  node(featureIds, { history, eps } = {}) {
    const e = eps ?? 3 * 10 ** -this.precision;
    const mine = new Set(featureIds);
    const all = [];
    for (const l of this.layers()) for (const f of l.fc.features) all.push({ layer: l.name, f });
    const verts = (subset) => {
      const m = new Map();
      for (const { f } of subset) for (const o of positions(f)) if (o.arr) m.set(this.key(o.pos), o.pos);
      return [...m.values()];
    };
    const insertInto = (targets, pts) => {
      for (const { layer, f } of targets) {
        for (const part of linearParts(f.geometry)) {
          for (let i = part.coords.length - 2; i >= 0; i--) {
            const a = part.coords[i], b = part.coords[i + 1];
            const ka = this.key(a), kb = this.key(b);
            const onSeg = pts.filter((v) => { const k = this.key(v); return k !== ka && k !== kb && distToSegment(v, a, b) < e; })
              .map((v) => ({ v, t: projectOnSegment(v, a, b).t })).sort((x, y) => x.t - y.t);
            if (onSeg.length) {
              history?.touch(layer, f.id);
              part.coords.splice(i + 1, 0, ...onSeg.map((s) => s.v.slice()));
              this.world.layer(layer).dirty = true;
            }
          }
        }
      }
    };
    const changed = all.filter((x) => mine.has(x.f.id)), others = all.filter((x) => !mine.has(x.f.id));
    insertInto(others, verts(changed));
    insertInto(changed, verts(others));
  }

  // Add a polygon to a layer without overlapping the polygons already there: the new shape is cut
  // by its neighbours, then noded onto them. Returns the added features (none if nothing is left).
  addPolygon(layerName, ring, { id, properties = {}, history, clip = true } = {}) {
    const T = turf();
    let r = ring.map((p) => this.round(p));
    if (this.key(r[0]) !== this.key(r[r.length - 1])) r.push(r[0].slice());
    if (ringArea(r) < 0) r = r.reverse();
    let geom = { type: 'Polygon', coordinates: [r] };
    if (clip) {
      for (const f of this.world.features(layerName)) {
        if (!f.geometry || !/Polygon/.test(f.geometry.type)) continue;
        const d = T.difference(T.featureCollection([{ type: 'Feature', properties: {}, geometry: geom }, f]));
        if (!d) return [];
        geom = d.geometry;
      }
    }
    const roundG = (g) => {
      const rr = (ring2) => ring2.map((p) => this.round(p));
      return g.type === 'Polygon' ? { type: 'Polygon', coordinates: g.coordinates.map(rr) } : { type: 'MultiPolygon', coordinates: g.coordinates.map((pl) => pl.map(rr)) };
    };
    geom = roundG(geom);
    const feat = { type: 'Feature', id, properties: { ...properties }, geometry: geom };
    history?.touch(layerName, id);
    const l = this.world.layer(layerName);
    l.fc.features.push(feat);
    l.dirty = true;
    this.node([id], { history });
    return [feat];
  }
}
