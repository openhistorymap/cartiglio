// Georeference Annotations (the IIIF Georeference Extension, as written by Allmaps): read them, and
// write our control points in the same form so other tools can reuse them.

export function parseAnnotation(json) {
  let a = typeof json === 'string' ? JSON.parse(json) : json;
  if (a.type === 'AnnotationPage') a = a.items?.[0];
  if (!a || a.type !== 'Annotation') throw new Error('not a georeference annotation');
  const target = a.target || {};
  let source = target.source;
  let service = null;
  if (source && typeof source === 'object') service = { id: source.id || source['@id'], type: source.type || source['@type'], width: source.width, height: source.height };
  else if (Array.isArray(target.service) && target.service.length) {
    const s = target.service[0];
    service = { id: s.id || s['@id'], type: s.type || s['@type'], width: target.width, height: target.height };
  } else if (typeof source === 'string') service = { id: source.replace(/\/info\.json$/, ''), type: 'ImageService2' };
  let mask = null;
  const sel = target.selector;
  if (sel && /Svg/i.test(sel.type || '') && sel.value) {
    const m = /points="([^"]+)"/.exec(sel.value);
    if (m) mask = m[1].trim().split(/\s+/).map((p) => p.split(',').map(Number));
  }
  const body = a.body || {};
  const gcps = (body.features || []).map((f) => ({
    resource: f.properties?.resourceCoords || f.properties?.pixelCoords || f.properties?.image,
    geo: f.geometry?.coordinates,
  })).filter((g) => g.resource && g.geo);
  const tr = body.transformation || a.transformation;
  let type = 'affine';
  if (tr && /thin/i.test(tr.type || '')) type = 'thinPlateSpline';
  return { service, mask, gcps, type, raw: a };
}

export function toAnnotation({ service, mask, gcps, type = 'affine' }) {
  const W = service.width, H = service.height;
  const poly = (mask && mask.length >= 3 ? mask : [[0, 0], [W, 0], [W, H], [0, H]]).map((p) => p.map(Math.round).join(',')).join(' ');
  return {
    '@context': ['http://iiif.io/api/extension/georef/1/context.json', 'http://iiif.io/api/presentation/3/context.json'],
    type: 'Annotation',
    motivation: 'georeferencing',
    target: {
      type: 'SpecificResource',
      source: { id: service.id, type: service.type || 'ImageService2', height: H, width: W },
      selector: { type: 'SvgSelector', value: `<svg width="${W}" height="${H}"><polygon points="${poly}" /></svg>` },
    },
    body: {
      type: 'FeatureCollection',
      transformation: type === 'thinPlateSpline' ? { type: 'thinPlateSpline' } : { type: 'polynomial', options: { order: 1 } },
      features: gcps.map((g) => ({ type: 'Feature', properties: { resourceCoords: g.resource.map((v) => Math.round(v * 100) / 100) }, geometry: { type: 'Point', coordinates: g.geo.map((v) => Math.round(v * 1e7) / 1e7) } })),
    },
  };
}
