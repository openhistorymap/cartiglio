// Cartiglio token proxy. The browser does GitHub's OAuth web flow for the GitHub App; this service
// only does the one step that needs the client secret: it exchanges the authorisation code (and
// later a refresh token) for a user token, and hands the answer back. It stores nothing, logs no
// codes or tokens, answers only the tool's origins, and limits requests per IP.
//
//   POST /token    { code, redirect_uri, code_verifier? }  -> GitHub's token answer
//   POST /refresh  { refresh_token }                        -> GitHub's token answer
//   GET  /config   -> { client_id }   (so the page needs no build step to know it)
//   GET  /healthz  -> ok
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const PASS = ['access_token', 'token_type', 'scope', 'expires_in', 'refresh_token', 'refresh_token_expires_in', 'error', 'error_description', 'error_uri'];

export function originAllowed(origin, allowed) {
  if (!origin) return false;
  return allowed.some((a) => {
    if (a === origin) return true;
    if (!a.includes('*')) return false;
    const re = new RegExp('^' + a.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\/]/g, '\\$&')).join('[a-z0-9-]+') + '$');
    return re.test(origin);
  });
}

export function createProxy(cfg) {
  const c = {
    githubBase: 'https://github.com', ratePerIp: 30, rateWindowMs: 3600_000, globalPerWindow: 2000, maxBody: 4096, trustProxyHops: 1,
    fetch: globalThis.fetch, log: () => {}, ...cfg,
  };
  if (!c.clientId || !c.clientSecret) throw new Error('GITHUB_CLIENT_ID and the client secret are required');
  const hits = new Map();
  let global = { count: 0, reset: Date.now() + c.rateWindowMs };

  const clientIp = (req) => {
    const xff = req.headers['x-forwarded-for'];
    if (c.trustProxyHops > 0 && xff) {
      const parts = String(xff).split(',').map((s) => s.trim()).filter(Boolean);
      return parts[Math.max(0, parts.length - c.trustProxyHops)] || req.socket.remoteAddress;
    }
    return req.socket.remoteAddress;
  };

  const limited = (ip) => {
    const now = Date.now();
    if (now > global.reset) global = { count: 0, reset: now + c.rateWindowMs };
    if (hits.size > 10000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
    let h = hits.get(ip);
    if (!h || now > h.reset) { h = { count: 0, reset: now + c.rateWindowMs }; hits.set(ip, h); }
    if (h.count >= c.ratePerIp || global.count >= c.globalPerWindow) return Math.ceil((Math.min(h.reset, global.reset) - now) / 1000);
    h.count++; global.count++;
    return 0;
  };

  const send = (res, status, body, headers = {}) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(data);
  };

  const readJSON = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    // over the limit the rest is drained and dropped (and the connection cut past 1 MB)
    req.on('data', (d) => { size += d.length; if (size <= c.maxBody) chunks.push(d); else if (size > 1 << 20) req.destroy(); });
    req.on('end', () => { if (size > c.maxBody) return reject(Object.assign(new Error('body too large'), { status: 413 })); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('invalid JSON'), { status: 400 })); } });
    req.on('error', reject);
  });

  const exchange = async (params) => {
    const r = await c.fetch(`${c.githubBase}/login/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'cartiglio-token-proxy' },
      body: JSON.stringify({ client_id: c.clientId, client_secret: c.clientSecret, ...params }),
    });
    const j = await r.json().catch(() => ({ error: 'bad_gateway', error_description: `GitHub answered ${r.status}` }));
    const out = {};
    for (const k of PASS) if (j[k] !== undefined) out[k] = j[k];
    return { status: r.ok ? (out.error ? 400 : 200) : 502, body: out };
  };

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const origin = req.headers.origin;
    const ok = originAllowed(origin, c.allowedOrigins || []);
    const cors = ok ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : { Vary: 'Origin' };
    try {
      if (url.pathname === '/healthz') return send(res, 200, 'ok');
      if (req.method === 'OPTIONS') {
        if (!ok) return send(res, 403, { error: 'origin not allowed' }, cors);
        res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
        return res.end();
      }
      if (!ok) return send(res, 403, { error: 'origin not allowed' }, cors);
      if (url.pathname === '/config' && req.method === 'GET') return send(res, 200, { client_id: c.clientId }, cors);
      if (req.method !== 'POST' || !['/token', '/refresh'].includes(url.pathname)) return send(res, 404, { error: 'not found' }, cors);
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'send JSON' }, cors);
      const ip = clientIp(req);
      const wait = limited(ip);
      if (wait) return send(res, 429, { error: 'rate_limited', error_description: 'too many requests, try again later' }, { ...cors, 'Retry-After': String(wait) });
      const body = await readJSON(req);
      let params;
      if (url.pathname === '/token') {
        if (typeof body.code !== 'string' || !/^[\w-]{4,128}$/.test(body.code)) return send(res, 400, { error: 'invalid_request', error_description: 'code missing' }, cors);
        params = { code: body.code };
        if (typeof body.redirect_uri === 'string') params.redirect_uri = body.redirect_uri;
        if (typeof body.code_verifier === 'string' && /^[\w.~-]{43,128}$/.test(body.code_verifier)) params.code_verifier = body.code_verifier;
      } else {
        if (typeof body.refresh_token !== 'string' || body.refresh_token.length > 512) return send(res, 400, { error: 'invalid_request', error_description: 'refresh_token missing' }, cors);
        params = { grant_type: 'refresh_token', refresh_token: body.refresh_token };
      }
      const r = await exchange(params);
      c.log(`${url.pathname} ${r.status} ${createHash('sha256').update(String(ip)).digest('hex').slice(0, 8)}`);
      return send(res, r.status, r.body, cors);
    } catch (e) {
      return send(res, e.status || 500, { error: e.status ? e.message : 'internal error' }, cors);
    }
  });
}

function fromEnv(env) {
  const secret = env.GITHUB_CLIENT_SECRET_FILE ? readFileSync(env.GITHUB_CLIENT_SECRET_FILE, 'utf8').trim() : env.GITHUB_CLIENT_SECRET;
  return {
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: secret,
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    ratePerIp: Number(env.RATE_PER_IP || 30),
    rateWindowMs: Number(env.RATE_WINDOW_MS || 3600_000),
    globalPerWindow: Number(env.GLOBAL_PER_WINDOW || 2000),
    trustProxyHops: Number(env.TRUST_PROXY_HOPS ?? 1),
    githubBase: env.GITHUB_BASE || 'https://github.com',
    log: (m) => console.log(new Date().toISOString(), m),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = fromEnv(process.env);
  const port = Number(process.env.PORT || 8080);
  createProxy(cfg).listen(port, () => console.log(`cartiglio token proxy on :${port}, origins: ${cfg.allowedOrigins.join(' ') || '(none!)'}`));
}
