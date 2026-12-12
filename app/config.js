// Deployment settings. The client id can stay empty: the page asks the token proxy (/config).
// For local development: ?proxy=http://127.0.0.1:8080 overrides the proxy.
const q = new URLSearchParams(location.search);
export default {
  proxyUrl: q.get('proxy') || 'https://cartiglio-token.fantasymaps.org',
  clientId: q.get('client_id') || '',
  api: 'https://api.github.com',
  // the reference basemap for placing control points (historical work); see DEPLOY.md
  referenceTiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  referenceAttribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (reference only: do not trace)',
};
