/**
 * views/home.js — dashboard with zero-click Morning/Evening quick launch.
 */

import * as store from '../store.js';
import { icon, brandMark } from '../icons.js';
import { escapeHtml, formatLongDate, greetingForHour, hashString } from '../utils.js';

function quickCard({ queue, summary, totalCards }) {
  const isMorning = queue === 'morning';
  const toReview = summary.toReview;

  let unit;
  if (isMorning) unit = toReview === 1 ? 'card to learn or retry' : 'cards to learn or retry';
  else unit = toReview === 1 ? 'known card to review' : 'known cards to review';

  let detail;
  if (!totalCards) detail = isMorning ? 'New cards & Red retries' : 'Known cards due for review';
  else if (!summary.total) detail = isMorning ? 'No new or Red cards right now' : 'No known cards yet';
  else if (toReview === 0) {
    detail = isMorning
      ? `No new cards or Red retries due · ${summary.total} later`
      : `All caught up · ${summary.total} known cards`;
  } else if (isMorning) {
    const parts = [];
    if (summary.new) parts.push(`${summary.new} new`);
    if (summary.due) parts.push(`${summary.due} Red to retry`);
    detail = parts.join(' · ');
  } else {
    detail = `${summary.due} due · ${summary.total} known cards`;
  }

  const aria = `${isMorning ? 'Morning' : 'Evening'} Session. ${detail}. Start now.`;

  return `
    <button type="button" class="quick-card quick-card--${queue}" data-action="start-queue" data-queue="${queue}" aria-label="${escapeHtml(aria)}">
      <span class="quick-card__decor" aria-hidden="true"></span>
      <span class="quick-card__top">
        <span class="quick-card__icon">${icon(isMorning ? 'sun' : 'moon', '', 27)}</span>
        <span class="quick-card__label">${isMorning ? 'Morning Session' : 'Evening Session'}</span>
        <span class="quick-card__go" aria-hidden="true">${icon('arrowRight', '', 20)}</span>
      </span>
      <span class="quick-card__main">
        <span class="quick-card__number">${toReview}</span>
        <span class="quick-card__unit">${unit}</span>
      </span>
      <span class="quick-card__detail">${escapeHtml(detail)}</span>
    </button>`;
}

function courseRow(deck, index) {
  const tone = (hashString(deck.id) + index) % 6;
  return `
    <div class="course-row">
      <button type="button" class="course-row__main" data-action="open-deck" data-deck="${escapeHtml(deck.id)}">
        <span class="deck-badge deck-badge--tone-${tone}" aria-hidden="true">${icon('layers', '', 21)}</span>
        <span class="course-row__info">
          <strong class="course-row__name">${escapeHtml(deck.name)}</strong>
          <small class="course-row__meta">
            <span class="${deck.due ? 'is-due' : ''}">${deck.due} due</span>
            <span>${deck.new} new</span>
            <span>${deck.total} cards</span>
          </small>
        </span>
      </button>
      <button type="button" class="course-row__play" data-action="start-deck" data-deck="${escapeHtml(deck.id)}" aria-label="Review ${escapeHtml(deck.name)}">
        ${icon('play', '', 18)}
      </button>
    </div>`;
}

function welcomeBlock() {
  return `
    <section class="welcome-card" aria-labelledby="welcome-title">
      <div class="welcome-card__copy">
        <span class="eyebrow">Your Obsidian companion</span>
        <h2 id="welcome-title">Bring your notes.<br>Keep the flow.</h2>
        <p>Import Markdown notes from Obsidian and Lumen turns <code>?</code> and <code>::</code> cards into a touch-first review app with adaptive 4-color scheduling, smart Morning &amp; Evening sessions, folder grouping, and offline support.</p>
        <div class="welcome-card__actions">
          <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 20)} Import flashcards</button>
          <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 20)} Try a sample deck</button>
        </div>
      </div>
      <div class="welcome-steps" aria-label="How it works">
        <div class="welcome-step">
          <span class="welcome-step__num">1</span>
          <div><strong>Import your notes</strong><p>Pick <code>.md</code> files or paste Markdown. Deck tags and folders become your deck tree automatically.</p></div>
        </div>
        <div class="welcome-step">
          <span class="welcome-step__num">2</span>
          <div><strong>One deck, two smart sessions</strong><p><b>Morning</b> teaches new cards and retries Red ones. <b>Evening</b> reviews only the cards you already know (Orange, Yellow, Green).</p></div>
        </div>
        <div class="welcome-step">
          <span class="welcome-step__num">3</span>
          <div><strong>Folders stay grouped</strong><p>Tap to flip, then rate Red, Orange, Yellow, or Green. Subjects are never mixed; open the folder button in a session to pick sub-folders or shuffle inside one subject.</p></div>
        </div>
      </div>
    </section>`;
}

export function renderHome() {
  const state = store.getState();
  const derived = store.getDerived();
  const stats = store.getTodayStats();
  const morning = store.getQueueSummary('morning');
  const evening = store.getQueueSummary('evening');
  const resolvedTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const totalCards = state.cards.length;
  const roots = derived.rootIds.map((id) => derived.decks.get(id)).filter(Boolean);
  const pending = morning.toReview + evening.toReview;

  let subline;
  if (!totalCards) subline = 'Turn your Obsidian notes into quick daily reviews.';
  else if (pending > 0) subline = 'Your smart sessions are ready. Pick one and begin.';
  else subline = 'Everything due is caught up.';

  const streakPill = stats.streak > 0
    ? `<span class="streak-pill">${icon('flame', '', 14)} ${stats.streak}-day streak</span>`
    : '';

  const dashboard = totalCards > 0 ? `
    <section class="today-strip" aria-label="Today at a glance">
      <div class="today-stat">
        <span class="today-stat__value">${stats.reviewedToday}</span>
        <span class="today-stat__label">Reviewed today</span>
      </div>
      <div class="today-stat">
        <span class="today-stat__value">${stats.due}</span>
        <span class="today-stat__label">Due across decks</span>
      </div>
      <div class="today-stat">
        <span class="today-stat__value">${stats.new}</span>
        <span class="today-stat__label">New to learn</span>
      </div>
    </section>
    <section class="home-section" aria-labelledby="home-decks-title">
      <div class="section-head">
        <div>
          <h2 id="home-decks-title">Your decks</h2>
          <p>${roots.length === 1 ? '1 top-level deck' : `${roots.length} top-level decks`} · ${totalCards} cards</p>
        </div>
        <button type="button" class="link-btn" data-action="navigate" data-tab="decks">See all ${icon('chevronRight', '', 17)}</button>
      </div>
      <div class="course-list">
        ${roots.slice(0, 6).map(courseRow).join('')}
      </div>
    </section>` : welcomeBlock();

  return `
    <div class="page home">
      <header class="home-header">
        <div class="home-topbar">
          <div class="brand">${brandMark()}<span class="brand__word">Lumen</span></div>
          <div class="home-tools">
            <button type="button" class="icon-btn icon-btn--surface" data-action="toggle-theme" aria-label="${resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}" title="Toggle appearance">${icon(resolvedTheme === 'dark' ? 'sun' : 'moon', '', 20)}</button>
            <button type="button" class="icon-btn icon-btn--surface" data-action="open-import" aria-label="Import flashcards" title="Import flashcards">${icon('plus', '', 21)}</button>
          </div>
        </div>
        <div class="home-hero">
          <p class="home-date">${escapeHtml(formatLongDate(new Date()))}${streakPill}</p>
          <h1 class="home-greeting">${greetingForHour()}.</h1>
          <p class="home-sub">${subline}</p>
        </div>
      </header>

      <section class="quick-grid" aria-label="Quick launch study sessions">
        ${quickCard({ queue: 'morning', summary: morning, totalCards })}
        ${quickCard({ queue: 'evening', summary: evening, totalCards })}
      </section>

      ${dashboard}
    </div>`;
}
