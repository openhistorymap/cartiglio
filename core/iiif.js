// IIIF: find the image service behind a URL (an image info.json, a Presentation 2 or 3 manifest,
// or a plain image) and pick an image size to load.

export function parseInfo(info) {
  const ctx = JSON.stringify(info['@context'] || '');
  const v3 = /image\/3/.test(ctx) || info.type === 'ImageService3';
  const id = (info.id || info['@id'] || '').replace(/\/$/, '');
  const prof = JSON.stringify(info.profile || '');
  const level0 = /level0/.test(prof) || info.profile === 'level0';
  return { id, version: v3 ? 3 : 2, width: info.width, height: info.height, level0, sizes: info.sizes || [], tiles: info.tiles || [] };
}

export function imageUrl(svc, maxWidth = 3000) {
  if (svc.level0) {
    const sizes = (svc.sizes.length ? svc.sizes : [{ width: svc.width, height: svc.height }]).slice().sort((a, b) => a.width - b.width);
    const pick = sizes.filter((s) => s.width <= maxWidth).pop() || sizes[0];
    return { url: `${svc.id}/full/${pick.width},${svc.version === 3 ? pick.height : ''}/0/default.jpg`, width: pick.width, height: pick.height };
  }
  if (svc.width <= maxWidth) return { url: `${svc.id}/full/${svc.version === 3 ? 'max' : 'full'}/0/default.jpg`, width: svc.width, height: svc.height };
  const h = Math.round((svc.height * maxWidth) / svc.width);
  return { url: `${svc.id}/full/${maxWidth},/0/default.jpg`, width: maxWidth, height: h };
}

// The first image service of a manifest (Presentation 2 or 3).
export function serviceFromManifest(m) {
  const pick = (s) => (Array.isArray(s) ? s[0] : s);
  if (m.sequences) {
    const res = m.sequences[0]?.canvases?.[0]?.images?.[0]?.resource;
    const s = pick(res?.service);
    return s && (s['@id'] || s.id);
  }
  const body = m.items?.[0]?.items?.[0]?.items?.[0]?.body;
  const s = pick(body?.service);
  return s && (s.id || s['@id']);
}

export async function resolveImage(url, fetchFn = globalThis.fetch) {
  if (/\.(jpe?g|png|webp|tiff?)(\?|$)/i.test(url)) return { kind: 'image', url };
  const r = await fetchFn(url);
  const ct = r.headers?.get?.('content-type') || '';
  if (/^image\//.test(ct)) return { kind: 'image', url };
  const j = await r.json();
  if (j.type === 'Manifest' || j['@type'] === 'sc:Manifest') {
    const sid = serviceFromManifest(j);
    if (!sid) throw new Error('no image service in this manifest');
    const info = await (await fetchFn(sid.replace(/\/$/, '') + '/info.json')).json();
    return { kind: 'iiif', service: parseInfo(info), manifest: url, label: j.label };
  }
  if (j.protocol === 'http://iiif.io/api/image' || /image\/[23]/.test(JSON.stringify(j['@context'] || '')) || j.type === 'ImageService3') {
    const svc = parseInfo(j);
    // ids may be relative (a static level-0 service next to the page): resolve against the URL
    if (!/^[a-z]+:/i.test(svc.id)) svc.id = url.replace(/\/info\.json(\?.*)?$/, '');
    return { kind: 'iiif', service: svc };
  }
  throw new Error('not a IIIF image, manifest or image file');
}
