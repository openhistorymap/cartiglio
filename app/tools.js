// The tools: select and edit vertices (with topology and snapping), draw points, lines and areas,
// ridges and peaks, paint rasters, drop springs, route roads, and pin control points.
import { S, emit, hint, toast } from './state.js';
import { map, refreshData, refreshSelection, setDraft, drawPaintOverlay, hidePaintOverlay } from './map.js';
import { t } from './i18n.js';
import { newId } from '../core/ids.js';
import { POINT_TYPES, LINE_TYPES, AREA_TYPES } from '../core/schema.js';
import { toGrid } from '../core/grid.js';
import { linearParts } from '../core/topology.js';
import * as terrain from './terrain.js';

const ICON = {
  select: '<path d="M5 3l12 7-5 1.5L9.5 17z"/>',
  point: '<circle cx="11" cy="9" r="3.2"/><path d="M11 20s-6-6.2-6-11a6 6 0 0112 0c0 4.8-6 11-6 11z" fill="none"/>',
  line: '<path d="M3 16c3-8 6-1 9-7s4-4 7-6" fill="none"/><circle cx="3" cy="16" r="1.6"/><circle cx="19" cy="3" r="1.6"/>',
  area: '<path d="M4 7l7-4 7 5-2 9H6z" fill="none"/>',
  ridge: '<path d="M2 17l5-8 3 4 4-8 6 12z" fill="none"/>',
  peak: '<path d="M11 3l8 15H3z" fill="none"/><path d="M8.5 8l2.5 2 2.5-2" fill="none"/>',
  brush: '<path d="M15 3l4 4-8 8-4-4z" fill="none"/><path d="M7 11c-3 0-4 3-4 6 3 0 6-1 6-4"/>',
  spring: '<path d="M11 2C8 7 5 10 5 13.5a6 6 0 0012 0C17 10 14 7 11 2z" fill="none"/><path d="M8.5 14a2.5 2.5 0 002.5 2.5" fill="none"/>',
  route: '<circle cx="4" cy="16" r="2"/><circle cx="18" cy="5" r="2"/><path d="M5.5 14.5C9 12 6 8 10 7s6 1 6.5-1" fill="none" stroke-dasharray="2 2"/>',
  gcp: '<circle cx="11" cy="11" r="5" fill="none"/><path d="M11 2v5M11 15v5M2 11h5M15 11h5" fill="none"/>',
};

export const TOOLS = [
  { id: 'select', key: 'v', group: 'edit' },
  { id: 'point', key: 'p', group: 'draw' },
  { id: 'line', key: 'l', group: 'draw' },
  { id: 'area', key: 'a', group: 'draw' },
  { id: 'ridge', key: 'r', group: 'terrain', when: () => S.world?.helpers.terrain },
  { id: 'peak', key: 'k', group: 'terrain', when: () => S.world?.helpers.terrain },
  { id: 'brush', key: 'b', group: 'terrain', when: () => S.world?.helpers.procedural },
  { id: 'spring', key: 's', group: 'terrain', when: () => S.world?.helpers.springs && S.world?.helpers.terrain },
  { id: 'route', key: 'o', group: 'terrain', when: () => S.world?.helpers.autoRoute && S.world?.helpers.terrain },
  { id: 'gcp', key: 'g', group: 'scan', when: () => S.world?.kind === 'historical' || !!S.scan },
];

export function renderToolbar() {
  const el = document.getElementById('toolbar');
  let html = '', group = '';
  for (const tl of TOOLS) {
    const vis = !tl.when || tl.when();
    if (vis && tl.group !== group) { group = tl.group; html += `<div class="group">${t('group_' + group)}</div>`; }
    html += `<button class="tool${S.tool === tl.id ? ' active' : ''}" data-tool="${tl.id}" ${vis ? '' : 'hidden'} title="${t('tool_' + tl.id + '_help')} (${tl.key.toUpperCase()})"><svg class="ico" viewBox="0 0 22 22" width="22" height="22" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">${ICON[tl.id]}</svg><span>${t('tool_' + tl.id)}</span></button>`;
  }
  el.innerHTML = html;
  el.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
}

let draft = null;   // { coords, snaps } while drawing a line or area
let drag = null;    // { kind, ... } while dragging
let routeFrom = null;

export function setTool(id) {
  cancelDraft();
  S.tool = id;
  routeFrom = null;
  if (id === 'brush') drawPaintOverlay(S.opts.brush); else hidePaintOverlay();
  if (id !== 'select') S.vertex = null;
  renderToolbar();
  refreshSelection();
  hint(t('hint_' + id));
  map.getCanvas().style.cursor = id === 'select' ? '' : 'crosshair';
  emit('tool', id);
}

function cancelDraft() { draft = null; setDraft([]); }

// tolerance in degrees for `px` screen pixels at a point
function tolAt(point, px = S.opts.snapPx) {
  const a = map.unproject(point), b = map.unproject([point.x + px, point.y + px]);
  return Math.max(Math.abs(b.lng - a.lng), Math.abs(b.lat - a.lat));
}
const ll = (e) => [e.lngLat.lng, e.lngLat.lat];

function featureLayersAt(point, pad = 5) {
  const ids = (map.getStyle().layers || []).filter((l) => (l.source || '').startsWith('L:') && l.type !== 'symbol').map((l) => l.id);
  const hits = map.queryRenderedFeatures([[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]], { layers: ids })
    .filter((h) => !S.hidden.has(h.properties.__layer) && h.properties.__layer !== 'contours');
  // prefer points, then lines, then the smallest areas (the sea last)
  const area = (h) => {
    const f = S.world.features(h.properties.__layer).find((x) => String(x.id) === h.properties.__id);
    try { return f ? globalThis.turf.area(f) : Infinity; } catch { return Infinity; }
  };
  const rank = (f) => (f.geometry.type.includes('Point') ? 0 : f.geometry.type.includes('Line') ? 1 : 2);
  const seen = new Set();
  const uniq = hits.filter((h) => { const k = h.properties.__layer + '/' + h.properties.__id; if (seen.has(k)) return false; seen.add(k); return true; });
  const areas = new Map(uniq.filter((h) => rank(h) === 2).map((h) => [h, area(h)]));
  return uniq.sort((a, b) => rank(a) - rank(b) || (areas.get(a) ?? 0) - (areas.get(b) ?? 0));
}

export function defaultProps(base) {
  const p = { ...base };
  const w = S.world;
  if (w.kind === 'historical') {
    if (w.manifest.source?.date && !p.start_date) p.start_date = String(w.manifest.source.date);
    if (w.manifest.source?.url && !p.source) p.source = w.manifest.source.url;
  } else if (!S.allDates && S.date !== null && w.helpers.datesOnCreate) p.start_date = String(Math.floor(S.date));
  return p;
}

function addFeature(layer, f) {
  S.history.begin('add').touch(layer, f.id);
  S.world.layer(layer).fc.features.push(f);
  S.world.layer(layer).dirty = true;
  if (f.properties.start_date || f.properties.end_date) S.world.markTimed(layer);
  S.history.commit();
  select(layer, f.id);
  emit('data', [layer]);
}

export function select(layer, id) {
  S.selection = layer ? { layer, id } : null;
  S.vertex = null;
  refreshSelection();
  emit('selection', S.selection);
}

function snapPos(e, opts = {}) {
  const s = S.topo.snap(ll(e), tolAt(e.point), opts);
  return s;
}

function snapIndicator(s) {
  return s && s.kind !== 'none' ? [{ type: 'Feature', properties: { kind: 'snap' }, geometry: { type: 'Point', coordinates: s.pos } }] : [];
}

function drawDraft(extra) {
  if (!draft) return;
  const cs = extra ? [...draft.coords, extra] : draft.coords;
  const feats = cs.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } }));
  if (cs.length >= 2) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: draft.tool === 'area' && cs.length >= 3 ? [...cs, cs[0]] : cs } });
  if (draft.tool === 'area' && cs.length >= 3) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...cs, cs[0]]] } });
  setDraft(feats);
}

function lineDef() {
  if (S.tool === 'ridge') return LINE_TYPES.find((x) => x.type === 'ridge');
  return LINE_TYPES.find((x) => x.type === S.opts.lineType) || LINE_TYPES[0];
}
function layerFor(def) {
  const w = S.world;
  if (def.layer === 'rivers' && w.kind === 'historical') return 'water';
  if (def.layer === 'walls' && w.kind === 'fantasy') return 'roads';
  if (def.layer === 'regions' && w.kind === 'historical') return 'boundaries';
  if (def.layer === 'boundaries' && w.kind === 'fantasy') return 'regions';
  if (['buildings', 'landuse'].includes(def.layer) && w.kind === 'fantasy') return 'regions';
  return def.layer;
}

async function finishDraft() {
  if (!draft) return;
  const d = draft;
  const isArea = d.tool === 'area';
  if (d.coords.length < (isArea ? 3 : 2)) { toast(t('needMorePoints'), 'err'); return; }
  cancelDraft();
  const w = S.world;
  // vertices snapped onto an edge become vertices of that edge too
  S.history.begin(isArea ? 'area' : 'line');
  for (const s of d.snaps) if (s?.kind === 'edge') S.topo.insertVertex(s.aKey, s.bKey, s.pos, { history: S.history });
  if (isArea) {
    const def = AREA_TYPES.find((x) => x.type === S.opts.areaType) || AREA_TYPES[0];
    const layer = layerFor(def);
    const id = newId('a');
    const clip = S.opts.noOverlap && w.topologyLayers().some((l) => l.name === layer) && !['oceans', 'forests'].includes(layer);
    const added = S.topo.addPolygon(layer, [...d.coords, d.coords[0]], { id, properties: defaultProps(def.tags), history: S.history, clip });
    S.history.commit();
    if (!added.length) { toast(t('areaFullyCovered'), 'err'); return; }
    select(layer, id);
    emit('data', [layer]);
  } else {
    const def = lineDef();
    const layer = layerFor(def);
    const props = defaultProps(def.tags);
    if (S.tool === 'ridge') props.ele = Number(S.opts.ridgeEle);
    const f = { type: 'Feature', id: newId(S.tool === 'ridge' ? 'm' : 'w'), properties: props, geometry: { type: 'LineString', coordinates: d.coords } };
    S.history.touch(layer, f.id);
    w.layer(layer).fc.features.push(f);
    w.layer(layer).dirty = true;
    S.history.commit();
    select(layer, f.id);
    emit('data', [layer]);
    if (def.layer === 'rivers' && S.demResult) {
      const bad = riverUphill(d.coords);
      if (bad) toast(t('riverUphill'), 'err', 6000);
    }
  }
  if (w.helpers.autoTerrain && (S.tool === 'ridge' || lineDef().layer === 'rivers') && !isArea) emit('terrain-stale');
}

function riverUphill(coords) {
  const r = S.demResult;
  if (!r) return false;
  const h = (c) => { const [x, y] = toGrid(r.grid, c[0], c[1]); const i = Math.floor(x), j = Math.floor(y); return r.dem[j * r.grid.width + i]; };
  return h(coords[coords.length - 1]) > h(coords[0]);
}

// ---- brush --------------------------------------------------------------------------------------
function paintAt(e) {
  const w = S.world;
  const kind = S.opts.brush;
  const target = kind === 'land' || kind === 'sea' ? 'land' : kind;
  const r = w.raster(target);
  const g = r.grid;
  const [x, y] = toGrid(g, e.lngLat.lng, e.lngLat.lat);
  const edge = map.unproject([e.point.x + S.opts.brushSize, e.point.y]);
  const [x2] = toGrid(g, edge.lng, e.lngLat.lat);
  const rad = Math.max(0.8, Math.abs(x2 - x));
  const st = S.opts.brushStrength;
  const val = kind === 'land' ? 1 : kind === 'sea' ? 0 : kind === 'height' ? Number(S.opts.heightValue) : Number(S.opts.brushValue);
  const hw = kind === 'height' ? w.raster('heightw') : null;
  const i0 = Math.max(0, Math.floor(x - rad)), i1 = Math.min(g.width - 1, Math.ceil(x + rad));
  const j0 = Math.max(0, Math.floor(y - rad)), j1 = Math.min(g.height - 1, Math.ceil(y + rad));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const d = Math.hypot(i + 0.5 - x, j + 0.5 - y) / rad;
    if (d >= 1) continue;
    const k = (1 - d * d) * st;
    const idx = j * g.width + i;
    if (e.originalEvent?.altKey && hw) { hw.data[idx] = Math.max(0, hw.data[idx] - k); continue; }
    r.data[idx] += (val - r.data[idx]) * k;
    if (hw) hw.data[idx] = Math.min(1, hw.data[idx] + k);
  }
  drag.box = drag.box ? [Math.min(drag.box[0], i0), Math.min(drag.box[1], j0), Math.max(drag.box[2], i1), Math.max(drag.box[3], j1)] : [i0, j0, i1, j1];
  if (!drag.raf) drag.raf = requestAnimationFrame(() => { if (drag) drag.raf = 0; drawPaintOverlay(target); });
}

function endBrush() {
  const d = drag;
  drag = null;
  map.dragPan.enable();
  if (!d.box) { S.history.cur = null; return; }
  const [i0, j0, i1, j1] = d.box;
  for (const [name, before] of d.before) {
    const W = S.world.raster(name).grid.width, w = i1 - i0 + 1, h = j1 - j0 + 1;
    const sub = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) sub[j * w + i] = before[(j0 + j) * W + i0 + i];
    S.history.rasterPatch(name, i0, j0, w, h, sub);
    S.world.raster(name).dirty = true;
  }
  S.history.commit();
  drawPaintOverlay(d.target);
  emit('painted', d.target);
}

// ---- events ---------------------------------------------------------------------------------------
export function bindMapEvents() {
  map.on('mousedown', onDown);
  map.on('touchstart', (e) => { if (e.points?.length === 1) onDown(e); });
  map.on('mousemove', onMove);
  map.on('touchmove', (e) => { if (drag) onMove(e); });
  map.on('mouseup', onUp);
  map.on('touchend', onUp);
  map.on('click', onClick);
  map.on('dblclick', (e) => { if (draft) { e.preventDefault(); if (draft.coords.length > (draft.tool === 'area' ? 3 : 2)) draft.coords.pop(); finishDraft(); } });
  document.addEventListener('keydown', onKey);
}

function onDown(e) {
  if (!S.world) return;
  if (S.tool === 'brush') {
    e.preventDefault?.();
    map.dragPan.disable();
    const kind = S.opts.brush;
    const target = kind === 'land' || kind === 'sea' ? 'land' : kind;
    const names = kind === 'height' ? ['height', 'heightw'] : [target];
    drag = { kind: 'brush', target, before: new Map(names.map((n) => [n, Float32Array.from(S.world.raster(n).data)])) };
    S.history.begin('paint');
    paintAt(e);
    return;
  }
  if (S.tool !== 'select' || !S.selection) return;
  const sel = S.world.features(S.selection.layer).find((f) => f.id === S.selection.id);
  if (!sel) return;
  const p = e.point;
  if (!map.getLayer('handles-v') || !map.getLayer('handles-m')) return;
  const hs = map.queryRenderedFeatures([[p.x - 7, p.y - 7], [p.x + 7, p.y + 7]], { layers: ['handles-v', 'handles-m'] });
  if (sel.geometry.type === 'Point') {
    const sp = map.project(sel.geometry.coordinates);
    if (Math.hypot(sp.x - p.x, sp.y - p.y) < 12) {
      e.preventDefault?.(); map.dragPan.disable();
      S.history.begin('move');
      drag = { kind: 'point', layer: S.selection.layer, id: sel.id };
    }
    return;
  }
  if (!hs.length) return;
  e.preventDefault?.();
  map.dragPan.disable();
  const h = hs.find((x) => x.properties.kind === 'v') || hs[0];
  S.history.begin('vertex');
  let key = h.properties.key;
  if (h.properties.kind === 'm') {
    const pos = S.topo.round(h.geometry.coordinates);
    S.topo.insertVertex(h.properties.a, h.properties.b, pos, { history: S.history });
    key = S.topo.key(pos);
  }
  const occ = S.topo.occurrences(key);
  for (const o of occ) S.history.touch(o.layer, o.feature.id);
  S.vertex = key;
  drag = { kind: 'vertex', key, occ, layers: [...new Set(occ.map((o) => o.layer))] };
}

function onMove(e) {
  if (!S.world) return;
  if (drag?.kind === 'brush') { paintAt(e); return; }
  if (drag?.kind === 'vertex') {
    const s = S.topo.snap(ll(e), tolAt(e.point), { skipKey: drag.cur || drag.key, edges: false });
    const pos = s.kind === 'vertex' ? s.pos : S.topo.round(ll(e));
    drag.cur = S.topo.key(pos);
    for (const o of drag.occ) {
      o.arr[o.i] = pos.slice();
      if (o.part?.closed) { const n = o.arr.length - 1; if (o.i === 0) o.arr[n] = pos.slice(); else if (o.i === n) o.arr[0] = pos.slice(); }
    }
    drag.moved = true;
    drag.pos = pos;
    if (!drag.raf) drag.raf = requestAnimationFrame(() => { if (drag) { drag.raf = 0; refreshData(drag.layers); } });
    return;
  }
  if (drag?.kind === 'point') {
    const f0 = S.world.features(drag.layer).find((x) => x.id === drag.id);
    if (!drag.fromKey) drag.fromKey = S.topo.key(f0.geometry.coordinates);
    const s = S.topo.snap(ll(e), tolAt(e.point), { excludeId: drag.id, points: false, skipKey: drag.fromKey, edges: false });
    drag.pos = s.kind === 'none' ? S.topo.round(ll(e)) : s.pos;
    const f = S.world.features(drag.layer).find((x) => x.id === drag.id);
    if (!drag.from) drag.from = f.geometry.coordinates.slice();
    f.geometry.coordinates = drag.pos.slice();
    drag.moved = true;
    if (!drag.raf) drag.raf = requestAnimationFrame(() => { if (drag) { drag.raf = 0; refreshData([drag.layer]); } });
    return;
  }
  if (S.tool === 'brush') {
    setDraft([{ type: 'Feature', properties: { kind: 'brush', r: S.opts.brushSize }, geometry: { type: 'Point', coordinates: ll(e) } }]);
    return;
  }
  if (draft) {
    const s = snapPos(e);
    drawDraft(s.pos);
    return;
  }
  if (['point', 'line', 'area', 'ridge', 'route'].includes(S.tool)) setDraft(snapIndicator(snapPos(e, { points: true })));
}

function onUp() {
  if (!drag) return;
  if (drag.kind === 'brush') { endBrush(); return; }
  const d = drag;
  drag = null;
  map.dragPan.enable();
  if (d.kind === 'vertex') {
    if (d.pos) S.vertex = S.topo.key(d.pos);
    for (const n of d.layers) S.world.layer(n).dirty = true;
    S.history.commit();
    emit('data', d.layers);
    if (d.layers.some((n) => ['land', 'oceans', 'mountains', 'rivers'].includes(n)) && S.world.helpers.autoTerrain) emit('terrain-stale');
  } else if (d.kind === 'point') {
    if (d.moved) {
      const f = S.world.features(d.layer).find((x) => x.id === d.id);
      f.geometry.coordinates = d.from;
      const touched = S.topo.movePoint(d.layer, d.id, d.pos, { history: S.history });
      S.history.commit();
      emit('data', [...new Set(touched.map((x) => x.layer))]);
      if (d.layer === 'mountains' && S.world.helpers.autoTerrain) emit('terrain-stale');
    } else S.history.cur = null;
  }
}

async function onClick(e) {
  if (!S.world || drag) return;
  const tool = S.tool;
  if (tool === 'select') {
    const hv = map.getLayer('handles-v') ? map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ['handles-v'] }) : [];
    if (hv.length && S.selection) { S.vertex = hv[0].properties.key; refreshSelection(); return; }
    const hits = featureLayersAt(e.point);
    if (hits.length) select(hits[0].properties.__layer, hits[0].properties.__id);
    else select(null);
    return;
  }
  if (tool === 'point' || tool === 'peak') {
    const s = snapPos(e, { points: false });
    let def = tool === 'peak' ? POINT_TYPES.find((x) => x.type === 'peak') : POINT_TYPES.find((x) => x.type === S.opts.pointType) || POINT_TYPES[1];
    const layer = def.layer || (S.world.kind === 'historical' ? 'places' : 'locations');
    const props = defaultProps(def.tags);
    if (tool === 'peak') props.ele = Number(S.opts.peakEle);
    addFeature(layer, { type: 'Feature', id: newId(tool === 'peak' ? 'k' : 'p'), properties: props, geometry: { type: 'Point', coordinates: s.pos } });
    if (tool === 'peak' && S.world.helpers.autoTerrain) emit('terrain-stale');
    else { S.tab = 'feature'; emit('focus-name'); }
    return;
  }
  if (tool === 'line' || tool === 'area' || tool === 'ridge') {
    const s = snapPos(e);
    if (!draft) draft = { tool, coords: [], snaps: [] };
    const last = draft.coords[draft.coords.length - 1];
    if (last && last[0] === s.pos[0] && last[1] === s.pos[1]) { finishDraft(); return; }
    // clicking the first point closes an area, or closes a line into a loop
    if (draft.coords.length >= 3) {
      const f = map.project(draft.coords[0]);
      if (Math.hypot(f.x - e.point.x, f.y - e.point.y) < S.opts.snapPx) {
        if (tool !== 'area') { draft.coords.push(draft.coords[0].slice()); draft.snaps.push(null); }
        finishDraft();
        return;
      }
    }
    draft.coords.push(s.pos);
    draft.snaps.push(s);
    drawDraft();
    hint(t(tool === 'area' ? 'hint_area_more' : 'hint_line_more'));
    return;
  }
  if (tool === 'spring') { emit('spring', ll(e)); return; }
  if (tool === 'route') {
    const s = S.topo.snap(ll(e), tolAt(e.point, 14), { layers: [S.world.kind === 'historical' ? 'places' : 'locations'] });
    if (s.kind !== 'vertex') { toast(t('routeNeedsPlace'), 'err'); return; }
    if (!routeFrom) { routeFrom = s.pos; setDraft(snapIndicator(s)); hint(t('hint_route_second')); return; }
    const a = routeFrom; routeFrom = null;
    emit('route', { a, b: s.pos });
    hint(t('hint_route'));
    return;
  }
  if (tool === 'gcp') emit('gcp-map', ll(e));
}

function onKey(e) {
  if (!S.world) return;
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); emit(e.shiftKey ? 'redo' : 'undo'); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); emit('redo'); return; }
  if (typing || document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') { if (draft) cancelDraft(); else if (routeFrom) { routeFrom = null; setDraft([]); } else select(null); return; }
  if (e.key === 'Enter' && draft) { finishDraft(); return; }
  if (e.key === 'Backspace' && draft) { draft.coords.pop(); draft.snaps.pop(); drawDraft(); e.preventDefault(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.tool === 'select') {
    e.preventDefault();
    if (S.vertex) {
      S.history.begin('delete vertex');
      const r = S.topo.deleteVertex(S.vertex, { history: S.history });
      S.history.commit();
      if (!r.ok) toast(t('cannotDeleteVertex'), 'err');
      else { S.vertex = null; emit('data', [...new Set(r.touched.map((x) => x.layer))]); }
      return;
    }
    if (S.selection) emit('delete-selection');
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tl = TOOLS.find((x) => x.key === e.key.toLowerCase() && (!x.when || x.when()));
  if (tl) setTool(tl.id);
}

export function isDrafting() { return !!draft; }
export { linearParts };
