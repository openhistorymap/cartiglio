// Signing in. Three ways:
//  - the GitHub App's OAuth web flow (with PKCE): the page sends the person to GitHub, GitHub sends
//    them back with a code, and the token proxy exchanges the code for a user token (the client
//    secret stays on the server). Tokens expire after 8 hours and are refreshed through the proxy.
//  - a fine-grained personal access token pasted by a developer (tests, local work);
//  - the demo: an in-memory GitHub that never leaves the page.
import config from './config.js';

const KEY = 'cartiglio-auth';
const FLOW = 'cartiglio-oauth-flow';

function store(remember) { return remember ? localStorage : sessionStorage; }
function read() {
  for (const s of [sessionStorage, localStorage]) {
    try { const v = s.getItem(KEY); if (v) return JSON.parse(v); } catch { /* blocked storage */ }
  }
  return null;
}
function write(v, remember) {
  try { sessionStorage.removeItem(KEY); localStorage.removeItem(KEY); } catch { /* ignore */ }
  try { store(remember).setItem(KEY, JSON.stringify(v)); } catch { /* ignore */ }
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function randomString(n = 48) { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }

async function clientId() {
  if (config.clientId) return config.clientId;
  const r = await fetch(config.proxyUrl.replace(/\/$/, '') + '/config');
  if (!r.ok) throw new Error('the sign-in service is not reachable');
  return (await r.json()).client_id;
}

export async function startLogin({ remember = false } = {}) {
  const id = await clientId();
  const state = randomString(24), verifier = randomString(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const redirect = location.origin + location.pathname;
  sessionStorage.setItem(FLOW, JSON.stringify({ state, verifier, redirect, remember, back: location.search }));
  const q = new URLSearchParams({ client_id: id, redirect_uri: redirect, state, code_challenge: challenge, code_challenge_method: 'S256' });
  location.assign(`https://github.com/login/oauth/authorize?${q}`);
}

function saveTokens(j, remember, mode = 'oauth') {
  const now = Date.now();
  const v = { mode, access_token: j.access_token, refresh_token: j.refresh_token || null, expires_at: j.expires_in ? now + j.expires_in * 1000 : null, refresh_expires_at: j.refresh_token_expires_in ? now + j.refresh_token_expires_in * 1000 : null, remember };
  write(v, remember);
  return v;
}

// On page load: if GitHub sent us back with ?code=…&state=…, finish the exchange.
export async function finishLogin() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') || !q.has('state')) return null;
  const flow = JSON.parse(sessionStorage.getItem(FLOW) || 'null');
  sessionStorage.removeItem(FLOW);
  history.replaceState(null, '', location.pathname + (flow?.back || ''));
  if (!flow || flow.state !== q.get('state')) throw new Error('sign-in state mismatch: please try again');
  const r = await fetch(config.proxyUrl.replace(/\/$/, '') + '/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: q.get('code'), redirect_uri: flow.redirect, code_verifier: flow.verifier }),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error_description || j.error || 'sign-in failed');
  return saveTokens(j, flow.remember);
}

export function usePAT(token, remember = false) { return saveTokens({ access_token: token.trim() }, remember, 'pat'); }

export async function getToken() {
  const v = read();
  if (!v) return null;
  if (v.mode === 'oauth' && v.expires_at && Date.now() > v.expires_at - 5 * 60 * 1000) {
    if (!v.refresh_token || (v.refresh_expires_at && Date.now() > v.refresh_expires_at)) { signOut(); return null; }
    const r = await fetch(config.proxyUrl.replace(/\/$/, '') + '/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: v.refresh_token }) });
    const j = await r.json();
    if (!r.ok || j.error) { signOut(); return null; }
    return saveTokens(j, v.remember).access_token;
  }
  return v.access_token;
}

export function current() { return read(); }
export function signOut() { try { sessionStorage.removeItem(KEY); localStorage.removeItem(KEY); } catch { /* ignore */ } }
