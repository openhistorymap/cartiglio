// Loads the vendored UMD libraries as globals, as the browser's <script> tags do. (vendor/ has its
// own package.json saying "commonjs", so Node runs the UMD bundles as CommonJS.)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.Worker ??= class { constructor() { throw new Error('no web workers in the tests'); } };
globalThis.turf = require('../vendor/turf-7.1.0/turf.min.js');
globalThis.pako = require('../vendor/pako-2.1.0/pako.min.js');
globalThis.GeoTIFF = require('../vendor/geotiff-2.1.3/geotiff.js');
