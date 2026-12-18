/**
 * extraPlanModal.js — create a future extra review from the Calendar.
 */

import * as store from './store.js';
import { icon } from './icons.js';
import { openModal, toast } from './ui.js';
import { isValidDayKey } from './scheduler.js';
import { EXTRA_PLAN_MODES, extraPlanModeMeta } from './extraPlans.js';
import { escapeHtml, pluralize } from './utils.js';
import { longDayLabel, shortDayLabel } from './extraPlanUi.js';

function scopeOptions(derived, selectedId) {
  const options = [`<option value="">All subjects</option>`];
  const visit = (id) => {
    const deck = derived.decks.get(id);
    if (!deck) return;
    const indent = '&nbsp;&nbsp;'.repeat(deck.depth);
    options.push(`<option value="${escapeHtml(id)}"${id === selectedId ? ' selected' : ''}>${indent}${deck.depth ? '↳ ' : ''}${escapeHtml(deck.name)}</option>`);
    for (const childId of deck.childIds) visit(childId);
  };
  for (const rootId of derived.rootIds) visit(rootId);
  return options.join('');
}

export function openExtraPlanModal(app, { date, mode = 'all', deckId = null } = {}) {
  const derived = store.getDerived();
  const today = derived.today;
  if (!isValidDayKey(date) || date < today) {
    toast('Choose today or a future day to plan an extra review.', { tone: 'error' });
    return null;
  }
  const initialMode = EXTRA_PLAN_MODES.includes(mode) ? mode : 'all';
  const initialDeck = deckId && derived.decks.has(deckId) ? deckId : '';
  const draft = { mode: initialMode, deckId: initialDeck };

  const modeCards = EXTRA_PLAN_MODES.map((value) => {
    const meta = extraPlanModeMeta(value);
    return `
      <label class="extra-mode-option">
        <input type="radio" name="extra-plan-mode" value="${value}"${value === initialMode ? ' checked' : ''}>
        <span class="extra-mode-option__body">
          <span class="extra-mode-option__icon" aria-hidden="true">${icon(meta.icon, '', 18)}</span>
          <span class="extra-mode-option__copy">
            <strong>${escapeHtml(meta.label)}</strong>
            <small>${escapeHtml(meta.desc)}</small>
          </span>
          <span class="extra-mode-option__check" aria-hidden="true">${icon('check', '', 14)}</span>
        </span>
      </label>`;
  }).join('');

  const modal = openModal({
    title: 'Plan an extra review',
    subtitle: 'Added on top of the algorithmic Morning/Evening sessions for that day. Cards are only rescheduled when you actually review them.',
    size: 'md',
    className: 'modal--extra-plan',
    content: `
      <div class="extra-plan-date">
        <span class="extra-plan-date__icon" aria-hidden="true">${icon('calendar', '', 20)}</span>
        <div>
          <strong>${escapeHtml(longDayLabel(date))}</strong>
          <small>${date === today ? 'Today' : date > today ? 'Future day' : 'Past day'}</small>
        </div>
      </div>
      <p class="extra-plan-label" id="extra-plan-mode-label">Type of review</p>
      <div class="extra-mode-list" role="radiogroup" aria-labelledby="extra-plan-mode-label">${modeCards}</div>
      <label class="extra-plan-label" for="extra-plan-scope">Folder</label>
      <select id="extra-plan-scope" class="input extra-plan-select">${scopeOptions(derived, initialDeck)}</select>
      <p class="extra-plan-preview" id="extra-plan-preview" role="status"></p>`,
    footer: `<button type="button" class="btn btn-secondary" data-extra-plan-cancel>Cancel</button><button type="button" class="btn btn-primary" data-extra-plan-save>${icon('plus', '', 17)} Add to calendar</button>`,
  });

  const previewEl = modal.body.querySelector('#extra-plan-preview');
  const scopeEl = modal.body.querySelector('#extra-plan-scope');
  const saveBtn = modal.footer.querySelector('[data-extra-plan-save]');

  const updatePreview = () => {
    const info = store.getExtraPoolSummary({ mode: draft.mode, deckId: draft.deckId || null });
    saveBtn.disabled = info.total === 0;
    if (!info.total) {
      previewEl.innerHTML = `${icon('alert', '', 15)}<span>No cards match this review type in the selected folder.</span>`;
      previewEl.className = 'extra-plan-preview is-empty';
      return;
    }
    let detail;
    if (draft.mode === 'known') detail = pluralize(info.total, 'known card');
    else if (draft.mode === 'learning') detail = `${pluralize(info.total, 'card')} (${info.newCount} new · ${info.learningCount} Red/learning)`;
    else detail = `${pluralize(info.total, 'card')} (${info.knownCount} known · ${info.newCount + info.learningCount} new/Red)`;
    previewEl.innerHTML = `${icon('info', '', 15)}<span>${escapeHtml(detail)} will be added to the extra review.</span>`;
    previewEl.className = 'extra-plan-preview';
  };

  modal.body.addEventListener('change', (event) => {
    if (event.target.name === 'extra-plan-mode') {
      draft.mode = event.target.value;
      updatePreview();
    } else if (event.target.id === 'extra-plan-scope') {
      draft.deckId = event.target.value;
      updatePreview();
    }
  });

  modal.footer.addEventListener('click', (event) => {
    if (event.target.closest('[data-extra-plan-cancel]')) { modal.close('cancel'); return; }
    if (!event.target.closest('[data-extra-plan-save]') || saveBtn.disabled) return;
    const deckId = draft.deckId || null;
    const exists = store.getExtraPlansOn(date).some((p) => p.mode === draft.mode && (p.deckId || null) === deckId);
    const plan = store.addExtraPlan({ date, mode: draft.mode, deckId });
    if (!plan) {
      toast('Could not add that extra review.', { tone: 'error' });
      return;
    }
    modal.close('save');
    app.refresh({ preserveScroll: true });
    toast(exists
      ? 'That extra review is already planned for this day.'
      : `Extra review added to ${shortDayLabel(date)}.`, { tone: existingTone(exists) });
  });

  updatePreview();
  return modal;
}

function existingTone(exists) { return exists ? 'default' : 'success'; }
