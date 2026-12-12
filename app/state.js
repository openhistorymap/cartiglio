// Application state and a tiny event bus.
export const S = {
  world: null, history: null, topo: null,
  origin: null,            // { owner, repo, branch, head, defaultBranch, permissions }
  gh: null, auth: { mode: 'none', login: null },
  tool: 'select',
  opts: { pointType: 'town', lineType: 'road', areaType: 'region', brush: 'land', brushValue: 1, brushSize: 14, brushStrength: 0.7, heightValue: 1200, ridgeEle: 1500, peakEle: 2400, snapPx: 10, noOverlap: true },
  selection: null,         // { layer, id }
  vertex: null,            // key of the vertex last clicked
  date: null, allDates: true,
  style: 'parchment', hillshade: true, contoursOn: true, terrain3d: false,
  demResult: null, demVersion: 0,
  scan: null,              // { image, width, height, service, label, gcps: [], type, transformer, opacity, pending, url }
  hidden: new Set(),
  reference: true,
  lang: 'en',
  tab: 'draw',
};

const handlers = new Map();
export function on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); }
export function emit(ev, data) { for (const fn of handlers.get(ev) || []) { try { fn(data); } catch (e) { console.error(ev, e); } } }

export function toast(msg, kind = 'ok', ms = 4200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast' + (kind === 'err' ? ' err' : '');
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, ms);
}

export function hint(msg) { document.getElementById('hint').textContent = msg || ''; }

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function download(name, content, type = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
