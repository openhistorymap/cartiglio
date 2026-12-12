# Cartiglio repository format

Everything Cartiglio saves is plain, open data that other tools read without Cartiglio: GeoJSON
(RFC 7946, WGS 84 lon/lat), a Cloud-Optimised GeoTIFF, PNG and JSON. The files are written so that
a commit's diff shows the change that was made and nothing else.

## Two layouts

### Fantasy worlds: the OpenFantasyMap layout

The repository root is an OFM world folder, as in `openfantasymap/maps-<slug>` and as `vtt-rust`
serves in `local` / `geojson` mode:

| File | What | Written by Cartiglio |
|---|---|---|
| `timeline.json` | OFM world manifest (name, date, mode, base view, rights) | only when edited (world date, description, name of a new world); original indentation kept |
| `map.json` | MapLibre style with OFM settings in `metadata.ofm` | only when a new layer is added (switch *Update map.json*): a `geojson` source next to the existing ones, a simple style layer, and a `metadata.ofm.timed` entry `{source, field_from: "start_date", field_to: "end_date"}` for layers with dates |
| `render.json`, `gaia.json`, `WORLD.md`, `raw/…` | other OFM files | never |
| `locations.geojson`, `regions.geojson`, `rivers.geojson`, `roads.geojson`, `mountains.geojson`, `oceans.geojson`, `nobility.geojson` | the OFM layers | when edited |
| `land.geojson` | land polygons (from the coastline helper or drawn) | new layer |
| `biomes.geojson`, `forests.geojson` | vegetation polygons | new layers |
| `contours.geojson` | contour lines derived from the DEM | regenerated with the DEM |
| `dem.tif`, `dem.json` | the terrain model and its description | regenerated |
| `cartographer.json`, `cartographer/paint/*.png` | the editor's settings and painted rasters | when changed |

**Coordinates.** Like every OFM world, a fantasy world is drawn in EPSG:4326 longitude and latitude
and shown in Web Mercator. The world can use any part of the globe (Planetos spans −180…180; the
Azgaar importer maps the generator's pixels linearly onto a lon/lat box). Distances and slopes are
computed on the sphere (mean radius 6,371,008.8 m), so a degree is about 111 km.

### Historical transcriptions

```
cartographer.json          manifest: kind "historical", the cited source map
layers/<name>.geojson      boundaries, water, landuse, buildings, walls, roads, places, contours
georef/annotation.json     the georeference: a IIIF Georeference Annotation (Allmaps format)
dem.tif, dem.json          optional terrain (imported real elevation)
cartographer/paint/*.png   optional painted rasters
```

## GeoJSON: stable output

- **Order of members.** A `FeatureCollection` writes `"type"`, then any other top-level members
  (sorted), then `"features"` last. A `Feature` writes `"type"`, `"id"`, `"properties"`,
  `"geometry"`, then any other members (sorted). `bbox` members are dropped.
- **Properties** are written with their keys sorted, recursively. Values are kept as they are.
- **Coordinates** are rounded to a fixed number of decimals (`precision` in `cartographer.json`:
  6 for fantasy worlds, about 0.1 m; 7 for historical work, the precision of OSM). No `-0`, no
  trailing zeros. Shared vertices are therefore byte-identical in every feature that uses them.
- **Layout.** `vertex` (the default): one feature per line, and for lines and polygons one position
  per line, so moving a vertex is a one-line diff and renaming a place is a one-line diff.
  `feature`: one feature per line (used for `contours.geojson`, which is regenerated).
- **Order of features** is kept as read; new features are appended. Regenerated layers come out in
  a deterministic order.
- The file ends with a newline.

Example (vertex layout):

```json
{"type":"FeatureCollection","features":[
{"type":"Feature","id":"pk3w9m2qab7c","properties":{"name":"Portocielo","place":"city"},"geometry":{"type":"Point","coordinates":[-2.512345,0.81234]}},
{"type":"Feature","id":"wq8d2k1m0f4n","properties":{"highway":"primary","start_date":"120"},"geometry":{"type":"LineString","coordinates":[
[-2.512345,0.81234],
[-2.4,0.9],
[-2.2,1.05]
]}}
]}
```

The first time Cartiglio saves a layer it did not write, the layer is rewritten in this layout
once (and features without an `id` get one); after that, diffs are minimal. Layers that are not
edited are never rewritten.

## Ids

Every feature has a stable string `id` (the GeoJSON feature id). Hand-drawn features get a random
id (`p…`, `w…`, `a…`); procedural features derive theirs from the seed and their inputs, so
regenerating with the same inputs gives the same ids. A feature read without an id gets one derived
from its layer, position and content, the same on every load until it is saved. Ids are what the
history view and the OSM export key on.

## Tags and time

Properties are OSM / OpenHistoricalMap-style tags: `place=town`, `historic=castle`,
`highway=primary`, `waterway=river`, `natural=ridge` + `ele`, `natural=peak` + `ele`,
`boundary=administrative` + `admin_level`, `natural=wood`, `biome=…`, and so on (see
`core/schema.js`). Every feature may carry:

- `start_date`, `end_date`: `YYYY`, `YYYY-MM` or `YYYY-MM-DD` (astronomical years: `-0043` is 44
  BCE). A feature exists at date *d* when `start_date ≤ d < end_date`; a missing end is open.
  Fantasy worlds use their own year numbers (`"298"`). Extended dates can go in `start_date:edtf`.
- `source`: for historical work, the link to the map transcribed (added automatically from the
  citation); `source:name` carries the citation in the OSM export.

Rivers are a directed network: a river feature runs from source to mouth; `downstream` holds the id
of the reach it flows into; `width` (metres) grows with the length upstream. Ridges (`natural=ridge`)
and peaks (`natural=peak`) in `mountains.geojson` are the terrain's hard constraints; a ridge vertex
may carry its own height as a third coordinate.

## Topology

Polygons and lines in the topology layers (land, oceans, regions, biomes, forests, rivers, roads;
historical: boundaries, water, landuse, buildings, walls, roads) share edges exactly: a border used
by two regions, or the coastline used by `land` and `oceans`, has the same vertices in both.
Cartiglio keeps this when editing (a shared vertex moves everywhere it is used; new areas are cut by
their neighbours and noded onto them). The arcs are not stored: they are derived from the shared
coordinates as TopoJSON does (junctions where the neighbourhood changes; arcs cut at junctions and
stored once), which is also how the OSM export turns a shared border into one way used by two
relations.

## The terrain: `dem.tif` and `dem.json`

`dem.tif` is a Cloud-Optimised GeoTIFF: one band, Float32 metres rounded to 0.1 m, EPSG:4326
(GeoKeys: geographic, pixel-is-area), 256 × 256 tiles, DEFLATE with the floating-point predictor,
internal overviews (halving until a level fits one tile), IFDs before the data and the GDAL
structural metadata block. It is written deterministically (no timestamps), so the same terrain is
the same bytes. GDAL, QGIS, rio-tiler (OFM's raster service) and geotiff.js read it.

`dem.json` describes it: grid (`bbox`, `width`, `height`), units, encoding, generator (name,
version, seed, every option), the inputs used (numbers of peaks, ridges, rivers, lakes, whether
painted height was used, or that real elevation was imported), statistics, the contour interval
and the credits of any imported elevation.

How the DEM is built (`core/dem.js`): land rises from 0 m at the coast with the square root of the
distance inland; ridges and peaks are hard constraints (their cells get exactly their height) with
flanks falling off smoothly; painted height pulls the surface towards it by the brush's weight;
fractal noise adds relief, faded out near the coast and the constraints; then rivers are carved
along strictly descending profiles with valleys widening downstream, lakes are flat at their level
(given as `ele`, or the lowest point of their shore), and every other sink is filled
(Priority-Flood + ε), so water always reaches the sea, a lake or the map edge. Only arithmetic and
square roots are used, so the same inputs give the same DEM in every browser.

`contours.geojson` holds the contour lines (`contour=elevation`, `ele`, and `contour:index=yes`
every fifth line), traced by marching squares on the stored DEM.

**Terrain-RGB tiles** (Mapbox encoding, `h = −10000 + (R·65536 + G·256 + B) · 0.1`) are made from the
DEM for MapLibre `raster-dem` sources: in the editor they are generated on the fly, and *Export →
Terrain-RGB tiles* writes `dem/{z}/{x}/{y}.png`, the folder layout OFM's raster service
(`vtt/raster.py`) serves as is. They are not committed unless *Commit terrain tiles* is switched
on, because OFM keeps tile folders out of git.

## Painted rasters

`cartographer/paint/<name>.png` are 8-bit greyscale PNGs on the grid given by
`cartographer.json → paint` (`bbox`, `width`, `height`, rows north to south): `land` (0 sea … 255
land), `height` (0 … 255 = 0 … 6000 m), `heightw` (weight of the painted height), `rain`, `warmth`,
`forest` (0 … 1). They are the inputs of the procedural helpers; what the helpers produce is
ordinary vector data in the layers above.

## `cartographer.json`

```json
{
  "cartiglio": 1,
  "kind": "fantasy",
  "layout": "ofm",
  "name": "Isola di Prova",
  "precision": 6,
  "geojson": {"generated": "feature", "layout": "vertex"},
  "seed": 1745,
  "helpers": {"procedural": true, "terrain": true, "biomes": true, "forests": true, "springs": true,
              "autoRoute": true, "autoTerrain": true, "updateStyle": true, "commitTiles": false,
              "rebaseWhenDisjoint": true},
  "paint": {"bbox": [-10, -8, 10, 8], "width": 427, "height": 345},
  "terrain": {"bbox": [-10, -8, 10, 8], "width": 569, "height": 460, "contourInterval": 100, "options": {}},
  "source": {"title": "…", "author": "…", "date": "1745", "url": "…", "licence": "…", "iiif": "…"}
}
```

`source` is used by historical work. Keys are sorted and indented with two spaces.

## The georeference: `georef/annotation.json`

A [IIIF Georeference Annotation](https://iiif.io/api/extension/georef/) as Allmaps writes it: the
target is the IIIF image (with an SVG mask), the body a FeatureCollection of control points
(`properties.resourceCoords` in full-resolution pixels, `geometry` in lon/lat) and the
`transformation` (`polynomial` order 1 for affine, or `thinPlateSpline`). It can be opened in
Allmaps and read back by Cartiglio.

## OpenHistoricalMap export

`Export → osmChange` writes an [osmChange](https://wiki.openstreetmap.org/wiki/OsmChange) file with
a single `<create>` block (negative ids; nodes, then ways, then relations); `Export → JOSM` writes
the same data as a `.osm` file. One node per distinct coordinate (a gate on a wall is one node);
lines are ways; a polygon is a closed way, or a `multipolygon` (`boundary` for `boundary=*`)
relation when it has holes, parts, or edges shared with another polygon, in which case the shared
edge is a single untagged way that both relations use. Tags are the feature's properties except the
editor's bookkeeping (`downstream`, `class`, OFM's `title`, `key`, `wiki_url`, `color`); dates are
padded to four-digit years; `source` and `source:name` come from the citation. Elements carry no
`changeset` attribute (the uploading tool sets it). Nothing is uploaded by Cartiglio.
