// The "next steps" card: a short checklist per kind of work; each step ticks itself when done and
// has a button that takes you there.
import { S, emit } from './state.js';
import { t } from './i18n.js';
import { isDirty } from '../core/world.js';

const has = (n, pred = () => true) => S.world.features(n).some(pred);
const painted = () => { const r = S.world.rasters.get('land'); return !!r && r.data.some((v) => v > 0.5); };

const STEPS = {
  fantasy: [
    { id: 'paint', done: () => painted() || has('land'), go: 'brush-land' },
    { id: 'coast', done: () => has('land'), go: 'gen-coast' },
    { id: 'mountains', done: () => has('mountains', (f) => f.properties?.ele !== undefined), go: 'tool-ridge' },
    { id: 'dem', done: () => !!S.world.dem, go: 'build-terrain' },
    { id: 'rivers', done: () => has('rivers'), go: 'tool-spring' },
    { id: 'biomes', done: () => has('biomes'), go: 'brush-rain' },
    { id: 'places', done: () => has('locations') && has('roads'), go: 'tool-point' },
    { id: 'save', done: () => !!S.origin && !isDirty(S.world), go: 'save-dialog' },
  ],
  historical: [
    { id: 'scan', done: () => !!S.scan, go: 'tab-scan' },
    { id: 'cite', done: () => !!(S.world.manifest.source?.url && S.world.manifest.source?.date), go: 'tab-scan' },
    { id: 'gcps', done: () => (S.scan?.gcps.length || 0) >= 4, go: 'tool-gcp' },
    { id: 'trace', done: () => [...S.world.layers.values()].some((l) => l.name !== 'contours' && l.fc.features.length), go: 'tool-line' },
    { id: 'export', done: () => !!S.exportedOsc, go: 'tab-export' },
    { id: 'save', done: () => !!S.origin && !isDirty(S.world), go: 'save-dialog' },
  ],
};

export function renderGuide() {
  const el = document.getElementById('guide');
  if (!S.world || S.guideClosed) { el.hidden = true; return; }
  const steps = STEPS[S.world.kind];
  if (S.guideCollapsed) {
    const done = steps.filter((x) => x.done()).length;
    el.innerHTML = `<button type="button" class="chip" id="guideOpen">${t('guideTitle_' + S.world.kind)} · ${done}/${steps.length}</button>`;
    el.classList.add('collapsed');
    el.hidden = false;
    el.querySelector('#guideOpen').addEventListener('click', () => { S.guideCollapsed = false; renderGuide(); });
    return;
  }
  el.classList.remove('collapsed');
  let nextFound = false;
  const items = steps.map((s) => {
    const done = s.done();
    const next = !done && !nextFound;
    if (next) nextFound = true;
    return `<li class="${done ? 'done' : next ? 'next' : ''}"><span class="what">${t('step_' + S.world.kind + '_' + s.id)}<small>${t('step_' + S.world.kind + '_' + s.id + '_help')}</small></span>${done ? '' : `<button type="button" data-go="${s.go}">${t('go')}</button>`}</li>`;
  }).join('');
  el.innerHTML = `<button type="button" class="close" title="${t('hideGuide')}" id="guideClose">–</button><h3>${t('guideTitle_' + S.world.kind)}</h3><p>${t('guideLead_' + S.world.kind)}</p><ol>${items}</ol>`;
  el.hidden = false;
  el.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => emit('guide-go', b.dataset.go)));
  el.querySelector('#guideClose').addEventListener('click', () => { S.guideCollapsed = true; renderGuide(); });
}
