// A world (or a transcription) in memory, read from and written to the files of a repository.
//
// Fantasy worlds use the OFM layout at the repository root: timeline.json, map.json, render.json,
// gaia.json and <layer>.geojson files (locations, regions, rivers, roads, mountains, oceans,
// nobility, plus what the editor adds: land, biomes, forests, contours). Historical transcriptions
// use layers/<layer>.geojson and georef/annotation.json. Both keep the editor's own state in
// cartographer.json, painted rasters in cartographer/paint/*.png, and the terrain in dem.tif
// (+ dem.json). Files the editor did not change are never rewritten.
import { stringifyFeatureCollection, stringifyManifest, roundNum } from './format.js';
import { contentId } from './ids.js';
import { FANTASY_LAYERS, HISTORICAL_LAYERS } from './schema.js';
import { pngToRaster, rasterToPNG } from './png.js';
import { writeCOG, readGeoTIFF } from './geotiff.js';
import { makeGrid, gridFor } from './grid.js';

const dec = new TextDecoder();
const text = (b) => (typeof b === 'string' ? b : dec.decode(b));

export const RASTERS = {
  land: { scale: 1, label: 'land' },
  height: { scale: 6000, label: 'height (m)' },
  heightw: { scale: 1, label: 'height weight' },
  rain: { scale: 1, label: 'rain' },
  warmth: { scale: 1, label: 'warmth' },
  forest: { scale: 1, label: 'forest density' },
};

export const DEFAULT_HELPERS = {
  fantasy: { procedural: true, terrain: true, biomes: true, forests: true, springs: true, autoRoute: true, autoTerrain: true, updateStyle: true, commitTiles: false, numericDates: false, rebaseWhenDisjoint: true, foundry: true },
  historical: { procedural: false, terrain: false, biomes: false, forests: false, springs: false, autoRoute: false, autoTerrain: false, updateStyle: false, commitTiles: false, numericDates: false, rebaseWhenDisjoint: true, foundry: true },
};

function detectIndent(t) {
  const m = /\n([ \t]+)\S/.exec(t || '');
  return m ? m[1] : '  ';
}

export class World {
  constructor() {
    this.kind = 'fantasy';
    this.manifest = null;
    this.layers = new Map();
    this.rasters = new Map();
    this.dem = null;
    this.timeline = null; this.timelineText = null; this.timelineDirty = false;
    this.style = null; this.styleText = null; this.styleDirty = false;
    this.georef = null; this.georefDirty = false;
    this.manifestDirty = false;
    this.otherFiles = [];
  }

  get precision() { return this.manifest?.precision ?? (this.kind === 'historical' ? 7 : 6); }
  get helpers() { return { ...DEFAULT_HELPERS[this.kind], ...(this.manifest?.helpers || {}) }; }
  layerPath(name) { return this.manifest?.layout === 'layers' ? `layers/${name}.geojson` : `${name}.geojson`; }
  schema() { return this.kind === 'historical' ? HISTORICAL_LAYERS : FANTASY_LAYERS; }

  layer(name, create = true) {
    let l = this.layers.get(name);
    if (!l && create) {
      l = { name, path: this.layerPath(name), fc: { type: 'FeatureCollection', features: [] }, dirty: true, isNew: true };
      this.layers.set(name, l);
      if (this.style && this.helpers.updateStyle) this.addStyleLayer(name);
    }
    return l;
  }

  features(name) { return this.layers.get(name)?.fc.features || []; }

  setFeatures(name, features) {
    const l = this.layer(name);
    l.fc = { ...l.fc, features };
    l.dirty = true;
  }

  // All features of the layers that share topology.
  topologyLayers() {
    const names = new Set(this.schema().filter((d) => d.topology).map((d) => d.name));
    return [...this.layers.values()].filter((l) => names.has(l.name) || (!this.schema().some((d) => d.name === l.name) && l.fc.features.some((f) => /Polygon|LineString/.test(f.geometry?.type))));
  }

  // The OFM style gets a source and a simple layer for a layer the editor created.
  addStyleLayer(name) {
    const st = this.style;
    if (!st || !st.sources || st.sources[name]) return;
    const sample = Object.values(st.sources).find((s) => s.type === 'geojson' && typeof s.data === 'string');
    const base = sample ? sample.data.replace(/[^/]+\.geojson$/, '') : '';
    st.sources[name] = { type: 'geojson', data: `${base}${name}.geojson` };
    const paint = {
      land: { type: 'fill', paint: { 'fill-color': '#d8cfa8' } },
      biomes: { type: 'fill', paint: { 'fill-color': '#9fb27a', 'fill-opacity': 0.6 } },
      forests: { type: 'fill', paint: { 'fill-color': '#5f8a4f', 'fill-opacity': 0.55 } },
      contours: { type: 'line', paint: { 'line-color': '#8a6d4a', 'line-width': 0.6, 'line-opacity': 0.6 } },
    }[name] || { type: 'line', paint: { 'line-color': '#444444', 'line-width': 1 } };
    st.layers = st.layers || [];
    // land and biomes go under everything except the background and rasters
    const idx = ['land', 'biomes', 'forests'].includes(name) ? Math.max(1, st.layers.findIndex((l) => l.type !== 'background' && l.type !== 'raster')) : st.layers.length;
    st.layers.splice(idx < 0 ? st.layers.length : idx, 0, { id: name, source: name, ...paint });
    this.styleDirty = true;
  }

  markTimed(name) {
    const st = this.style;
    if (!st || !this.helpers.updateStyle) return;
    st.metadata = st.metadata || {};
    st.metadata.ofm = st.metadata.ofm || {};
    const t = (st.metadata.ofm.timed = st.metadata.ofm.timed || []);
    if (!t.some((e) => e.source === name)) { t.push({ source: name, field_from: 'start_date', field_to: 'end_date' }); this.styleDirty = true; }
  }

  paintGrid() {
    const p = this.manifest.paint;
    return makeGrid(p.bbox, p.width, p.height);
  }
  terrainGrid() {
    const t = this.manifest.terrain;
    return makeGrid(t.bbox, t.width, t.height);
  }
  raster(name, create = true) {
    let r = this.rasters.get(name);
    if (!r && create) {
      const g = this.paintGrid();
      r = { grid: g, data: new Float32Array(g.width * g.height), dirty: false };
      this.rasters.set(name, r);
    }
    return r;
  }
}

export function newWorld({ kind = 'fantasy', name = 'New world', bbox, date, seed, source } = {}) {
  const w = new World();
  w.kind = kind;
  const box = bbox || (kind === 'fantasy' ? [-3, -2, 3, 2] : [11.31, 44.48, 11.37, 44.51]);
  const pg = gridFor(box, 384 * 384), tg = gridFor(box, 512 * 512);
  w.manifest = {
    cartiglio: 1, kind, name, layout: kind === 'fantasy' ? 'ofm' : 'layers', precision: kind === 'fantasy' ? 6 : 7,
    geojson: { layout: 'vertex', generated: 'feature' },
    seed: seed ?? 1, helpers: { ...DEFAULT_HELPERS[kind] },
    paint: { bbox: box, width: pg.width, height: pg.height },
    terrain: { bbox: box, width: tg.width, height: tg.height, contourInterval: kind === 'fantasy' ? 100 : 10, options: {} },
  };
  if (date !== undefined) w.manifest.date = String(date);
  if (source) w.manifest.source = source;
  w.manifestDirty = true;
  if (kind === 'fantasy') {
    w.timeline = { size: 3, name, url: '/' + slug(name), date: Number(date ?? 1), mode: 'local', base: { zoom: 5, lat: (box[1] + box[3]) / 2, lng: (box[0] + box[2]) / 2 }, tags: ['fantasy'], copyright: '', description: '' };
    w.timelineDirty = true;
    w.style = { version: 8, name, metadata: { ofm: { parentMap: null, parentLocation: [0, 0], copyright: '', description: '', sources: [] } }, sources: {}, glyphs: 'https://statictiles.fantasymaps.org/fonts/{fontstack}/{range}.pbf', layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#7a99b0' } }] };
    w.styleDirty = true;
  }
  return w;
}

export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'world';

// Which files of a repository the editor reads.
export function wantedFile(path, size = 0) {
  if (/^raw\//.test(path) || /\/tiles\//.test(path) || /^dem\/\d+\//.test(path)) return false;
  if (/\.(geojson|json)$/.test(path)) return size < 30e6;
  if (/^cartographer\/paint\/[a-z]+\.png$/.test(path)) return true;
  if (path === 'dem.tif') return size < 60e6;
  return /\.md$/.test(path) && !path.includes('/');
}

// files: Map path -> Uint8Array | string
export async function loadWorld(files) {
  const w = new World();
  const get = (p) => (files.has(p) ? text(files.get(p)) : null);
  const man = get('cartographer.json');
  w.manifest = man ? JSON.parse(man) : null;
  w.manifestText = man;
  w.timelineText = get('timeline.json');
  w.timeline = w.timelineText ? JSON.parse(w.timelineText) : null;
  w.styleText = get('map.json');
  w.style = w.styleText ? JSON.parse(w.styleText) : null;
  w.kind = w.manifest?.kind || (w.timeline ? 'fantasy' : 'historical');
  const layout = w.manifest?.layout || (w.timeline ? 'ofm' : 'layers');
  const layerFiles = [...files.keys()].filter((p) => (layout === 'ofm' ? /^[^/]+\.geojson$/.test(p) : /^layers\/[^/]+\.geojson$/.test(p))).sort();
  for (const path of layerFiles) {
    const name = path.replace(/^layers\//, '').replace(/\.geojson$/, '');
    let fc;
    try { fc = JSON.parse(get(path)); } catch (e) { w.otherFiles.push({ path, error: String(e) }); continue; }
    if (fc.type !== 'FeatureCollection') { w.otherFiles.push({ path, error: 'not a FeatureCollection' }); continue; }
    fc.features = (fc.features || []).map((f, i) => (f.id === undefined || f.id === null ? { ...f, id: contentId(name, f, i) } : f));
    w.layers.set(name, { name, path, fc, dirty: false, original: get(path) });
  }
  // bounds of the data, for worlds opened without a manifest
  let box = w.manifest?.paint?.bbox;
  if (!box) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const visit = (c) => { if (typeof c[0] === 'number') { x0 = Math.min(x0, c[0]); y0 = Math.min(y0, c[1]); x1 = Math.max(x1, c[0]); y1 = Math.max(y1, c[1]); } else c.forEach(visit); };
    for (const l of w.layers.values()) for (const f of l.fc.features) if (f.geometry?.coordinates) visit(f.geometry.coordinates);
    box = x0 === Infinity ? [-10, -8, 10, 8] : [x0, y0, x1, y1].map((v) => roundNum(v, 4));
    box = [Math.max(-180, box[0]), Math.max(-85, box[1]), Math.min(180, box[2]), Math.min(85, box[3])];
  }
  if (!w.manifest) {
    const pg = gridFor(box, 384 * 384), tg = gridFor(box, 512 * 512);
    w.manifest = {
      cartiglio: 1, kind: w.kind, name: w.timeline?.name || 'Untitled', layout, precision: w.kind === 'fantasy' ? 6 : 7,
      geojson: { layout: 'vertex', generated: 'feature' }, seed: 1, helpers: { ...DEFAULT_HELPERS[w.kind] },
      paint: { bbox: box, width: pg.width, height: pg.height },
      terrain: { bbox: box, width: tg.width, height: tg.height, contourInterval: 100, options: {} },
    };
    if (w.timeline?.date !== undefined) w.manifest.date = String(w.timeline.date);
    // the manifest is only written when something else is saved
    w.manifestDirty = false;
  }
  for (const name of Object.keys(RASTERS)) {
    const p = `cartographer/paint/${name}.png`;
    if (!files.has(p)) continue;
    const r = pngToRaster(files.get(p));
    const g = w.paintGrid();
    if (r.width !== g.width || r.height !== g.height) continue;
    const data = r.data;
    if (RASTERS[name].scale !== 1) for (let i = 0; i < data.length; i++) data[i] *= RASTERS[name].scale;
    w.rasters.set(name, { grid: g, data, dirty: false });
  }
  if (files.has('dem.tif')) {
    const b = files.get('dem.tif');
    const t = await readGeoTIFF(typeof b === 'string' ? new TextEncoder().encode(b) : b);
    const meta = get('dem.json');
    w.dem = { grid: t.grid, data: t.data, dirty: false, meta: meta ? JSON.parse(meta) : null };
  }
  const gj = get('georef/annotation.json');
  if (gj) w.georef = JSON.parse(gj);
  return w;
}

// The files to commit: only what changed.
export function saveWorld(w, { force = false } = {}) {
  const out = [];
  const gl = w.manifest?.geojson || {};
  for (const l of w.layers.values()) {
    if (!l.dirty && !force) continue;
    const generated = l.name === 'contours';
    const content = stringifyFeatureCollection(l.fc, { precision: w.precision, layout: generated ? gl.generated || 'feature' : gl.layout || 'vertex' });
    if (force || content !== l.original) out.push({ path: l.path, content });
  }
  if (w.timeline && (w.timelineDirty || force)) {
    const t = JSON.stringify(w.timeline, null, detectIndent(w.timelineText)) + (w.timelineText?.endsWith('\n') || !w.timelineText ? '\n' : '');
    if (t !== w.timelineText) out.push({ path: 'timeline.json', content: t });
  }
  if (w.style && (w.styleDirty || force)) {
    const t = JSON.stringify(w.style, null, detectIndent(w.styleText)) + (w.styleText?.endsWith('\n') || !w.styleText ? '\n' : '');
    if (t !== w.styleText) out.push({ path: 'map.json', content: t });
  }
  for (const [name, r] of w.rasters) {
    if (!r.dirty && !force) continue;
    out.push({ path: `cartographer/paint/${name}.png`, content: rasterToPNG(r.data, r.grid.width, r.grid.height, 255 / RASTERS[name].scale) });
  }
  if (w.dem && (w.dem.dirty || force)) {
    out.push({ path: 'dem.tif', content: writeCOG(w.dem.grid, w.dem.data) });
    out.push({ path: 'dem.json', content: stringifyManifest(w.dem.meta || {}) });
  }
  if (w.georef && (w.georefDirty || force)) out.push({ path: 'georef/annotation.json', content: JSON.stringify(w.georef, null, 2) + '\n' });
  const m = stringifyManifest(w.manifest);
  if ((out.length || w.manifestDirty || force) && m !== w.manifestText) out.push({ path: 'cartographer.json', content: m });
  return out;
}

// After a successful commit: what was written is now the original.
export function markSaved(w, written) {
  const paths = new Map(written.map((c) => [c.path, c.content]));
  for (const l of w.layers.values()) { if (paths.has(l.path)) { l.original = paths.get(l.path); } l.dirty = false; l.isNew = false; }
  if (paths.has('timeline.json')) w.timelineText = paths.get('timeline.json');
  if (paths.has('map.json')) w.styleText = paths.get('map.json');
  if (paths.has('cartographer.json')) w.manifestText = paths.get('cartographer.json');
  w.timelineDirty = w.styleDirty = w.georefDirty = w.manifestDirty = false;
  for (const r of w.rasters.values()) r.dirty = false;
  if (w.dem) w.dem.dirty = false;
}

export function isDirty(w) {
  return [...w.layers.values()].some((l) => l.dirty) || w.timelineDirty || w.styleDirty || w.georefDirty || [...w.rasters.values()].some((r) => r.dirty) || !!w.dem?.dirty;
}
