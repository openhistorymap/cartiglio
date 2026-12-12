import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createProxy, originAllowed } from '../proxy/server.js';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

async function setup(over = {}) {
  const seen = [];
  const gh = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const j = JSON.parse(b);
      seen.push({ path: req.url, body: j, accept: req.headers.accept });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (j.grant_type === 'refresh_token') return res.end(JSON.stringify({ access_token: 'ghu_new', refresh_token: 'ghr_new', expires_in: 28800, token_type: 'bearer', extra: 'dropped' }));
      if (j.code === 'badcode') return res.end(JSON.stringify({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' }));
      res.end(JSON.stringify({ access_token: 'ghu_abc', refresh_token: 'ghr_abc', expires_in: 28800, refresh_token_expires_in: 15811200, token_type: 'bearer', scope: '', secret_echo: j.client_secret }));
    });
  });
  const ghPort = await listen(gh);
  const proxy = createProxy({ clientId: 'Iv1.test', clientSecret: 's3cret', allowedOrigins: ['https://tool.example.org', 'http://127.0.0.1:8000', 'https://*.preview.example.org'], githubBase: `http://127.0.0.1:${ghPort}`, ratePerIp: 3, ...over });
  const port = await listen(proxy);
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body, origin = 'https://tool.example.org', headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...headers }, body: JSON.stringify(body) });
  return { seen, base, post, close: () => { gh.close(); proxy.close(); } };
}

test('exchanges a code for a token with the secret added server-side, and passes only token fields', async () => {
  const s = await setup();
  try {
    const r = await s.post('/token', { code: 'abc123', redirect_uri: 'https://tool.example.org/', code_verifier: 'v'.repeat(43) });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://tool.example.org');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const j = await r.json();
    assert.equal(j.access_token, 'ghu_abc');
    assert.equal(j.refresh_token, 'ghr_abc');
    assert.equal(j.secret_echo, undefined, 'unknown fields are not passed on');
    assert.equal(s.seen[0].path, '/login/oauth/access_token');
    assert.deepEqual(s.seen[0].body, { client_id: 'Iv1.test', client_secret: 's3cret', code: 'abc123', redirect_uri: 'https://tool.example.org/', code_verifier: 'v'.repeat(43) });
    assert.equal(s.seen[0].accept, 'application/json');
    const bad = await s.post('/token', { code: 'badcode' });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'bad_verification_code');
    const rf = await s.post('/refresh', { refresh_token: 'ghr_abc' });
    assert.equal((await rf.json()).access_token, 'ghu_new');
    assert.equal(s.seen.at(-1).body.grant_type, 'refresh_token');
  } finally { s.close(); }
});

test('CORS: only the tool origins, preflight answered, others refused without CORS headers', async () => {
  const s = await setup();
  try {
    const pre = await fetch(s.base + '/token', { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:8000', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'http://127.0.0.1:8000');
    assert.match(pre.headers.get('access-control-allow-methods'), /POST/);
    const evil = await s.post('/token', { code: 'abc123' }, 'https://evil.example.com');
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const none = await s.post('/token', { code: 'abc123' }, null);
    assert.equal(none.status, 403, 'no Origin, no token');
    const wild = await s.post('/token', { code: 'abc123' }, 'https://pr-12.preview.example.org');
    assert.equal(wild.status, 200);
    assert.equal(s.seen.length, 1, 'refused requests never reach GitHub');
    const cfg = await fetch(s.base + '/config', { headers: { Origin: 'https://tool.example.org' } });
    assert.deepEqual(await cfg.json(), { client_id: 'Iv1.test' });
    assert.equal((await fetch(s.base + '/healthz')).status, 200);
    assert.ok(originAllowed('https://a.preview.example.org', ['https://*.preview.example.org']));
    assert.ok(!originAllowed('https://a.b.preview.example.org', ['https://*.preview.example.org']));
    assert.ok(!originAllowed('https://preview.example.org.evil.com', ['https://*.preview.example.org']));
  } finally { s.close(); }
});

test('rate limits per client IP (behind Traefik: the last X-Forwarded-For hop), bad input refused', async () => {
  const s = await setup();
  try {
    const as = (ip) => ({ 'X-Forwarded-For': `1.2.3.4, ${ip}` });
    for (let i = 0; i < 3; i++) assert.equal((await s.post('/token', { code: 'abc123' }, undefined, as('10.0.0.1'))).status, 200);
    const r = await s.post('/token', { code: 'abc123' }, undefined, as('10.0.0.1'));
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.equal((await s.post('/token', { code: 'abc123' }, undefined, as('10.0.0.2'))).status, 200, 'another client is not affected');
    assert.equal((await s.post('/token', { code: '' }, undefined, as('10.0.0.3'))).status, 400);
    assert.equal((await s.post('/refresh', {}, undefined, as('10.0.0.3'))).status, 400);
    const big = await s.post('/token', { code: 'abc123', pad: 'x'.repeat(10000) }, undefined, as('10.0.0.4'));
    assert.equal(big.status, 413);
    const form = await fetch(s.base + '/token', { method: 'POST', headers: { Origin: 'https://tool.example.org', 'Content-Type': 'text/plain' }, body: 'code=x' });
    assert.equal(form.status, 415);
    assert.equal((await fetch(s.base + '/token', { headers: { Origin: 'https://tool.example.org' } })).status, 404);
  } finally { s.close(); }
});

test('refuses to start without the client secret', () => {
  assert.throws(() => createProxy({ clientId: 'x', allowedOrigins: [] }));
});
