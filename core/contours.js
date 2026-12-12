// Contour lines from a DEM grid, as GeoJSON LineStrings with an "ele" tag (index contours every
// fifth interval carry "contour:index": "yes"). Deterministic: same DEM, same lines, same ids.
import { isolines } from './marching.js';
import { toLonLat } from './grid.js';
import { simplifyLine } from './topology.js';
import { roundNum } from './format.js';
import { derivedId } from './ids.js';

export function contourLevels(min, max, interval, { includeSea = false } = {}) {
  const out = [];
  const start = Math.ceil((includeSea ? min : Math.max(min, interval / 2)) / interval) * interval;
  for (let v = start; v <= max; v += interval) if (v !== 0 || includeSea) out.push(v);
  return out;
}

// Levels sit a hair above the round number so cells exactly at the level (flat lakes, plateaus
// rounded to 0.1 m) fall on one side; positions are computed against that offset level.
const OFFSET = 0.05;

export function contours(grid, dem, { interval = 100, precision = 6, simplify = 0.15, includeSea = false } = {}) {
  let min = Infinity, max = -Infinity;
  for (const v of dem) { if (v < min) min = v; if (v > max) max = v; }
  const features = [];
  for (const level of contourLevels(min, max, interval, { includeSea })) {
    const lines = isolines(dem, grid.width, grid.height, level + OFFSET);
    lines.forEach((pts, k) => {
      const s = simplify > 0 ? simplifyLine(pts, simplify) : pts;
      if (s.length < 2) return;
      const coords = s.map(([x, y]) => toLonLat(grid, x, y).map((c) => roundNum(c, precision)));
      const props = { ele: level };
      if (level % (interval * 5) === 0) props['contour:index'] = 'yes';
      features.push({ type: 'Feature', id: derivedId('c', level, k, coords[0].join(','), coords.length), properties: { contour: 'elevation', ...props }, geometry: { type: 'LineString', coordinates: coords } });
    });
  }
  return { type: 'FeatureCollection', features };
}

export const CONTOUR_OFFSET = OFFSET;
