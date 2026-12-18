/**
 * morningChooser.js — explicit subject picker for the Morning Session.
 *
 * Red retries are ALWAYS included (all subjects, due today). New cards are
 * never added automatically: every morning the user checks which subjects
 * contribute their new cards to this session. No subject is pre-selected.
 */

import * as store from './store.js';
import { icon } from './icons.js';
import { openModal } from './ui.js';
import { loadSessionPrefs, saveSessionPrefs } from './sessionPrefs.js';
import { getMorningAllowance } from './studyLimits.js';
import { escapeHtml, pluralize } from './utils.js';

/**
 * Open the chooser. If there are no new cards at all (or new cards are paused
 * / today's limit is already reached), start directly with the Morning queue
 * (Red retries only; empty state explains the limit).
 */
export function openMorningChooser(app) {
  const derived = store.getDerived();
  const summary = store.getQueueSummary('morning'); // potential: all new + Red
  const allowance = getMorningAllowance(derived.today);
  if (!summary.new || allowance.remaining === 0) {
    app.startSession({ kind: 'morning', queue: 'morning', morningSubjects: [] });
    return null;
  }

  const red = store.getQueueSummary('morning', { morningSubjects: [] }); // Red/learning only
  const rows = derived.rootIds
    .map((id) => derived.decks.get(id))
    .filter(Boolean)
    .map((deck) => {
      const info = store.getQueueSummary('morning', { scopeDeckId: deck.id });
      return { deck, newCount: info.new };
    });
  const withNew = rows.filter((row) => row.newCount > 0);

  const prefs = loadSessionPrefs();
  // Start with NO subject selected: the user chooses the new-card subjects
  // for this morning, while Red retries stay fixed and always included.
  const selected = new Set();
  let draftShuffle = prefs.shuffle;
  const redDue = red.toReview; // due Red retries, always included
  const redFuture = red.future || 0;

  const selectedNewCount = () => withNew.reduce((sum, row) => sum + (selected.has(row.deck.id) ? row.newCount : 0), 0);
  const allowedNewCount = () => (allowance.remaining === null ? selectedNewCount() : Math.min(selectedNewCount(), allowance.remaining));
  const totalToStart = () => redDue + allowedNewCount();
  const limitNote = allowance.limit > 0
    ? `<p class="morning-limit-note">${icon('info', '', 15)} <span>Daily new-card limit: ${allowance.used}/${allowance.limit} introduced today — only <b>${allowance.remaining}</b> more new ${allowance.remaining === 1 ? 'card' : 'cards'} can be added in this session. Red retries are not limited.</span></p>`
    : '';

  const renderRed = () => `
    <div class="morning-fixed">
      <span class="morning-fixed__icon" aria-hidden="true">${icon('rotateCcw', '', 19)}</span>
      <div class="morning-fixed__copy">
        <strong>${redDue ? `${pluralize(redDue, 'Red card')} included automatically` : 'No Red retries due right now'}</strong>
        <span>${redDue
          ? 'Every card rated Red is always part of the next Morning Session, from any subject.'
          : (redFuture || red.total ? `${pluralize(red.total, 'Red card')} scheduled for a later morning.` : 'Cards you rate Red will be retried here next morning.')}</span>
      </div>
      ${redDue ? `<span class="folder-row__count">${redDue}</span>` : ''}
    </div>`;

  const renderList = () => withNew.map(({ deck, newCount }) => {
    const on = selected.has(deck.id);
    const name = escapeHtml(deck.name);
    return `
      <button type="button" class="morning-subject${on ? ' is-selected' : ''}" data-morning-subject="${escapeHtml(deck.id)}" role="checkbox" aria-checked="${on}">
        <span class="morning-check" aria-hidden="true">${on ? icon('check', '', 15) : ''}</span>
        <span class="morning-subject__icon" aria-hidden="true">${icon('folder', '', 18)}</span>
        <span class="morning-subject__copy">
          <strong>${name}</strong>
          <small>${deck.childIds.length} ${deck.childIds.length === 1 ? 'sub-folder' : 'sub-folders'} · ${pluralize(newCount, 'new card')}</small>
        </span>
        <span class="folder-row__count">${newCount}</span>
      </button>`;
  }).join('');

  const modal = openModal({
    title: 'Morning subjects',
    subtitle: 'Red retries are always included. Now choose which subjects add their new cards to this morning — none are added automatically.',
    size: 'md',
    className: 'modal--morning',
    content: `
      <div id="morning-red-box">${renderRed()}</div>
      ${withNew.length ? `
        <p class="morning-pick-label">Add new cards from these subjects</p>
        <div class="morning-subject-list" id="morning-subject-list" role="group" aria-label="Subjects with new cards">${renderList()}</div>` : ''}
      ${limitNote}
      <label class="switch-row morning-shuffle-switch">
        <input type="checkbox" id="morning-shuffle-toggle"${draftShuffle ? ' checked' : ''}>
        <span class="switch" aria-hidden="true"></span>
        <span class="switch-row__copy"><strong>Shuffle within each subject</strong><small>Randomises cards only inside the same subject. Subjects are never mixed.</small></span>
      </label>
      <p class="field-hint">Only Red retries are pre-included. Tap the subjects whose new cards you want this morning; no subject is selected by default. You can change them again from the folder button during the session. Your choice is not saved for the next morning.</p>`,
    footer: `<button type="button" class="btn btn-secondary" data-morning-cancel>Cancel</button><button type="button" class="btn btn-primary" data-morning-start></button>`,
  });

  const listEl = modal.body.querySelector('#morning-subject-list');
  const startBtn = modal.footer.querySelector('[data-morning-start]');

  const updateFooter = () => {
    const total = totalToStart();
    startBtn.disabled = total === 0;
    startBtn.innerHTML = `${icon('sun', '', 18)} Start Morning · ${pluralize(total, 'card')}`;
    startBtn.setAttribute('aria-label', `Start Morning Session with ${pluralize(total, 'card')}${total ? '' : ' — choose a subject or wait for Red retries'}`);
  };

  const redraw = () => {
    if (listEl) listEl.innerHTML = renderList();
    updateFooter();
  };

  modal.body.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-morning-subject]');
    if (!btn) return;
    const id = btn.dataset.morningSubject;
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    redraw();
  });

  modal.body.addEventListener('change', (event) => {
    if (event.target.id === 'morning-shuffle-toggle') draftShuffle = event.target.checked;
  });

  modal.footer.addEventListener('click', (event) => {
    if (event.target.closest('[data-morning-cancel]')) { modal.close('cancel'); return; }
    if (!event.target.closest('[data-morning-start]') || startBtn.disabled) return;
    const morningSubjects = withNew.filter((row) => selected.has(row.deck.id)).map((row) => row.deck.id);
    saveSessionPrefs({ shuffle: draftShuffle });
    modal.close('start');
    app.startSession({ kind: 'morning', queue: 'morning', morningSubjects, shuffle: draftShuffle });
  });

  updateFooter();
  return modal;
}
