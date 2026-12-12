// Dialogs: the start screen, signing in, opening a repository, and saving (diff preview, branch,
// pull request, conflicts).
import { S, emit, esc, toast, download } from './state.js';
import { t, lang } from './i18n.js';
import { saveWorld, isDirty, wantedFile, slug } from '../core/world.js';
import { unifiedDiff, featureDiff } from '../core/diff.js';
import { ConflictError } from '../core/github.js';
import { makeZip } from '../core/zip.js';
import * as auth from './auth.js';

const dlg = () => document.getElementById('dialog');
const form = () => document.getElementById('dialogForm');
export function closeDialog() { if (dlg().open) dlg().close(); }
function open(html, bind) {
  form().innerHTML = html;
  if (!dlg().open) dlg().showModal();
  bind?.(form());
}

export function startDialog() {
  open(`
    <h2>${t('welcomeTitle')}</h2>
    <p class="lead">${t('welcomeLead')}</p>
    <div class="choices">
      <button type="button" class="choice" data-start="fantasy"><svg class="big" viewBox="0 0 40 32" width="40" height="32" fill="none" stroke="#2f6f6a" stroke-width="2"><path d="M6 24c3-9 7-1 11-8s8-6 11-3 5 1 7-1"/><path d="M3 4h34v24H3z" stroke="#5b4630"/><path d="M27 8l3 5 3-5" stroke="#5b4630"/></svg><strong>${t('startFantasy')}</strong><span>${t('startFantasyHelp')}</span></button>
      <button type="button" class="choice" data-start="historical"><svg class="big" viewBox="0 0 40 32" width="40" height="32" fill="none" stroke="#5b4630" stroke-width="2"><path d="M8 4h24v24H8z"/><path d="M12 10h16M12 15h12M12 20h14"/><circle cx="30" cy="24" r="5" stroke="#2f6f6a"/><path d="M30 19v10M25 24h10" stroke="#2f6f6a"/></svg><strong>${t('startHistorical')}</strong><span>${t('startHistoricalHelp')}</span></button>
      <button type="button" class="choice" data-start="open"><svg class="big" viewBox="0 0 40 32" width="40" height="32" fill="none" stroke="#5b4630" stroke-width="2"><path d="M4 9h12l3 3h17v16H4z"/><path d="M20 25v-9M16 19l4-4 4 4" stroke="#2f6f6a"/></svg><strong>${t('startOpen')}</strong><span>${t('startOpenHelp')}</span></button>
    </div>
    <div class="dlgfoot"><span class="muted small">${t('welcomeFoot')}</span>${S.world ? `<button value="cancel">${t('close')}</button>` : ''}</div>`, (f) => {
    f.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => { closeDialog(); emit('start', b.dataset.start); }));
  });
}

export function signInDialog(then) {
  const demo = new URLSearchParams(location.search).has('demo');
  open(`
    <h2>${t('signInTitle')}</h2>
    <p class="lead">${t('signInLead')}</p>
    <div class="btns"><button type="button" class="primary" id="oauth">${t('signInGithub')}</button><label class="row small"><input type="checkbox" id="remember"> ${t('rememberMe')}</label></div>
    <details><summary>${t('patTitle')}</summary><p class="small">${t('patHelp')}</p><div class="row"><input type="text" id="pat" placeholder="github_pat_…" autocomplete="off"><button type="button" id="usePat">${t('useToken')}</button></div></details>
    <details ${demo ? 'open' : ''}><summary>${t('demoTitle')}</summary><p class="small">${t('demoHelp')}</p><button type="button" id="useDemo">${t('useDemo')}</button></details>
    <div class="dlgfoot"><span></span><button value="cancel">${t('cancel')}</button></div>`, (f) => {
    f.querySelector('#oauth').addEventListener('click', async () => {
      try { await auth.startLogin({ remember: f.querySelector('#remember').checked }); } catch (e) { toast(e.message, 'err'); }
    });
    f.querySelector('#usePat').addEventListener('click', () => {
      const v = f.querySelector('#pat').value.trim();
      if (!v) return;
      auth.usePAT(v, f.querySelector('#remember').checked);
      closeDialog();
      emit('auth-changed', then);
    });
    f.querySelector('#useDemo').addEventListener('click', () => { closeDialog(); emit('use-mock', then); });
  });
}

export async function openRepoDialog() {
  if (!S.gh) { signInDialog('open'); return; }
  open(`<h2>${t('openTitle')}</h2><p class="lead">${t('openLead')}</p><div class="row"><input type="text" id="repoFilter" placeholder="${t('filterRepos')}"></div><div class="repolist" id="repolist"><p class="muted" style="padding:10px">${t('loading')}</p></div>
    <div class="row"><input type="text" id="repoName" placeholder="owner/name"><input type="text" id="repoBranch" placeholder="${t('branchDefault')}"><button type="button" id="openTyped">${t('open')}</button></div>
    <div class="dlgfoot"><span class="muted small">${t('openFoot')}</span><button value="cancel">${t('cancel')}</button></div>`, async (f) => {
    const go = (full, branch) => { closeDialog(); emit('open-repo', { full, branch }); };
    f.querySelector('#openTyped').addEventListener('click', () => { const v = f.querySelector('#repoName').value.trim(); if (/^[\w.-]+\/[\w.-]+$/.test(v)) go(v, f.querySelector('#repoBranch').value.trim() || null); });
    try {
      const repos = await S.gh.listRepos();
      const draw = (q = '') => {
        const list = repos.filter((r) => r.full_name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => (b.world - a.world) || a.full_name.localeCompare(b.full_name));
        f.querySelector('#repolist').innerHTML = list.map((r) => `<button type="button" data-repo="${esc(r.full_name)}"><span><strong>${esc(r.full_name)}</strong>${r.world ? ` <span class="badge">${t('mapRepo')}</span>` : ''}<br><span class="muted small">${esc(r.description || '')}</span></span><span class="muted small">${r.private ? t('private') : t('public')}</span></button>`).join('') || `<p class="muted" style="padding:10px">${t('noRepos')}</p>`;
        f.querySelectorAll('[data-repo]').forEach((b) => b.addEventListener('click', () => go(b.dataset.repo, null)));
      };
      draw();
      f.querySelector('#repoFilter').addEventListener('input', (e) => draw(e.target.value));
    } catch (e) { f.querySelector('#repolist').innerHTML = `<p class="warnlist">${esc(e.message)}</p>`; }
  });
}

const dec = new TextDecoder();
const asText = (c) => (typeof c === 'string' ? c : null);

// Summarise feature changes for the commit message.
function summarise(changes) {
  const parts = [];
  for (const c of changes) {
    const l = [...S.world.layers.values()].find((x) => x.path === c.path);
    if (!l) continue;
    let old = null;
    try { old = l.original ? JSON.parse(l.original) : null; } catch { /* ignore */ }
    const d = featureDiff(old, l.fc);
    const bits = [];
    if (d.added.length) bits.push(`+${d.added.length}`);
    if (d.changed.length) bits.push(`~${d.changed.length}`);
    if (d.removed.length) bits.push(`−${d.removed.length}`);
    if (bits.length) parts.push(`${l.name} ${bits.join(' ')}`);
  }
  return parts.join(', ');
}

export function saveDialog() {
  const w = S.world;
  const changes = saveWorld(w);
  if (!changes.length) { toast(t('nothingToSave')); return; }
  const o = S.origin;
  const today = new Date().toISOString().slice(0, 10);
  const branchName = `cartiglio/${today}-${slug(w.manifest.name || 'edit').slice(0, 30)}`;
  const files = changes.map((c, i) => {
    const l = [...w.layers.values()].find((x) => x.path === c.path);
    const before = l?.original ?? (c.path === 'timeline.json' ? w.timelineText : c.path === 'map.json' ? w.styleText : c.path === 'cartographer.json' ? w.manifestText : null) ?? '';
    const txt = asText(c.content);
    const d = txt !== null ? unifiedDiff(before, txt) : null;
    const fmt = (patch) => esc(patch || '').split('\n').map((x) => (x.startsWith('+') ? `<span class="add">${x}</span>` : x.startsWith('-') ? `<span class="del">${x}</span>` : x.startsWith('@@') ? `<span class="hunk">${x}</span>` : x + '\n')).join('');
    return `<details ${i === 0 && d?.patch && d.patch.length < 20000 ? 'open' : ''}><summary><code>${esc(c.path)}</code><span>${d ? `<span class="plus">+${d.additions}</span> <span class="minus">−${d.deletions}</span>` : `<span class="muted small">${t('binaryBytes', { n: c.content.length })}</span>`}</span></summary>${d?.patch ? `<pre class="diff">${fmt(d.patch.length > 60000 ? d.patch.slice(0, 60000) + '\n…' : d.patch)}</pre>` : ''}</details>`;
  }).join('');
  const msg = `${o ? '' : 'Create '}${w.manifest.name || 'map'}: ${summarise(changes) || t('edits')}`;
  const canPush = o?.permissions?.push !== false;
  open(`
    <h2>${t('saveTitle')}</h2>
    <p class="lead">${o ? t('saveLeadRepo', { repo: `${o.owner}/${o.repo}`, branch: o.branch }) : t('saveLeadNew')}</p>
    <div class="filelist">${files}</div>
    <div class="field"><label>${t('commitMessage')}</label><input id="cmsg" value="${esc(msg)}"></div>
    ${o ? `
      <label class="row"><input type="radio" name="where" value="pr" checked> ${t('saveToBranchPR')} <input id="bname" value="${esc(o.branch.startsWith('cartiglio/') ? o.branch : branchName)}" style="max-width:280px"></label>
      <label class="row"><input type="radio" name="where" value="direct" ${canPush ? '' : 'disabled'}> ${t('saveDirect', { branch: o.branch })}</label>` : `
      <div class="field"><label>${t('targetRepo')}</label><input id="trepo" placeholder="owner/maps-${esc(slug(w.manifest.name || 'world'))}"></div>
      <p class="small muted">${t('newRepoHelp')}</p>`}
    <div class="dlgfoot">
      <button type="button" id="dlZip">${t('downloadChanges')}</button>
      <span><button value="cancel">${t('cancel')}</button> <button type="button" class="primary" id="doCommit">${S.gh ? t('commit') : t('signInToSave')}</button></span>
    </div>`, (f) => {
    f.querySelector('#dlZip').addEventListener('click', () => {
      const zip = makeZip(changes.map((c) => ({ name: c.path, data: typeof c.content === 'string' ? new TextEncoder().encode(c.content) : c.content })));
      download(`${slug(w.manifest.name || 'world')}-changes.zip`, zip, 'application/zip');
    });
    f.querySelector('#doCommit').addEventListener('click', async () => {
      if (!S.gh) { signInDialog('save'); return; }
      const message = f.querySelector('#cmsg').value.trim() || msg;
      const where = f.querySelector('input[name=where]:checked')?.value || 'pr';
      const target = o ? null : f.querySelector('#trepo').value.trim();
      if (!o && !/^[\w.-]+\/[\w.-]+$/.test(target)) { toast(t('needRepo'), 'err'); return; }
      const branch = o ? (where === 'pr' ? f.querySelector('#bname').value.trim() : o.branch) : null;
      f.querySelector('#doCommit').disabled = true;
      emit('commit', { message, where, branch, target, changes, onDone: closeDialog, onFail: () => { f.querySelector('#doCommit').disabled = false; } });
    });
  });
}

export function conflictDialog(err, changes) {
  open(`
    <h2>${t('conflictTitle')}</h2>
    <p class="lead">${t('conflictLead')}</p>
    ${err.overlap?.length ? `<p>${t('conflictFiles')}</p><ul>${err.overlap.map((p) => `<li><code>${esc(p)}</code></li>`).join('')}</ul>` : ''}
    <p class="small">${t('conflictHelp')}</p>
    <div class="dlgfoot"><button type="button" id="dl">${t('downloadChanges')}</button><span><button value="cancel">${t('keepEditing')}</button> <button type="button" class="primary" id="reload">${t('reloadRemote')}</button></span></div>`, (f) => {
    f.querySelector('#dl').addEventListener('click', () => download('my-changes.zip', makeZip(changes.map((c) => ({ name: c.path, data: typeof c.content === 'string' ? new TextEncoder().encode(c.content) : c.content }))), 'application/zip'));
    f.querySelector('#reload').addEventListener('click', () => { closeDialog(); emit('reload-remote', { force: true }); });
  });
}

export function confirmDialog(text, okLabel) {
  return new Promise((resolve) => {
    open(`<p class="lead" style="margin-top:6px">${esc(text)}</p><div class="dlgfoot"><span></span><span><button value="cancel" id="no">${t('cancel')}</button> <button type="button" class="primary" id="yes">${esc(okLabel || t('ok'))}</button></span></div>`, (f) => {
      f.querySelector('#yes').addEventListener('click', () => { closeDialog(); resolve(true); });
      f.querySelector('#no').addEventListener('click', () => resolve(false));
    });
    dlg().addEventListener('close', () => resolve(false), { once: true });
  });
}
