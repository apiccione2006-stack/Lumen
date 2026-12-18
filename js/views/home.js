/**
 * views/home.js — dashboard with zero-click Morning/Evening quick launch.
 */

import * as store from '../store.js';
import { icon, brandMark } from '../icons.js';
import { renderExtraPlanRow } from '../extraPlanUi.js';
import { getMorningAllowance } from '../studyLimits.js';
import { loadResumeSnapshot, clearResumeSnapshot } from '../sessionResume.js';
import { escapeHtml, formatLongDate, greetingForHour, hashString, pluralize } from '../utils.js';

function resumeInfo() {
  const snap = loadResumeSnapshot();
  if (!snap) return null;
  if (!snap.stats || !(Number(snap.stats.totalRatings) > 0)) { clearResumeSnapshot(); return null; }
  const queue = (snap.queue || []).filter((id) => !!store.getCard(id));
  if (!queue.length) { clearResumeSnapshot(); return null; }
  if (snap.kind === 'extra') {
    const plan = store.getExtraPlan(snap.opts?.planId);
    if (!plan || plan.deletedAt || plan.doneAt) { clearResumeSnapshot(); return null; }
  }
  return { title: snap.title || 'Study session', ratings: Number(snap.stats.totalRatings) || 0, remaining: queue.length };
}

function quickCard({ queue, summary, totalCards, allowance = null, potentialNew = summary.new }) {
  const isMorning = queue === 'morning';
  let number = summary.toReview;
  let unit;
  let detail;

  if (isMorning) {
    // Morning never auto-includes new cards: Red retries (if any) are the
    // fixed count, and the user chooses which subjects add new cards.
    const red = summary.due;
    const fresh = summary.new;
    const later = summary.future || 0;
    const redUnit = red === 1 ? 'Red card to retry' : 'Red cards to retry';
    if (!totalCards) {
      number = 0;
      unit = 'cards to learn or retry';
      detail = 'New cards & Red retries';
    } else if (allowance?.paused) {
      number = red;
      unit = red > 0 ? redUnit : 'new cards paused';
      detail = red > 0
        ? `Always included · new cards paused in Settings`
        : 'New cards are paused · resume them in Settings';
    } else if (allowance && allowance.limit > 0 && allowance.remaining === 0 && potentialNew > 0) {
      number = red;
      unit = red > 0 ? redUnit : 'daily limit reached';
      detail = red > 0
        ? `Always included · daily new limit reached (${allowance.used}/${allowance.limit})`
        : `Daily new limit reached (${allowance.used}/${allowance.limit}) · new cards return tomorrow`;
    } else if (red > 0) {
      number = red;
      unit = redUnit;
      detail = fresh > 0
        ? `Always included · choose subjects for ${pluralize(fresh, 'new card')}`
        : `Always included${later > 0 ? ` · ${pluralize(later, 'more retry')} later` : ' · no new cards waiting'}`;
    } else if (fresh > 0) {
      number = fresh;
      unit = fresh === 1 ? 'new card available' : 'new cards available';
      detail = allowance && allowance.limit > 0
        ? `Choose subjects · ${allowance.remaining} left today (limit ${allowance.limit}/day)`
        : 'Choose the subjects you want to add';
    } else {
      number = 0;
      unit = 'no Red retries due';
      detail = later > 0
        ? `${pluralize(later, 'Red card')} scheduled for a later morning`
        : 'No Red retries or new cards right now';
    }
  } else {
    unit = number === 1 ? 'known card to review' : 'known cards to review';
    if (!totalCards) detail = 'Known cards due for review';
    else if (!summary.total) detail = 'No known cards yet';
    else if (number === 0) detail = `All caught up · ${summary.total} known cards`;
    else detail = `${summary.due} due · ${summary.total} known cards`;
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
        <span class="quick-card__number">${number}</span>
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
        <p>Import Markdown notes from Obsidian and Lumen turns <code>?</code> and <code>::</code> cards into a touch-first review app with adaptive 4-color scheduling, smart Morning &amp; Evening sessions, a review Calendar with extra planning, folder grouping, and offline support.</p>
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
          <div><strong>One deck, two smart sessions</strong><p><b>Morning</b> always retries Red cards and lets you choose which subjects add their new cards. <b>Evening</b> reviews only the cards you already know (Orange, Yellow, Green).</p></div>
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
  const allowance = getMorningAllowance(derived.today);
  const morningPotential = store.getQueueSummary('morning');
  const morning = allowance.remaining === null ? morningPotential : store.getQueueSummary('morning', { newCardLimit: allowance.remaining });
  const evening = store.getQueueSummary('evening');
  const resolvedTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const totalCards = state.cards.length;
  const roots = derived.rootIds.map((id) => derived.decks.get(id)).filter(Boolean);
  const pending = morning.toReview + evening.toReview;
  const todayPlans = store.getExtraPlansOn(derived.today);
  const pendingExtras = todayPlans.filter((plan) => !plan.doneAt).length;
  const resume = totalCards ? resumeInfo() : null;

  let subline;
  if (!totalCards) subline = 'Turn your Obsidian notes into quick daily reviews.';
  else if (pending > 0 && pendingExtras > 0) subline = 'Your smart sessions and planned extras are ready.';
  else if (pendingExtras > 0) subline = 'You have extra reviews planned for today.';
  else if (pending > 0) subline = 'Your smart sessions are ready. Pick one and begin.';
  else subline = 'Everything due is caught up.';

  const streakPill = stats.streak > 0
    ? `<span class="streak-pill">${icon('flame', '', 14)} ${stats.streak}-day streak</span>`
    : '';

  const resumeCard = resume ? `
    <section class="resume-banner panel" aria-labelledby="resume-title">
      <span class="resume-banner__icon" aria-hidden="true">${icon('rotateCcw', '', 21)}</span>
      <div class="resume-banner__copy">
        <strong id="resume-title">Resume ${escapeHtml(resume.title)}</strong>
        <p>${pluralize(resume.ratings, 'rating')} done · ${pluralize(resume.remaining, 'card')} left in this unfinished session.</p>
      </div>
      <div class="resume-banner__actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="resume-session">${icon('play', '', 15)} Resume</button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="discard-resume">Discard</button>
      </div>
    </section>` : '';

  const extrasToday = totalCards && todayPlans.length ? `
    <section class="home-extras panel" aria-labelledby="home-extras-title">
      <div class="section-head">
        <div>
          <h2 id="home-extras-title">Extra reviews planned today</h2>
          <p>Added alongside your algorithmic Morning and Evening sessions.</p>
        </div>
        <button type="button" class="link-btn" data-action="navigate" data-tab="calendar">Calendar ${icon('chevronRight', '', 17)}</button>
      </div>
      <div class="extra-plan-list">${todayPlans.map((plan) => renderExtraPlanRow(plan, { today: derived.today })).join('')}</div>
    </section>` : '';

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

      ${resumeCard}

      <section class="quick-grid" aria-label="Quick launch study sessions">
        ${quickCard({ queue: 'morning', summary: morning, totalCards, allowance, potentialNew: morningPotential.new })}
        ${quickCard({ queue: 'evening', summary: evening, totalCards })}
      </section>

      ${extrasToday}

      ${dashboard}
    </div>`;
}
