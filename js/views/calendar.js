/**
 * views/calendar.js — daily review history + planned extra reviews.
 *
 * History comes from state.reviewLog (also merged across cloud-sync devices).
 * Future days can carry extra plans (state.extraPlans); on the planned day
 * they appear on Home/Plan too and start an extra session alongside the
 * algorithmic Morning/Evening sessions.
 */

import * as store from '../store.js';
import { icon } from '../icons.js';
import {
  buildMonthCells, getDayCards, isValidMonthKey, monthKeyFromDate, monthTitle,
  summarizeHistory,
} from '../calendarModel.js';
import { longDayLabel, renderExtraPlanRow } from '../extraPlanUi.js';
import { escapeHtml, pluralize } from '../utils.js';

const RATING_LABEL = { red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green' };

function timeLabel(ms) {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
  } catch (err) { return ''; }
}

function ensureUi(app, today) {
  const ui = app.ui;
  if (!isValidMonthKey(ui.calendarMonth)) ui.calendarMonth = monthKeyFromDate(new Date());
  if (typeof ui.calendarDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ui.calendarDay)) ui.calendarDay = today;
  return ui;
}

function renderDayCell(cell, selected, history, plans) {
  if (!cell) return '<span class="cal-day cal-day--blank" aria-hidden="true"></span>';
  const h = history[cell.dayKey];
  const dayPlans = plans.get(cell.dayKey) || [];
  const classes = [
    'cal-day',
    cell.isToday ? 'is-today' : '',
    cell.isFuture ? 'is-future' : '',
    cell.dayKey === selected ? 'is-selected' : '',
    h ? 'has-history' : '',
    dayPlans.length ? 'has-plan' : '',
  ].filter(Boolean).join(' ');
  const bits = [];
  if (h) bits.push(`${pluralize(h.total, 'review')} on ${pluralize(h.unique, 'card')}`);
  else bits.push('no reviews');
  if (dayPlans.length) bits.push(`${pluralize(dayPlans.length, 'planned extra review')}`);
  const aria = `${longDayLabel(cell.dayKey)}: ${bits.join(', ')}`;
  return `
    <button type="button" class="${classes}" data-action="calendar-select-day" data-day="${cell.dayKey}" aria-label="${escapeHtml(aria)}" aria-pressed="${cell.dayKey === selected}">
      <span class="cal-day__num">${cell.day}</span>
      <span class="cal-day__marks">
        ${h ? `<span class="cal-day__history" title="${pluralize(h.total, 'review')}">${h.total}</span>` : ''}
        ${dayPlans.length ? `<span class="cal-day__plan" title="${pluralize(dayPlans.length, 'planned extra review')}">+${dayPlans.length}</span>` : ''}
      </span>
    </button>`;
}

function renderDayHistory(log, selected, h, isToday, isFuture) {
  if (isFuture) {
    return `<p class="cal-empty-note">${icon('calendar', '', 16)} This day is in the future. There is no review history yet — you can plan an extra review below; the algorithm's sessions will run on the day.</p>`;
  }
  if (!h) {
    return `<p class="cal-empty-note">${icon('clock', '', 16)} ${isToday ? 'No cards reviewed yet today.' : 'No reviews recorded on this day.'}</p>`;
  }
  const cards = getDayCards(log, selected);
  const ratings = ['red', 'orange', 'yellow', 'green'].map((rating) => `
    <span class="cal-rating-chip cal-rating-chip--${rating}">
      <span class="cal-rating-chip__dot" aria-hidden="true"></span>${RATING_LABEL[rating]} <b>${h.ratings[rating] || 0}</b>
    </span>`).join('');
  const rows = cards.map((entry) => {
    const card = store.getCard(entry.id);
    const deck = card ? store.getDerived().decks.get(card.deckId) : null;
    const deckPath = deck ? deck.labels.join(' / ') : (card?.deckId || '');
    const front = card ? String(card.front).replace(/\s+/g, ' ').trim() : 'Card removed from the library';
    return `
      <li class="cal-card-item">
        <span class="cal-rate-dot cal-rate-dot--${entry.lastRating}" title="${RATING_LABEL[entry.lastRating] || entry.lastRating}" aria-label="${RATING_LABEL[entry.lastRating] || entry.lastRating}"></span>
        <div class="cal-card-item__copy">
          <p class="cal-card-item__front" title="${escapeHtml(front)}">${escapeHtml(front)}</p>
          <small>${escapeHtml(deckPath)}${entry.count > 1 ? ` · ${entry.count}×` : ''}${entry.lastTime ? ` · ${escapeHtml(timeLabel(entry.lastTime))}` : ''}</small>
        </div>
      </li>`;
  }).join('');
  return `
    <div class="cal-history-summary">
      <div class="cal-history-stat"><strong>${h.total}</strong><span>${h.total === 1 ? 'Review' : 'Reviews'}</span></div>
      <div class="cal-history-stat"><strong>${h.unique}</strong><span>${h.unique === 1 ? 'Card' : 'Cards'}</span></div>
      <div class="cal-rating-chips" aria-label="Ratings given on this day">${ratings}</div>
    </div>
    <div class="cal-card-list-wrap">
      <ul class="cal-card-list" aria-label="Cards reviewed on this day">${rows}</ul>
    </div>`;
}

export function renderCalendar(app) {
  const state = store.getState();
  const derived = store.getDerived();
  const today = derived.today;
  const ui = ensureUi(app, today);
  const monthKey = ui.calendarMonth;
  const selected = ui.calendarDay;
  const history = summarizeHistory(state.reviewLog || []);

  const plansByDay = new Map();
  for (const plan of store.getExtraPlans()) {
    if (!plansByDay.has(plan.date)) plansByDay.set(plan.date, []);
    plansByDay.get(plan.date).push(plan);
  }

  const cells = buildMonthCells(monthKey, today);
  const monthDays = cells.filter(Boolean).map((c) => c.dayKey);
  const monthReviews = monthDays.reduce((sum, d) => sum + (history[d]?.total || 0), 0);
  const activeDays = monthDays.filter((d) => history[d]?.total > 0).length;
  const monthExtras = monthDays.reduce((sum, d) => sum + (plansByDay.get(d)?.length || 0), 0);

  const header = `
    <header class="page-header">
      <div class="page-header__copy">
        <p class="eyebrow">History &amp; planning</p>
        <h1>Calendar</h1>
        <p class="page-sub">See every flashcard you reviewed each day, and plan extra reviews ahead. A planned extra is added on top of the algorithm’s Morning/Evening sessions for that day.</p>
      </div>
    </header>`;

  if (!state.cards.length) {
    return `
      <div class="page calendar-page">
        ${header}
        <section class="empty-state panel">
          <div class="empty-state__art" aria-hidden="true">${icon('calendar', '', 32)}</div>
          <h2>No review history yet</h2>
          <p>Import your Obsidian notes to start reviewing. After your first session, this calendar shows what you did each day; from today or any future day you can also plan extra reviews.</p>
          <div class="empty-state__actions">
            <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 19)} Import flashcards</button>
            <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 19)} Try a sample deck</button>
          </div>
        </section>
      </div>`;
  }

  const selectedHistory = history[selected] || null;
  const selectedPlans = store.getExtraPlansOn(selected);
  const isToday = selected === today;
  const isFuture = selected > today;
  const isPast = selected < today;
  const selectedTag = isToday ? 'Today' : isFuture ? 'Future day' : 'Past day';
  const weekdayHeaders = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    .map((d) => `<span class="cal-weekday" aria-hidden="true">${d}</span>`).join('');
  const gridCells = cells.map((cell) => renderDayCell(cell, selected, history, plansByDay)).join('');

  const plansHtml = selectedPlans.length
    ? selectedPlans.map((plan) => renderExtraPlanRow(plan, { today })).join('')
    : `<p class="cal-empty-note">${icon('info', '', 16)} No extra review planned for this day. The algorithm’s Morning/Evening sessions still run normally.</p>`;
  const addBtn = !isPast
    ? `<button type="button" class="btn btn-secondary btn-sm" data-action="open-extra-plan" data-date="${selected}">${icon('plus', '', 16)} Add extra review</button>`
    : '';

  return `
    <div class="page calendar-page">
      ${header}

      <div class="calendar-layout">
        <section class="panel cal-panel" aria-labelledby="cal-month-title">
          <div class="cal-toolbar">
            <div class="cal-toolbar__copy">
              <h2 id="cal-month-title">${escapeHtml(monthTitle(monthKey))}</h2>
              <p>${pluralize(monthReviews, 'review')} · ${activeDays} active ${activeDays === 1 ? 'day' : 'days'} · ${pluralize(monthExtras, 'extra plan')}</p>
            </div>
            <div class="cal-toolbar__nav" role="group" aria-label="Change month">
              <button type="button" class="icon-btn cal-nav-btn" data-action="calendar-prev-month" aria-label="Previous month" title="Previous month">${icon('arrowLeft', '', 18)}</button>
              <button type="button" class="btn btn-sm btn-secondary cal-today-btn" data-action="calendar-today">Today</button>
              <button type="button" class="icon-btn cal-nav-btn" data-action="calendar-next-month" aria-label="Next month" title="Next month">${icon('arrowRight', '', 18)}</button>
            </div>
          </div>
          <div class="cal-weekdays">${weekdayHeaders}</div>
          <div class="cal-grid" role="group" aria-label="Days of ${escapeHtml(monthTitle(monthKey))}">${gridCells}</div>
          <div class="cal-legend">
            <span><span class="cal-legend__hist">12</span> reviews done</span>
            <span><span class="cal-legend__plan">+1</span> planned extra review</span>
            <span><span class="cal-legend__today"></span> today</span>
          </div>
        </section>

        <section class="panel cal-day-panel" aria-labelledby="cal-selected-title">
          <div class="cal-day-head">
            <div>
              <p class="eyebrow">${selectedTag}</p>
              <h2 id="cal-selected-title">${escapeHtml(longDayLabel(selected))}</h2>
            </div>
            <span class="cal-day-head__tag${isToday ? ' is-today' : isFuture ? ' is-future' : ''}">${escapeHtml(selectedTag)}</span>
          </div>

          <div class="cal-day-block">
            <h3>Flashcards done ${isFuture ? '' : 'this day'}</h3>
            ${renderDayHistory(state.reviewLog || [], selected, selectedHistory, isToday, isFuture)}
          </div>

          <div class="cal-day-block cal-day-block--plans">
            <div class="cal-day-block__head">
              <div>
                <h3>Extra reviews planned</h3>
                <p>Added on top of the algorithmic sessions for this day; due dates only change when you rate the cards.</p>
              </div>
              ${addBtn}
            </div>
            <div class="extra-plan-list">${plansHtml}</div>
          </div>
        </section>
      </div>
    </div>`;
}
