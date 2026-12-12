// The map: a MapLibre style built from the world's layers in one of four looks (parchment, ink,
// painted, plain), terrain-RGB tiles served from the in-memory DEM, the painted-raster overlay and
// the warped scan.
import { S, on, emit } from './state.js';
import { toDecimalYear } from '../core/time.js';
import { terrainTilePNG, nativeZoom } from '../core/terrainrgb.js';
import { BIOMES } from '../core/procgen.js';
import { linearParts } from '../core/topology.js';
import config from './config.js';

export let map = null;
// true once the current style is set up (sources and layers exist); tiles may still be loading
let ready = false;
const isReady = () => !!map && ready;
const FONT = { reg: ['Noto Sans Regular'], it: ['Noto Sans Italic'], bold: ['Open Sans Semibold'] };

export const PALETTES = {
  parchment: { sea: '#b8c9c2', land: '#efe3c4', coast: '#6b5434', ink: '#4a3a26', label: '#3b2c1c', halo: '#f6eed8', region: '#9b6b3c', road: '#8a5a32', river: '#4f7c8c', contour: '#a07c52', forest: '#9caf7e', biomeOpacity: 0.45, shadow: '#5b4630', highlight: '#fff6df', accent: '#7a5c38', building: '#c9b48a', paper: 0.22 },
  ink: { sea: '#ffffff', land: '#ffffff', coast: '#111111', ink: '#111111', label: '#111111', halo: '#ffffff', region: '#444444', road: '#222222', river: '#222222', contour: '#555555', forest: '#ffffff', biomeOpacity: 0, shadow: '#000000', highlight: '#ffffff', accent: '#222222', building: '#d9d9d9', paper: 0 },
  painted: { sea: '#5f93b8', land: '#d4c48a', coast: '#2f4a3a', ink: '#2c2a22', label: '#1f1a12', halo: '#fffbe9', region: '#7a2f2f', road: '#6b3f22', river: '#2f6fa0', contour: '#5c4a2a', forest: '#4d7d43', biomeOpacity: 0.85, shadow: '#2a2a3a', highlight: '#fff4cf', accent: '#3a2a1a', building: '#b79b6a', paper: 0.1 },
  plain: { sea: '#c6dbe6', land: '#f4f1ea', coast: '#3b6e8f', ink: '#333333', label: '#222222', halo: '#ffffff', region: '#b8573b', road: '#9a6a2a', river: '#2f7bb8', contour: '#9b8b74', forest: '#b6d3a3', biomeOpacity: 0.55, shadow: '#404040', highlight: '#ffffff', accent: '#555555', building: '#d8c9b0', paper: 0 },
};

// ---- patterns (generated, so nothing is downloaded) --------------------------------------------
function makePattern(id) {
  const size = id === 'paper' ? 128 : 16;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  if (id === 'paper') {
    const img = g.createImageData(size, size);
    let s = 7;
    for (let i = 0; i < size * size; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const v = 200 + ((s >> 8) % 56);
      img.data[i * 4] = v; img.data[i * 4 + 1] = v - 12; img.data[i * 4 + 2] = v - 38; img.data[i * 4 + 3] = 70 + ((s >> 3) % 60);
    }
    g.putImageData(img, 0, 0);
  } else if (id === 'hatch') {
    g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, 8.5); g.lineTo(16, 8.5); g.stroke();
  } else if (id === 'trees') {
    g.fillStyle = 'rgba(40,60,30,.75)';
    for (const [x, y] of [[3, 4], [11, 3], [7, 10], [14, 12], [2, 13]]) { g.beginPath(); g.arc(x, y, 1.4, 0, 7); g.fill(); }
  } else if (id === 'peak') {
    g.fillStyle = '#7a5c38'; g.strokeStyle = '#fff6df'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(8, 2); g.lineTo(15, 14); g.lineTo(1, 14); g.closePath(); g.fill(); g.stroke();
  } else return;
  map.addImage(id, g.getImageData(0, 0, size, size), { pixelRatio: id === 'paper' ? 1 : 1 });
}

// ---- display data --------------------------------------------------------------------------------
const FAR = 1e9;
function displayFC(name) {
  const feats = S.world ? S.world.features(name) : [];
  return {
    type: 'FeatureCollection',
    features: feats.filter((f) => f.geometry).map((f) => ({
      type: 'Feature',
      geometry: f.geometry,
      properties: { ...flatProps(f.properties), __id: String(f.id), __layer: name, __s: toDecimalYear(f.properties?.start_date) ?? -FAR, __e: toDecimalYear(f.properties?.end_date) ?? FAR },
    })),
  };
}
const flatProps = (p = {}) => Object.fromEntries(Object.entries(p).filter(([, v]) => v === null || typeof v !== 'object'));

// ---- style -----------------------------------------------------------------------------------------
const FEATURE_LAYERS = []; // [{ id, layer }] the layers that hold world features (for clicks and time)
const baseFilter = new Map();

function glyphs() {
  const base = new URL('vendor/fonts/', location.href).href;
  return base + '{fontstack}/{range}.pbf';
}

export function buildStyle() {
  const P = PALETTES[S.style] || PALETTES.parchment;
  const w = S.world;
  const historical = w?.kind === 'historical';
  const sources = {}, layers = [];
  FEATURE_LAYERS.length = 0;
  baseFilter.clear();
  const add = (l, featureLayer, filter) => {
    if (filter) l.filter = filter;
    if (filter) baseFilter.set(l.id, filter);
    layers.push(l);
    if (featureLayer) FEATURE_LAYERS.push({ id: l.id, layer: featureLayer });
  };
  layers.push({ id: 'background', type: 'background', paint: { 'background-color': historical ? '#ece6da' : P.sea } });
  if (historical && S.reference) {
    sources.reference = { type: 'raster', tiles: [config.referenceTiles], tileSize: 256, maxzoom: 19, attribution: config.referenceAttribution };
    layers.push({ id: 'reference', type: 'raster', source: 'reference', paint: { 'raster-opacity': 0.55, 'raster-saturation': -0.6 } });
  }
  const names = w ? [...new Set([...w.schema().map((d) => d.name), ...w.layers.keys()])] : [];
  for (const n of names) sources['L:' + n] = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  const src = (n) => 'L:' + n;
  const poly = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
  const line = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
  const point = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
  const has = (n) => names.includes(n);

  if (S.scan?.warped) {
    sources.scan = { type: 'canvas', canvas: S.scan.warped.canvas, coordinates: S.scan.warped.coords, animate: false };
    layers.push({ id: 'scan', type: 'raster', source: 'scan', paint: { 'raster-opacity': S.scan.opacity ?? 0.8, 'raster-fade-duration': 0 } });
  }
  if (has('oceans')) {
    add({ id: 'oceans-fill', type: 'fill', source: src('oceans'), paint: { 'fill-color': P.sea } }, 'oceans', poly);
    if (S.style === 'ink') add({ id: 'oceans-hatch', type: 'fill', source: src('oceans'), paint: { 'fill-pattern': 'hatch', 'fill-opacity': 0.5 } }, null, ['all', poly, ['!=', ['get', 'class'], 'lake']]);
  }
  if (has('land')) {
    add({ id: 'land-fill', type: 'fill', source: src('land'), paint: { 'fill-color': P.land } }, 'land', poly);
    if (P.paper) add({ id: 'land-paper', type: 'fill', source: src('land'), paint: { 'fill-pattern': 'paper', 'fill-opacity': P.paper } }, null, poly);
  }
  if (has('biomes') && P.biomeOpacity > 0) {
    const seen = new Set(), pairs = [];
    for (const b of BIOMES) { const k = b.tags.biome || b.tags.natural; if (!seen.has(k)) { seen.add(k); pairs.push(k, b.color); } }
    for (const [k, c] of [['wood', '#7f9f62'], ['grassland', '#b5c77d'], ['heath', '#b9b9a0'], ['scrub', '#a9a86a'], ['sand', '#e3cf98']]) if (!seen.has(k)) { seen.add(k); pairs.push(k, c); }
    const colour = ['match', ['coalesce', ['get', 'biome'], ['get', 'natural'], ''], ...pairs, '#c9c6a5'];
    add({ id: 'biomes-fill', type: 'fill', source: src('biomes'), paint: { 'fill-color': colour, 'fill-opacity': P.biomeOpacity } }, 'biomes', poly);
  }
  if (has('landuse')) add({ id: 'landuse-fill', type: 'fill', source: src('landuse'), paint: { 'fill-color': ['match', ['get', 'landuse'], 'farmland', '#e8dfb0', ['match', ['get', 'leisure'], 'garden', '#c7dba8', '#e6dcc4']], 'fill-opacity': 0.6, 'fill-outline-color': P.ink } }, 'landuse', poly);
  if (has('forests')) {
    add({ id: 'forests-fill', type: 'fill', source: src('forests'), paint: { 'fill-color': P.forest, 'fill-opacity': S.style === 'ink' ? 0 : 0.7 } }, 'forests', poly);
    if (S.style !== 'plain') add({ id: 'forests-trees', type: 'fill', source: src('forests'), paint: { 'fill-pattern': 'trees', 'fill-opacity': 0.8 } }, null, poly);
  }
  if (w?.dem && S.demResult !== false) {
    const g = w.dem.grid;
    const bounds = [Math.max(-180, g.west), Math.max(-85, g.south), Math.min(180, g.east), Math.min(85, g.north)];
    const def = { type: 'raster-dem', tiles: [`cartodem://${S.demVersion}/{z}/{x}/{y}`], tileSize: 256, encoding: 'mapbox', maxzoom: Math.min(15, nativeZoom(g)), bounds };
    sources.dem = { ...def };
    sources['dem-hs'] = { ...def };
    if (S.hillshade) layers.push({ id: 'hillshade', type: 'hillshade', source: 'dem-hs', paint: { 'hillshade-shadow-color': P.shadow, 'hillshade-highlight-color': P.highlight, 'hillshade-accent-color': P.shadow, 'hillshade-exaggeration': S.style === 'painted' ? 0.7 : 0.45, 'hillshade-illumination-anchor': 'map' } });
  }
  if (has('contours') && S.contoursOn) {
    add({ id: 'contours-line', type: 'line', source: src('contours'), paint: { 'line-color': P.contour, 'line-width': ['case', ['==', ['get', 'contour:index'], 'yes'], 1.1, 0.5], 'line-opacity': S.style === 'ink' ? 0.9 : 0.65 } }, 'contours', line);
    add({ id: 'contours-label', type: 'symbol', source: src('contours'), minzoom: 6, layout: { 'symbol-placement': 'line', 'text-field': ['to-string', ['get', 'ele']], 'text-font': FONT.reg, 'text-size': 10, 'symbol-spacing': 400 }, paint: { 'text-color': P.contour, 'text-halo-color': P.halo, 'text-halo-width': 1 } }, null, ['all', line, ['==', ['get', 'contour:index'], 'yes']]);
  }
  for (const n of ['regions', 'boundaries']) {
    if (!has(n)) continue;
    add({ id: `${n}-fill`, type: 'fill', source: src(n), paint: { 'fill-color': ['coalesce', ['get', 'color'], P.region], 'fill-opacity': 0.1 } }, n, poly);
    add({ id: `${n}-line`, type: 'line', source: src(n), paint: { 'line-color': ['coalesce', ['get', 'color'], P.region], 'line-width': 1.6, 'line-dasharray': [3, 2] } }, n, poly);
  }
  if (has('water')) {
    add({ id: 'water-fill', type: 'fill', source: src('water'), paint: { 'fill-color': '#9cc3d5', 'fill-opacity': 0.8, 'fill-outline-color': P.river } }, 'water', poly);
    add({ id: 'water-line', type: 'line', source: src('water'), paint: { 'line-color': P.river, 'line-width': 2.2 } }, 'water', line);
  }
  if (has('buildings')) add({ id: 'buildings-fill', type: 'fill', source: src('buildings'), paint: { 'fill-color': P.building, 'fill-outline-color': P.ink, 'fill-opacity': 0.85 } }, 'buildings', poly);
  if (has('land')) add({ id: 'coast', type: 'line', source: src('land'), paint: { 'line-color': P.coast, 'line-width': S.style === 'ink' ? 1.8 : 1.2 } }, null, poly);
  if (has('oceans')) add({ id: 'lakes-line', type: 'line', source: src('oceans'), paint: { 'line-color': P.coast, 'line-width': 0.8 } }, null, ['all', poly, ['==', ['get', 'class'], 'lake']]);
  if (has('rivers')) {
    const wdt = ['coalesce', ['to-number', ['get', 'width']], 4];
    add({ id: 'rivers-line', type: 'line', source: src('rivers'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': P.river, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 3, ['max', 0.6, ['*', 0.04, wdt]], 8, ['max', 1, ['*', 0.18, wdt]], 13, ['*', 1.6, wdt]] } }, 'rivers', line);
    add({ id: 'rivers-label', type: 'symbol', source: src('rivers'), layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name'], ''], 'text-font': FONT.it, 'text-size': 11 }, paint: { 'text-color': P.river, 'text-halo-color': P.halo, 'text-halo-width': 1.2 } }, null, line);
  }
  if (has('roads')) {
    const major = ['match', ['get', 'highway'], ['primary', 'trunk', 'motorway', 'secondary'], true, false];
    const track = ['==', ['get', 'highway'], 'track'];
    add({ id: 'roads-line', type: 'line', source: src('roads'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['coalesce', ['get', 'color'], P.road], 'line-width': ['case', major, 2.2, 1.3] } }, 'roads', ['all', line, ['!', track]]);
    add({ id: 'roads-track', type: 'line', source: src('roads'), paint: { 'line-color': ['coalesce', ['get', 'color'], P.road], 'line-width': 1.2, 'line-dasharray': [2, 1.5] } }, 'roads', ['all', line, track]);
    add({ id: 'roads-label', type: 'symbol', source: src('roads'), minzoom: 7, layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name'], ''], 'text-font': FONT.reg, 'text-size': 10 }, paint: { 'text-color': P.road, 'text-halo-color': P.halo, 'text-halo-width': 1 } }, null, line);
  }
  if (has('walls')) add({ id: 'walls-line', type: 'line', source: src('walls'), paint: { 'line-color': P.ink, 'line-width': 3, 'line-opacity': 0.85 } }, 'walls', line);
  if (has('mountains')) {
    add({ id: 'mountains-ridge', type: 'line', source: src('mountains'), layout: { 'line-cap': 'round' }, paint: { 'line-color': P.accent, 'line-width': 1.6, 'line-dasharray': [0.5, 2] } }, 'mountains', line);
    add({ id: 'mountains-area', type: 'fill', source: src('mountains'), paint: { 'fill-color': P.accent, 'fill-opacity': 0.08 } }, 'mountains', poly);
    add({ id: 'mountains-peak', type: 'symbol', source: src('mountains'), layout: { 'icon-image': 'peak', 'icon-allow-overlap': true, 'text-field': ['concat', ['coalesce', ['get', 'name'], ''], ['case', ['all', ['has', 'name'], ['has', 'ele']], '\n', ''], ['case', ['has', 'ele'], ['concat', ['to-string', ['get', 'ele']], ' m'], '']], 'text-font': FONT.it, 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true }, paint: { 'text-color': P.accent, 'text-halo-color': P.halo, 'text-halo-width': 1.2 } }, 'mountains', point);
  }
  // any other layer of the world
  const known = new Set(['oceans', 'land', 'biomes', 'landuse', 'forests', 'contours', 'regions', 'boundaries', 'water', 'buildings', 'rivers', 'roads', 'walls', 'mountains', 'locations', 'places']);
  for (const n of names.filter((x) => !known.has(x))) {
    add({ id: `${n}-gfill`, type: 'fill', source: src(n), paint: { 'fill-color': ['coalesce', ['get', 'color'], '#999'], 'fill-opacity': 0.15 } }, n, poly);
    add({ id: `${n}-gline`, type: 'line', source: src(n), paint: { 'line-color': ['coalesce', ['get', 'color'], '#666'], 'line-width': 1 } }, n, ['any', poly, line]);
    add({ id: `${n}-gpoint`, type: 'circle', source: src(n), paint: { 'circle-radius': 4, 'circle-color': '#b03030', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } }, n, point);
  }
  for (const n of ['locations', 'places']) {
    if (!has(n)) continue;
    const size = ['match', ['get', 'place'], 'city', 6, 'town', 4.5, 'village', 3, 3.5];
    add({ id: `${n}-circle`, type: 'circle', source: src(n), paint: { 'circle-radius': size, 'circle-color': ['match', ['get', 'historic'], ['castle', 'ruins', 'city_gate'], P.accent, P.ink], 'circle-stroke-color': P.halo, 'circle-stroke-width': 1.5 } }, n, point);
    add({ id: `${n}-label`, type: 'symbol', source: src(n), layout: { 'text-field': ['coalesce', ['get', 'name'], ['get', 'title'], ''], 'text-font': ['match', ['get', 'place'], 'city', ['literal', FONT.bold], ['literal', FONT.reg]], 'text-size': ['match', ['get', 'place'], 'city', 14, 'town', 12, 11], 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-optional': true }, paint: { 'text-color': P.label, 'text-halo-color': P.halo, 'text-halo-width': 1.4 } }, n, point);
  }
  // overlays
  if (S.paintOverlay) {
    sources.paint = { type: 'canvas', canvas: S.paintOverlay.canvas, coordinates: S.paintOverlay.coords, animate: false };
    layers.push({ id: 'paint', type: 'raster', source: 'paint', paint: { 'raster-opacity': 0.55, 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } });
  }
  for (const id of ['sel', 'draft', 'handles', 'gcps', 'diff']) sources[id] = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  layers.push(
    { id: 'diff-fill', type: 'fill', source: 'diff', filter: poly, paint: { 'fill-color': ['match', ['get', 'change'], 'added', '#2f9e44', 'removed', '#e03131', '#f59f00'], 'fill-opacity': 0.3 } },
    { id: 'diff-line', type: 'line', source: 'diff', paint: { 'line-color': ['match', ['get', 'change'], 'added', '#2f9e44', 'removed', '#e03131', '#f59f00'], 'line-width': 3 } },
    { id: 'diff-point', type: 'circle', source: 'diff', filter: point, paint: { 'circle-radius': 8, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 3, 'circle-stroke-color': ['match', ['get', 'change'], 'added', '#2f9e44', 'removed', '#e03131', '#f59f00'] } },
    { id: 'sel-fill', type: 'fill', source: 'sel', filter: poly, paint: { 'fill-color': '#d9480f', 'fill-opacity': 0.12 } },
    { id: 'sel-line', type: 'line', source: 'sel', paint: { 'line-color': '#d9480f', 'line-width': 2.5 } },
    { id: 'sel-point', type: 'circle', source: 'sel', filter: point, paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#d9480f', 'circle-stroke-width': 2.5 } },
    { id: 'draft-fill', type: 'fill', source: 'draft', filter: poly, paint: { 'fill-color': '#1971c2', 'fill-opacity': 0.12 } },
    { id: 'draft-line', type: 'line', source: 'draft', filter: ['!', point], paint: { 'line-color': '#1971c2', 'line-width': 2, 'line-dasharray': [2, 1] } },
    { id: 'draft-point', type: 'circle', source: 'draft', filter: point, paint: { 'circle-radius': ['match', ['get', 'kind'], 'brush', ['get', 'r'], 4], 'circle-color': ['match', ['get', 'kind'], 'brush', 'rgba(25,113,194,0.08)', '#1971c2'], 'circle-stroke-color': '#1971c2', 'circle-stroke-width': ['match', ['get', 'kind'], 'snap', 3, 1] } },
    { id: 'handles-mid', type: 'circle', source: 'handles', filter: ['==', ['get', 'kind'], 'm'], paint: { 'circle-radius': 3.5, 'circle-color': '#ffffff', 'circle-stroke-color': '#d9480f', 'circle-stroke-width': 1, 'circle-opacity': 0.8 } },
    { id: 'handles-v', type: 'circle', source: 'handles', filter: ['==', ['get', 'kind'], 'v'], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, ['case', ['get', 'shared'], 3.5, 2.5], 10, ['case', ['get', 'shared'], 6, 5]], 'circle-color': ['case', ['get', 'active'], '#d9480f', ['get', 'shared'], '#ffd8a8', '#ffffff'], 'circle-stroke-color': '#d9480f', 'circle-stroke-width': 1.5 } },
    { id: 'gcps-circle', type: 'circle', source: 'gcps', paint: { 'circle-radius': 9, 'circle-color': ['case', ['get', 'pending'], '#f59f00', '#1971c2'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } },
    { id: 'gcps-label', type: 'symbol', source: 'gcps', layout: { 'text-field': ['get', 'n'], 'text-font': FONT.bold, 'text-size': 11, 'text-allow-overlap': true }, paint: { 'text-color': '#fff' } },
  );
  return { version: 8, name: 'cartiglio-' + S.style, glyphs: glyphs(), sources, layers };
}

// ---- data refresh -------------------------------------------------------------------------------
export function refreshData(names) {
  if (!S.world || !isReady()) return;
  const all = names || [...new Set([...S.world.schema().map((d) => d.name), ...S.world.layers.keys()])];
  for (const n of all) {
    const s = map.getSource('L:' + n);
    if (s) s.setData(displayFC(n));
    else if (S.world.layers.has(n)) { rebuild(); return; }
  }
  refreshSelection();
}

export function timeFilter() {
  if (S.allDates || S.date === null) return null;
  return ['all', ['<=', ['get', '__s'], S.date], ['>', ['get', '__e'], S.date]];
}
export function applyTime() {
  if (!isReady()) return;
  const tf = timeFilter();
  for (const { id } of FEATURE_LAYERS) {
    const b = baseFilter.get(id);
    map.setFilter(id, tf ? (b ? ['all', b, tf] : tf) : b || null);
  }
  for (const id of ['coast', 'lakes-line', 'oceans-hatch', 'land-paper', 'forests-trees', 'rivers-label', 'roads-label', 'contours-label']) {
    if (!map.getLayer(id)) continue;
    const b = baseFilter.get(id);
    map.setFilter(id, tf ? (b ? ['all', b, tf] : tf) : b || null);
  }
}

export function applyVisibility() {
  if (!isReady()) return;
  for (const l of map.getStyle().layers) {
    const src = l.source || '';
    if (!src.startsWith('L:')) continue;
    map.setLayoutProperty(l.id, 'visibility', S.hidden.has(src.slice(2)) ? 'none' : 'visible');
  }
}

export function rebuild() {
  if (!map) return;
  ready = false;
  map.setStyle(buildStyle(), { diff: false });
  map.once('styledata', () => {
    const wait = () => {
      if (!map.style?._loaded) { setTimeout(wait, 30); return; }
      ready = true;
      refreshData(); applyTime(); applyVisibility(); applyTerrain(); refreshOverlays();
      emit('styled');
    };
    wait();
  });
}

// A new DEM: point the raster-dem sources at fresh tile URLs instead of rebuilding the style.
export function refreshDem() {
  if (!isReady() || !map.getSource('dem') || !S.world?.dem) { rebuild(); return; }
  const url = [`cartodem://${S.demVersion}/{z}/{x}/{y}`];
  map.getSource('dem').setTiles(url);
  map.getSource('dem-hs').setTiles(url);
  refreshData(['contours']);
}

export function applyTerrain() {
  if (!isReady()) return;
  if (S.terrain3d && map.getSource('dem')) {
    map.setTerrain({ source: 'dem', exaggeration: S.world?.kind === 'historical' ? 2 : 1.4 });
    if (map.getPitch() < 30) map.easeTo({ pitch: 60, duration: 600 });
  } else {
    map.setTerrain(null);
    if (!S.terrain3d && map.getPitch() > 0) map.easeTo({ pitch: 0, duration: 400 });
  }
}

// ---- selection, handles, draft --------------------------------------------------------------------
export function refreshSelection() {
  if (!isReady()) return;
  const sel = S.selection && S.world?.features(S.selection.layer).find((f) => f.id === S.selection.id);
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: sel ? [{ type: 'Feature', properties: {}, geometry: sel.geometry }] : [] });
  const hs = [];
  if (sel && S.tool === 'select' && sel.geometry && sel.geometry.type !== 'Point') {
    const counts = S.topo ? vertexShareCounts(sel) : new Map();
    const total = linearParts(sel.geometry).reduce((a, p) => a + p.coords.length, 0);
    const dense = total > 400;
    for (const part of linearParts(sel.geometry)) {
      const n = part.closed ? part.coords.length - 1 : part.coords.length;
      for (let i = 0; i < n; i++) {
        const k = S.topo.key(part.coords[i]);
        hs.push({ type: 'Feature', properties: { kind: 'v', key: k, shared: (counts.get(k) || 0) > 1, active: S.vertex === k }, geometry: { type: 'Point', coordinates: part.coords[i] } });
        if (!dense && i + 1 < part.coords.length) {
          const a = part.coords[i], b = part.coords[i + 1];
          hs.push({ type: 'Feature', properties: { kind: 'm', a: k, b: S.topo.key(b) }, geometry: { type: 'Point', coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } });
        }
      }
    }
  }
  map.getSource('handles')?.setData({ type: 'FeatureCollection', features: hs });
}

function vertexShareCounts(sel) {
  const keys = new Set();
  for (const part of linearParts(sel.geometry)) for (const c of part.coords) keys.add(S.topo.key(c));
  const counts = new Map();
  for (const l of S.topo.layers()) for (const f of l.fc.features) {
    if (f.id === sel.id) continue;
    for (const part of linearParts(f.geometry)) for (const c of part.coords) { const k = S.topo.key(c); if (keys.has(k)) counts.set(k, 2); }
  }
  return counts;
}

export function setDraft(features) {
  map?.getSource('draft')?.setData({ type: 'FeatureCollection', features });
}
export function setDiff(features) {
  map?.getSource('diff')?.setData({ type: 'FeatureCollection', features });
}

// ---- overlays: painted raster and the warped scan -------------------------------------------------
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
const latOf = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * (180 / Math.PI);

const RAMP = {
  land: (v) => (v > 0.5 ? [86, 140, 70, 200] : [40, 90, 160, 60]),
  height: (v) => { const t = Math.min(1, v / 4000); return [120 + 120 * t, 90 + 130 * t, 60 + 150 * t, 210]; },
  heightw: (v) => [255, 140, 0, 255 * v],
  rain: (v) => [40 + 30 * (1 - v), 90 + 60 * (1 - v), 120 + 135 * v, 200],
  warmth: (v) => [70 + 185 * v, 90, 230 - 190 * v, 190],
  forest: (v) => [30, 100 + 60 * v, 40, 230 * v],
};

// Draw the raster named `name` into a canvas whose rows are linear in Web Mercator, so it lines up.
export function drawPaintOverlay(name) {
  const r = S.world?.rasters.get(name) || (name ? S.world?.raster(name) : null);
  if (!r) { S.paintOverlay = null; return; }
  const g = r.grid;
  let ov = S.paintOverlay;
  if (!ov || ov.grid !== g) {
    const canvas = document.createElement('canvas');
    canvas.width = g.width; canvas.height = g.height;
    const n = Math.min(85, g.north), s = Math.max(-85, g.south);
    ov = S.paintOverlay = { canvas, grid: g, coords: [[g.west, n], [g.east, n], [g.east, s], [g.west, s]], name, ctx: canvas.getContext('2d') };
    ov.img = ov.ctx.createImageData(g.width, g.height);
    ov.rows = new Int32Array(g.height);
    const y0 = mercY(n), y1 = mercY(s);
    for (let k = 0; k < g.height; k++) ov.rows[k] = Math.min(g.height - 1, Math.max(0, Math.floor((g.north - latOf(y0 + ((k + 0.5) / g.height) * (y1 - y0))) / g.dy)));
  }
  ov.name = name;
  const ramp = RAMP[name] || RAMP.land;
  const height = name === 'height' ? S.world.raster('heightw').data : null;
  const d = ov.img.data;
  for (let k = 0; k < g.height; k++) {
    const row = ov.rows[k] * g.width;
    for (let i = 0; i < g.width; i++) {
      const v = r.data[row + i];
      const o = (k * g.width + i) * 4;
      let c = ramp(v);
      if (height && height[row + i] <= 0) c = [0, 0, 0, 0];
      if (name !== 'land' && name !== 'height' && v <= 0) c = [0, 0, 0, 0];
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = c[3];
    }
  }
  ov.ctx.putImageData(ov.img, 0, 0);
  const src = map?.getSource('paint');
  if (src) { src.play(); requestAnimationFrame(() => src.pause()); } else rebuild();
}
export function hidePaintOverlay() { if (S.paintOverlay) { S.paintOverlay = null; rebuild(); } }

export function refreshOverlays() {
  const src = map?.getSource('scan');
  if (src) { src.play(); requestAnimationFrame(() => src.pause()); }
  const p = map?.getSource('paint');
  if (p) { p.play(); requestAnimationFrame(() => p.pause()); }
}

// ---- init ---------------------------------------------------------------------------------------
export function initMap() {
  maplibregl.addProtocol('cartodem', async (params) => {
    const m = /cartodem:\/\/\d+\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    const dem = S.world?.dem;
    if (!m || !dem) throw new Error('no DEM');
    const [z, x, y] = m.slice(1).map(Number);
    return { data: terrainTilePNG(dem.grid, dem.data, z, x, y, 256, -1).buffer };
  });
  map = new maplibregl.Map({
    container: 'map', style: buildStyle(), center: [0, 0], zoom: 2, maxPitch: 75,
    preserveDrawingBuffer: true, attributionControl: { compact: true }, fadeDuration: 0,
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  map.on('styleimagemissing', (e) => makePattern(e.id));
  map.doubleClickZoom.disable();
  window.__cartiglioMap = map;
  return map;
}

on('time', applyTime);
