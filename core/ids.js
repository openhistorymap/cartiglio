// Stable feature ids. A feature keeps its id for life: ids are written to the repository and are
// what diffs, history and the OSM export key on.
import { hashString, hashInts } from './prng.js';

const ALPHA = '0123456789abcdefghijkmnpqrstuvwxyz'; // no l, o: easy to read aloud

function encode(n, len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += ALPHA[n % ALPHA.length];
    n = Math.floor(n / ALPHA.length);
  }
  return s;
}

// A new random id for a feature drawn by hand.
export function newId(prefix = 'f') {
  const buf = new Uint32Array(2);
  globalThis.crypto.getRandomValues(buf);
  return `${prefix}${encode(buf[0], 6)}${encode(buf[1], 4)}`;
}

// A deterministic id: procedural helpers derive ids from their seed and inputs, so regenerating
// with the same inputs gives the same ids (and a clean diff).
export function derivedId(prefix, ...parts) {
  const key = parts.map(String).join('\u0000');
  const a = hashString(key), b = hashInts(a, key.length, 0x5bd1e995);
  return `${prefix}${encode(a, 6)}${encode(b, 4)}`;
}

// An id for a feature read from a file that has none: derived from the layer and the feature's
// content, so reopening the same file gives the same ids until it is saved with them.
export function contentId(layer, feature, index) {
  return derivedId('h', layer, index, JSON.stringify(feature.geometry), JSON.stringify(feature.properties || {}));
}
