import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub, ConflictError } from '../core/github.js';
import { createMockGitHub } from '../core/github-mock.js';
import { loadWorld, saveWorld, markSaved, wantedFile } from '../core/world.js';
import { readFixture } from './helpers.mjs';

const dec = new TextDecoder();

async function setup() {
  const files = Object.fromEntries([...readFixture('planetos')].map(([k, v]) => [k, dec.decode(v)]));
  files['raw/tiles/fsm/1/0/0.jpg'] = 'not loaded';
  const mock = createMockGitHub({ repos: { 'openfantasymap/maps-planetos': files } });
  await mock.ready;
  return { mock, gh: new GitHub({ token: 't', fetch: mock.fetch }) };
}

test('list repositories, load a world, commit to a branch and open a pull request', async () => {
  const { mock, gh } = await setup();
  const repos = await gh.listRepos();
  assert.equal(repos[0].full_name, 'openfantasymap/maps-planetos');
  assert.ok(repos[0].world);
  const main = await gh.loadBranch('openfantasymap', 'maps-planetos', 'main', wantedFile);
  assert.ok(main.files.has('locations.geojson') && !main.files.has('raw/tiles/fsm/1/0/0.jpg'));
  const w = await loadWorld(new Map([...main.files].map(([k, v]) => [k, v.bytes])));
  await gh.createBranch('openfantasymap', 'maps-planetos', 'cartiglio/edit-1', main.head);
  w.features('roads')[0].properties.name = 'Kingsroad';
  w.layer('roads').dirty = true;
  const changes = saveWorld(w);
  const res = await gh.commitChanges('openfantasymap', 'maps-planetos', { branch: 'cartiglio/edit-1', base: main.head, message: 'Name the Kingsroad', changes });
  assert.ok(!res.rebased);
  markSaved(w, changes);
  assert.ok(mock.readText('openfantasymap/maps-planetos', 'cartiglio/edit-1', 'roads.geojson').includes('"name":"Kingsroad"'));
  assert.equal(mock.readText('openfantasymap/maps-planetos', 'main', 'roads.geojson'), dec.decode(readFixture('planetos').get('roads.geojson')), 'main untouched');
  const pr = await gh.openPull('openfantasymap', 'maps-planetos', { head: 'cartiglio/edit-1', base: 'main', title: 'Name the Kingsroad', body: 'From Cartiglio' });
  assert.equal(pr.number, 1);
  const again = await gh.openPull('openfantasymap', 'maps-planetos', { head: 'cartiglio/edit-1', base: 'main', title: 'x', body: '' });
  assert.ok(again.existed, 'an open pull request is reused');
  // history and diffs
  const log = await gh.commits('openfantasymap', 'maps-planetos', { sha: 'cartiglio/edit-1', path: 'roads.geojson' });
  assert.equal(log[0].commit.message, 'Name the Kingsroad');
  const cmp = await gh.compare('openfantasymap', 'maps-planetos', main.head, res.sha);
  assert.deepEqual(cmp.files.map((f) => f.filename).sort(), ['cartographer.json', 'roads.geojson']);
  assert.ok(cmp.files.find((f) => f.filename === 'roads.geojson').patch.includes('+{"type":"Feature"'));
});

test('if the branch moved, a commit touching the same files is refused, never forced', async () => {
  const { mock, gh } = await setup();
  const main = await gh.loadBranch('openfantasymap', 'maps-planetos', 'main', wantedFile);
  const theirs = await mock.pushExternal('openfantasymap/maps-planetos', 'main', { 'roads.geojson': '{"type":"FeatureCollection","features":[]}\n' }, 'Someone else');
  await assert.rejects(
    gh.commitChanges('openfantasymap', 'maps-planetos', { branch: 'main', base: main.head, message: 'Mine', changes: [{ path: 'roads.geojson', content: 'mine' }] }),
    (e) => e instanceof ConflictError && e.overlap.includes('roads.geojson') && e.remoteSha === theirs,
  );
  assert.equal(mock.head('openfantasymap/maps-planetos'), theirs, 'their commit is still the head');
  assert.equal(mock.readText('openfantasymap/maps-planetos', 'main', 'roads.geojson'), '{"type":"FeatureCollection","features":[]}\n');
});

test('if the branch moved on other files, the commit goes on top (or is refused when that is switched off)', async () => {
  const { mock, gh } = await setup();
  const main = await gh.loadBranch('openfantasymap', 'maps-planetos', 'main', wantedFile);
  const theirs = await mock.pushExternal('openfantasymap/maps-planetos', 'main', { 'WORLD.md': '# changed\n' });
  await assert.rejects(gh.commitChanges('openfantasymap', 'maps-planetos', { branch: 'main', base: main.head, message: 'Mine', changes: [{ path: 'rivers.geojson', content: 'x' }], rebaseWhenDisjoint: false }), ConflictError);
  const res = await gh.commitChanges('openfantasymap', 'maps-planetos', { branch: 'main', base: main.head, message: 'Mine', changes: [{ path: 'rivers.geojson', content: 'x\n' }] });
  assert.ok(res.rebased);
  assert.equal(mock.readText('openfantasymap/maps-planetos', 'main', 'WORLD.md'), '# changed\n', 'their change kept');
  assert.equal(mock.readText('openfantasymap/maps-planetos', 'main', 'rivers.geojson'), 'x\n', 'ours on top');
  const c = await gh.commit('openfantasymap', 'maps-planetos', res.sha);
  assert.equal(c.parents[0].sha, theirs);
});

test('a race between the check and the ref update is refused too', async () => {
  const { mock, gh } = await setup();
  const main = await gh.loadBranch('openfantasymap', 'maps-planetos', 'main', wantedFile);
  // someone pushes right after our commit object is created: intercept the PATCH
  const realFetch = mock.fetch;
  let pushed = false;
  const gh2 = new GitHub({ token: 't', fetch: async (url, init = {}) => {
    if (init.method === 'PATCH' && !pushed) { pushed = true; await mock.pushExternal('openfantasymap/maps-planetos', 'main', { 'x.txt': 'race' }); }
    return realFetch(url, init);
  } });
  await assert.rejects(gh2.commitChanges('openfantasymap', 'maps-planetos', { branch: 'main', base: main.head, message: 'Mine', changes: [{ path: 'a.geojson', content: '{}' }] }), ConflictError);
  assert.equal(mock.readText('openfantasymap/maps-planetos', 'main', 'x.txt'), 'race');
  assert.equal(mock.readText('openfantasymap/maps-planetos', 'main', 'a.geojson'), null);
});
