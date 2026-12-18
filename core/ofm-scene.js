// Scene descriptions for Foundry VTT (format "ofm-scene/1"), shared by our games.
// The same file lives in OpenDelve, OpenDorf, Argentiera, OpenBastion and Cartiglio; the scene
// generator (vectors.fantasymaps.org, POST /scene/{game}) and the Foundry module
// ofm-map-canvas read it. Pure: no DOM, no three.js.
//
// A description is { format, source, title, ref, link, grid: {type, distance, units},
// size: [cols, rows], ground, floors, lines, walls, lights, props, notes, background? }, every
// length in grid spaces (x right, y down, origin at the scene's top-left corner). A share code
// is "ofm1." + base64url(raw DEFLATE(JSON)), or "ofm1j." + base64url(JSON) where the browser
// cannot compress; codes never carry the background picture, files may.

export const SCENE_FORMAT = 'ofm-scene/1';
export const SCENEGEN = 'https://vectors.fantasymaps.org';

export const r3 = (v) => Math.round(v * 1000) / 1000;

// Joins wall segments of the same kind that lie on one line and touch, so a long wall is one
// segment. Doors are left alone: each is its own door.
export function mergeWalls(walls) {
  const out = [];
  const lines = new Map();
  for (const w of walls) {
    let [x1, y1, x2, y2] = w.c;
    if (w.kind === 'door' || (x1 === x2 && y1 === y2)) {
      if (!(x1 === x2 && y1 === y2)) out.push(w);
      continue;
    }
    if (x2 < x1 || (x2 === x1 && y2 < y1)) [x1, y1, x2, y2] = [x2, y2, x1, y1];
    const len = Math.hypot(x2 - x1, y2 - y1);
    const ux = (x2 - x1) / len;
    const uy = (y2 - y1) / len;
    const off = x1 * uy - y1 * ux; // distance of the line from the origin
    const k = `${w.kind}|${r3(ux)}|${r3(uy)}|${r3(off)}`;
    if (!lines.has(k)) lines.set(k, { kind: w.kind, ux, uy, segs: [] });
    const t1 = x1 * ux + y1 * uy;
    lines.get(k).segs.push([t1, t1 + len, x1, y1, x2, y2]);
  }
  for (const { kind, segs } of lines.values()) {
    segs.sort((a, b) => a[0] - b[0]);
    let cur = segs[0];
    for (let i = 1; i <= segs.length; i++) {
      const s = segs[i];
      if (s && s[0] <= cur[1] + 1e-6) {
        if (s[1] > cur[1]) cur = [cur[0], s[1], cur[2], cur[3], s[4], s[5]];
        continue;
      }
      out.push({ c: [r3(cur[2]), r3(cur[3]), r3(cur[4]), r3(cur[5])], kind });
      cur = s;
    }
  }
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64url(bytes) {
  let s = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8);
    s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '');
  }
  return s;
}

export function fromBase64url(s) {
  const clean = String(s).replace(/[^A-Za-z0-9\-_]/g, '');
  const out = [];
  let buf = 0;
  let bits = 0;
  for (const ch of clean) {
    buf = (buf << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 255);
    }
  }
  return new Uint8Array(out);
}

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

// The share code of a description (without its picture).
export async function sceneCode(desc) {
  const { background, ...rest } = desc;
  const bytes = new TextEncoder().encode(JSON.stringify(rest));
  if (typeof CompressionStream === 'function') {
    try {
      return 'ofm1.' + base64url(await pipe(bytes, new CompressionStream('deflate-raw')));
    } catch { /* fall through: no deflate-raw here */ }
  }
  return 'ofm1j.' + base64url(bytes);
}

// The description in a share code (for tests and for reading one back).
export async function readSceneCode(code) {
  const m = /(ofm1j?)\.([A-Za-z0-9\-_\s]+)/.exec(String(code));
  if (!m) throw new Error('not a scene code');
  let bytes = fromBase64url(m[2]);
  if (m[1] === 'ofm1') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
  return JSON.parse(new TextDecoder().decode(bytes));
}

// The file a GM drops into Foundry: the description, with the game's own picture if there is one.
export function sceneFile(desc, background = null) {
  return JSON.stringify(background ? { ...desc, background } : desc);
}

export function sceneFileName(desc) {
  const slug = String(desc.title || desc.source).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'scene';
  return `${desc.source}-${slug}.foundry.json`;
}

// Counts for the export dialog.
export function sceneSummary(desc) {
  return {
    walls: desc.walls.filter((w) => w.kind !== 'door').length,
    doors: desc.walls.filter((w) => w.kind === 'door').length,
    lights: desc.lights.length,
    size: `${Math.round(desc.size[0])} × ${Math.round(desc.size[1])}`,
  };
}
