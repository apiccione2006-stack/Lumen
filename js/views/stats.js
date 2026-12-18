/**
 * views/stats.js — retention, mastery and workload forecast.
 */

import * as store from '../store.js';
import { icon } from '../icons.js';
import { addDays } from '../scheduler.js';
import { buildForecast, forecastWindow, masteryCounts, summarizeLog } from '../statsModel.js';
import { escapeHtml, pluralize } from '../utils.js';

function pct(value) {
  const n = Math.max(0, Math.min(1, Number(value) || 0));
  return `${Math.round(n * 100)}%`;
}

function weekdayShort(dayKey) {
  const [y, m, d] = String(dayKey || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date(y, m - 1, d, 12));
  } catch (err) { return ''; }
}

function dayNumber(dayKey) {
  const parts = String(dayKey || '').split('-');
  return parts[2] ? String(Number(parts[2])) : '';
}

function ratingBar(label, count, total, tone) {
  const width = total ? Math.max(2, Math.round((count / total) * 100)) : 0;
  return `
    <div class="rating-dist-row">
      <span class="rating-dist-row__label"><span class="cal-rate-dot cal-rate-dot--${tone}"></span>${label}</span>
      <span class="rating-dist-row__track"><span class="rating-dist-row__fill rating-dist-row__fill--${tone}" style="width:${width}%"></span></span>
      <span class="rating-dist-row__value">${count} <small>${total ? pct(count / total) : '0%'}</small></span>
    </div>`;
}

export function renderStats(app) {
  const state = store.getState();
  const derived = store.getDerived();
  const today = derived.today;
  const log = state.reviewLog || [];
  const activeCards = store.getActiveCards();
  const allCards = state.cards;
  const todayStats = store.getTodayStats();

  const header = `
    <header class="page-header">
      <div class="page-header__copy">
        <p class="eyebrow">Progress</p>
        <h1>Statistics &amp; forecast</h1>
        <p class="page-sub">Your retention, card mastery and scheduled workload for the coming days — computed locally from your review history.</p>
      </div>
      ${allCards.length ? `<div class="page-actions"><button type="button" class="btn btn-secondary" data-action="navigate" data-tab="cards">${icon('search', '', 17)} Browse cards</button></div>` : ''}
    </header>`;

  if (!allCards.length) {
    return `
      <div class="page stats-page">
        ${header}
        <section class="empty-state panel">
          <div class="empty-state__art" aria-hidden="true">${icon('barChart', '', 32)}</div>
          <h2>No statistics yet</h2>
          <p>Import your notes and complete a few reviews: Lumen will show retention, mastery and the workload forecast here automatically.</p>
          <div class="empty-state__actions">
            <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 19)} Import flashcards</button>
            <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 19)} Try a sample deck</button>
          </div>
        </section>
      </div>`;
  }

  const since30 = addDays(today, -29);
  const last30 = summarizeLog(log, { since: since30 });
  const allTime = summarizeLog(log);
  const forecast7 = buildForecast(activeCards, today, 7);
  const window30 = forecastWindow(activeCards, today, 30);
  const mastery = masteryCounts(activeCards, today);
  const suspendedCount = allCards.filter((c) => store.isCardSuspended(c)).length;
  const pausedCount = allCards.filter((c) => !store.isCardSuspended(c) && store.isDeckPaused(c.deckId)).length;
  const pausedSubjects = derived.rootIds.filter((id) => store.isDeckPaused(id)).map((id) => derived.decks.get(id)?.name || id);
  const maxForecast = Math.max(1, ...forecast7.days.map((d) => d.count));
  const masteryBase = Math.max(1, mastery.new + mastery.learning + mastery.known + mastery.suspended + pausedCount);

  const forecastBars = forecast7.days.map((bucket, index) => {
    const height = bucket.count ? Math.max(6, Math.round((bucket.count / maxForecast) * 100)) : 2;
    const label = index === 0 ? 'Today' : weekdayShort(bucket.date);
    return `
      <div class="forecast-col${index === 0 ? ' is-today' : ''}" title="${escapeHtml(bucket.date)}: ${pluralize(bucket.count, 'scheduled review')}">
        <span class="forecast-col__count">${bucket.count}</span>
        <span class="forecast-col__track"><span class="forecast-col__bar" style="height:${height}%"></span></span>
        <span class="forecast-col__label">${escapeHtml(label)}<small>${escapeHtml(dayNumber(bucket.date))}</small></span>
      </div>`;
  }).join('');

  // Retention by subject from the review log (cards are resolved to current subjects).
  const subjectAgg = new Map();
  for (const id of derived.rootIds) {
    subjectAgg.set(id, { id, name: derived.decks.get(id)?.name || id, total: 0, success: 0, red: 0 });
  }
  for (const entry of log) {
    const card = entry?.c ? store.getCard(entry.c) : null;
    if (!card) continue;
    const rootId = card.deckId.split('/')[0];
    if (!subjectAgg.has(rootId)) subjectAgg.set(rootId, { id: rootId, name: derived.decks.get(rootId)?.name || rootId, total: 0, success: 0, red: 0 });
    const row = subjectAgg.get(rootId);
    row.total += 1;
    if (entry.r === 'red') row.red += 1;
    else row.success += 1;
  }
  const subjectRows = [...subjectAgg.values()]
    .filter((row) => row.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const subjectsHtml = subjectRows.length ? subjectRows.map((row) => {
    const rate = row.success / row.total;
    return `
      <div class="subject-retention-row">
        <div class="subject-retention-row__head">
          <strong>${escapeHtml(row.name)}</strong>
          <span>${pluralize(row.total, 'review')} · <b>${pct(rate)}</b> recalled · ${row.red} Red</span>
        </div>
        <div class="subject-retention-row__track" role="img" aria-label="${escapeHtml(row.name)}: ${pct(rate)} recalled across ${pluralize(row.total, 'review')}">
          <span class="subject-retention-row__fill" style="width:${Math.max(2, Math.round(rate * 100))}%"></span>
        </div>
      </div>`;
  }).join('') : `<p class="cal-empty-note">${icon('info', '', 16)} No reviews recorded yet. Complete a session to see retention by subject.</p>`;

  const distribution = `
    <section class="panel stats-panel" aria-labelledby="stats-ratings-title">
      <div class="panel-head">
        <div>
          <h2 id="stats-ratings-title">Rating distribution</h2>
          <p>All recorded reviews (up to the latest 5,000) · ${pluralize(allTime.total, 'review')} across ${pluralize(allTime.activeDays, 'active day')}.</p>
        </div>
      </div>
      <div class="rating-dist">
        ${ratingBar('Red', allTime.ratings.red, allTime.total, 'red')}
        ${ratingBar('Orange', allTime.ratings.orange, allTime.total, 'orange')}
        ${ratingBar('Yellow', allTime.ratings.yellow, allTime.total, 'yellow')}
        ${ratingBar('Green', allTime.ratings.green, allTime.total, 'green')}
      </div>
      <div class="stats-callout">
        <strong>${allTime.total ? pct(allTime.retention) : '—'}</strong>
        <span>recall rate overall · Red ${allTime.total ? pct(allTime.redRate) : '—'}</span>
      </div>
    </section>`;

  return `
    <div class="page stats-page">
      ${header}

      <section class="stats-kpis" aria-label="Key statistics">
        <div class="stats-kpi panel">
          <span class="stats-kpi__icon stats-kpi__icon--brand" aria-hidden="true">${icon('flame', '', 19)}</span>
          <strong>${todayStats.streak}</strong>
          <span>day streak</span>
          <small>${todayStats.reviewedToday} card${todayStats.reviewedToday === 1 ? '' : 's'} reviewed today</small>
        </div>
        <div class="stats-kpi panel">
          <span class="stats-kpi__icon stats-kpi__icon--success" aria-hidden="true">${icon('circleCheck', '', 19)}</span>
          <strong>${last30.total ? pct(last30.retention) : '—'}</strong>
          <span>30-day recall</span>
          <small>${pluralize(last30.total, 'review')} in the last 30 days</small>
        </div>
        <div class="stats-kpi panel">
          <span class="stats-kpi__icon stats-kpi__icon--due" aria-hidden="true">${icon('clock', '', 19)}</span>
          <strong>${window30.scheduledTotal}</strong>
          <span>scheduled in 30 days</span>
          <small>${forecast7.overdue ? `${pluralize(forecast7.overdue, 'overdue card')} in today’s count` : 'Nothing overdue'}</small>
        </div>
        <div class="stats-kpi panel">
          <span class="stats-kpi__icon stats-kpi__icon--brand" aria-hidden="true">${icon('layers', '', 19)}</span>
          <strong>${mastery.known}<small> / ${allCards.length}</small></strong>
          <span>known cards</span>
          <small>${mastery.new} new · ${mastery.learning} learning</small>
        </div>
      </section>

      <section class="panel stats-panel stats-forecast" aria-labelledby="stats-forecast-title">
        <div class="panel-head">
          <div>
            <h2 id="stats-forecast-title">Workload forecast</h2>
            <p>Scheduled reviews already due or coming from current intervals (new cards excluded — they are always optional in Morning). Today includes overdue cards.</p>
          </div>
        </div>
        <div class="forecast-chart" role="img" aria-label="Scheduled reviews for the next 7 days: ${forecast7.days.map((d) => d.count).join(', ')}">${forecastBars}</div>
        <div class="forecast-summary">
          <span>${icon('calendar', '', 16)} Next 30 days: <b>${pluralize(window30.scheduledTotal, 'scheduled review')}</b></span>
          <span>Peak: <b>${window30.peak.count} on ${escapeHtml(window30.peak.date)}</b></span>
          <span>Average: <b>${window30.averagePerDay.toFixed(1)}/day</b></span>
        </div>
      </section>

      <div class="stats-grid">
        <section class="panel stats-panel" aria-labelledby="stats-mastery-title">
          <div class="panel-head">
            <div>
              <h2 id="stats-mastery-title">Card mastery</h2>
              <p>${pluralize(allCards.length, 'card')} in your library${suspendedCount || pausedCount ? ` · ${suspendedCount} suspended${pausedCount ? ` · ${pausedCount} in paused folders` : ''}` : ''}.</p>
            </div>
          </div>
          <div class="mastery-bar" role="img" aria-label="Mastery: ${mastery.new} new, ${mastery.learning} learning, ${mastery.known} known${suspendedCount + pausedCount ? `, ${suspendedCount + pausedCount} paused/suspended` : ''}">
            ${mastery.new ? `<span class="mastery-bar__seg mastery-bar__seg--new" style="width:${(mastery.new / masteryBase) * 100}%"></span>` : ''}
            ${mastery.learning ? `<span class="mastery-bar__seg mastery-bar__seg--learning" style="width:${(mastery.learning / masteryBase) * 100}%"></span>` : ''}
            ${mastery.known ? `<span class="mastery-bar__seg mastery-bar__seg--known" style="width:${(mastery.known / masteryBase) * 100}%"></span>` : ''}
            ${(mastery.suspended + pausedCount) ? `<span class="mastery-bar__seg mastery-bar__seg--paused" style="width:${((mastery.suspended + pausedCount) / masteryBase) * 100}%"></span>` : ''}
          </div>
          <div class="mastery-legend">
            <span><i class="mastery-dot mastery-dot--new"></i><b>${mastery.new}</b> New</span>
            <span><i class="mastery-dot mastery-dot--learning"></i><b>${mastery.learning}</b> Learning / Red</span>
            <span><i class="mastery-dot mastery-dot--known"></i><b>${mastery.known}</b> Known</span>
            <span><i class="mastery-dot mastery-dot--paused"></i><b>${mastery.suspended + pausedCount}</b> Suspended / paused</span>
          </div>
          <p class="stats-note">${icon('info', '', 15)} ${mastery.due} active ${mastery.due === 1 ? 'card is' : 'cards are'} due now${pausedSubjects.length ? ` · paused subjects: ${escapeHtml(pausedSubjects.join(', '))}` : ''}.</p>
        </section>

        ${distribution}

        <section class="panel stats-panel stats-subjects" aria-labelledby="stats-subjects-title">
          <div class="panel-head">
            <div>
              <h2 id="stats-subjects-title">Retention by subject</h2>
              <p>Share of reviews rated Orange, Yellow or Green (not Red), all recorded history.</p>
            </div>
          </div>
          <div class="subject-retention-list">${subjectsHtml}</div>
        </section>
      </div>

      <p class="plan-footnote">${icon('info', '', 14)} Forecast counts cards with a scheduled due date based on their current intervals; future ratings are not predicted. For card management, search and suspension open <b>Browse cards</b>.</p>
    </div>`;
}
