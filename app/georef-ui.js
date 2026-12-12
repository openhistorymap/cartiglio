// The scan: load it (IIIF, plain image, file, or an Allmaps annotation), show it side by side with
// the map, pair pixels with places, fit the transformation, and warp the scan onto the map.
import { S, emit, on, toast } from './state.js';
import { t } from './i18n.js';
import { map, rebuild } from './map.js';
import { resolveImage, imageUrl } from '../core/iiif.js';
import { makeTransformer, suggestType, toMerc, fromMerc } from '../core/georef.js';
import { parseAnnotation, toAnnotation } from '../core/allmaps.js';

const canvas = () => document.getElementById('scanCanvas');
let view = { x: 0, y: 0, k: 1 }; // screen = image * k + (x, y)
let pix = null;                  // ImageData of the loaded image, for warping

async function loadImage(src) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error(t('imageLoadFailed'))); img.src = src; });
  return img;
}

export async function loadScan({ url, file, service: svcIn, gcps = [], type = 'auto', mask = null }) {
  let img, service = null, label = null, full = null;
  if (file) { img = await loadImage(URL.createObjectURL(file)); label = file.name; }
  else if (svcIn) { service = svcIn; }
  else {
    const r = await resolveImage(url);
    if (r.kind === 'image') img = await loadImage(r.url);
    else { service = r.service; label = r.label; }
  }
  if (service) {
    const pick = imageUrl(service, 3000);
    img = await loadImage(pick.url);
    full = { width: service.width, height: service.height };
  }
  full = full || { width: img.naturalWidth, height: img.naturalHeight };
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  try { pix = ctx.getImageData(0, 0, c.width, c.height); } catch { pix = null; toast(t('noCorsWarp'), 'err', 8000); }
  S.scan = {
    url: url || null, image: img, width: img.naturalWidth, height: img.naturalHeight, full, scale: full.width / img.naturalWidth,
    service: service || { id: url || label || 'local-image', type: 'Image', width: full.width, height: full.height }, label,
    gcps: gcps.map((g, i) => ({ ...g, n: i + 1 })), type, mask, opacity: S.scan?.opacity ?? 0.8, pending: null, transformer: null, warped: null,
  };
  const w = S.world;
  if (url && service) { w.manifest.source = { ...(w.manifest.source || {}), iiif: url }; w.manifestDirty = true; }
  document.getElementById('scanPane').hidden = false;
  fitView();
  update();
  emit('scan');
}

export async function loadAnnotation(urlOrJson) {
  let json;
  if (/^\s*[{[]/.test(urlOrJson)) json = JSON.parse(urlOrJson);
  else json = await (await fetch(urlOrJson)).json();
  const a = parseAnnotation(json);
  const svcUrl = a.service.id.replace(/\/$/, '') + '/info.json';
  await loadScan({ url: svcUrl, gcps: a.gcps, type: a.type, mask: a.mask });
  toast(t('annotationLoaded', { n: a.gcps.length }));
}

function fitView() {
  const cv = canvas();
  const r = cv.getBoundingClientRect();
  cv.width = Math.max(10, r.width * devicePixelRatio); cv.height = Math.max(10, r.height * devicePixelRatio);
  if (!S.scan) return;
  const k = Math.min(cv.width / S.scan.width, cv.height / S.scan.height) * 0.96;
  view = { k, x: (cv.width - S.scan.width * k) / 2, y: (cv.height - S.scan.height * k) / 2 };
  draw();
}

export function draw() {
  const cv = canvas();
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#e9e2d2'; g.fillRect(0, 0, cv.width, cv.height);
  if (!S.scan) return;
  g.setTransform(view.k, 0, 0, view.k, view.x, view.y);
  g.drawImage(S.scan.image, 0, 0);
  g.setTransform(1, 0, 0, 1, 0, 0);
  const dot = (res, label, pending) => {
    const x = (res[0] / S.scan.scale) * view.k + view.x, y = (res[1] / S.scan.scale) * view.k + view.y;
    g.beginPath(); g.arc(x, y, 10 * devicePixelRatio, 0, 7); g.fillStyle = pending ? '#f59f00' : '#1971c2'; g.fill();
    g.lineWidth = 2 * devicePixelRatio; g.strokeStyle = '#fff'; g.stroke();
    g.fillStyle = '#fff'; g.font = `bold ${11 * devicePixelRatio}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, x, y);
  };
  S.scan.gcps.forEach((p, i) => dot(p.resource, String(i + 1), false));
  if (S.scan.pending?.resource) dot(S.scan.pending.resource, String(S.scan.gcps.length + 1), true);
}

function bindCanvas() {
  const cv = canvas();
  let down = null;
  cv.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dx = (e.clientX - down.x) * devicePixelRatio, dy = (e.clientY - down.y) * devicePixelRatio;
    if (Math.abs(dx) + Math.abs(dy) > 4) down.moved = true;
    if (down.moved) { view.x = down.vx + dx; view.y = down.vy + dy; draw(); }
  });
  cv.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    if (!d || d.moved || !S.scan) return;
    const r = cv.getBoundingClientRect();
    const sx = (e.clientX - r.left) * devicePixelRatio, sy = (e.clientY - r.top) * devicePixelRatio;
    const res = [((sx - view.x) / view.k) * S.scan.scale, ((sy - view.y) / view.k) * S.scan.scale];
    pickPixel(res);
  });
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    const sx = (e.clientX - r.left) * devicePixelRatio, sy = (e.clientY - r.top) * devicePixelRatio;
    const f = Math.exp(-e.deltaY * 0.0015);
    view.x = sx - (sx - view.x) * f; view.y = sy - (sy - view.y) * f; view.k *= f;
    draw();
  }, { passive: false });
  new ResizeObserver(() => { if (!document.getElementById('scanPane').hidden) { const k0 = view.k; fitView(); if (k0 && S.scan) draw(); } }).observe(cv);
}

export function pickPixel(res) {
  if (!S.scan) return;
  if (S.scan.pending?.geo) { addGcp(res, S.scan.pending.geo); return; }
  S.scan.pending = { resource: res };
  draw(); markers();
  emit('scan-pending');
}

export function pickGeo(geo) {
  if (!S.scan) { toast(t('loadScanFirst'), 'err'); return; }
  if (S.scan.pending?.resource) { addGcp(S.scan.pending.resource, geo); return; }
  S.scan.pending = { geo };
  markers();
  emit('scan-pending');
}

function addGcp(resource, geo) {
  S.scan.gcps.push({ resource: resource.map((v) => Math.round(v * 100) / 100), geo: geo.map((v) => Math.round(v * 1e7) / 1e7) });
  S.scan.pending = null;
  update();
}

// Refit, rewarp, store the annotation in the world.
export function update() {
  const sc = S.scan;
  if (!sc) return;
  sc.transformer = null;
  if (sc.gcps.length >= 3) {
    const type = sc.type === 'auto' ? suggestType(sc.gcps) : sc.type;
    try { sc.transformer = makeTransformer(sc.gcps, type); } catch (e) { toast(e.message, 'err'); }
  }
  if (sc.transformer) warp();
  const w = S.world;
  if (sc.gcps.length) {
    w.georef = toAnnotation({ service: sc.service, mask: sc.mask, gcps: sc.gcps, type: sc.transformer?.type || 'affine' });
    w.georefDirty = true;
  }
  draw(); markers();
  emit('scan-updated');
}

function markers() {
  const feats = (S.scan?.gcps || []).map((g, i) => ({ type: 'Feature', properties: { n: String(i + 1), pending: false }, geometry: { type: 'Point', coordinates: g.geo } }));
  if (S.scan?.pending?.geo) feats.push({ type: 'Feature', properties: { n: String(S.scan.gcps.length + 1), pending: true }, geometry: { type: 'Point', coordinates: S.scan.pending.geo } });
  map.getSource('gcps')?.setData({ type: 'FeatureCollection', features: feats });
}

// Warp the scan into a canvas aligned with Web Mercator (rows linear in mercator y), using the
// inverse transformation on a coarse grid and bilinear interpolation inside each block.
function warp() {
  const sc = S.scan, tr = sc.transformer;
  if (!pix) return;
  const Wf = sc.full.width, Hf = sc.full.height;
  const border = [];
  for (let k = 0; k <= 16; k++) { const u = (k / 16) * Wf, v = (k / 16) * Hf; border.push([u, 0], [u, Hf], [0, v], [Wf, v]); }
  const merc = border.map((p) => toMerc(tr.toGeo(p)));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of merc) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const maxSide = 2048;
  const aspect = (x1 - x0) / (y1 - y0);
  const CW = Math.round(aspect >= 1 ? maxSide : maxSide * aspect), CH = Math.round(aspect >= 1 ? maxSide / aspect : maxSide);
  const cv = sc.warped?.canvas || document.createElement('canvas');
  cv.width = CW; cv.height = CH;
  const ctx = cv.getContext('2d');
  const out = ctx.createImageData(CW, CH);
  const B = 8;
  const gx = Math.ceil(CW / B) + 1, gy = Math.ceil(CH / B) + 1;
  const nodes = new Float64Array(gx * gy * 2);
  for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
    const mx = x0 + ((i * B) / CW) * (x1 - x0), my = y1 - ((j * B) / CH) * (y1 - y0);
    const p = tr.toPixel(fromMerc([mx, my]));
    nodes[(j * gx + i) * 2] = p[0] / sc.scale; nodes[(j * gx + i) * 2 + 1] = p[1] / sc.scale;
  }
  const sw = pix.width, sh = pix.height, src = pix.data, dst = out.data;
  const inMask = sc.mask && sc.mask.length >= 3 ? maskTest(sc.mask.map((p) => [p[0] / sc.scale, p[1] / sc.scale])) : null;
  for (let y = 0; y < CH; y++) {
    const j = Math.floor(y / B), ty = (y - j * B) / B;
    for (let x = 0; x < CW; x++) {
      const i = Math.floor(x / B), tx = (x - i * B) / B;
      const a = (j * gx + i) * 2, b = a + 2, c = a + gx * 2, d = c + 2;
      const px = nodes[a] * (1 - tx) * (1 - ty) + nodes[b] * tx * (1 - ty) + nodes[c] * (1 - tx) * ty + nodes[d] * tx * ty;
      const py = nodes[a + 1] * (1 - tx) * (1 - ty) + nodes[b + 1] * tx * (1 - ty) + nodes[c + 1] * (1 - tx) * ty + nodes[d + 1] * tx * ty;
      if (px < 0 || py < 0 || px >= sw - 1 || py >= sh - 1) continue;
      if (inMask && !inMask(px, py)) continue;
      const s = ((py | 0) * sw + (px | 0)) * 4, o = (y * CW + x) * 4;
      dst[o] = src[s]; dst[o + 1] = src[s + 1]; dst[o + 2] = src[s + 2]; dst[o + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  const tl = fromMerc([x0, y1]), br = fromMerc([x1, y0]);
  const coords = [[tl[0], tl[1]], [br[0], tl[1]], [br[0], br[1]], [tl[0], br[1]]];
  const first = !sc.warped;
  sc.warped = { canvas: cv, coords };
  const src2 = map.getSource('scan');
  if (src2 && !first) { src2.setCoordinates(coords); src2.play(); requestAnimationFrame(() => src2.pause()); }
  else rebuild();
}

function maskTest(poly) {
  return (x, y) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
}

export function initGeoref() {
  bindCanvas();
  on('scan-pane', () => setTimeout(() => { map.resize(); fitView(); }, 30));
  on('gcps-changed', update);
  on('styled', markers);
}
// for scripted demos: where a scan pixel is on screen
export function scanToScreen(res) {
  const r = canvas().getBoundingClientRect();
  return [r.left + ((res[0] / S.scan.scale) * view.k + view.x) / devicePixelRatio, r.top + ((res[1] / S.scan.scale) * view.k + view.y) / devicePixelRatio];
}
export { fitView };
