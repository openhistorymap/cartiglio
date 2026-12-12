// Terrain-RGB ("mapbox" encoding: h = -10000 + (R·65536 + G·256 + B) · 0.1) tiles in Web Mercator
// from the DEM grid. MapLibre reads them as a raster-dem source for hillshade and 3D terrain; OFM's
// raster service serves a {layer}/{z}/{x}/{y}.png folder as is.
import { sampleLonLat } from './grid.js';
import { encodePNG } from './png.js';

export function encodeHeight(h) {
  const v = Math.max(0, Math.min(16777215, Math.round((h + 10000) * 10)));
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
export const decodeHeight = (r, g, b) => -10000 + (r * 65536 + g * 256 + b) * 0.1;

export function tileBounds(z, x, y) {
  const n = 2 ** z;
  const lon = (xx) => (xx / n) * 360 - 180;
  const lat = (yy) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / n))) * 180) / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}

// RGBA pixels of one tile (size×size); cells outside the grid get `outside` metres.
export function terrainTilePixels(grid, dem, z, x, y, size = 256, outside = 0) {
  const n = 2 ** z;
  const px = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    const yy = y + (j + 0.5) / size;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / n))) * 180) / Math.PI;
    for (let i = 0; i < size; i++) {
      const lon = ((x + (i + 0.5) / size) / n) * 360 - 180;
      const inside = lon >= grid.west && lon <= grid.east && lat >= grid.south && lat <= grid.north;
      const h = inside ? sampleLonLat(grid, dem, lon, lat) : outside;
      const [r, g, b] = encodeHeight(h);
      const o = (j * size + i) * 4;
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
    }
  }
  return px;
}

export function terrainTilePNG(grid, dem, z, x, y, size = 256, outside = 0) {
  return encodePNG(terrainTilePixels(grid, dem, z, x, y, size, outside), size, size, 6);
}

// The tiles that cover the grid from zoom minZ to maxZ.
export function tilesCovering(grid, minZ, maxZ) {
  const out = [];
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  for (let z = minZ; z <= maxZ; z++) {
    const n = 2 ** z;
    const tx = (lon) => Math.floor(((lon + 180) / 360) * n);
    const ty = (lat) => Math.floor(((1 - merc(lat) / Math.PI) / 2) * n);
    for (let x = Math.max(0, tx(grid.west)); x <= Math.min(n - 1, tx(grid.east)); x++) {
      for (let y = Math.max(0, ty(grid.north)); y <= Math.min(n - 1, ty(grid.south)); y++) out.push([z, x, y]);
    }
  }
  return out;
}

// A good maximum zoom: tile pixels about as fine as the DEM cells.
export function nativeZoom(grid) {
  const lat = (grid.north + grid.south) / 2;
  const cellM = grid.dx * 111195 * Math.cos((lat * Math.PI) / 180);
  const z = Math.log2((40075016 * Math.cos((lat * Math.PI) / 180)) / (256 * cellM));
  return Math.max(0, Math.round(z));
}
