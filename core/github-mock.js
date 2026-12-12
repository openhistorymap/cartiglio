// An in-memory GitHub: enough of the REST API (refs, commits, trees, blobs, compare, commits list,
// pulls, user, repos) for the unit tests and for the browser demo (?mock=1). Content addressing
// uses real git object ids for blobs.
import { gitBlobSha, b64encode, b64decode, toBytes } from './github.js';
import { unifiedDiff } from './diff.js';

const dec = new TextDecoder();
let counter = 0;
const fakeSha = (s) => {
  // deterministic pseudo-sha for trees and commits
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193); h2 = Math.imul(h2 ^ s.charCodeAt(i), 0x5bd1e995); }
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  return (hex(h1) + hex(h2) + hex(h1 ^ h2) + hex(Math.imul(h1, 31) + h2) + hex(++counter)).slice(0, 40);
};

export function createMockGitHub({ login = 'cartographer-test', repos = {} } = {}) {
  const state = { blobs: new Map(), trees: new Map(), commits: new Map(), repos: new Map(), calls: [] };

  async function putBlob(bytes) { const sha = await gitBlobSha(bytes); state.blobs.set(sha, bytes); return sha; }
  function putTree(entries) { const sha = fakeSha('tree' + JSON.stringify([...entries].sort())); state.trees.set(sha, new Map(entries)); return sha; }
  function putCommit(tree, parents, message, date) {
    const sha = fakeSha('commit' + tree + parents.join() + message);
    state.commits.set(sha, { sha, tree, parents, message, date: date || new Date(Date.UTC(2026, 11, 1, 12, state.commits.size)).toISOString() });
    return sha;
  }

  async function addRepo(full, files, { branch = 'main', private: priv = false } = {}) {
    const entries = new Map();
    for (const [p, c] of Object.entries(files)) entries.set(p, await putBlob(toBytes(c)));
    const tree = putTree(entries);
    const sha = putCommit(tree, [], 'Initial import');
    const [owner, name] = full.split('/');
    state.repos.set(full, { owner, name, private: priv, default_branch: branch, refs: new Map([[branch, sha]]), pulls: [] });
  }

  // Someone else pushes to a branch (to test conflicts).
  async function pushExternal(full, branch, files, message = 'External change') {
    const repo = state.repos.get(full);
    const parent = repo.refs.get(branch);
    const entries = new Map(state.trees.get(state.commits.get(parent).tree));
    for (const [p, c] of Object.entries(files)) { if (c === null) entries.delete(p); else entries.set(p, await putBlob(toBytes(c))); }
    const sha = putCommit(putTree(entries), [parent], message);
    repo.refs.set(branch, sha);
    return sha;
  }

  function filesAt(sha) { return state.trees.get(state.commits.get(sha).tree); }
  function readText(full, branch, path) {
    const repo = state.repos.get(full);
    const blob = filesAt(repo.refs.get(branch)).get(path);
    return blob ? dec.decode(state.blobs.get(blob)) : null;
  }

  const json = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  function compareFiles(a, b) {
    const fa = filesAt(a), fb = filesAt(b);
    const out = [];
    const paths = [...new Set([...fa.keys(), ...fb.keys()])].sort();
    for (const p of paths) {
      const x = fa.get(p), y = fb.get(p);
      if (x === y) continue;
      const ta = x ? dec.decode(state.blobs.get(x)) : '', tb = y ? dec.decode(state.blobs.get(y)) : '';
      const binary = /\.(tif|png)$/.test(p);
      const d = binary ? { patch: undefined, additions: 0, deletions: 0 } : unifiedDiff(ta, tb);
      out.push({ filename: p, status: !x ? 'added' : !y ? 'removed' : 'modified', additions: d.additions, deletions: d.deletions, patch: d.patch ?? undefined, sha: y });
    }
    return out;
  }
  function ancestors(sha) { const s = []; const q = [sha]; while (q.length) { const c = q.shift(); if (!c || s.includes(c)) continue; s.push(c); q.push(...state.commits.get(c).parents); } return s; }

  async function handle(method, path, body) {
    const u = new URL('https://api.github.com' + path);
    const p = u.pathname;
    let m;
    if (p === '/user') return json(200, { login, name: 'Test Cartographer', avatar_url: '' });
    if (p === '/user/repos') {
      return json(200, [...state.repos.entries()].map(([full, r]) => ({ full_name: full, name: r.name, owner: { login: r.owner }, private: r.private, default_branch: r.default_branch, permissions: { push: true, pull: true }, updated_at: '2026-12-01T00:00:00Z', topics: ['ofm-world'], description: '' })));
    }
    if (!(m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(p))) return json(404, { message: 'Not Found' });
    const full = `${m[1]}/${m[2]}`, rest = m[3] || '';
    const repo = state.repos.get(full);
    if (!repo) return json(404, { message: 'Not Found' });
    if (!rest) return json(200, { full_name: full, name: repo.name, owner: { login: repo.owner }, default_branch: repo.default_branch, private: repo.private, permissions: { push: true } });
    if ((m = /^\/git\/ref\/heads\/(.+)$/.exec(rest)) && method === 'GET') {
      const sha = repo.refs.get(decodeURIComponent(m[1]));
      return sha ? json(200, { ref: `refs/heads/${m[1]}`, object: { sha, type: 'commit' } }) : json(404, { message: 'Not Found' });
    }
    if (rest === '/git/refs' && method === 'POST') {
      const name = body.ref.replace(/^refs\/heads\//, '');
      if (repo.refs.has(name)) return json(422, { message: 'Reference already exists' });
      repo.refs.set(name, body.sha);
      return json(201, { ref: body.ref, object: { sha: body.sha } });
    }
    if ((m = /^\/git\/refs\/heads\/(.+)$/.exec(rest)) && method === 'PATCH') {
      const name = decodeURIComponent(m[1]);
      const cur = repo.refs.get(name);
      if (!body.force && !ancestors(body.sha).includes(cur)) return json(422, { message: 'Update is not a fast forward' });
      repo.refs.set(name, body.sha);
      return json(200, { ref: `refs/heads/${name}`, object: { sha: body.sha } });
    }
    if ((m = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest)) && method === 'GET') {
      const c = state.commits.get(m[1]);
      return c ? json(200, { sha: c.sha, tree: { sha: c.tree }, parents: c.parents.map((s) => ({ sha: s })), message: c.message }) : json(404, { message: 'Not Found' });
    }
    if ((m = /^\/git\/trees\/([0-9a-f]+)$/.exec(rest)) && method === 'GET') {
      const t = state.trees.get(m[1]);
      if (!t) return json(404, { message: 'Not Found' });
      const dirs = new Set();
      for (const p2 of t.keys()) { const parts = p2.split('/'); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/')); }
      const tree = [...[...dirs].sort().map((d) => ({ path: d, type: 'tree', mode: '040000' })), ...[...t.entries()].sort().map(([path2, sha]) => ({ path: path2, type: 'blob', mode: '100644', sha, size: state.blobs.get(sha).length }))];
      return json(200, { sha: m[1], tree, truncated: false });
    }
    if ((m = /^\/git\/blobs\/([0-9a-f]+)$/.exec(rest)) && method === 'GET') {
      const b = state.blobs.get(m[1]);
      return b ? json(200, { sha: m[1], content: b64encode(b), encoding: 'base64', size: b.length }) : json(404, { message: 'Not Found' });
    }
    if (rest === '/git/blobs' && method === 'POST') {
      const sha = await putBlob(body.encoding === 'base64' ? b64decode(body.content) : toBytes(body.content));
      return json(201, { sha });
    }
    if (rest === '/git/trees' && method === 'POST') {
      const entries = new Map(body.base_tree ? state.trees.get(body.base_tree) : []);
      for (const e of body.tree) { if (e.sha === null) entries.delete(e.path); else entries.set(e.path, e.sha); }
      return json(201, { sha: putTree(entries) });
    }
    if (rest === '/git/commits' && method === 'POST') return json(201, { sha: putCommit(body.tree, body.parents, body.message) });
    if ((m = /^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(rest))) {
      const files = compareFiles(m[1], m[2]);
      const anc = ancestors(m[2]), base = ancestors(m[1]);
      const commits = anc.filter((s) => !base.includes(s)).reverse().map((s) => ({ sha: s, commit: { message: state.commits.get(s).message } }));
      return json(200, { status: 'ahead', ahead_by: commits.length, files, commits });
    }
    if (rest === '/commits' && method === 'GET') {
      const start = u.searchParams.get('sha') ? repo.refs.get(u.searchParams.get('sha')) || u.searchParams.get('sha') : repo.refs.get(repo.default_branch);
      const path2 = u.searchParams.get('path');
      let list = ancestors(start).map((s) => state.commits.get(s));
      if (path2) list = list.filter((c) => { const parent = c.parents[0]; const a = parent ? filesAt(parent).get(path2) : undefined; return state.trees.get(c.tree).get(path2) !== a; });
      return json(200, list.map((c) => ({ sha: c.sha, commit: { message: c.message, author: { name: login, date: c.date } }, parents: c.parents.map((s) => ({ sha: s })) })));
    }
    if ((m = /^\/commits\/([0-9a-f]+)$/.exec(rest))) {
      const c = state.commits.get(m[1]);
      if (!c) return json(404, { message: 'Not Found' });
      const files = c.parents[0] ? compareFiles(c.parents[0], c.sha) : [];
      return json(200, { sha: c.sha, commit: { message: c.message, author: { name: login, date: c.date } }, files, parents: c.parents.map((s) => ({ sha: s })) });
    }
    if (rest.startsWith('/pulls')) {
      if (method === 'GET') {
        const head = u.searchParams.get('head');
        return json(200, repo.pulls.filter((pr) => pr.state === 'open' && (!head || `${repo.owner}:${pr.head.ref}` === head)));
      }
      if (method === 'POST') {
        if (!repo.refs.has(body.head)) return json(422, { message: 'head branch not found' });
        const pr = { number: repo.pulls.length + 1, state: 'open', title: body.title, body: body.body, head: { ref: body.head }, base: { ref: body.base }, html_url: `https://github.com/${full}/pull/${repo.pulls.length + 1}` };
        repo.pulls.push(pr);
        return json(201, pr);
      }
    }
    return json(404, { message: `mock: no route for ${method} ${rest}` });
  }

  async function fetchFn(url, init = {}) {
    const path = String(url).replace(/^https:\/\/api\.github\.com/, '');
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    state.calls.push(`${method} ${path}`);
    return handle(method, path, body);
  }

  const ready = Promise.all(Object.entries(repos).map(([full, files]) => addRepo(full, files)));
  return { fetch: fetchFn, state, ready, addRepo, pushExternal, readText, head: (full, b = 'main') => state.repos.get(full).refs.get(b) };
}
