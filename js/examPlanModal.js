/**
 * examPlanModal.js — create/edit an exam plan and preview its generated
 * extra-review schedule + workload assessment.
 */

import * as store from './store.js';
import { icon } from './icons.js';
import { openModal, toast } from './ui.js';
import { addDays, isValidDayKey } from './scheduler.js';
import {
  EXAM_INTENSITIES, EXAM_INTENSITY_META, assessExamLoad, computeExamDates, examDaysRemaining,
} from './examModel.js';
import { shortDayLabel } from './extraPlanUi.js';
import { escapeHtml, pluralize } from './utils.js';

function scopeOptions(derived, selectedId) {
  const out = [`<option value="">All subjects</option>`];
  const visit = (id) => {
    const deck = derived.decks.get(id);
    if (!deck) return;
    const indent = '&nbsp;&nbsp;'.repeat(deck.depth);
    out.push(`<option value="${escapeHtml(id)}"${id === selectedId ? ' selected' : ''}>${indent}${deck.depth ? '↳ ' : ''}${escapeHtml(deck.name)}</option>`);
    for (const childId of deck.childIds) visit(childId);
  };
  for (const rootId of derived.rootIds) visit(rootId);
  return out.join('');
}

export function openExamPlanModal(app, { examId = null } = {}) {
  const derived = store.getDerived();
  const today = derived.today;
  const existing = examId ? store.getExamPlan(examId) : null;
  if (examId && (!existing || existing.deletedAt)) {
    toast('That exam plan no longer exists.', { tone: 'error' });
    return null;
  }
  const draft = {
    title: existing?.title || '',
    examDate: existing?.examDate || addDays(today, 14),
    deckId: existing?.deckId || '',
    intensity: existing?.intensity || 'medium',
  };

  const modal = openModal({
    title: existing ? 'Edit exam plan' : 'Plan an exam',
    subtitle: 'Lumen schedules full-folder extra reviews before the exam and rebases the remaining days automatically if you miss one.',
    size: 'md',
    className: 'modal--exam-plan',
    content: `
      <label class="field" for="exam-title-input">
        <span class="field-label">Exam name</span>
        <input id="exam-title-input" class="input" type="text" maxlength="120" value="${escapeHtml(draft.title)}" placeholder="e.g. Strength of Materials — written exam" autocomplete="off" data-autofocus>
      </label>
      <div class="exam-fields-row">
        <label class="field" for="exam-date-input">
          <span class="field-label">Exam date</span>
          <input id="exam-date-input" class="input" type="date" min="${today}" value="${escapeHtml(draft.examDate)}">
        </label>
        <label class="field" for="exam-scope-select">
          <span class="field-label">Subject / folder</span>
          <select id="exam-scope-select" class="input extra-plan-select">${scopeOptions(derived, draft.deckId)}</select>
        </label>
      </div>
      <p class="extra-plan-label" id="exam-intensity-label">Intensity</p>
      <div class="extra-mode-list exam-intensity-list" role="radiogroup" aria-labelledby="exam-intensity-label">
        ${EXAM_INTENSITIES.map((value) => {
          const meta = EXAM_INTENSITY_META[value];
          return `
            <label class="extra-mode-option exam-intensity-option">
              <input type="radio" name="exam-intensity" value="${value}"${value === draft.intensity ? ' checked' : ''}>
              <span class="extra-mode-option__body">
                <span class="extra-mode-option__icon" aria-hidden="true">${icon(value === 'light' ? 'sun' : value === 'medium' ? 'bookOpen' : 'flame', '', 18)}</span>
                <span class="extra-mode-option__copy">
                  <strong>${escapeHtml(meta.label)}</strong>
                  <small>${escapeHtml(meta.desc)}</small>
                </span>
                <span class="extra-mode-option__check" aria-hidden="true">${icon('check', '', 14)}</span>
              </span>
            </label>`;
        }).join('')}
      </div>
      <div class="exam-preview" id="exam-preview" aria-live="polite"></div>`,
    footer: `${existing ? `<button type="button" class="btn btn-danger-soft" data-exam-delete>${icon('trash', '', 17)} Delete</button>` : ''}<button type="button" class="btn btn-secondary" data-exam-cancel>Cancel</button><button type="button" class="btn btn-primary" data-exam-save>${icon('calendar', '', 17)} ${existing ? 'Save changes' : 'Create exam plan'}</button>`,
  });

  const titleEl = modal.body.querySelector('#exam-title-input');
  const dateEl = modal.body.querySelector('#exam-date-input');
  const scopeEl = modal.body.querySelector('#exam-scope-select');
  const previewEl = modal.body.querySelector('#exam-preview');
  const saveBtn = modal.footer.querySelector('[data-exam-save]');

  const updatePreview = () => {
    draft.title = titleEl.value;
    draft.examDate = dateEl.value;
    draft.deckId = scopeEl.value;
    const checked = modal.body.querySelector('input[name="exam-intensity"]:checked');
    draft.intensity = checked ? checked.value : 'medium';

    const validDate = isValidDayKey(draft.examDate) && draft.examDate > today;
    const totalCards = store.getExtraPoolSummary({ mode: 'all', deckId: draft.deckId || null }).total;
    const dates = validDate ? computeExamDates(today, draft.examDate, draft.intensity) : [];
    const assessment = assessExamLoad({ totalCards, sessions: dates.length, examDate: draft.examDate, today });
    saveBtn.disabled = !validDate || totalCards === 0;

    if (!validDate) {
      previewEl.className = 'exam-preview is-empty';
      previewEl.innerHTML = `${icon('alert', '', 17)}<div><strong>Choose a future exam date</strong><p>The exam must be after today to schedule study days before it.</p></div>`;
      return;
    }
    const days = examDaysRemaining(today, draft.examDate);
    const chipDates = dates.slice(0, 10).map((d) => `<span class="exam-date-chip">${escapeHtml(shortDayLabel(d))}</span>`).join('');
    const more = dates.length > 10 ? `<span class="exam-date-chip exam-date-chip--more">+${dates.length - 10} more</span>` : '';
    previewEl.className = 'exam-preview';
    previewEl.innerHTML = `
      <div class="exam-preview__head">
        <div>
          <strong>${days} ${days === 1 ? 'day' : 'days'} until the exam</strong>
          <p>${dates.length ? `${pluralize(dates.length, 'extra session')} · ${pluralize(totalCards, 'card')} per session` : (totalCards ? 'No review day fits before this exam date.' : 'No cards in the selected folder.')}</p>
        </div>
        <span class="exam-load-badge exam-load-badge--${assessment.level}">${escapeHtml(assessment.label)}</span>
      </div>
      ${dates.length ? `<div class="exam-date-chips" aria-label="Generated extra review days">${chipDates}${more}</div>` : ''}
      <p class="exam-preview__hint">${icon('info', '', 15)} <span>${escapeHtml(assessment.hint)}${totalCards === 0 ? ' Choose a subject with cards.' : ''}</span></p>
      ${dates.length ? `<p class="exam-preview__rule">Every generated session is a full-folder extra review. Finished sessions are kept as Done; skipped days are rebased automatically when you open Lumen on a new day.</p>` : ''}`;
  };

  modal.body.addEventListener('input', (event) => {
    if (event.target === titleEl || event.target === dateEl) updatePreview();
  });
  modal.body.addEventListener('change', (event) => {
    if (event.target === scopeEl || event.target.name === 'exam-intensity') updatePreview();
  });

  modal.footer.addEventListener('click', async (event) => {
    if (event.target.closest('[data-exam-cancel]')) { modal.close('cancel'); return; }
    if (event.target.closest('[data-exam-delete]') && existing) {
      modal.close('delete');
      const plan = store.deleteExamPlan(existing.id);
      if (plan) {
        app.refresh({ preserveScroll: true });
        toast('Exam plan deleted; unfinished generated reviews were removed.', { tone: 'default' });
      }
      return;
    }
    if (!event.target.closest('[data-exam-save]') || saveBtn.disabled) return;
    const saved = store.saveExamPlan({
      id: existing?.id || null,
      title: draft.title.trim() || 'Exam',
      examDate: draft.examDate,
      deckId: draft.deckId || null,
      intensity: draft.intensity,
    });
    if (!saved) { toast('Could not save that exam plan.', { tone: 'error' }); return; }
    modal.close('save');
    app.refresh({ preserveScroll: true });
    const generated = store.getExtraPlans({ includeDeleted: false }).filter((p) => p.examId === saved.id && !p.doneAt).length;
    toast(`Exam plan saved · ${pluralize(generated, 'extra review')} scheduled before ${shortDayLabel(draft.examDate)}.`, { tone: 'success', duration: 3600 });
  });

  updatePreview();
  return modal;
}
