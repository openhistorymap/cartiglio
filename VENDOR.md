# Vendored libraries

Everything the tool loads is in `vendor/`, pinned, with its licence next to it. Nothing is fetched
from a CDN at run time. `vendor/package.json` tells Node to run the UMD bundles as CommonJS (the
tests load them the same way the browser does, as globals).

| Library | Version | Files | Licence | Used for |
|---|---|---|---|---|
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) | 4.7.1 | `maplibre-gl-4.7.1/maplibre-gl.js`, `.css` | BSD-3-Clause (`LICENSE.txt`) | the map: styles, hillshade, 3D terrain |
| [Turf](https://github.com/Turfjs/turf) | 7.1.0 | `turf-7.1.0/turf.min.js` | MIT (`LICENSE`) | polygon clipping (no overlaps), areas, validity checks |
| [geotiff.js](https://github.com/geotiffjs/geotiff.js) | 2.1.3 | `geotiff-2.1.3/geotiff.js` (browser UMD) | MIT (`LICENSE`) | reading GeoTIFF DEMs (ours and imported Copernicus/SRTM tiles) |
| [pako](https://github.com/nodeca/pako) | 2.1.0 | `pako-2.1.0/pako.min.js` | MIT and Zlib (`LICENSE`) | DEFLATE for the GeoTIFF, PNG and terrain tiles, deterministic |

Glyphs for map labels (`vendor/fonts/<fontstack>/<range>.pbf`, ranges 0–255, 256–511, 8192–8447)
were downloaded from `demotiles.maplibre.org`:

| Font | Licence |
|---|---|
| Noto Sans Regular, Noto Sans Italic | SIL Open Font License 1.1 |
| Open Sans Semibold | SIL Open Font License 1.1 (earlier releases Apache 2.0) |

The rest is written here: marching squares, the arc-node topology, the DEM and hydrology, the
GeoTIFF writer, the PNG and ZIP writers, georeferencing (affine and thin-plate spline), the
osmChange writer and the GitHub client.

To update a library: `npm pack <name>@<version>` in a scratch folder (Docker:
`docker run --rm -v $PWD:/w -w /w node:22-slim npm pack <name>@<version>`), copy the same files,
strip the `sourceMappingURL` line, update this table and run the tests.
