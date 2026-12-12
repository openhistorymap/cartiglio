// Deterministic hashing and pseudo-random numbers. Only integer arithmetic and Math.imul, so the
// same inputs give the same numbers in every JavaScript engine (no Math.sin/exp/pow here).

// 32-bit FNV-1a over a string.
export function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Mix a list of 32-bit integers into one hash (murmur3 finaliser per step).
export function hashInts(...xs) {
  let h = 0x9e3779b9;
  for (const x of xs) {
    let k = x | 0;
    k = Math.imul(k, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// A hash mapped to [0, 1).
export const unit = (h) => (h >>> 0) / 4294967296;

// mulberry32 generator.
export function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Seed from anything printable.
export const seedOf = (s) => (typeof s === 'number' ? s >>> 0 : hashString(String(s)));

const smooth = (t) => t * t * (3 - 2 * t);

// 2D value noise on an integer lattice, in [-1, 1].
export function valueNoise(seed, x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const v = (i, j) => unit(hashInts(seed, i, j)) * 2 - 1;
  const u = smooth(xf), w = smooth(yf);
  const a = v(xi, yi), b = v(xi + 1, yi), c = v(xi, yi + 1), d = v(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
}

// Fractal sum of value noise, roughly in [-1, 1].
export function fbm(seed, x, y, octaves = 4, gain = 0.5) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(seed + o * 1013, x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= 2;
  }
  return sum / norm;
}
