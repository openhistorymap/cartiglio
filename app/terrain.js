// Glue between the world's layers and the terrain code: gather the DEM inputs, build the DEM and
// its contours, run the procedural helpers, import real elevation.
import { buildDEM, DEM_DEFAULTS } from '../core/dem.js';
import { contours } from '../core/contours.js';
import { rasterizePolygons, resample, sameGrid, makeGrid, toLonLat, toGrid, blur } from '../core/grid.js';
import { coastFromMask, biomesFromClimate, forestsFromDensity, springRiver, routeRoad, riverMaskOf } from '../core/procgen.js';
import { decodePNG } from '../core/png.js';
import { readGeoTIFF } from '../core/geotiff.js';

export const VERSION = '0.1.0';

const isLake = (f) => /Polygon/.test(f.geometry?.type || '') && (f.properties?.class === 'lake' || f.properties?.water === 'lake' || f.properties?.water === 'reservoir');

function onGrid(world, name, g) {
  const r = world.rasters.get(name);
  if (!r) return null;
  return sameGrid(r.grid, g) ? r.data : resample(r.grid, r.data, g);
}

export function landMask(world, g) {
  const land = world.features('land').filter((f) => /Polygon/.test(f.geometry?.type || ''));
  if (land.length) return rasterizePolygons(g, land);
  const painted = onGrid(world, 'land', g);
  if (painted && painted.some((v) => v > 0.5)) { const m = new Uint8Array(g.width * g.height); for (let i = 0; i < m.length; i++) m[i] = painted[i] > 0.5 ? 1 : 0; return m; }
  return new Uint8Array(g.width * g.height).fill(1); // no coast drawn: all land
}

export function terrainInputs(world) {
  const g = world.terrainGrid();
  const mountains = world.features('mountains');
  const peaks = mountains.filter((f) => f.geometry?.type === 'Point' && Number.isFinite(Number(f.properties?.ele)))
    .map((f) => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], ele: Number(f.properties.ele) }));
  const ridges = mountains.filter((f) => f.geometry?.type === 'LineString' && (f.properties?.natural === 'ridge' || f.properties?.ele !== undefined))
    .map((f) => ({ coords: f.geometry.coordinates, ele: Number(f.properties.ele ?? 1000) }));
  const waterLayers = ['oceans', 'water'];
  const lakes = waterLayers.flatMap((n) => world.features(n)).filter(isLake);
  const rivers = [...world.features('rivers'), ...world.features('water').filter((f) => /LineString/.test(f.geometry?.type || '') && f.properties?.waterway)]
    .filter((f) => f.geometry?.type === 'LineString').map((f) => ({ id: f.id, downstream: f.properties?.downstream, coords: f.geometry.coordinates }));
  const hp = onGrid(world, 'height', g), hw = onGrid(world, 'heightw', g);
  return { grid: g, land: landMask(world, g), lakes, peaks, ridges, rivers, painted: hp, paintedWeight: hw, seed: world.manifest.seed, options: world.manifest.terrain?.options || {} };
}

// Build the DEM and the contours; store both in the world. `imported` replaces the procedural
// relief with real elevation (resampled), then the same contouring applies.
export function rebuildTerrain(world, { imported } = {}) {
  const t0 = performance.now();
  const inp = terrainInputs(world);
  let result;
  if (imported) {
    const g = inp.grid;
    const data = sameGrid(imported.grid, g) ? Float32Array.from(imported.data) : resample(imported.grid, imported.data, g);
    for (let i = 0; i < data.length; i++) data[i] = Math.round(data[i] * 10) / 10;
    let min = Infinity, max = -Infinity;
    for (const v of data) { if (v < min) min = v; if (v > max) max = v; }
    result = { grid: g, dem: data, demFloat: data, land: new Uint8Array(data.length).fill(1), lakeId: new Int32Array(data.length).fill(-1), stats: { min, max, filled: 0, conflicts: [] } };
  } else {
    result = buildDEM(inp);
  }
  const interval = Number(world.manifest.terrain?.contourInterval || 100);
  const fc = contours(result.grid, result.dem, { interval, precision: world.precision, includeSea: !!inp.options.bathymetry });
  world.setFeatures('contours', fc.features);
  const credits = imported ? [imported.credit] : (world.dem?.meta?.sources || []).filter(() => false);
  world.dem = {
    grid: result.grid, data: result.dem, dirty: true,
    meta: {
      crs: 'EPSG:4326', bbox: [result.grid.west, result.grid.south, result.grid.east, result.grid.north], width: result.grid.width, height: result.grid.height,
      units: 'm', encoding: 'GeoTIFF Float32, values rounded to 0.1 m, DEFLATE + floating-point predictor, 256 px tiles, overviews',
      generator: { name: 'cartiglio', version: VERSION, seed: world.manifest.seed, options: { ...DEM_DEFAULTS, ...inp.options } },
      inputs: imported ? { imported: true } : { peaks: inp.peaks.length, ridges: inp.ridges.length, rivers: inp.rivers.length, lakes: inp.lakes.length, painted: !!inp.painted },
      stats: { min: result.stats.min, max: result.stats.max, filledCells: result.stats.filled, constraintConflicts: result.stats.conflicts.length },
      contours: { interval, file: world.layerPath('contours') },
      sources: credits,
    },
  };
  return { result, ms: Math.round(performance.now() - t0) };
}

export function generateCoast(world) {
  const r = world.raster('land');
  const { land, ocean, lakes } = coastFromMask(r.data, r.grid, { seed: world.manifest.seed, precision: world.precision });
  const keepLakes = world.features('oceans').filter((f) => isLake(f) && !String(f.id).startsWith('w'));
  return { land, oceans: [ocean, ...lakes, ...keepLakes] };
}

export function generateBiomes(world, demResult) {
  const g = world.paintGrid();
  // unpainted cells (exactly 0) take a temperate default; the rasters are softened a little so
  // brush strokes do not leave seams
  const prep = (name, dflt) => {
    const r = onGrid(world, name, g);
    const out = new Float32Array(g.width * g.height);
    for (let i = 0; i < out.length; i++) out[i] = r && r[i] > 0.001 ? r[i] : dflt;
    return blur(out, g.width, g.height, 2, 2);
  };
  const rain = prep('rain', 0.5), warmth = prep('warmth', 0.55);
  const land = landMask(world, g);
  const dem = world.dem ? (sameGrid(world.dem.grid, g) ? world.dem.data : resample(world.dem.grid, world.dem.data, g)) : null;
  return biomesFromClimate({ grid: g, rain, warmth, land, dem, seed: world.manifest.seed, precision: world.precision, landFeatures: world.features('land').filter((f) => /Polygon/.test(f.geometry?.type || '')) });
}

export function generateForests(world) {
  const g = world.paintGrid();
  const density = onGrid(world, 'forest', g) || new Float32Array(g.width * g.height);
  const land = landMask(world, g);
  return forestsFromDensity({ grid: g, density, land, seed: world.manifest.seed, precision: world.precision, landFeatures: world.features('land').filter((f) => /Polygon/.test(f.geometry?.type || '')) });
}

export function dropSpring(world, demResult, lon, lat, date) {
  return springRiver({ grid: demResult.grid, dem: demResult.demFloat, land: demResult.land, lakeId: demResult.lakeId, rivers: world.features('rivers').filter((f) => f.geometry?.type === 'LineString'), lon, lat, seed: world.manifest.seed, precision: world.precision, date });
}

export function autoRoad(world, demResult, a, b) {
  return routeRoad({ grid: demResult.grid, dem: demResult.dem, land: demResult.land, riverMask: riverMaskOf(demResult.grid, world.features('rivers')), a, b, precision: world.precision });
}

// ---- real elevation ---------------------------------------------------------------------------

export const TERRARIUM = {
  url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  credit: 'Elevation: Terrain Tiles (Mapzen / Linux Foundation, AWS Open Data) — SRTM, GMTED2010, ETOPO1, EU-DEM (Copernicus) and others; see https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
};

async function cachedFetch(url) {
  let cache = null;
  try { cache = await caches.open('cartiglio-dem'); const hit = await cache.match(url); if (hit) return new Uint8Array(await hit.arrayBuffer()); } catch { /* no cache API */ }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`elevation tile ${r.status}`);
  const buf = await r.arrayBuffer();
  try { await cache?.put(url, new Response(buf.slice(0), { headers: { 'content-type': 'image/png' } })); } catch { /* ignore */ }
  return new Uint8Array(buf);
}

// Download (on demand, cached) the Terrarium tiles covering the terrain grid and sample them.
export async function importTerrarium(world, onProgress = () => {}) {
  const g = world.terrainGrid();
  const lat = (g.north + g.south) / 2;
  const cellM = g.dx * 111195 * Math.cos((lat * Math.PI) / 180);
  const z = Math.max(1, Math.min(13, Math.round(Math.log2((40075016 * Math.cos((lat * Math.PI) / 180)) / (256 * cellM)))));
  const n = 2 ** z;
  const merc = (la) => Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360));
  const tx = (lo) => ((lo + 180) / 360) * n, ty = (la) => ((1 - merc(la) / Math.PI) / 2) * n;
  const x0 = Math.floor(tx(g.west)), x1 = Math.floor(tx(g.east)), y0 = Math.floor(ty(g.north)), y1 = Math.floor(ty(g.south));
  const count = (x1 - x0 + 1) * (y1 - y0 + 1);
  if (count > 64) throw new Error(`that would be ${count} tiles: make the terrain area smaller`);
  const tiles = new Map();
  let done = 0;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const bytes = await cachedFetch(TERRARIUM.url.replace('{z}', z).replace('{x}', x).replace('{y}', y));
    tiles.set(`${x}/${y}`, decodePNG(bytes));
    onProgress(++done, count);
  }
  const data = new Float32Array(g.width * g.height);
  for (let j = 0; j < g.height; j++) for (let i = 0; i < g.width; i++) {
    const [lo, la] = toLonLat(g, i + 0.5, j + 0.5);
    const fx = tx(lo), fy = ty(la);
    const t = tiles.get(`${Math.floor(fx)}/${Math.floor(fy)}`);
    if (!t) continue;
    const px = Math.min(255, Math.floor((fx - Math.floor(fx)) * 256)), py = Math.min(255, Math.floor((fy - Math.floor(fy)) * 256));
    const o = (py * 256 + px) * t.channels;
    data[j * g.width + i] = t.data[o] * 256 + t.data[o + 1] + t.data[o + 2] / 256 - 32768;
  }
  return { grid: g, data, credit: TERRARIUM.credit, zoom: z };
}

export const DEM_CREDITS = {
  copernicus: 'Copernicus DEM GLO-30: © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA',
  srtm: 'SRTM 1 arc-second, NASA/USGS (public domain)',
};

export async function importGeoTIFFFile(file, creditKey) {
  const t = await readGeoTIFF(new Uint8Array(await file.arrayBuffer()));
  if (t.nodata !== null && t.nodata !== undefined) for (let i = 0; i < t.data.length; i++) if (t.data[i] === t.nodata) t.data[i] = 0;
  return { grid: t.grid, data: t.data, credit: DEM_CREDITS[creditKey] || creditKey || file.name };
}

export { makeGrid, toGrid };
