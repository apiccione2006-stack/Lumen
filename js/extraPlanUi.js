/**
 * extraPlanUi.js — shared rows for planned extra reviews (Home, Plan, Calendar).
 */

import * as store from './store.js';
import { icon } from './icons.js';
import { extraPlanModeMeta } from './extraPlans.js';
import { escapeHtml, pluralize, formatLongDate } from './utils.js';

export function longDayLabel(dayKey) {
  const [y, m, d] = String(dayKey || '').split('-').map(Number);
  if (!y || !m || !d) return String(dayKey || '');
  return formatLongDate(new Date(y, m - 1, d, 12));
}

export function shortDayLabel(dayKey) {
  const [y, m, d] = String(dayKey || '').split('-').map(Number);
  if (!y || !m || !d) return String(dayKey || '');
  const dt = new Date(y, m - 1, d, 12);
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(dt);
  } catch (err) {
    return dayKey;
  }
}

export function extraPlanScopeLabel(plan) {
  if (!plan?.deckId) return 'All subjects';
  const deck = store.getDeck(plan.deckId);
  if (!deck) return 'Folder no longer available';
  return store.getDeckPath(plan.deckId) || deck.name || plan.deckId;
}

export function renderExtraPlanRow(plan, { today, showDate = false } = {}) {
  const meta = extraPlanModeMeta(plan.mode);
  const scope = extraPlanScopeLabel(plan);
  const summary = store.getExtraSession(plan.id);
  const exam = plan.examId ? store.getExamPlan(plan.examId) : null;
  const examTitle = exam && !exam.deletedAt ? exam.title : '';
  const done = !!plan.doneAt;
  const future = plan.date > today;
  const canStart = !done && !future;
  const status = done ? ['done', 'Done'] : future ? ['future', 'Planned'] : plan.date === today ? ['today', 'Today'] : ['overdue', 'To do'];
  const safePlan = escapeHtml(plan.id);
  return `
    <div class="extra-plan-row${done ? ' is-done' : ''}">
      <span class="extra-plan-row__icon extra-plan-row__icon--${plan.mode}" aria-hidden="true">${icon(meta.icon, '', 18)}</span>
      <div class="extra-plan-row__copy">
        <div class="extra-plan-row__top">
          <strong>${examTitle ? `Exam · ${escapeHtml(examTitle)}` : escapeHtml(meta.label)}</strong>
          <span class="extra-plan-status extra-plan-status--${status[0]}">${status[1]}</span>
        </div>
        <small>${showDate ? `${escapeHtml(shortDayLabel(plan.date))} · ` : ''}${examTitle ? `${escapeHtml(meta.label)} · ` : ''}${escapeHtml(scope)} · ${pluralize(summary.total, 'card')}</small>
      </div>
      <div class="extra-plan-row__actions">
        ${canStart ? `<button type="button" class="btn btn-sm btn-primary extra-plan-row__start" data-action="start-extra-plan" data-plan="${safePlan}" aria-label="Start extra review: ${escapeHtml(meta.label)} — ${escapeHtml(scope)}">${icon('play', '', 15)} Start</button>` : ''}
        ${plan.examId ? '' : `<button type="button" class="icon-btn extra-plan-row__delete" data-action="delete-extra-plan" data-plan="${safePlan}" aria-label="Delete planned extra review: ${escapeHtml(meta.label)} — ${escapeHtml(scope)}" title="Delete plan">${icon('trash', '', 17)}</button>`}
      </div>
    </div>`;
}
