// Georeferencing a scan: control points pair a pixel of the image with a place on Earth. The fit is
// done in Web Mercator metres, as Allmaps does: an affine transform (6 parameters, least squares)
// for maps drawn to scale, or a thin-plate spline (exact at every control point, smooth in between)
// for distorted ones. Both directions are fitted (pixel → map and map → pixel) so tracing and
// warping the scan use the same model.

const R = 6378137;
export const toMerc = ([lon, lat]) => [(R * lon * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
export const fromMerc = ([x, y]) => [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)];

// Solve A x = b (A is n×n, row-major arrays) with partial pivoting.
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) throw new Error('the control points are degenerate (too few, or all in a line)');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (!f) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

function normaliser(pts) {
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
  const s = Math.sqrt(pts.reduce((a, p) => a + (p[0] - mx) ** 2 + (p[1] - my) ** 2, 0) / n) || 1;
  return { f: (p) => [(p[0] - mx) / s, (p[1] - my) / s] };
}

export function fitAffine(src, dst) {
  if (src.length < 3) throw new Error('an affine fit needs at least 3 control points');
  const N = normaliser(src);
  const s = src.map(N.f);
  // normal equations for [1 x y]
  const AtA = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], Atx = [0, 0, 0], Aty = [0, 0, 0];
  s.forEach((p, i) => {
    const row = [1, p[0], p[1]];
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) AtA[a][b] += row[a] * row[b];
      Atx[a] += row[a] * dst[i][0];
      Aty[a] += row[a] * dst[i][1];
    }
  });
  const cx = solve(AtA, Atx), cy = solve(AtA, Aty);
  return { type: 'affine', apply: (p) => { const q = N.f(p); return [cx[0] + cx[1] * q[0] + cx[2] * q[1], cy[0] + cy[1] * q[0] + cy[2] * q[1]]; } };
}

const U = (r2) => (r2 === 0 ? 0 : r2 * Math.log(r2));

export function fitTPS(src, dst) {
  if (src.length < 3) throw new Error('a thin-plate spline needs at least 3 control points');
  const N = normaliser(src);
  const s = src.map(N.f);
  const n = s.length, m = n + 3;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) A[i][j] = U((s[i][0] - s[j][0]) ** 2 + (s[i][1] - s[j][1]) ** 2);
    A[i][n] = A[n][i] = 1;
    A[i][n + 1] = A[n + 1][i] = s[i][0];
    A[i][n + 2] = A[n + 2][i] = s[i][1];
  }
  const bx = dst.map((d) => d[0]).concat([0, 0, 0]), by = dst.map((d) => d[1]).concat([0, 0, 0]);
  const wx = solve(A, bx), wy = solve(A, by);
  return {
    type: 'thinPlateSpline',
    apply: (p) => {
      const q = N.f(p);
      let x = wx[n] + wx[n + 1] * q[0] + wx[n + 2] * q[1], y = wy[n] + wy[n + 1] * q[0] + wy[n + 2] * q[1];
      for (let i = 0; i < n; i++) {
        const u = U((q[0] - s[i][0]) ** 2 + (q[1] - s[i][1]) ** 2);
        x += wx[i] * u; y += wy[i] * u;
      }
      return [x, y];
    },
  };
}

// gcps: [{ resource: [x, y] (full-resolution pixels), geo: [lon, lat] }]
export function makeTransformer(gcps, type = 'affine') {
  const src = gcps.map((g) => g.resource), dst = gcps.map((g) => toMerc(g.geo));
  const fit = type === 'thinPlateSpline' || type === 'tps' ? fitTPS : fitAffine;
  const fwd = fit(src, dst), inv = fit(dst, src);
  const toGeo = (px) => fromMerc(fwd.apply(px));
  const toPixel = (ll) => inv.apply(toMerc(ll));
  // residuals: for the spline they are 0 by construction, so also give the leave-one-out error,
  // which says how well the points agree with each other
  const residuals = gcps.map((g) => {
    const m = fwd.apply(g.resource), t = toMerc(g.geo);
    return Math.hypot(m[0] - t[0], m[1] - t[1]) * Math.cos((g.geo[1] * Math.PI) / 180);
  });
  const rmse = Math.sqrt(residuals.reduce((a, r) => a + r * r, 0) / residuals.length);
  let loo = null;
  if (gcps.length >= 5) {
    const errs = gcps.map((g, i) => {
      const rest = gcps.filter((_, k) => k !== i);
      try {
        const f = fit(rest.map((x) => x.resource), rest.map((x) => toMerc(x.geo)));
        const m = f.apply(g.resource), t = toMerc(g.geo);
        return Math.hypot(m[0] - t[0], m[1] - t[1]) * Math.cos((g.geo[1] * Math.PI) / 180);
      } catch { return NaN; }
    }).filter(Number.isFinite);
    loo = Math.sqrt(errs.reduce((a, r) => a + r * r, 0) / errs.length);
  }
  return { type: fwd.type, toGeo, toPixel, residuals, rmse, loo };
}

// Pick the transformation automatically: the spline only when there are enough points and it
// predicts left-out points better than the affine fit does.
export function suggestType(gcps) {
  if (gcps.length < 6) return 'affine';
  try {
    const a = makeTransformer(gcps, 'affine'), t = makeTransformer(gcps, 'thinPlateSpline');
    return t.loo !== null && a.loo !== null && t.loo < a.loo * 0.8 ? 'thinPlateSpline' : 'affine';
  } catch { return 'affine'; }
}
