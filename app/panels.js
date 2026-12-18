// The side panel: Draw (tool options and layers), Feature (tags), Terrain (helpers), Scan
// (georeferencing), Save (GitHub, history, diffs), Export and Settings.
import { S, emit, on, esc, toast } from './state.js';
import { t, lang } from './i18n.js';
import { POINT_TYPES, LINE_TYPES, AREA_TYPES, typeOf, checkTags } from '../core/schema.js';
import { validateDates } from '../core/time.js';
import { setTool, select } from './tools.js';
import { map, PALETTES, applyVisibility, setDiff, drawPaintOverlay } from './map.js';
import { isDirty, saveWorld } from '../core/world.js';
import { BIOMES } from '../core/procgen.js';
import { SCALES } from '../core/foundry.js';

const TABS = ['draw', 'feature', 'terrain', 'scan', 'save', 'export', 'settings'];
const visibleTab = (id) => (id === 'terrain' ? S.world?.kind === 'fantasy' || S.world?.helpers.terrain || S.world?.kind === 'historical' : id === 'scan' ? S.world?.kind === 'historical' || !!S.scan : true);

export function renderTabs() {
  const el = document.getElementById('tabs');
  if (!visibleTab(S.tab)) S.tab = 'draw';
  el.innerHTML = TABS.filter(visibleTab).map((id) => `<button role="tab" data-tab="${id}" class="${S.tab === id ? 'active' : ''}">${t('tab_' + id)}</button>`).join('');
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
}

export function showTab(id) {
  S.tab = id;
  renderTabs();
  renderPanel();
  if (window.innerWidth <= 900) document.body.classList.add('panel-open');
}

export function renderPanel() {
  const el = document.getElementById('tabbody');
  if (!S.world) { el.innerHTML = `<p class="muted">${t('noWorld')}</p>`; return; }
  const fn = { draw: drawTab, feature: featureTab, terrain: terrainTab, scan: scanTab, save: saveTab, export: exportTab, settings: settingsTab }[S.tab];
  fn(el);
}

// ---------------------------------------------------------------------------------------------
function typeButtons(list, cur, key, filter = () => true) {
  return `<div class="typegrid">${list.filter(filter).map((d) => `<button type="button" data-${key}="${d.type}" class="${cur === d.type ? 'active' : ''}">${esc(d.label[lang()] || d.label.en)}</button>`).join('')}</div>`;
}

function drawTab(el) {
  const w = S.world;
  const hist = w.kind === 'historical';
  let opts = '';
  const tool = S.tool;
  if (tool === 'select') opts = `<p>${t('selectHelp')}</p>`;
  if (tool === 'point') opts = `<p>${t('pointHelp')}</p>` + typeButtons(POINT_TYPES, S.opts.pointType, 'ptype', (d) => d.type !== 'peak');
  if (tool === 'line') opts = `<p>${t('lineHelp')}</p>` + typeButtons(LINE_TYPES, S.opts.lineType, 'ltype', (d) => d.type !== 'ridge' && (hist ? d.type !== 'river' || true : d.type !== 'city_wall'));
  if (tool === 'area') opts = `<p>${t('areaHelp')}</p>` + typeButtons(AREA_TYPES, S.opts.areaType, 'atype', (d) => (hist ? !['realm', 'region', 'forest'].includes(d.type) : !['building', 'square_area', 'garden', 'farmland', 'town_area'].includes(d.type)))
    + `<label class="row"><input type="checkbox" id="noOverlap" ${S.opts.noOverlap ? 'checked' : ''}> ${t('noOverlap')}</label>`;
  if (tool === 'ridge') opts = `<p>${t('ridgeHelp')}</p><div class="field"><label>${t('heightM')}</label><input type="number" id="ridgeEle" value="${S.opts.ridgeEle}" step="50"></div>`;
  if (tool === 'peak') opts = `<p>${t('peakHelp')}</p><div class="field"><label>${t('heightM')}</label><input type="number" id="peakEle" value="${S.opts.peakEle}" step="50"></div>`;
  if (tool === 'brush') opts = brushOptions();
  if (tool === 'spring') opts = `<p>${t('springHelp')}</p>`;
  if (tool === 'route') opts = `<p>${t('routeHelp')}</p>`;
  if (tool === 'gcp') opts = `<p>${t('gcpHelp')}</p><button type="button" id="toScan">${t('openScanTab')}</button>`;
  const layers = [...new Set([...w.schema().map((d) => d.name), ...w.layers.keys()])];
  const P = PALETTES[S.style] || PALETTES.plain;
  const colour = { land: P.land, oceans: P.sea, regions: P.region, boundaries: P.region, biomes: BIOMES[6].color, forests: P.forest, rivers: P.river, water: P.river, roads: P.road, walls: P.ink, mountains: P.accent, locations: P.ink, places: P.ink, contours: P.contour, buildings: P.building, landuse: '#e8dfb0' };
  const rows = layers.map((n) => {
    const l = w.layers.get(n);
    const def = w.schema().find((d) => d.name === n);
    const count = l ? l.fc.features.length : 0;
    return `<div class="layer"><input type="checkbox" data-vis="${n}" ${S.hidden.has(n) ? '' : 'checked'} aria-label="${t('show')} ${esc(n)}"><span class="swatch" style="background:${colour[n] || '#bbb'}"></span><span>${esc(def ? def.label[lang()] || def.label.en : n)} <span class="muted small">${n}.geojson${def?.generated ? ' · ' + t('generated') : ''}</span></span><span class="muted small">${count}${l?.dirty ? ' •' : ''}</span></div>`;
  }).join('');
  el.innerHTML = `<h4>${t('tool_' + tool)}</h4>${opts}<h4>${t('layers')}</h4><div class="layers">${rows}</div><p class="muted small">${t('layersHelp')}</p>`;
  el.querySelectorAll('[data-ptype]').forEach((b) => b.addEventListener('click', () => { S.opts.pointType = b.dataset.ptype; renderPanel(); }));
  el.querySelectorAll('[data-ltype]').forEach((b) => b.addEventListener('click', () => { S.opts.lineType = b.dataset.ltype; renderPanel(); }));
  el.querySelectorAll('[data-atype]').forEach((b) => b.addEventListener('click', () => { S.opts.areaType = b.dataset.atype; renderPanel(); }));
  el.querySelector('#noOverlap')?.addEventListener('change', (e) => { S.opts.noOverlap = e.target.checked; });
  el.querySelector('#ridgeEle')?.addEventListener('change', (e) => { S.opts.ridgeEle = Number(e.target.value); });
  el.querySelector('#peakEle')?.addEventListener('change', (e) => { S.opts.peakEle = Number(e.target.value); });
  el.querySelector('#toScan')?.addEventListener('click', () => showTab('scan'));
  bindBrush(el);
  el.querySelectorAll('[data-vis]').forEach((c) => c.addEventListener('change', () => { if (c.checked) S.hidden.delete(c.dataset.vis); else S.hidden.add(c.dataset.vis); applyVisibility(); }));
}

function brushOptions() {
  const b = S.opts.brush;
  const kinds = ['land', 'sea', 'height', 'rain', 'warmth', 'forest'];
  let value = '';
  if (b === 'height') value = `<div class="field"><label>${t('targetHeight')}</label><div class="slider"><input type="range" id="heightValue" min="0" max="5000" step="50" value="${S.opts.heightValue}"><output>${S.opts.heightValue} m</output></div></div><p class="muted small">${t('heightBrushHelp')}</p>`;
  if (['rain', 'warmth', 'forest'].includes(b)) value = `<div class="field"><label>${t('brushValue_' + b)}</label><div class="slider"><input type="range" id="brushValue" min="0" max="1" step="0.05" value="${S.opts.brushValue}"><output>${Math.round(S.opts.brushValue * 100)}%</output></div></div>`;
  return `<p>${t('brushHelp')}</p><div class="brushes">${kinds.map((k) => `<button type="button" data-brush="${k}" class="${b === k ? 'active' : ''}">${t('brush_' + k)}</button>`).join('')}</div>
    ${value}
    <div class="field"><label>${t('brushSize')}</label><div class="slider"><input type="range" id="brushSize" min="3" max="80" value="${S.opts.brushSize}"><output>${S.opts.brushSize}px</output></div></div>
    <div class="field"><label>${t('brushStrength')}</label><div class="slider"><input type="range" id="brushStrength" min="0.05" max="1" step="0.05" value="${S.opts.brushStrength}"><output>${Math.round(S.opts.brushStrength * 100)}%</output></div></div>`;
}
function bindBrush(el) {
  el.querySelectorAll('[data-brush]').forEach((x) => x.addEventListener('click', () => {
    S.opts.brush = x.dataset.brush;
    if (S.opts.brush === 'rain' || S.opts.brush === 'warmth') S.opts.brushValue = S.opts.brush === 'rain' ? 0.7 : 0.6;
    if (S.opts.brush === 'forest') S.opts.brushValue = 0.9;
    if (S.tool !== 'brush') setTool('brush'); else drawPaintOverlay(S.opts.brush === 'sea' ? 'land' : S.opts.brush);
    renderPanel();
  }));
  const slide = (id, key, fmt) => el.querySelector('#' + id)?.addEventListener('input', (e) => { S.opts[key] = Number(e.target.value); e.target.nextElementSibling.textContent = fmt(S.opts[key]); });
  slide('heightValue', 'heightValue', (v) => `${v} m`);
  slide('brushValue', 'brushValue', (v) => `${Math.round(v * 100)}%`);
  slide('brushSize', 'brushSize', (v) => `${v}px`);
  slide('brushStrength', 'brushStrength', (v) => `${Math.round(v * 100)}%`);
}

// ---------------------------------------------------------------------------------------------
function featureTab(el) {
  const sel = S.selection && S.world.features(S.selection.layer).find((f) => f.id === S.selection.id);
  if (!sel) { el.innerHTML = `<p class="muted">${t('nothingSelected')}</p>`; return; }
  const p = sel.properties || {};
  const gt = sel.geometry?.type || '';
  const list = gt.includes('Point') ? POINT_TYPES : gt.includes('Line') ? LINE_TYPES : AREA_TYPES;
  const cur = typeOf(p);
  const errs = [...validateDates(p), ...checkTags(p, { historical: S.world.kind === 'historical' })];
  const rows = Object.keys(p).sort().map((k) => `<tr><td class="k"><input value="${esc(k)}" data-k="${esc(k)}" aria-label="key"></td><td><input value="${esc(typeof p[k] === 'object' ? JSON.stringify(p[k]) : p[k])}" data-v="${esc(k)}" aria-label="value"></td><td><button type="button" class="icon danger" data-del="${esc(k)}" title="${t('removeTag')}">×</button></td></tr>`).join('');
  el.innerHTML = `
    <h4>${t('feature')}</h4>
    <div class="field"><label>${t('type')}</label><select id="ftype"><option value="">—</option>${list.map((d) => `<option value="${d.type}" ${cur?.type === d.type ? 'selected' : ''}>${esc(d.label[lang()] || d.label.en)}</option>`).join('')}</select></div>
    <div class="field"><label>${t('name')}</label><input id="fname" value="${esc(p.name || '')}" placeholder="${t('namePlaceholder')}"></div>
    <div class="field"><label>start_date</label><input id="fstart" value="${esc(p.start_date || '')}" placeholder="1745, 1745-06, 1745-06-21"></div>
    <div class="field"><label>end_date</label><input id="fend" value="${esc(p.end_date || '')}" placeholder="${t('openEnded')}"></div>
    ${errs.length ? `<ul class="warnlist">${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : `<div class="oklist">${t('tagsOk')}</div>`}
    <h4>${t('allTags')}</h4>
    <table class="tags">${rows}<tr><td class="k"><input id="newk" placeholder="key"></td><td><input id="newv" placeholder="value"></td><td><button type="button" id="addtag" class="icon">+</button></td></tr></table>
    <p class="muted small">${t('featureIdNote')} <code>${esc(sel.id)}</code> · ${esc(S.selection.layer)}.geojson · ${esc(gt)}</p>
    <div class="btns"><button type="button" id="zoomTo">${t('zoomTo')}</button><button type="button" class="danger" id="delFeature">${t('deleteFeature')}</button></div>`;
  const apply = (fn) => {
    S.history.begin('tags').touch(S.selection.layer, sel.id);
    fn(sel.properties);
    for (const k of Object.keys(sel.properties)) if (sel.properties[k] === '' || sel.properties[k] === undefined) delete sel.properties[k];
    S.world.layer(S.selection.layer).dirty = true;
    if (sel.properties.start_date || sel.properties.end_date) S.world.markTimed(S.selection.layer);
    S.history.commit();
    emit('data', [S.selection.layer]);
  };
  el.querySelector('#ftype').addEventListener('change', (e) => {
    const d = list.find((x) => x.type === e.target.value);
    apply((pp) => { if (cur) for (const k of Object.keys(cur.tags)) delete pp[k]; if (d) Object.assign(pp, d.tags); });
    renderPanel();
  });
  const text = (id, key) => el.querySelector(id).addEventListener('change', (e) => { apply((pp) => { pp[key] = e.target.value.trim(); }); renderPanel(); });
  text('#fname', 'name'); text('#fstart', 'start_date'); text('#fend', 'end_date');
  el.querySelectorAll('[data-v]').forEach((i) => i.addEventListener('change', () => { const k = i.dataset.v; let v = i.value; if (k === 'ele' || k === 'width') v = Number(v); apply((pp) => { pp[k] = v; }); renderPanel(); }));
  el.querySelectorAll('[data-k]').forEach((i) => i.addEventListener('change', () => { const old = i.dataset.k, nk = i.value.trim(); if (!nk || nk === old) return; apply((pp) => { pp[nk] = pp[old]; delete pp[old]; }); renderPanel(); }));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { apply((pp) => { delete pp[b.dataset.del]; }); renderPanel(); }));
  el.querySelector('#addtag').addEventListener('click', () => {
    const k = el.querySelector('#newk').value.trim(), v = el.querySelector('#newv').value.trim();
    if (!k) return;
    apply((pp) => { pp[k] = k === 'ele' || k === 'width' ? Number(v) : v; });
    renderPanel();
  });
  el.querySelector('#zoomTo').addEventListener('click', () => zoomToFeature(sel));
  el.querySelector('#delFeature').addEventListener('click', () => emit('delete-selection'));
}

export function zoomToFeature(f) {
  const b = globalThis.turf.bbox(f);
  if (b[0] === b[2]) map.easeTo({ center: [b[0], b[1]], zoom: Math.max(map.getZoom(), 10) });
  else map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80, maxZoom: 16 });
}

// ---------------------------------------------------------------------------------------------
function terrainTab(el) {
  const w = S.world;
  const h = w.helpers;
  const dem = w.dem;
  const stats = dem?.meta?.stats;
  const proc = h.procedural && w.kind === 'fantasy';
  const sec = [];
  if (proc) {
    sec.push(`<h4>1 · ${t('landAndSea')}</h4><p>${t('landHelp')}</p>
      <div class="btns"><button type="button" data-brushgo="land">${t('brush_land')}</button><button type="button" data-brushgo="sea">${t('brush_sea')}</button><button type="button" class="primary" id="genCoast">${t('makeCoast')}</button></div>
      <label class="row"><input type="checkbox" id="autoCoast" ${w.manifest.helpers.autoCoast !== false ? 'checked' : ''}> ${t('autoCoast')}</label>`);
  }
  if (h.terrain) {
    sec.push(`<h4>${proc ? '2 · ' : ''}${t('mountains')}</h4><p>${t('mountainsHelp')}</p>
      <div class="btns"><button type="button" data-toolgo="ridge">${t('tool_ridge')}</button><button type="button" data-toolgo="peak">${t('tool_peak')}</button>${proc ? `<button type="button" data-brushgo="height">${t('brush_height')}</button>` : ''}</div>
      <h4>${proc ? '3 · ' : ''}${t('terrainModel')}</h4><p>${t('demHelp')}</p>
      <div class="btns"><button type="button" class="primary" id="buildDem">${dem ? t('rebuildDem') : t('buildDem')}</button></div>
      <label class="row"><input type="checkbox" id="autoTerrain" ${h.autoTerrain ? 'checked' : ''}> ${t('autoTerrain')}</label>
      ${dem ? `<p class="small">${t('demStatus', { w: dem.grid.width, h: dem.grid.height, min: stats?.min ?? '?', max: stats?.max ?? '?', n: w.features('contours').length })}</p>` : ''}
      <div class="field"><label>${t('contourInterval')}</label><input type="number" id="contourInterval" value="${w.manifest.terrain.contourInterval}" min="1" step="1"></div>`);
  }
  if (proc && h.springs) sec.push(`<h4>4 · ${t('water')}</h4><p>${t('waterHelp')}</p><div class="btns"><button type="button" data-toolgo="spring">${t('tool_spring')}</button></div>`);
  if (proc && (h.biomes || h.forests)) {
    sec.push(`<h4>5 · ${t('climate')}</h4><p>${t('climateHelp')}</p>
      <div class="btns"><button type="button" data-brushgo="rain">${t('brush_rain')}</button><button type="button" data-brushgo="warmth">${t('brush_warmth')}</button><button type="button" data-brushgo="forest">${t('brush_forest')}</button></div>
      <div class="btns">${h.biomes ? `<button type="button" class="primary" id="genBiomes">${t('makeBiomes')}</button>` : ''}${h.forests ? `<button type="button" id="genForests">${t('makeForests')}</button>` : ''}</div>
      <p class="muted small">${t('biomeLegend')}: ${BIOMES.map((b) => `<span class="swatch" style="display:inline-block;vertical-align:middle;background:${b.color}"></span> ${b.key.replace(/_/g, ' ')}`).join(', ')}</p>`);
  }
  sec.push(`<h4>${t('realDem')}</h4><p class="small">${t('realDemHelp')}</p>
    <div class="btns"><button type="button" id="terrarium">${t('importTerrarium')}</button></div>
    <div class="row"><input type="file" id="demFile" accept=".tif,.tiff"><select id="demCredit"><option value="copernicus">Copernicus GLO-30</option><option value="srtm">SRTM (NASA)</option><option value="">${t('otherSource')}</option></select></div>
    ${dem?.meta?.sources?.length ? `<p class="small muted">${t('credit')}: ${esc(dem.meta.sources.join('; '))}</p>` : ''}`);
  if (!h.terrain && w.kind === 'historical') sec.unshift(`<p class="muted">${t('terrainOffHistorical')}</p>`);
  el.innerHTML = sec.join('');
  el.querySelectorAll('[data-brushgo]').forEach((b) => b.addEventListener('click', () => { S.opts.brush = b.dataset.brushgo; if (b.dataset.brushgo === 'rain') S.opts.brushValue = 0.7; if (b.dataset.brushgo === 'warmth') S.opts.brushValue = 0.6; if (b.dataset.brushgo === 'forest') S.opts.brushValue = 0.9; setTool('brush'); showTab('draw'); }));
  el.querySelectorAll('[data-toolgo]').forEach((b) => b.addEventListener('click', () => { setTool(b.dataset.toolgo); showTab('draw'); }));
  el.querySelector('#genCoast')?.addEventListener('click', () => emit('gen-coast'));
  el.querySelector('#autoCoast')?.addEventListener('change', (e) => { w.manifest.helpers.autoCoast = e.target.checked; w.manifestDirty = true; });
  el.querySelector('#buildDem')?.addEventListener('click', () => emit('build-terrain'));
  el.querySelector('#autoTerrain')?.addEventListener('change', (e) => { w.manifest.helpers.autoTerrain = e.target.checked; w.manifestDirty = true; });
  el.querySelector('#contourInterval')?.addEventListener('change', (e) => { w.manifest.terrain.contourInterval = Math.max(1, Number(e.target.value)); w.manifestDirty = true; emit('build-terrain'); });
  el.querySelector('#genBiomes')?.addEventListener('click', () => emit('gen-biomes'));
  el.querySelector('#genForests')?.addEventListener('click', () => emit('gen-forests'));
  el.querySelector('#terrarium')?.addEventListener('click', () => emit('import-terrarium'));
  el.querySelector('#demFile')?.addEventListener('change', (e) => { const f = e.target.files[0]; if (f) emit('import-geotiff', { file: f, credit: el.querySelector('#demCredit').value }); });
}

// ---------------------------------------------------------------------------------------------
function scanTab(el) {
  const w = S.world;
  const src = w.manifest.source || {};
  const sc = S.scan;
  const tr = sc?.transformer;
  const gcpRows = (sc?.gcps || []).map((g, i) => `<tr><td>${i + 1}</td><td>${g.resource.map((v) => Math.round(v)).join(', ')}</td><td>${g.geo.map((v) => v.toFixed(5)).join(', ')}</td><td>${tr ? tr.residuals[i].toFixed(1) + ' m' : ''}</td><td><button type="button" class="icon danger" data-delgcp="${i}">×</button></td></tr>`).join('');
  el.innerHTML = `
    <h4>1 · ${t('loadScan')}</h4><p class="small">${t('loadScanHelp')}</p>
    <div class="row"><input type="url" id="scanUrl" placeholder="https://…/info.json, manifest or image" value="${esc(sc?.url || src.iiif || '')}"><button type="button" id="loadScan" class="primary">${t('loadScanBtn')}</button></div>
    <div class="row"><input type="file" id="scanFile" accept="image/*"></div>
    <div class="row"><input type="url" id="annUrl" placeholder="${t('allmapsPlaceholder')}"><button type="button" id="loadAnn">${t('loadAnnBtn')}</button></div>
    <h4>2 · ${t('citeMap')}</h4>
    <div class="field"><label>${t('title')}</label><input id="srcTitle" value="${esc(src.title || '')}"></div>
    <div class="field"><label>${t('author')}</label><input id="srcAuthor" value="${esc(src.author || '')}"></div>
    <div class="field"><label>${t('mapDate')}</label><input id="srcDate" value="${esc(src.date || '')}" placeholder="1745"></div>
    <div class="field"><label>${t('link')}</label><input id="srcUrl" value="${esc(src.url || '')}" placeholder="https://commons.wikimedia.org/wiki/File:…"></div>
    <div class="field"><label>${t('licence')}</label><input id="srcLicence" value="${esc(src.licence || '')}" placeholder="Public domain"></div>
    <p class="muted small">${t('citeHelp')}</p>
    <h4>3 · ${t('controlPoints')}</h4><p class="small">${t('gcpSteps')}</p>
    <div class="btns"><button type="button" id="gcpTool" class="${S.tool === 'gcp' ? 'primary' : ''}">${t('startPinning')}</button><button type="button" id="togglePane">${document.getElementById('scanPane').hidden ? t('showScan') : t('hideScan')}</button></div>
    <div class="row"><input id="findPlace" placeholder="${t('findPlace')}"><button type="button" id="findBtn">${t('find')}</button></div>
    <table class="gcps"><tr><th>#</th><th>${t('pixel')}</th><th>lon, lat</th><th>${t('residual')}</th><th></th></tr>${gcpRows}</table>
    ${sc?.pending ? `<p class="small" style="color:#b35c00">${sc.pending.resource ? t('pendingPixel') : t('pendingGeo')}</p>` : ''}
    <div class="field"><label>${t('transformation')}</label><select id="trType"><option value="auto">${t('auto')}</option><option value="affine">${t('affine')}</option><option value="thinPlateSpline">${t('tps')}</option></select></div>
    ${tr ? `<p class="small">${t('fitStatus', { type: t(tr.type === 'affine' ? 'affine' : 'tps'), rmse: tr.rmse.toFixed(1), loo: tr.loo !== null ? tr.loo.toFixed(1) : '—' })}</p>` : `<p class="small muted">${t('needThree')}</p>`}
    <div class="field"><label>${t('opacity')}</label><input type="range" id="scanOpacity" min="0" max="1" step="0.05" value="${sc?.opacity ?? 0.8}"></div>
    <label class="row"><input type="checkbox" id="refMap" ${S.reference ? 'checked' : ''}> ${t('referenceMap')}</label>
    <p class="muted small">${t('referenceNote')}</p>
    <h4>4 · ${t('trace')}</h4><p class="small">${t('traceHelp')}</p>
    <div class="btns"><button type="button" data-toolgo="line">${t('tool_line')}</button><button type="button" data-toolgo="area">${t('tool_area')}</button><button type="button" data-toolgo="point">${t('tool_point')}</button></div>`;
  if (sc) el.querySelector('#trType').value = sc.type || 'auto';
  el.querySelector('#loadScan').addEventListener('click', () => emit('scan-load', { url: el.querySelector('#scanUrl').value.trim() }));
  el.querySelector('#scanFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) emit('scan-load', { file: f }); });
  el.querySelector('#loadAnn').addEventListener('click', () => emit('scan-annotation', el.querySelector('#annUrl').value.trim()));
  const srcField = (id, key) => el.querySelector(id).addEventListener('change', (e) => { w.manifest.source = { ...(w.manifest.source || {}), [key]: e.target.value.trim() }; w.manifestDirty = true; emit('source-changed'); });
  srcField('#srcTitle', 'title'); srcField('#srcAuthor', 'author'); srcField('#srcDate', 'date'); srcField('#srcUrl', 'url'); srcField('#srcLicence', 'licence');
  el.querySelector('#gcpTool').addEventListener('click', () => { setTool('gcp'); document.getElementById('scanPane').hidden = false; emit('scan-pane'); renderPanel(); });
  el.querySelector('#togglePane').addEventListener('click', () => { const p = document.getElementById('scanPane'); p.hidden = !p.hidden; emit('scan-pane'); renderPanel(); });
  el.querySelector('#trType').addEventListener('change', (e) => { if (S.scan) { S.scan.type = e.target.value; emit('gcps-changed'); } });
  el.querySelector('#scanOpacity').addEventListener('input', (e) => { if (S.scan) { S.scan.opacity = Number(e.target.value); if (map.getLayer('scan')) map.setPaintProperty('scan', 'raster-opacity', S.scan.opacity); } });
  el.querySelector('#refMap').addEventListener('change', (e) => { S.reference = e.target.checked; emit('restyle'); });
  el.querySelectorAll('[data-delgcp]').forEach((b) => b.addEventListener('click', () => { S.scan.gcps.splice(Number(b.dataset.delgcp), 1); emit('gcps-changed'); }));
  el.querySelectorAll('[data-toolgo]').forEach((b) => b.addEventListener('click', () => { setTool(b.dataset.toolgo); showTab('draw'); }));
  el.querySelector('#findBtn').addEventListener('click', () => emit('find-place', el.querySelector('#findPlace').value.trim()));
}

// ---------------------------------------------------------------------------------------------
function saveTab(el) {
  const o = S.origin;
  const changes = saveWorld(S.world);
  el.innerHTML = `
    <h4>${t('repository')}</h4>
    ${o ? `<p><strong>${esc(o.owner)}/${esc(o.repo)}</strong> · ${t('branch')} <code>${esc(o.branch)}</code><br><span class="muted small">${t('headAt')} ${esc(o.head.slice(0, 7))}</span></p>` : `<p class="muted">${t('notInRepo')}</p>`}
    <h4>${t('pendingChanges')}</h4>
    ${changes.length ? `<ul class="small">${changes.map((c) => `<li><code>${esc(c.path)}</code></li>`).join('')}</ul>` : `<p class="muted small">${t('noChanges')}</p>`}
    <div class="btns"><button type="button" class="primary" id="saveNow">${t('saveEllipsis')}</button>${o ? `<button type="button" id="reload">${t('reloadRemote')}</button>` : ''}</div>
    <h4>${t('history')}</h4>
    <div id="historyList" class="small muted">${o ? t('loading') : t('historyNeedsRepo')}</div>
    <div id="diffView"></div>`;
  el.querySelector('#saveNow').addEventListener('click', () => emit('save-dialog'));
  el.querySelector('#reload')?.addEventListener('click', () => emit('reload-remote'));
  if (o) emit('load-history', el.querySelector('#historyList'));
}

export function renderHistory(listEl, commits) {
  listEl.classList.remove('muted');
  listEl.innerHTML = commits.length ? commits.map((c) => `<div class="commit" data-sha="${c.sha}"><div class="msg">${esc(c.commit.message.split('\n')[0])}</div><div class="muted">${esc(c.sha.slice(0, 7))} · ${esc((c.commit.author?.date || '').slice(0, 16).replace('T', ' '))}</div></div>`).join('') : t('noCommits');
  listEl.querySelectorAll('[data-sha]').forEach((d) => d.addEventListener('click', () => emit('show-commit', d.dataset.sha)));
}

export function renderDiff(detail, summaries) {
  const el = document.getElementById('diffView');
  if (!el) return;
  const fmt = (patch) => esc(patch || '').split('\n').map((l) => (l.startsWith('+') ? `<span class="add">${l}</span>` : l.startsWith('-') ? `<span class="del">${l}</span>` : l.startsWith('@@') ? `<span class="hunk">${l}</span>` : l + '\n')).join('');
  el.innerHTML = `<h4>${esc(detail.sha.slice(0, 7))} · ${esc(detail.commit.message.split('\n')[0])}</h4>
    <div class="filelist">${(detail.files || []).map((f) => {
      const s = summaries[f.filename];
      return `<details><summary><code>${esc(f.filename)}</code><span><span class="plus">+${f.additions ?? 0}</span> <span class="minus">−${f.deletions ?? 0}</span></span></summary>
        ${s ? `<p class="small">${t('featureSummary', { a: s.added.length, c: s.changed.length, r: s.removed.length })} <button type="button" data-showdiff="${esc(f.filename)}">${t('showOnMap')}</button></p>` : ''}
        ${f.patch ? `<pre class="diff">${fmt(f.patch)}</pre>` : `<p class="muted small">${t('binaryFile')}</p>`}</details>`;
    }).join('')}</div>
    <button type="button" id="clearDiff">${t('clearDiff')}</button>`;
  el.querySelectorAll('[data-showdiff]').forEach((b) => b.addEventListener('click', () => emit('show-diff-on-map', b.dataset.showdiff)));
  el.querySelector('#clearDiff').addEventListener('click', () => { setDiff([]); el.innerHTML = ''; });
}

// ---------------------------------------------------------------------------------------------
function exportTab(el) {
  const w = S.world;
  const layers = [...w.layers.keys()];
  const hist = w.kind === 'historical';
  el.innerHTML = `
    <h4>GeoJSON</h4><p class="small">${t('exportGeojsonHelp')}</p>
    <div class="row"><select id="expLayer">${layers.map((n) => `<option>${esc(n)}</option>`).join('')}</select><button type="button" id="expGeojson">${t('download')}</button><button type="button" id="expAll">${t('allAsZip')}</button></div>
    <h4>${t('terrainModel')}</h4>
    <div class="btns"><button type="button" id="expDem" ${w.dem ? '' : 'disabled'}>dem.tif (COG)</button><button type="button" id="expTiles" ${w.dem ? '' : 'disabled'}>${t('terrainTiles')}</button><button type="button" id="expContours" ${w.layers.has('contours') ? '' : 'disabled'}>contours.geojson</button></div>
    <h4>${t('picture')}</h4><div class="btns"><button type="button" id="expPng">${t('pngSnapshot')}</button></div>
    <h4>OpenHistoricalMap</h4><p class="small">${t('ohmHelp')}</p>
    <div class="row"><input id="ohmComment" placeholder="${t('changesetComment')}" value="${esc(w.manifest.source?.title ? (lang() === 'it' ? 'Trascrizione da ' : 'Transcribed from ') + w.manifest.source.title : '')}"></div>
    <div class="btns"><button type="button" id="expOsc" class="${hist ? 'primary' : ''}">osmChange (.osc)</button><button type="button" id="expOsm">JOSM (.osm)</button></div>
    <div id="ohmCheck"></div>
    ${w.helpers.foundry !== false ? `<h4>Foundry VTT</h4><p class="small">${t('foundryHelp')}</p>
    <div class="row"><label class="small" for="fvScale">${t('foundryScale')}</label><select id="fvScale"><option value="">${t('scaleAuto', { scale: '…' })}</option>${SCALES.map((c, i) => `<option value="${i}">${c.distance} ${c.units}</option>`).join('')}</select></div>
    <div class="btns"><button type="button" id="expFoundry" class="primary">${t('foundryFile')}</button><button type="button" id="expFoundryCode">${t('foundryCode')}</button></div>
    <p class="small" id="fvSummary"></p><textarea id="fvCode" class="scene-code" rows="3" readonly hidden></textarea>` : ''}
    ${hist ? `<h4>${t('georefAnnotation')}</h4><div class="btns"><button type="button" id="expAnn" ${S.scan?.gcps?.length >= 3 ? '' : 'disabled'}>annotation.json (Allmaps)</button></div>` : ''}`;
  el.querySelector('#expGeojson').addEventListener('click', () => emit('export', { kind: 'geojson', layer: el.querySelector('#expLayer').value }));
  el.querySelector('#expAll').addEventListener('click', () => emit('export', { kind: 'zip' }));
  el.querySelector('#expDem').addEventListener('click', () => emit('export', { kind: 'dem' }));
  el.querySelector('#expTiles').addEventListener('click', () => emit('export', { kind: 'tiles' }));
  el.querySelector('#expContours').addEventListener('click', () => emit('export', { kind: 'geojson', layer: 'contours' }));
  el.querySelector('#expPng').addEventListener('click', () => emit('export', { kind: 'png' }));
  el.querySelector('#expOsc').addEventListener('click', () => emit('export', { kind: 'osc', comment: el.querySelector('#ohmComment').value }));
  el.querySelector('#expOsm').addEventListener('click', () => emit('export', { kind: 'osm', comment: el.querySelector('#ohmComment').value }));
  el.querySelector('#expAnn')?.addEventListener('click', () => emit('export', { kind: 'annotation' }));
  const fvScale = () => { const v = el.querySelector('#fvScale')?.value; return v === '' || v === undefined ? null : SCALES[Number(v)]; };
  el.querySelector('#expFoundry')?.addEventListener('click', () => emit('export', { kind: 'foundry', scale: fvScale() }));
  el.querySelector('#expFoundryCode')?.addEventListener('click', () => emit('export', { kind: 'foundry-code', scale: fvScale() }));
}

// ---------------------------------------------------------------------------------------------
function settingsTab(el) {
  const w = S.world;
  const h = w.helpers;
  const sw = (key) => `<label><input type="checkbox" data-helper="${key}" ${h[key] ? 'checked' : ''}><span>${t('sw_' + key)}<small>${t('sw_' + key + '_help')}</small></span></label>`;
  el.innerHTML = `
    <h4>${t('helpers')}</h4><div class="switches">${['procedural', 'terrain', 'biomes', 'forests', 'springs', 'autoRoute', 'autoTerrain'].map(sw).join('')}</div>
    <h4>${t('repoFormat')}</h4><div class="switches">${['updateStyle', 'commitTiles', 'rebaseWhenDisjoint'].map(sw).join('')}</div>
    <h4>${t('exportHelpers')}</h4><div class="switches">${['foundry'].map(sw).join('')}</div>
    <div class="field"><label>${t('precision')}</label><input type="number" id="precision" min="4" max="9" value="${w.precision}"></div>
    <div class="field"><label>${t('layout')}</label><select id="layout"><option value="vertex">${t('layoutVertex')}</option><option value="feature">${t('layoutFeature')}</option></select></div>
    <div class="field"><label>${t('seed')}</label><input type="number" id="seed" value="${w.manifest.seed}"></div>
    <h4>${t('terrainGrid')}</h4>
    <div class="field"><label>${t('extent')}</label><input id="extent" value="${w.manifest.terrain.bbox.join(', ')}"></div>
    <div class="field"><label>${t('cells')}</label><input id="cells" value="${w.manifest.terrain.width} × ${w.manifest.terrain.height}" disabled></div>
    <div class="field"><label>${t('bathymetry')}</label><input type="checkbox" id="bathy" ${w.manifest.terrain.options?.bathymetry ? 'checked' : ''}></div>
    <div class="field"><label>${t('relief')}</label><input type="range" id="noise" min="0" max="1" step="0.05" value="${w.manifest.terrain.options?.noise ?? 0.35}"></div>
    <h4>${t('editing')}</h4>
    <div class="field"><label>${t('snapPx')}</label><input type="number" id="snapPx" min="0" max="40" value="${S.opts.snapPx}"></div>
    <h4>${t('world')}</h4>
    ${w.timeline ? `<div class="field"><label>${t('worldDate')}</label><input id="worldDate" value="${esc(w.timeline.date ?? '')}"></div><div class="field"><label>${t('description')}</label><textarea id="worldDesc" rows="3">${esc(w.timeline.description || '')}</textarea></div>` : ''}
    <p class="muted small">${t('settingsNote')}</p>`;
  el.querySelector('#layout').value = w.manifest.geojson?.layout || 'vertex';
  el.querySelectorAll('[data-helper]').forEach((c) => c.addEventListener('change', () => { w.manifest.helpers = { ...w.manifest.helpers, [c.dataset.helper]: c.checked }; w.manifestDirty = true; emit('helpers-changed'); }));
  const num = (id, fn) => el.querySelector(id)?.addEventListener('change', (e) => { fn(e.target); w.manifestDirty = true; });
  num('#precision', (x) => { w.manifest.precision = Math.max(4, Math.min(9, Number(x.value))); });
  num('#layout', (x) => { w.manifest.geojson = { ...(w.manifest.geojson || {}), layout: x.value }; for (const l of w.layers.values()) l.dirty = true; });
  num('#seed', (x) => { w.manifest.seed = Number(x.value) || 1; });
  num('#bathy', (x) => { w.manifest.terrain.options = { ...(w.manifest.terrain.options || {}), bathymetry: x.checked }; });
  num('#noise', (x) => { w.manifest.terrain.options = { ...(w.manifest.terrain.options || {}), noise: Number(x.value) }; });
  num('#snapPx', (x) => { S.opts.snapPx = Number(x.value); });
  num('#extent', (x) => { const b = x.value.split(',').map(Number); if (b.length === 4 && b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1]) emit('set-extent', b); else toast(t('badExtent'), 'err'); });
  el.querySelector('#worldDate')?.addEventListener('change', (e) => { const v = e.target.value.trim(); w.timeline.date = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v; w.timelineDirty = true; emit('time-range'); });
  el.querySelector('#worldDesc')?.addEventListener('change', (e) => { w.timeline.description = e.target.value; w.timelineDirty = true; });
}

on('lang', () => { renderTabs(); renderPanel(); });
