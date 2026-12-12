// A small GitHub REST client for world repositories: list them, load a branch, commit a set of file
// changes as one commit (Git Data API), open a pull request, and read history and diffs. A commit
// never overwrites work it has not seen: if the branch moved since it was loaded, the commit is
// refused (ConflictError) unless the remote changes touch none of the same files, in which case it
// is made on top of them (that can be switched off).

export class GitHubError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}
export class ConflictError extends Error {
  constructor(remoteSha, paths, overlap) {
    super(overlap.length ? `The branch moved on GitHub and these files changed there too: ${overlap.join(', ')}` : 'The branch moved on GitHub');
    this.remoteSha = remoteSha; this.paths = paths; this.overlap = overlap;
  }
}

const enc = new TextEncoder();
export const toBytes = (c) => (typeof c === 'string' ? enc.encode(c) : c);

export function b64encode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64decode(str) {
  const s = atob(str.replace(/\s/g, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// The git blob id of some content (to tell unchanged files without uploading them).
export async function gitBlobSha(bytes) {
  const head = enc.encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  const d = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', all));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class GitHub {
  constructor({ token, fetch: f, api = 'https://api.github.com', getToken } = {}) {
    this.token = token; this.getToken = getToken; this.fetch = f || globalThis.fetch.bind(globalThis); this.api = api.replace(/\/$/, '');
  }

  async request(method, path, body) {
    const token = this.getToken ? await this.getToken() : this.token;
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await this.fetch(this.api + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw new GitHubError(r.status, data?.message || `GitHub answered ${r.status}`, data);
    return data;
  }

  user() { return this.request('GET', '/user'); }

  // Repositories the user can open; `world` marks the ones that look like map repositories.
  async listRepos({ pages = 5 } = {}) {
    const out = [];
    for (let p = 1; p <= pages; p++) {
      const batch = await this.request('GET', `/user/repos?per_page=100&page=${p}&sort=updated&affiliation=owner,collaborator,organization_member`);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out.map((r) => ({
      full_name: r.full_name, owner: r.owner.login, name: r.name, private: r.private, default_branch: r.default_branch,
      permissions: r.permissions, updated_at: r.updated_at, description: r.description,
      world: /^maps-/.test(r.name) || (r.topics || []).some((t) => /ofm|openfantasymap|ohm|cartiglio|world/.test(t)),
    }));
  }

  repo(o, r) { return this.request('GET', `/repos/${o}/${r}`); }
  async headOf(o, r, branch) { return (await this.request('GET', `/repos/${o}/${r}/git/ref/heads/${encodeURIComponent(branch)}`)).object.sha; }
  async branchExists(o, r, branch) {
    try { await this.headOf(o, r, branch); return true; } catch (e) { if (e.status === 404) return false; throw e; }
  }
  createBranch(o, r, branch, sha) { return this.request('POST', `/repos/${o}/${r}/git/refs`, { ref: `refs/heads/${branch}`, sha }); }
  commit(o, r, sha) { return this.request('GET', `/repos/${o}/${r}/git/commits/${sha}`); }
  tree(o, r, sha) { return this.request('GET', `/repos/${o}/${r}/git/trees/${sha}?recursive=1`); }
  async blob(o, r, sha) { const b = await this.request('GET', `/repos/${o}/${r}/git/blobs/${sha}`); return b64decode(b.content); }

  // Load the files of a branch for which want(path, size) is true.
  async loadBranch(o, r, branch, want = () => true) {
    const head = await this.headOf(o, r, branch);
    const c = await this.commit(o, r, head);
    const t = await this.tree(o, r, c.tree.sha);
    const files = new Map();
    const entries = t.tree.filter((e) => e.type === 'blob' && want(e.path, e.size));
    await Promise.all(entries.map(async (e) => files.set(e.path, { sha: e.sha, bytes: await this.blob(o, r, e.sha) })));
    const all = t.tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, sha: e.sha, size: e.size }));
    return { head, treeSha: c.tree.sha, files, all, truncated: !!t.truncated };
  }

  async compare(o, r, base, head) { return this.request('GET', `/repos/${o}/${r}/compare/${base}...${head}`); }
  async commits(o, r, { sha, path, per_page = 30 } = {}) {
    const q = new URLSearchParams({ per_page: String(per_page) });
    if (sha) q.set('sha', sha);
    if (path) q.set('path', path);
    return this.request('GET', `/repos/${o}/${r}/commits?${q}`);
  }
  async commitDetail(o, r, sha) { return this.request('GET', `/repos/${o}/${r}/commits/${sha}`); }

  // changes: [{ path, content: string | Uint8Array | null (delete) }]. base: the head sha the edits
  // were made on. Returns { sha, rebased }.
  async commitChanges(o, r, { branch, base, message, changes, rebaseWhenDisjoint = true }) {
    let parent = base;
    const current = await this.headOf(o, r, branch);
    let rebased = false;
    if (current !== base) {
      const cmp = await this.compare(o, r, base, current);
      const remotePaths = (cmp.files || []).map((f) => f.filename);
      const ours = new Set(changes.map((c) => c.path));
      const overlap = remotePaths.filter((p) => ours.has(p));
      if (overlap.length || !rebaseWhenDisjoint) throw new ConflictError(current, remotePaths, overlap);
      parent = current; rebased = true;
    }
    const parentCommit = await this.commit(o, r, parent);
    const tree = [];
    for (const ch of changes) {
      if (ch.content === null) { tree.push({ path: ch.path, mode: '100644', type: 'blob', sha: null }); continue; }
      const bytes = toBytes(ch.content);
      const blob = await this.request('POST', `/repos/${o}/${r}/git/blobs`, { content: b64encode(bytes), encoding: 'base64' });
      tree.push({ path: ch.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const newTree = await this.request('POST', `/repos/${o}/${r}/git/trees`, { base_tree: parentCommit.tree.sha, tree });
    const commit = await this.request('POST', `/repos/${o}/${r}/git/commits`, { message, tree: newTree.sha, parents: [parent] });
    try {
      await this.request('PATCH', `/repos/${o}/${r}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: commit.sha, force: false });
    } catch (e) {
      // the branch moved between our check and the update: refuse, never force
      if (e.status === 422 || e.status === 409) {
        const now = await this.headOf(o, r, branch);
        throw new ConflictError(now, [], []);
      }
      throw e;
    }
    return { sha: commit.sha, rebased, tree: newTree.sha };
  }

  async openPull(o, r, { head, base, title, body }) {
    const existing = await this.request('GET', `/repos/${o}/${r}/pulls?state=open&head=${encodeURIComponent(o + ':' + head)}`);
    if (existing.length) return { ...existing[0], existed: true };
    return this.request('POST', `/repos/${o}/${r}/pulls`, { head, base, title, body });
  }
}
