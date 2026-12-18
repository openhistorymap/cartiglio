// Cartiglio: wiring the parts together.
import { S, on, emit, toast, hint, download } from './state.js';
import { t, setLang, applyI18n, lang } from './i18n.js';
import { initMap, map, rebuild, refreshData, refreshDem, applyTime, applyTerrain, refreshSelection, drawPaintOverlay, setDiff } from './map.js';
import { renderToolbar, bindMapEvents, setTool, select, defaultProps } from './tools.js';
import { renderTabs, renderPanel, showTab, renderHistory, renderDiff, zoomToFeature } from './panels.js';
import { startDialog, signInDialog, openRepoDialog, saveDialog, conflictDialog, confirmDialog, closeDialog } from './dialogs.js';
import { renderGuide } from './guide.js';
import { initGeoref, loadScan, loadAnnotation, pickGeo, update as updateScan, fitView, scanToScreen } from './georef-ui.js';
import * as terrain from './terrain.js';
import * as auth from './auth.js';
import config from './config.js';
import { History } from '../core/history.js';
import { Topo } from '../core/edit.js';
import { newWorld, loadWorld, saveWorld, markSaved, isDirty, wantedFile, slug } from '../core/world.js';
import { GitHub, ConflictError } from '../core/github.js';
import { createMockGitHub } from '../core/github-mock.js';
import { dateRange } from '../core/time.js';
import { featureDiff } from '../core/diff.js';
import { stringifyFeatureCollection } from '../core/format.js';
import { toOsmChange, toJOSM } from '../core/osm.js';
import { writeCOG } from '../core/geotiff.js';
import { tilesCovering, terrainTilePNG, nativeZoom } from '../core/terrainrgb.js';
import { makeZip } from '../core/zip.js';
import { gridFor } from '../core/grid.js';
import { toFoundryScene, frameScale } from '../core/foundry.js';
import { sceneCode, sceneFile, sceneFileName, sceneSummary } from '../core/ofm-scene.js';

// ---- world lifecycle ------------------------------------------------------------------------------
export function setWorld(world, origin = null, { fit = true } = {}) {
  S.world = world;
  S.origin = origin;
  S.history = new History(world, () => { updateChrome(); });
  S.topo = new Topo(world);
  S.selection = null; S.vertex = null; S.demResult = null; S.demVersion++;
  S.paintOverlay = null;
  if (!S.keepScan) { S.scan = null; document.getElementById('scanPane').hidden = true; }
  S.style = world.kind === 'historical' ? 'plain' : 'parchment';
  document.getElementById('styleSel').value = S.style;
  S.hillshade = true;
  setupTime();
  rebuild();
  renderToolbar(); renderTabs(); renderPanel(); updateChrome();
  setTool('select');
  if (fit) fitWorld();
  if (world.georef && !S.scan) restoreScan(world.georef);
}

function fitWorld() {
  const b = S.world.manifest.terrain?.bbox || S.world.manifest.paint?.bbox;
  if (b) map.fitBounds([[b[0], Math.max(-80, b[1])], [b[2], Math.min(80, b[3])]], { padding: 30, duration: 0 });
}

async function restoreScan(ann) {
  try {
    const { parseAnnotation } = await import('../core/allmaps.js');
    const a = parseAnnotation(ann);
    if (!a.service?.id || a.service.id === 'local-image') return;
    await loadScan({ url: a.service.id.replace(/\/$/, '') + '/info.json', gcps: a.gcps, type: a.type, mask: a.mask });
  } catch (e) { console.warn('scan not restored', e); }
}

function updateChrome() {
  const w = S.world;
  document.getElementById('accountBtn').textContent = S.auth.login ? `@${S.auth.login}` : t('signIn');
  if (!w) return;
  document.getElementById('worldName').value = w.manifest.name || '';
  const kb = document.getElementById('kindBadge');
  kb.textContent = t(w.kind === 'historical' ? 'kindHistorical' : 'kindFantasy');
  kb.className = 'badge ' + w.kind;
  document.getElementById('originLabel').textContent = S.origin ? `${S.origin.owner}/${S.origin.repo} · ${S.origin.branch}` : t('notSavedYet');
  // count files to commit only once there is something of the user's in them
  const hasWork = [...w.layers.values()].some((l) => l.fc.features.length) || [...w.rasters.values()].some((r) => r.dirty) || !!w.dem || !!w.georef;
  const n = hasWork ? saveWorld(w).length : 0;
  document.getElementById('dirtyCount').textContent = n ? String(n) : '';
  const nameEl = document.getElementById('worldName');
  nameEl.size = Math.max(12, Math.min(40, (w.manifest.name || '').length + 2));
  for (const id of ['hillshadeChk', 'terrain3d']) document.getElementById(id).disabled = !w.dem;
  document.getElementById('contoursChk').disabled = !w.layers.get('contours')?.fc.features.length;
  document.getElementById('undoBtn').disabled = !S.history?.canUndo;
  document.getElementById('redoBtn').disabled = !S.history?.canRedo;
  document.getElementById('accountBtn').textContent = S.auth.login ? `@${S.auth.login}` : t('signIn');
  renderGuide();
}

// ---- time ------------------------------------------------------------------------------------------
function setupTime() {
  const w = S.world;
  const all = [...w.layers.values()].flatMap((l) => l.fc.features);
  const base = Number(w.timeline?.date ?? w.manifest.source?.date ?? w.manifest.date);
  const r = dateRange(all, Number.isFinite(base) ? base : undefined) || [0, 100];
  const sl = document.getElementById('dateSlider');
  sl.min = String(r[0] - 1); sl.max = String(r[1] + 1);
  if (S.date === null || S.date < r[0] - 1 || S.date > r[1] + 1) S.date = Number.isFinite(base) ? base : r[0];
  sl.value = String(S.date);
  document.getElementById('dateOut').textContent = S.allDates ? t('all') : String(Math.floor(S.date));
}

// ---- terrain ----------------------------------------------------------------------------------------
let terrainTimer = 0;
function buildTerrain({ imported, quiet } = {}) {
  const w = S.world;
  try {
    const { result, ms } = terrain.rebuildTerrain(w, { imported });
    S.demResult = result;
    S.demVersion++;
    refreshDem();
    if (!quiet) toast(t('demBuilt', { ms, min: result.stats.min, max: result.stats.max, n: w.features('contours').length }));
    if (result.stats.conflicts.length) toast(t('demConflicts', { n: result.stats.conflicts.length }), 'err');
    emit('data', ['contours']);
  } catch (e) { console.error(e); toast(e.message, 'err'); }
}
function ensureDem() {
  if (!S.demResult) buildTerrain({ quiet: true });
  return S.demResult;
}

// ---- events ---------------------------------------------------------------------------------------
on('data', (layers) => {
  refreshData(layers);
  updateChrome();
  if (['feature', 'draw', 'save'].includes(S.tab)) renderPanel();
});
on('selection', () => { if (S.selection) { S.tab = 'feature'; renderTabs(); } renderPanel(); });
on('focus-name', () => { renderTabs(); renderPanel(); setTimeout(() => document.getElementById('fname')?.focus(), 30); });
on('tool', () => { if (!['scan', 'terrain'].includes(S.tab) || S.tool !== 'gcp') { if (S.tool !== 'select' && S.tool !== 'gcp') S.tab = 'draw'; } renderTabs(); renderPanel(); });
on('undo', () => { const a = S.history.undo(); if (a) { refreshData(); toast(t('undone', { what: a.label })); afterHistory(a); } });
on('redo', () => { const a = S.history.redo(); if (a) { refreshData(); toast(t('redone', { what: a.label })); afterHistory(a); } });
function afterHistory(a) {
  if (a.rasters.length && S.paintOverlay) drawPaintOverlay(S.paintOverlay.name);
  for (const v of a.values) if (v.key === 'dem') { S.demResult = null; S.demVersion++; rebuild(); }
  refreshSelection(); renderPanel(); updateChrome();
}
on('delete-selection', () => {
  const s = S.selection;
  if (!s) return;
  S.history.begin('delete').touch(s.layer, s.id);
  const l = S.world.layer(s.layer);
  l.fc.features = l.fc.features.filter((f) => f.id !== s.id);
  l.dirty = true;
  S.history.commit();
  select(null);
  emit('data', [s.layer]);
});
on('terrain-stale', () => {
  if (!S.world.helpers.autoTerrain) return;
  clearTimeout(terrainTimer);
  terrainTimer = setTimeout(() => { S.history.begin('terrain').value(S.world, 'dem'); S.history.touchAll('contours'); buildTerrain({ quiet: true }); S.history.commit(); }, 250);
});
on('build-terrain', () => { S.history.begin('terrain').value(S.world, 'dem'); S.history.touchAll('contours'); buildTerrain(); S.history.commit(); renderPanel(); });
on('painted', (name) => {
  updateChrome();
  if (name === 'land' && S.world.manifest.helpers.autoCoast !== false && S.world.helpers.procedural) emit('gen-coast', { quiet: true });
});
on('gen-coast', (o = {}) => {
  const w = S.world;
  const r = w.rasters.get('land');
  if (!r || !r.data.some((v) => v > 0.5)) { toast(t('paintLandFirst'), 'err'); return; }
  S.history.begin('coastline').touchAll('land').touchAll('oceans');
  const { land, oceans } = terrain.generateCoast(w);
  w.setFeatures('land', land);
  w.setFeatures('oceans', oceans);
  for (const f of [...land, ...oceans]) { S.history.touch('land', f.id); S.history.touch('oceans', f.id); }
  S.history.commit();
  emit('data', ['land', 'oceans']);
  if (!o.quiet) toast(t('coastMade', { n: land.length }));
  emit('terrain-stale');
});
on('gen-biomes', () => {
  const w = S.world;
  if (!w.features('land').length && !w.rasters.get('land')) { toast(t('paintLandFirst'), 'err'); return; }
  S.history.begin('biomes').touchAll('biomes');
  const feats = terrain.generateBiomes(w);
  w.setFeatures('biomes', feats);
  for (const f of feats) S.history.touch('biomes', f.id);
  S.history.commit();
  emit('data', ['biomes']);
  toast(t('biomesMade', { n: feats.length }));
});
on('gen-forests', () => {
  const w = S.world;
  S.history.begin('forests').touchAll('forests');
  const feats = terrain.generateForests(w);
  w.setFeatures('forests', feats);
  for (const f of feats) S.history.touch('forests', f.id);
  S.history.commit();
  emit('data', ['forests']);
  toast(feats.length ? t('forestsMade', { n: feats.length }) : t('paintForestFirst'), feats.length ? 'ok' : 'err');
});
on('spring', ([lon, lat]) => {
  const w = S.world;
  const dem = ensureDem();
  if (!dem) return;
  try {
    S.history.begin('spring').touchAll('rivers');
    const out = terrain.dropSpring(w, dem, lon, lat, w.kind === 'fantasy' && !S.allDates ? undefined : undefined);
    w.setFeatures('rivers', out.rivers);
    for (const f of out.rivers) S.history.touch('rivers', f.id);
    S.history.value(w, 'dem'); S.history.touchAll('contours');
    S.history.commit();
    emit('data', ['rivers']);
    toast(t('riverMade_' + out.mouth));
    S.history.begin('terrain').value(w, 'dem'); S.history.touchAll('contours');
    if (w.helpers.autoTerrain) buildTerrain({ quiet: true });
    S.history.commit();
  } catch (e) { S.history.cur = null; toast(e.message, 'err'); }
});
on('route', ({ a, b }) => {
  const w = S.world;
  const dem = ensureDem();
  const coords = dem && terrain.autoRoad(w, dem, a, b);
  if (!coords) { toast(t('noRoute'), 'err'); return; }
  import('../core/ids.js').then(({ newId }) => {
    const f = { type: 'Feature', id: newId('w'), properties: defaultProps({ highway: 'primary' }), geometry: { type: 'LineString', coordinates: coords } };
    S.history.begin('road').touch('roads', f.id);
    w.layer('roads').fc.features.push(f);
    w.layer('roads').dirty = true;
    S.history.commit();
    emit('data', ['roads']);
    select('roads', f.id);
  });
});
on('import-terrarium', async () => {
  try {
    toast(t('downloading'));
    const imp = await terrain.importTerrarium(S.world, (i, n) => hint(t('tilesProgress', { i, n })));
    hint('');
    S.importedDem = imp;
    S.history.begin('terrain').value(S.world, 'dem'); S.history.touchAll('contours');
    buildTerrain({ imported: imp });
    S.history.commit();
  } catch (e) { hint(''); toast(e.message, 'err'); }
});
on('import-geotiff', async ({ file, credit }) => {
  try {
    const imp = await terrain.importGeoTIFFFile(file, credit);
    S.history.begin('terrain').value(S.world, 'dem'); S.history.touchAll('contours');
    buildTerrain({ imported: imp });
    S.history.commit();
  } catch (e) { toast(e.message, 'err'); }
});
on('set-extent', (b) => {
  const w = S.world;
  const tg = gridFor(b, 512 * 512);
  w.manifest.terrain = { ...w.manifest.terrain, bbox: b, width: tg.width, height: tg.height };
  w.manifestDirty = true;
  S.demResult = null;
  toast(t('extentSet'));
});
on('helpers-changed', () => { renderToolbar(); renderTabs(); renderPanel(); });
on('restyle', () => rebuild());
on('time-range', setupTime);
on('source-changed', () => { renderGuide(); setupTime(); });

// guide buttons
on('guide-go', (go) => {
  if (go === 'brush-land') { S.opts.brush = 'land'; setTool('brush'); showTab('draw'); }
  else if (go === 'brush-rain') { S.opts.brush = 'rain'; S.opts.brushValue = 0.7; setTool('brush'); showTab('terrain'); }
  else if (go.startsWith('tool-')) { setTool(go.slice(5)); if (go === 'tool-gcp') { document.getElementById('scanPane').hidden = false; emit('scan-pane'); showTab('scan'); } else showTab('draw'); }
  else if (go.startsWith('tab-')) showTab(go.slice(4));
  else emit(go);
});

// scan
on('scan-load', async ({ url, file }) => {
  try {
    if (!url && !file) return;
    toast(t('loading'));
    S.keepScan = true;
    await loadScan({ url, file });
    showTab('scan');
    toast(t('scanLoaded'));
  } catch (e) { toast(e.message, 'err', 8000); }
});
on('scan-annotation', async (v) => { try { await loadAnnotation(v); showTab('scan'); } catch (e) { toast(e.message, 'err'); } });
on('gcp-map', (geo) => pickGeo(geo));
on('scan', () => { renderToolbar(); renderTabs(); renderPanel(); renderGuide(); });
on('scan-pending', () => { if (S.tab === 'scan') renderPanel(); hint(S.scan?.pending?.resource ? t('pendingPixel') : t('pendingGeo')); });
on('scan-updated', () => { if (S.tab === 'scan') renderPanel(); renderGuide(); updateChrome(); hint(t('hint_gcp')); });
on('find-place', async (q) => {
  if (!q) return;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q);
  if (m) { map.flyTo({ center: [Number(m[2]), Number(m[1])], zoom: 14 }); return; }
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': lang() } });
    const j = await r.json();
    if (!j.length) { toast(t('notFound'), 'err'); return; }
    const b = j[0].boundingbox.map(Number);
    map.fitBounds([[b[2], b[0]], [b[3], b[1]]], { maxZoom: 15 });
  } catch (e) { toast(e.message, 'err'); }
});

// ---- GitHub -----------------------------------------------------------------------------------------
async function setupGitHub() {
  const cur = auth.current();
  if (!cur) { S.gh = null; S.auth = { mode: 'none' }; return; }
  S.gh = new GitHub({ getToken: auth.getToken, api: config.api });
  try { const u = await S.gh.user(); S.auth = { mode: cur.mode, login: u.login }; }
  catch (e) { S.gh = null; S.auth = { mode: 'none' }; auth.signOut(); toast(t('signInFailed') + ' ' + e.message, 'err'); }
}

async function useMock() {
  const mock = createMockGitHub({ login: 'demo-cartographer', repos: {
    'demo-cartographer/maps-isola': { 'README.md': '# Isola\n\nA demo world repository (in memory).\n' },
    'demo-cartographer/ohm-bologna-1745': { 'README.md': '# Bologna 1745\n\nA demo transcription repository (in memory).\n' },
  } });
  await mock.ready;
  S.mock = mock;
  S.gh = new GitHub({ token: 'demo', fetch: mock.fetch });
  S.auth = { mode: 'mock', login: 'demo-cartographer' };
  window.__cartiglioMock = mock;
}

on('auth-changed', async (then) => { await setupGitHub(); updateChrome(); if (then === 'open') openRepoDialog(); if (then === 'save') saveDialog(); });
on('use-mock', async (then) => { await useMock(); updateChrome(); toast(t('demoOn')); if (then === 'open') openRepoDialog(); if (then === 'save') saveDialog(); });

on('open-repo', async ({ full, branch }) => {
  const [owner, repo] = full.split('/');
  try {
    toast(t('loading'));
    const info = await S.gh.repo(owner, repo);
    const br = branch || info.default_branch;
    const loaded = await S.gh.loadBranch(owner, repo, br, wantedFile);
    const files = new Map([...loaded.files].map(([k, v]) => [k, v.bytes]));
    const world = await loadWorld(files);
    setWorld(world, { owner, repo, branch: br, head: loaded.head, defaultBranch: info.default_branch, permissions: info.permissions || {} });
    toast(t('opened', { repo: full, n: world.layers.size }));
  } catch (e) { console.error(e); toast(e.message, 'err', 8000); }
});

on('save-dialog', () => saveDialog());

on('commit', async ({ message, where, branch, target, changes, onDone, onFail }) => {
  const w = S.world;
  try {
    let o = S.origin;
    if (!o) {
      const [owner, repo] = target.split('/');
      const info = await S.gh.repo(owner, repo);
      const head = await S.gh.headOf(owner, repo, info.default_branch);
      o = { owner, repo, branch: info.default_branch, head, defaultBranch: info.default_branch, permissions: info.permissions || {} };
      where = 'direct';
    }
    let br = o.branch, base = o.head;
    if (where === 'pr' && branch !== o.branch) {
      if (await S.gh.branchExists(o.owner, o.repo, branch)) throw new Error(t('branchExists', { branch }));
      await S.gh.createBranch(o.owner, o.repo, branch, o.head);
      br = branch;
    }
    const res = await S.gh.commitChanges(o.owner, o.repo, { branch: br, base, message, changes, rebaseWhenDisjoint: w.helpers.rebaseWhenDisjoint });
    markSaved(w, changes);
    S.origin = { ...o, branch: br, head: res.sha };
    let prUrl = '';
    if (where === 'pr' && br !== o.defaultBranch) {
      const pr = await S.gh.openPull(o.owner, o.repo, { head: br, base: o.defaultBranch, title: message, body: `${t('prBody')}\n\n${changes.map((c) => `- \`${c.path}\``).join('\n')}` });
      prUrl = pr.html_url;
    }
    onDone?.();
    updateChrome(); renderPanel();
    toast(res.rebased ? t('committedRebased', { sha: res.sha.slice(0, 7) }) : prUrl ? t('committedPR', { url: prUrl }) : t('committed', { sha: res.sha.slice(0, 7) }), 'ok', 8000);
    S.lastPR = prUrl;
  } catch (e) {
    onFail?.();
    if (e instanceof ConflictError) { closeDialog(); conflictDialog(e, changes); }
    else { console.error(e); toast(e.message, 'err', 8000); }
  }
});

on('reload-remote', async ({ force } = {}) => {
  const o = S.origin;
  if (!o) return;
  if (!force && isDirty(S.world) && !(await confirmDialog(t('discardConfirm'), t('reloadRemote')))) return;
  emit('open-repo', { full: `${o.owner}/${o.repo}`, branch: o.branch });
});

on('load-history', async (el) => {
  const o = S.origin;
  try { renderHistory(el, await S.gh.commits(o.owner, o.repo, { sha: o.branch, per_page: 30 })); }
  catch (e) { el.textContent = e.message; }
});

let lastDetail = null;
on('show-commit', async (sha) => {
  const o = S.origin;
  try {
    const detail = await S.gh.commitDetail(o.owner, o.repo, sha);
    const parent = detail.parents?.[0]?.sha;
    const summaries = {};
    const fcAt = async (ref, path) => {
      try {
        const loaded = await S.gh.request('GET', `/repos/${o.owner}/${o.repo}/git/trees/${(await S.gh.commit(o.owner, o.repo, ref)).tree.sha}?recursive=1`);
        const e = loaded.tree.find((x) => x.path === path);
        return e ? JSON.parse(new TextDecoder().decode(await S.gh.blob(o.owner, o.repo, e.sha))) : null;
      } catch { return null; }
    };
    for (const f of detail.files || []) {
      if (!/\.geojson$/.test(f.filename)) continue;
      const [a, b] = await Promise.all([parent ? fcAt(parent, f.filename) : null, fcAt(sha, f.filename)]);
      summaries[f.filename] = { ...featureDiff(a, b), a, b };
    }
    lastDetail = { detail, summaries };
    renderDiff(detail, summaries);
  } catch (e) { toast(e.message, 'err'); }
});
on('show-diff-on-map', (file) => {
  const s = lastDetail?.summaries[file];
  if (!s) return;
  const byId = (fc) => new Map((fc?.features || []).map((f) => [String(f.id), f]));
  const A = byId(s.a), Bm = byId(s.b);
  const feats = [
    ...s.added.map((id) => ({ ...Bm.get(id), properties: { change: 'added' } })),
    ...s.changed.map((id) => ({ ...Bm.get(id), properties: { change: 'changed' } })),
    ...s.removed.map((id) => ({ ...A.get(id), properties: { change: 'removed' } })),
  ].filter((f) => f.geometry);
  setDiff(feats);
  if (feats.length) zoomToFeature({ type: 'FeatureCollection', features: feats });
});

// ---- export ------------------------------------------------------------------------------------------
on('export', async (o) => {
  const w = S.world;
  const name = slug(w.manifest.name || 'world');
  const gj = (n) => stringifyFeatureCollection(w.layer(n).fc, { precision: w.precision, layout: n === 'contours' ? 'feature' : w.manifest.geojson?.layout || 'vertex' });
  try {
    if (o.kind === 'geojson') download(`${o.layer}.geojson`, gj(o.layer), 'application/geo+json');
    if (o.kind === 'zip') download(`${name}-geojson.zip`, makeZip([...w.layers.keys()].map((n) => ({ name: `${n}.geojson`, data: new TextEncoder().encode(gj(n)) }))), 'application/zip');
    if (o.kind === 'dem') download('dem.tif', writeCOG(w.dem.grid, w.dem.data), 'image/tiff');
    if (o.kind === 'tiles') {
      const maxZ = Math.min(14, nativeZoom(w.dem.grid));
      const tiles = tilesCovering(w.dem.grid, Math.max(0, maxZ - 6), maxZ);
      if (tiles.length > 4000) throw new Error(t('tooManyTiles', { n: tiles.length }));
      const files = tiles.map(([z, x, y]) => ({ name: `dem/${z}/${x}/${y}.png`, data: terrainTilePNG(w.dem.grid, w.dem.data, z, x, y, 256, -1) }));
      download(`${name}-terrain-rgb.zip`, makeZip(files), 'application/zip');
      toast(t('tilesDone', { n: files.length, z0: Math.max(0, maxZ - 6), z1: maxZ }));
    }
    if (o.kind === 'png') {
      map.once('render', () => {
        map.getCanvas().toBlob((b) => download(`${name}-${S.style}.png`, b, 'image/png'), 'image/png');
      });
      map.triggerRepaint();
    }
    if (o.kind === 'osc' || o.kind === 'osm') {
      const feats = [...w.layers.values()].filter((l) => l.name !== 'contours').flatMap((l) => l.fc.features);
      const src = w.manifest.source || {};
      const opts = { source: src.url, sourceName: [src.author, src.title, src.date].filter(Boolean).join(', '), comment: o.comment, generator: 'Cartiglio' };
      const missing = feats.filter((f) => !f.properties?.start_date).length;
      const r = o.kind === 'osc' ? toOsmChange(feats, opts) : toJOSM(feats, opts);
      download(`${name}.${o.kind}`, r.xml, 'application/xml');
      S.exportedOsc = true;
      const box = document.getElementById('ohmCheck');
      const long = r.data.warnings.length;
      if (box) box.innerHTML = `<div class="${missing || long ? 'warnlist' : 'oklist'}">${t('oscSummary', { n: r.data.nodes.length, w: r.data.ways.length, r: r.data.relations.length })}${missing ? ' ' + t('missingDates', { n: missing }) : ''}${long ? ' ' + t('longTags', { n: long, keys: [...new Set(r.data.warnings.map((x) => x.key))].join(', ') }) : ''}</div>`;
      renderGuide();
    }
    if (o.kind === 'annotation') download('annotation.json', JSON.stringify(w.georef, null, 2), 'application/json');
    if (o.kind === 'foundry' || o.kind === 'foundry-code') {
      // The frame is the map as it is on screen: north up and flat, so its picture lies square.
      if (Math.abs(map.getBearing()) > 0.01 || map.getPitch() > 0.01) throw new Error(t('foundryTilted'));
      const b = map.getBounds();
      const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      const scene = toFoundryScene(w, { bbox, date: S.allDates ? null : S.date, scale: o.scale, title: w.manifest.name || name });
      const n = sceneSummary(scene);
      const box = document.getElementById('fvSummary');
      if (box) box.textContent = t('foundrySummary', { size: n.size, scale: `${scene.grid.distance} ${scene.grid.units}`, walls: n.walls, doors: n.doors, lights: n.lights });
      const auto = document.querySelector('#fvScale option[value=""]');
      if (auto) auto.textContent = t('scaleAuto', { scale: `${frameScale(bbox).scale.distance} ${frameScale(bbox).scale.units}` });
      if (o.kind === 'foundry') {
        // The picture is the map as drawn, without the modern reference map (never part of a
        // transcription); the georeferenced scan, if shown, stays.
        const ref = map.getLayer('reference') && map.getLayoutProperty('reference', 'visibility') !== 'none';
        if (ref) map.setLayoutProperty('reference', 'visibility', 'none');
        map.once('idle', () => {
          let picture = null;
          try { picture = map.getCanvas().toDataURL('image/jpeg', 0.88); } catch { /* a tainted canvas: no picture */ }
          if (ref) map.setLayoutProperty('reference', 'visibility', 'visible');
          download(sceneFileName(scene), sceneFile(scene, picture), 'application/json');
        });
        map.triggerRepaint();
      } else {
        const code = await sceneCode(scene);
        const ta = document.getElementById('fvCode');
        if (ta) { ta.hidden = false; ta.value = code; }
        try { await navigator.clipboard.writeText(code); toast(t('foundryCopied')); } catch { ta?.select(); }
      }
    }
  } catch (e) { toast(e.message, 'err'); }
});

// ---- start --------------------------------------------------------------------------------------------
on('start', (kind) => {
  if (kind === 'open') { openRepoDialog(); return; }
  S.keepScan = false;
  S.guideClosed = false; S.guideCollapsed = false;
  const w = kind === 'fantasy'
    ? newWorld({ kind, name: lang() === 'it' ? 'Nuovo mondo' : 'New world', seed: Math.floor(Math.random() * 1e6), date: 1 })
    : newWorld({ kind, name: lang() === 'it' ? 'Nuova trascrizione' : 'New transcription', bbox: [11.31, 44.48, 11.37, 44.515] });
  setWorld(w, null);
  if (kind === 'historical') showTab('scan');
  hint(t('hint_start'));
});

// ---- chrome -------------------------------------------------------------------------------------------
function bindChrome() {
  document.getElementById('undoBtn').addEventListener('click', () => emit('undo'));
  document.getElementById('redoBtn').addEventListener('click', () => emit('redo'));
  document.getElementById('newBtn').addEventListener('click', () => startDialog());
  document.getElementById('saveBtn').addEventListener('click', () => { if (S.world) saveDialog(); });
  document.getElementById('accountBtn').addEventListener('click', async () => {
    if (S.auth.login) { if (await confirmDialog(t('signOutConfirm', { login: S.auth.login }), t('signOut'))) { auth.signOut(); S.gh = null; S.auth = { mode: 'none' }; updateChrome(); } }
    else signInDialog();
  });
  document.getElementById('langBtn').addEventListener('click', () => { setLang(lang() === 'en' ? 'it' : 'en'); });
  document.getElementById('worldName').addEventListener('change', (e) => {
    const w = S.world; if (!w) return;
    w.manifest.name = e.target.value.trim(); w.manifestDirty = true;
    if (w.timeline && !S.origin) { w.timeline.name = w.manifest.name; w.timelineDirty = true; }
    updateChrome();
  });
  const sl = document.getElementById('dateSlider');
  sl.addEventListener('input', () => { S.date = Number(sl.value); S.allDates = false; document.getElementById('allDates').checked = false; document.getElementById('dateOut').textContent = String(S.date); emit('time'); });
  document.getElementById('allDates').addEventListener('change', (e) => { S.allDates = e.target.checked; document.getElementById('dateOut').textContent = S.allDates ? t('all') : String(S.date); emit('time'); });
  document.getElementById('styleSel').addEventListener('change', (e) => { S.style = e.target.value; rebuild(); });
  document.getElementById('hillshadeChk').addEventListener('change', (e) => { S.hillshade = e.target.checked; rebuild(); });
  document.getElementById('contoursChk').addEventListener('change', (e) => { S.contoursOn = e.target.checked; rebuild(); });
  document.getElementById('terrain3d').addEventListener('change', (e) => { S.terrain3d = e.target.checked; if (S.terrain3d && !S.world?.dem) toast(t('needDem'), 'err'); applyTerrain(); });
  on('lang', () => { applyI18n(); renderToolbar(); updateChrome(); renderGuide(); document.getElementById('langBtn').textContent = lang() === 'en' ? 'IT' : 'EN'; });
  window.addEventListener('beforeunload', (e) => { if (S.world && isDirty(S.world) && !S.mock) { e.preventDefault(); e.returnValue = ''; } });
}

async function boot() {
  applyI18n();
  document.getElementById('langBtn').textContent = lang() === 'en' ? 'IT' : 'EN';
  initMap();
  bindChrome();
  bindMapEvents();
  initGeoref();
  renderToolbar(); renderTabs(); renderPanel();
  map.on('load', () => { if (S.world) rebuild(); });
  try { const done = await auth.finishLogin(); if (done) toast(t('signedIn')); } catch (e) { toast(e.message, 'err', 8000); }
  const q = new URLSearchParams(location.search);
  if (q.has('demo')) await useMock(); else await setupGitHub();
  updateChrome();
  // a hook for scripted demos and tests
  window.__cartiglio = { toFoundryScene, S, emit, on, setWorld, setTool, select, terrain, map, loadScan, pickGeo, updateScan, fitView, scanToScreen, showTab, newWorld, saveWorld, refreshData, rebuild };
  if (!S.world) startDialog();
}
boot();
