/**
 * morningChooser.js — explicit subject / sub-folder picker for Morning.
 *
 * Red retries are ALWAYS included (all subjects, due today). New cards are
 * never added automatically: every morning the user checks which subjects or
 * sub-folders contribute their new cards to this session. No folder is
 * pre-selected.
 */

import * as store from './store.js';
import { icon } from './icons.js';
import { openModal } from './ui.js';
import { loadSessionPrefs, saveSessionPrefs } from './sessionPrefs.js';
import { getMorningAllowance } from './studyLimits.js';
import { MorningSubjectPicker, buildMorningSubjectTree } from './morningPicker.js';
import { pluralize } from './utils.js';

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
  const newCountFor = (deckId) => store.getQueueSummary('morning', { scopeDeckId: deckId }).new;
  const tree = buildMorningSubjectTree(derived, newCountFor);

  const prefs = loadSessionPrefs();
  let draftShuffle = prefs.shuffle;
  const redDue = red.toReview; // due Red retries, always included
  const redFuture = red.future || 0;
  let picker = null;

  const selectedNewCount = () => (picker ? picker.getSelectedNewCount() : 0);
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
          ? 'Every card rated Red is always part of the next Morning Session, from any subject or sub-folder.'
          : (redFuture || red.total ? `${pluralize(red.total, 'Red card')} scheduled for a later morning.` : 'Cards you rate Red will be retried here next morning.')}</span>
      </div>
      ${redDue ? `<span class="folder-row__count">${redDue}</span>` : ''}
    </div>`;

  const modal = openModal({
    title: 'Morning subjects & folders',
    subtitle: 'Red retries are always included. Choose subjects — or expand a subject and add specific sub-folders — for new cards. Nothing is selected automatically.',
    size: 'md',
    className: 'modal--morning',
    content: `
      <div id="morning-red-box">${renderRed()}</div>
      ${tree.length ? `
        <p class="morning-pick-label">Add new cards from these subjects / sub-folders</p>
        <div class="morning-subject-list" id="morning-subject-list" role="group" aria-label="Subjects and sub-folders with new cards"></div>` : ''}
      ${limitNote}
      <label class="switch-row morning-shuffle-switch">
        <input type="checkbox" id="morning-shuffle-toggle"${draftShuffle ? ' checked' : ''}>
        <span class="switch" aria-hidden="true"></span>
        <span class="switch-row__copy"><strong>Shuffle within each subject</strong><small>Randomises cards only inside the same subject. Subjects are never mixed.</small></span>
      </label>
      <p class="field-hint">Only Red retries are pre-included — no folder starts checked. Tap a subject to add all its new cards, or open its chevron to pick a single sub-folder. Uncheck a subject to choose its sub-folders individually. You can change this again from the folder button during the session; the choice is not saved for tomorrow.</p>`,
    footer: `<button type="button" class="btn btn-secondary" data-morning-cancel>Cancel</button><button type="button" class="btn btn-primary" data-morning-start></button>`,
    onClose: () => { if (picker) picker.destroy(); },
  });

  const listEl = modal.body.querySelector('#morning-subject-list');
  const startBtn = modal.footer.querySelector('[data-morning-start]');

  const updateFooter = () => {
    const total = totalToStart();
    startBtn.disabled = total === 0;
    startBtn.innerHTML = `${icon('sun', '', 18)} Start Morning · ${pluralize(total, 'card')}`;
    startBtn.setAttribute('aria-label', `Start Morning Session with ${pluralize(total, 'card')}${total ? '' : ' — choose a folder or wait for Red retries'}`);
  };

  if (listEl) {
    picker = new MorningSubjectPicker({
      container: listEl,
      tree,
      selected: [],
      onChange: updateFooter,
    });
  }

  modal.body.addEventListener('change', (event) => {
    if (event.target.id === 'morning-shuffle-toggle') draftShuffle = event.target.checked;
  });

  modal.footer.addEventListener('click', (event) => {
    if (event.target.closest('[data-morning-cancel]')) { modal.close('cancel'); return; }
    if (!event.target.closest('[data-morning-start]') || startBtn.disabled) return;
    const morningSubjects = picker ? picker.getSelected() : [];
    saveSessionPrefs({ shuffle: draftShuffle });
    modal.close('start');
    app.startSession({ kind: 'morning', queue: 'morning', morningSubjects, shuffle: draftShuffle });
  });

  updateFooter();
  return modal;
}
