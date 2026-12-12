# Cartiglio

*A map editor whose output is data.* Draw a fantasy world for
[OpenFantasyMap](https://github.com/openfantasymap), or transcribe a historical map for
[OpenHistoricalMap](https://www.openhistoricalmap.org/): what you make is saved as **tagged, dated
vectors and a terrain model** in a **GitHub repository**, in a format that gives clean diffs. The
parchment, ink and painted looks are only MapLibre styles over that data.

(A *cartiglio* is the cartouche of an old map: the scroll that carries its title, author and date.)

## What it does

**One editor, two kinds of work.**

- **Fantasy worlds**, read and written in the OFM world layout (`timeline.json`, `map.json`,
  `locations.geojson`, `regions.geojson`, `rivers.geojson`, `roads.geojson`, `mountains.geojson`,
  `oceans.geojson`, `nobility.geojson`, …), in OFM's lon/lat frame.
- **Historical transcriptions**: load a scan (IIIF image or manifest, plain image, file, or an
  Allmaps georeference annotation), pin control points, fit an affine transform or a thin-plate
  spline, see the scan warped onto the map, trace features with `start_date`, `end_date` and a
  `source` citing the map, and export an **osmChange** file to review in JOSM and upload to OHM
  yourself. Cartiglio never uploads anything.

**Drawing with topology.** Shared edges stay shared: the coastline is one set of vertices used by
the land and the sea, a border between two regions moves as one, new areas are cut by their
neighbours and noded onto them, vertices snap to vertices and edges, roads snap to places, rivers
are a directed network (source to mouth, `downstream`, widening). Typed points (city, town,
village, castle, ruin, port, pass, temple, church, gate, tower, bridge, mine, battlefield, peak…)
map to OSM/OHM tags; a tag editor shows and checks every tag. Undo and redo for everything.

**Time.** Every feature can have `start_date` and `end_date` (OHM's model, also usable with a fantasy
calendar); the time slider shows the map at a date. New layers with dates are registered in the
OFM style (`metadata.ofm.timed`).

**Terrain, not symbols.** Mountains come from ridge lines and peaks with heights (hard
constraints), painted height (soft guidance), or imported real elevation. The DEM honours the coast
(0 m), carves rivers that always run downhill, keeps lakes flat and fills every other sink; it is
saved as a Cloud-Optimised GeoTIFF with contour lines as GeoJSON, regenerated deterministically
(same inputs, same bytes). MapLibre shows it as hillshade and 3D terrain.

**Procedural helpers** (each can be switched off; off by default for historical work): paint land
and sea → a fractal coastline; paint rain and warmth → biome polygons (snow on the high ground);
paint forest density → forest polygons; drop a spring → a river traced downhill to the sea, a lake
or another river; route a road between two places over the terrain. Everything they make is
ordinary, editable vector data.

**GitHub as storage.** Sign in with a GitHub App (OAuth web flow, PKCE, a tiny token-exchange proxy
holds the client secret), list your map repositories, open one, see what will change as a diff,
commit to a new branch and open a pull request (or commit straight to the branch), browse the
history with per-commit diffs and the changed features highlighted on the map. If the branch moved
on GitHub, the commit is refused rather than overwriting anything (it goes on top only when the
other commits touched different files, and that can be switched off).

**Exports.** GeoJSON (per layer or all), the DEM (COG), terrain-RGB tiles (zip, the folder layout
OFM's raster service serves), contours, a PNG of the view, osmChange and JOSM files, the
georeference as an Allmaps annotation.

English and Italian. Desktop first (mouse and pen); on tablets the map can be viewed and simple
edits made.

## Run it

No build step; the libraries are vendored (see `VENDOR.md`).

```sh
python3 -m http.server 8000 --bind 127.0.0.1
# open http://127.0.0.1:8000/?demo=1   (an in-memory GitHub, nothing leaves the page)
```

To work on real repositories, see `DEPLOY.md` (register the GitHub App, run the token proxy), or
use a fine-grained personal access token from the sign-in dialog.

## Tests

```sh
docker run --rm -u $(id -u):$(id -g) -v $PWD:/w -w /w node:22-slim npm test
```

They cover topology (shared edges stay shared after edits, clipping and noding, class polygons),
the DEM (constraints, painted guidance, rivers always descending, flat lakes, no sinks, springs,
contours consistent with the DEM, deterministic bytes, the GeoTIFF read back), the procedural
helpers (deterministic coastline sharing every vertex with the sea, biomes with shared borders,
forests, roads), georeferencing on a synthetic distorted sheet (affine vs thin-plate spline), Allmaps
annotations and IIIF, an OFM world round trip on a fixture copied from `openfantasymap/maps-planetos`,
osmChange validity, the GitHub client against an in-memory GitHub (branch, commit, pull request,
history, conflicts and races), and the token proxy (code exchange with a mocked GitHub, CORS, rate
limits, bad input).

## Layout of this repository

```
index.html            the page
app/                  the editor (map, tools, panels, dialogs, sign-in, georeferencing UI, i18n)
core/                 the model, shared by the editor and the tests (no DOM):
  format.js           stable GeoJSON output             topology.js  arc-node model
  edit.js             topology-preserving edits         history.js   undo/redo
  grid.js marching.js rasters and marching squares      dem.js       terrain + hydrology
  contours.js         contour lines                     procgen.js   procedural helpers
  geotiff.js png.js   COG, PNG writers                  terrainrgb.js zip.js
  georef.js allmaps.js iiif.js   georeferencing         osm.js       osmChange / JOSM export
  world.js            repository read/write             schema.js    layers, types, tags
  github.js github-mock.js diff.js   GitHub client, in-memory GitHub, diffs
proxy/                the token proxy (Node, no dependencies) and its Dockerfile
deploy/ tools/        Swarm stack for Traefik and the deploy script (see DEPLOY.md)
test/                 node:test suites and the maps-planetos fixture
vendor/               MapLibre GL JS, Turf, geotiff.js, pako, glyphs (VENDOR.md)
FORMAT.md             the repository format       DEPLOY.md   registering the app and deploying
```

## Credits

Libraries: MapLibre GL JS (BSD-3-Clause), Turf (MIT), geotiff.js (MIT), pako (MIT/Zlib); Noto Sans
and Open Sans glyphs (OFL). The terrain conditioning follows Barnes, Lehman and Mulla,
*Priority-Flood* (2014). Georeference annotations follow the IIIF Georeference Extension as used by
Allmaps. The test fixture is a trimmed copy of `openfantasymap/maps-planetos` (fan cartography;
the world belongs to its author, see its `timeline.json`).

## Licence

Cartiglio is free software under the GNU General Public License, version 3 or (at your option) any
later version (`LICENSE`). **Use it:** https://www.openhistorymap.org/cartiglio/
