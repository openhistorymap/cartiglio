// The vendored UMD libraries (turf, pako, GeoTIFF) are loaded as globals: by <script> tags in the
// browser and by test/setup.mjs in Node. Core modules reach them only through these getters, so a
// core module can be imported before the libraries are present (they are looked up when used).
const need = (name) => {
  const lib = globalThis[name];
  if (!lib) throw new Error(`library ${name} is not loaded (see vendor/ and VENDOR.md)`);
  return lib;
};
export const turf = () => need('turf');
export const pako = () => need('pako');
export const GeoTIFF = () => need('GeoTIFF');
