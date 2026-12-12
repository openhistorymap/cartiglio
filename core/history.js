// Undo and redo. An action records, for each feature it touched, a copy from before and after
// (and its position in the layer), for each raster patch the values before and after, and for
// whole values (the DEM, a manifest field) the old and new object.

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

export class History {
  constructor(world, onChange = () => {}) { this.world = world; this.undoStack = []; this.redoStack = []; this.cur = null; this.onChange = onChange; this.limit = 200; }

  begin(label) { this.cur = { label, features: new Map(), rasters: [], values: [] }; return this; }

  // Call before changing (or removing, or adding) a feature.
  touch(layer, id) {
    if (!this.cur) return this;
    const k = layer + '\u0000' + id;
    if (this.cur.features.has(k)) return this;
    const feats = this.world.features(layer);
    const i = feats.findIndex((f) => f.id === id);
    this.cur.features.set(k, { layer, id, index: i < 0 ? feats.length : i, before: i < 0 ? null : clone(feats[i]) });
    return this;
  }
  touchAll(layer) { for (const f of this.world.features(layer)) this.touch(layer, f.id); return this; }

  raster(name, x0, y0, w, h) {
    if (!this.cur) return this;
    const r = this.world.raster(name);
    const W = r.grid.width;
    const before = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) before[j * w + i] = r.data[(y0 + j) * W + x0 + i];
    this.cur.rasters.push({ name, x0, y0, w, h, before });
    return this;
  }

  // A raster patch whose "before" values the caller kept (a brush stroke copies the raster at its
  // start and records only the rectangle it changed).
  rasterPatch(name, x0, y0, w, h, before) {
    if (this.cur) this.cur.rasters.push({ name, x0, y0, w, h, before });
    return this;
  }

  value(obj, key) { if (this.cur) this.cur.values.push({ obj, key, before: obj[key] }); return this; }

  commit() {
    const a = this.cur;
    this.cur = null;
    if (!a) return;
    for (const e of a.features.values()) {
      const f = this.world.features(e.layer).find((x) => x.id === e.id);
      e.after = f ? clone(f) : null;
      if (f) e.afterIndex = this.world.features(e.layer).indexOf(f);
    }
    for (const r of a.rasters) {
      const rr = this.world.raster(r.name), W = rr.grid.width;
      r.after = new Float32Array(r.w * r.h);
      for (let j = 0; j < r.h; j++) for (let i = 0; i < r.w; i++) r.after[j * r.w + i] = rr.data[(r.y0 + j) * W + r.x0 + i];
    }
    for (const v of a.values) v.after = v.obj[v.key];
    if (!a.features.size && !a.rasters.length && !a.values.length) return;
    this.undoStack.push(a);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.onChange(a, 'do');
  }

  apply(a, dir) {
    const which = dir === 'undo' ? 'before' : 'after';
    const layers = new Set();
    const entries = [...a.features.values()];
    // remove all touched features first, then put back the wanted versions in index order
    for (const e of entries) {
      const l = this.world.layer(e.layer);
      l.fc.features = l.fc.features.filter((f) => f.id !== e.id);
      layers.add(e.layer);
    }
    const back = entries.filter((e) => e[which]).sort((x, y) => (dir === 'undo' ? x.index - y.index : (x.afterIndex ?? x.index) - (y.afterIndex ?? y.index)));
    for (const e of back) {
      const l = this.world.layer(e.layer);
      const at = Math.min(dir === 'undo' ? e.index : e.afterIndex ?? e.index, l.fc.features.length);
      l.fc.features.splice(at, 0, clone(e[which]));
    }
    for (const n of layers) this.world.layer(n).dirty = true;
    for (const r of a.rasters) {
      const rr = this.world.raster(r.name), W = rr.grid.width, src = r[which];
      for (let j = 0; j < r.h; j++) for (let i = 0; i < r.w; i++) rr.data[(r.y0 + j) * W + r.x0 + i] = src[j * r.w + i];
      rr.dirty = true;
    }
    for (const v of a.values) v.obj[v.key] = v[which];
    this.onChange(a, dir);
  }

  undo() { const a = this.undoStack.pop(); if (a) { this.apply(a, 'undo'); this.redoStack.push(a); } return a; }
  redo() { const a = this.redoStack.pop(); if (a) { this.apply(a, 'redo'); this.undoStack.push(a); } return a; }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
}
