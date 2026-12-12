import { sortedJSON, roundGeometry } from './format.js';

// Line diffs (Myers' O(ND) algorithm) as unified-diff hunks: used to show what a commit will change
// before it is made, and by the mock GitHub API for its compare endpoint.

export function diffLines(a, b) {
  const A = a.length ? a.split('\n') : [], B = b.length ? b.split('\n') : [];
  const n = A.length, m = B.length, max = n + m;
  const v = new Map([[1, 0]]);
  const trace = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      v.set(k, x);
      if (x >= n && y >= m) break outer;
    }
    if (d > 4000) return null; // too different: the caller shows the file as replaced
  }
  // backtrack
  const ops = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d], k = x - y;
    const prevK = k === -d || (k !== d && (vv.get(k - 1) ?? -1) < (vv.get(k + 1) ?? -1)) ? k + 1 : k - 1;
    const px = vv.get(prevK) ?? 0, py = px - prevK;
    while (x > px && y > py) { ops.push([' ', A[x - 1]]); x--; y--; }
    if (d > 0) { if (x === px) { ops.push(['+', B[y - 1]]); y--; } else { ops.push(['-', A[x - 1]]); x--; } }
  }
  return ops.reverse();
}

export function unifiedDiff(a, b, context = 3) {
  const ops = diffLines(a, b);
  if (!ops) return { patch: null, additions: null, deletions: null };
  let additions = 0, deletions = 0;
  for (const [t] of ops) { if (t === '+') additions++; else if (t === '-') deletions++; }
  const hunks = [];
  let i = 0, ai = 0, bi = 0;
  while (i < ops.length) {
    if (ops[i][0] === ' ') { i++; ai++; bi++; continue; }
    const start = Math.max(0, i - context);
    let sa = ai - (i - start), sb = bi - (i - start);
    let j = i, lastChange = i;
    while (j < ops.length && j - lastChange <= context * 2) { if (ops[j][0] !== ' ') lastChange = j; j++; }
    const end = Math.min(ops.length, lastChange + context + 1);
    const lines = ops.slice(start, end);
    const la = lines.filter((o) => o[0] !== '+').length, lb = lines.filter((o) => o[0] !== '-').length;
    hunks.push(`@@ -${sa + 1},${la} +${sb + 1},${lb} @@\n` + lines.map(([t, s]) => t + s).join('\n'));
    for (let k = i; k < end; k++) { if (ops[k][0] !== '+') ai++; if (ops[k][0] !== '-') bi++; }
    i = end;
  }
  return { patch: hunks.join('\n'), additions, deletions };
}

// A GeoJSON-aware summary between two versions of a layer: features added, removed and changed by id.
export function featureDiff(oldFC, newFC, precision = 7) {
  const key = (f) => sortedJSON([f.properties || {}, roundGeometry(f.geometry, precision)]);
  const o = new Map((oldFC?.features || []).map((f) => [String(f.id), key(f)]));
  const n = new Map((newFC?.features || []).map((f) => [String(f.id), key(f)]));
  const added = [], removed = [], changed = [];
  for (const [id, v] of n) { if (!o.has(id)) added.push(id); else if (o.get(id) !== v) changed.push(id); }
  for (const id of o.keys()) if (!n.has(id)) removed.push(id);
  return { added, removed, changed };
}
