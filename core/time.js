// Dates as OpenHistoricalMap uses them: start_date and end_date are "YYYY", "YYYY-MM" or
// "YYYY-MM-DD" (proleptic Gregorian, astronomical year numbering: "-0043" is 44 BCE). Fantasy
// worlds use the same tags with their own year numbers ("298" is accepted; the OSM export pads it).
// A feature is shown at a date d when start <= d < end; a missing start or end is open.

const RE = /^(-?)(\d{1,6})(?:-(\d{2})(?:-(\d{2}))?)?$/;

export function parseDate(s) {
  if (s === undefined || s === null || s === '') return null;
  if (typeof s === 'number') return Number.isFinite(s) ? { y: Math.trunc(s), m: 1, d: 1, prec: 'y' } : null;
  const m = RE.exec(String(s).trim());
  if (!m) return null;
  const y = Number(m[2]) * (m[1] ? -1 : 1);
  const mo = m[3] ? Number(m[3]) : 1, d = m[4] ? Number(m[4]) : 1;
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return null;
  return { y, m: mo, d, prec: m[4] ? 'd' : m[3] ? 'm' : 'y' };
}

export const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export function daysIn(y, m) {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

// The decimal year at the start of the date's period ("1745" → 1745, "1745-07-02" → 1745.5).
export function toDecimalYear(s) {
  const p = typeof s === 'object' && s ? s : parseDate(s);
  if (!p) return null;
  let doy = 0;
  for (let i = 1; i < p.m; i++) doy += daysIn(p.y, i);
  doy += p.d - 1;
  return p.y + doy / (isLeap(p.y) ? 366 : 365);
}

export function fromDecimalYear(x, prec = 'y') {
  const y = Math.floor(x);
  const pad = (n, w) => String(Math.abs(n)).padStart(w, '0');
  const ys = (y < 0 ? '-' : '') + pad(y, 4);
  if (prec === 'y') return ys;
  let doy = Math.round((x - y) * (isLeap(y) ? 366 : 365));
  let m = 1;
  while (m < 12 && doy >= daysIn(y, m)) { doy -= daysIn(y, m); m++; }
  if (prec === 'm') return `${ys}-${pad(m, 2)}`;
  return `${ys}-${pad(m, 2)}-${pad(Math.min(doy + 1, daysIn(y, m)), 2)}`;
}

// OSM/OHM form: four-digit years ("298" → "0298").
export function osmDate(s) {
  const p = parseDate(s);
  if (!p) return null;
  const ys = (p.y < 0 ? '-' : '') + String(Math.abs(p.y)).padStart(4, '0');
  if (p.prec === 'y') return ys;
  if (p.prec === 'm') return `${ys}-${String(p.m).padStart(2, '0')}`;
  return `${ys}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

export function validateDates(props = {}) {
  const errs = [];
  for (const k of ['start_date', 'end_date']) {
    if (props[k] !== undefined && props[k] !== '' && !parseDate(props[k])) errs.push(`${k}: "${props[k]}" is not YYYY, YYYY-MM or YYYY-MM-DD`);
  }
  const s = toDecimalYear(props.start_date), e = toDecimalYear(props.end_date);
  if (s !== null && e !== null && e < s) errs.push('end_date is before start_date');
  return errs;
}

export function activeAt(props = {}, year) {
  if (year === null || year === undefined) return true;
  const s = toDecimalYear(props.start_date), e = toDecimalYear(props.end_date);
  return (s === null || s <= year) && (e === null || year < e);
}

// The span of dates used by a set of features (for the timeline slider).
export function dateRange(features, fallback) {
  let lo = Infinity, hi = -Infinity;
  for (const f of features) {
    const s = toDecimalYear(f.properties?.start_date), e = toDecimalYear(f.properties?.end_date);
    if (s !== null) { lo = Math.min(lo, s); hi = Math.max(hi, s); }
    if (e !== null) { lo = Math.min(lo, e); hi = Math.max(hi, e); }
  }
  if (lo === Infinity) return fallback ? [fallback - 50, fallback + 50] : null;
  if (fallback !== undefined && fallback !== null) { lo = Math.min(lo, fallback); hi = Math.max(hi, fallback); }
  return [Math.floor(lo), Math.ceil(hi)];
}
