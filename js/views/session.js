/**
 * views/session.js — the distraction-free study screen.
 *
 * Owns the “session runtime” (remaining queue, flip state, swipe gesture,
 * progress and summary). Card scheduling lives in store/scheduler; this file
 * only decides which card comes next and how the session feels.
 *
 * Four-color ratings (worst → best):
 *   Red    Forgot / Complete blank  → pushed to an Evening session
 *   Orange Hard / Barely knew it    → seed 1 day
 *   Yellow Almost / Minor error     → seed 2 days
 *   Green  Perfect / Recalled fully → seed 4 days
 *
 * Gestures: tap card to flip; swipe left = Red, down = Orange, right = Yellow,
 * up = Green (vertical swipes are disabled on long answers so scrolling wins).
 * Every card is rated exactly once per session; Red never re-enters the
 * current session — it is scheduled into Evening by the store.
 */

import * as store from '../store.js';
import { renderMarkdown } from '../markdown.js';
import { RATINGS, dayKey, previewIntervals, daysBetween } from '../scheduler.js';
import { icon } from '../icons.js';
import { escapeHtml, pluralize, formatRelativeDay, cx } from '../utils.js';

const RATING_META = {
  red: {
    color: 'Red', label: 'Forgot', desc: 'Complete blank', icon: 'arrowLeft',
    leave: 'is-leaving-left', aria: 'Red — Complete Blank / Forgot',
  },
  orange: {
    color: 'Orange', label: 'Hard', desc: 'Barely knew it', icon: 'arrowDown',
    leave: 'is-leaving-down', aria: 'Orange — Hard / Barely Knew It',
  },
  yellow: {
    color: 'Yellow', label: 'Almost', desc: 'Minor error', icon: 'arrowRight',
    leave: 'is-leaving-right', aria: 'Yellow — Almost / Minor Error',
  },
  green: {
    color: 'Green', label: 'Perfect', desc: 'Recalled fully', icon: 'arrowUp',
    leave: 'is-leaving-up', aria: 'Green — Perfect',
  },
};

const QUEUE_LABEL = { morning: 'Morning', evening: 'Evening' };

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  if (m > 0) return `${m}:${String(s).padStart(2, '0')}`;
  return `${s}s`;
}

function prefersReducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (err) { return false; }
}

function announce(message) {
  const live = document.getElementById('sr-live');
  if (live) live.textContent = message;
}

export class SessionController {
  constructor(app) {
    this.app = app;
    this.root = document.getElementById('session-root');
    this.active = false;
    this.opts = null;
    this.kind = 'decks';
    this.mode = 'cards'; // cards | empty | finish
    this.queue = [];
    this.initialCount = 0;
    this.currentId = null;
    this.flipped = false;
    this.busy = false;
    this.title = 'Review';
    this.subtitle = '';
    this.planInfo = null;
    this.includeAll = false;
    this.stats = null;
    this.drag = null;
    this.backScrollable = false;
    this.suppressClickUntil = 0;
    this._timer = null;
    this._ro = null;
    this._returnTab = 'home';

    // Delegated listeners survive every re-render of the session root.
    this.root.addEventListener('click', (event) => this._onClick(event));
    this.root.addEventListener('pointerdown', (event) => this._onPointerDown(event));
    this.root.addEventListener('pointermove', (event) => this._onPointerMove(event));
    this.root.addEventListener('pointerup', (event) => this._onPointerUp(event));
    this.root.addEventListener('pointercancel', (event) => this._onPointerCancel(event));
    document.addEventListener('keydown', (event) => this._onKeyDown(event));
  }

  /* --------------------------------- open --------------------------------- */

  open(opts = {}) {
    this._resetRuntime();
    const kind = ['morning', 'evening', 'decks'].includes(opts.kind) ? opts.kind : 'decks';
    const includeAll = !!opts.includeAll;
    const plan = kind === 'morning' || kind === 'evening'
      ? store.getQueueSession(kind, { includeAll })
      : store.getDecksSession(opts.deckIds || [], { includeAll });

    this.active = true;
    this.opts = { ...opts, kind, includeAll };
    this.kind = kind;
    this.includeAll = includeAll;
    this.planInfo = plan;
    this._returnTab = this.app.ui.tab || 'home';
    this.queue = plan.ids.slice();
    this.initialCount = plan.ids.length;
    this.currentId = null;
    this.flipped = false;
    this.busy = false;
    this.drag = null;
    this.backScrollable = false;
    this.suppressClickUntil = 0;

    // Titles and context line.
    if (kind === 'morning' || kind === 'evening') {
      this.title = `${QUEUE_LABEL[kind]} Session`;
      this.subtitle = includeAll ? 'Study ahead' : `${QUEUE_LABEL[kind]} queue`;
    } else {
      const derived = store.getDerived();
      const ids = [...new Set(opts.deckIds || [])].filter((id) => derived.decks.has(id));
      if (ids.length === 1) {
        const deck = derived.decks.get(ids[0]);
        this.title = deck.name;
        const parents = deck.labels.slice(0, -1).join(' / ');
        this.subtitle = includeAll ? 'Study ahead' : (parents || 'Deck review');
      } else {
        this.title = 'Combined Review';
        this.subtitle = includeAll ? 'Study ahead' : `${pluralize(ids.length, 'deck')} combined`;
      }
    }

    this.stats = {
      ratings: { red: 0, orange: 0, yellow: 0, green: 0 },
      totalRatings: 0,
      startedAt: Date.now(),
      endedAt: 0,
    };

    document.body.classList.add('session-active');
    document.documentElement.classList.add('session-active');
    this.root.className = `session session--${kind}`;
    this.root.dataset.kind = kind;
    this.app.setChromeColor(kind === 'evening' ? '#090B1A' : kind === 'morning' ? '#FFF8EC' : null);

    if (!this.queue.length) {
      this._renderEmpty();
      return;
    }
    this.mode = 'cards';
    this._renderShell();
    this.renderCurrent({ animateIn: true });
  }

  /* -------------------------------- runtime ------------------------------- */

  _resetRuntime() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    if (this.drag) {
      const cardEl = this.drag.cardEl;
      if (cardEl && cardEl.isConnected) this._clearDragVisual(cardEl);
      this.drag = null;
    }
    this.busy = false;
  }

  _setKindClasses() {
    this.root.className = cx('session', `session--${this.kind}`, this.mode === 'cards' && this.flipped ? 'is-flipped' : '');
  }

  _shellHtml({ showProgress = true } = {}) {
    return `
      <div class="session-inner">
        <header class="session-top">
          <button type="button" class="session-close" data-session-action="exit" aria-label="End session">${icon('x', '', 21)}</button>
          <div class="session-heading">
            <span class="session-title" id="session-title">${escapeHtml(this.title)}</span>
            <span class="session-sub" id="session-sub">${escapeHtml(this.subtitle)}</span>
          </div>
          <span class="session-count" id="session-count" aria-live="off">${showProgress ? `1 / ${this.initialCount}` : ''}</span>
        </header>
        ${showProgress ? `
        <div class="session-progress" id="session-progress" role="progressbar" aria-label="Cards completed" aria-valuemin="0" aria-valuemax="${this.initialCount}" aria-valuenow="0">
          <div class="session-progress__fill" id="session-progress-fill"></div>
        </div>` : ''}
        <main class="session-stage" id="session-stage"></main>
        <footer class="session-bottom" id="session-bottom"></footer>
      </div>`;
  }

  _renderShell() {
    this.root.innerHTML = this._shellHtml({ showProgress: true });
  }

  /* ------------------------------ current card ----------------------------- */

  _ratingButton(rating, preview) {
    const meta = RATING_META[rating];
    const aria = `${meta.aria}. Next review: ${preview}.`;
    return `
      <button type="button" class="rate-btn rate-btn--${rating}" data-session-action="rate" data-rating="${rating}" disabled aria-label="${escapeHtml(aria)}">
        <span class="rate-btn__head"><span class="rate-btn__dot" aria-hidden="true"></span><span class="rate-btn__name">${meta.label}</span></span>
        <span class="rate-btn__desc">${meta.desc}</span>
        <span class="rate-btn__preview">${icon('clock', '', 12)}<span>${escapeHtml(preview)}</span></span>
      </button>`;
  }

  renderCurrent({ animateIn = true } = {}) {
    this.mode = 'cards';
    this.busy = false;
    this.flipped = false;
    this.drag = null;
    this.root.innerHTML = this._shellHtml({ showProgress: true });
    this._setKindClasses();

    // Skip cards that disappeared unexpectedly (e.g. data replaced elsewhere).
    while (this.queue.length && !store.getCard(this.queue[0])) this.queue.shift();
    if (!this.queue.length) { this._finish(); return; }

    const id = this.queue[0];
    this.currentId = id;
    const card = store.getCard(id);
    const derived = store.getDerived();
    const deck = derived.decks.get(card.deckId);
    const deckName = deck?.name || card.deckId;
    const deckPath = deck?.labels.join(' / ') || card.deckId;

    // Live previews reflect this card's ease, streak, deck tuning AND session
    // type (Red says "Tonight" in Morning, "Tomorrow evening" in Evening).
    const now = new Date();
    const previewCtx = {
      today: dayKey(now),
      now,
      sessionKind: this.kind,
      tuning: store.getDeckTuning(card.deckId),
    };
    const previews = previewIntervals(card.srs, previewCtx);

    const frontHtml = renderMarkdown(card.front);
    const backHtml = renderMarkdown(card.back);
    const pill = `<span class="card-deck-pill" title="${escapeHtml(deckPath)}">${icon('layers', '', 14)}<span>${escapeHtml(deckName)}</span></span>`;

    const stage = this.root.querySelector('#session-stage');
    const bottom = this.root.querySelector('#session-bottom');
    stage.innerHTML = `
      <div class="flashcard-stage${animateIn ? ' is-entering' : ''}" id="flashcard-stage">
        <div class="swipe-overlay" id="swipe-overlay" aria-hidden="true">
          <span class="swipe-badge" id="swipe-badge"></span>
        </div>
        <article class="flashcard" id="flashcard" role="button" tabindex="0" aria-label="Flashcard. Tap to reveal the answer." aria-expanded="false">
          <div class="flashcard-inner">
            <section class="flashcard-face flashcard-face--front" id="card-front">
              <div class="face-head">${pill}<span class="face-label">Question</span></div>
              <div class="card-scroll md-body md-body--front"><div class="card-content">${frontHtml}</div></div>
            </section>
            <section class="flashcard-face flashcard-face--back" id="card-back" aria-hidden="true">
              <div class="face-head">${pill}<span class="face-label">Answer</span></div>
              <div class="card-scroll md-body md-body--back" id="card-back-scroll"><div class="card-content">${backHtml}</div></div>
            </section>
          </div>
        </article>
      </div>`;

    bottom.innerHTML = `
      <div class="flip-hint" id="flip-hint">
        ${icon('eye', '', 18)}<span class="flip-hint__text">Tap the card to reveal the answer</span>
        <span class="flip-hint__keys">Space to flip</span>
      </div>
      <div class="rating-bar" id="rating-bar" role="group" aria-label="Rate your recall" aria-hidden="true">
        ${RATINGS.map((rating) => this._ratingButton(rating, previews[rating])).join('')}
      </div>`;

    this._updateProgress();
    this._observeBackScroll();
    this._focusCurrent();
  }

  _updateProgress() {
    const countEl = this.root.querySelector('#session-count');
    const progress = this.root.querySelector('#session-progress');
    const fill = this.root.querySelector('#session-progress-fill');
    if (!countEl || !progress || !fill) return;
    const done = Math.max(0, Math.min(this.initialCount, this.initialCount - new Set(this.queue).size));
    countEl.textContent = `${Math.min(this.initialCount, done + 1)} / ${this.initialCount}`;
    progress.setAttribute('aria-valuenow', String(done));
    progress.setAttribute('aria-valuetext', `${done} of ${this.initialCount} cards completed`);
    fill.style.width = `${this.initialCount ? (done / this.initialCount) * 100 : 0}%`;
  }

  _observeBackScroll() {
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    const scroller = this.root.querySelector('#card-back-scroll');
    if (!scroller) { this.backScrollable = false; return; }
    const update = () => {
      const cardEl = this.root.querySelector('#flashcard');
      if (!cardEl) return;
      this.backScrollable = scroller.scrollHeight > scroller.clientHeight + 4;
      cardEl.classList.toggle('is-scrollable', this.backScrollable);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(update);
      this._ro.observe(scroller);
      if (scroller.firstElementChild) this._ro.observe(scroller.firstElementChild);
    }
  }

  _focusCurrent() {
    requestAnimationFrame(() => {
      if (!this.active) return;
      const card = this.root.querySelector('#flashcard');
      if (card) { try { card.focus({ preventScroll: true }); } catch (err) { /* noop */ } }
    });
  }

  _focusSpecial() {
    requestAnimationFrame(() => {
      if (!this.active) return;
      const primary = this.root.querySelector('[data-session-primary]') || this.root.querySelector('.session-close');
      if (primary) { try { primary.focus({ preventScroll: true }); } catch (err) { /* noop */ } }
    });
  }

  /* --------------------------------- flip --------------------------------- */

  flip() {
    if (!this.active || this.mode !== 'cards' || this.busy) return;
    const cardEl = this.root.querySelector('#flashcard');
    if (!cardEl) return;
    this.flipped = !this.flipped;
    cardEl.classList.toggle('is-flipped', this.flipped);
    this.root.classList.toggle('is-flipped', this.flipped);
    cardEl.setAttribute('aria-expanded', String(this.flipped));
    cardEl.setAttribute('aria-label', this.flipped
      ? 'Flashcard answer shown. Swipe left for Forgot, right for Almost, down for Hard, up for Perfect, or use the four rating buttons.'
      : 'Flashcard. Tap to reveal the answer.');
    const front = this.root.querySelector('#card-front');
    const back = this.root.querySelector('#card-back');
    if (front) front.setAttribute('aria-hidden', String(this.flipped));
    if (back) back.setAttribute('aria-hidden', String(!this.flipped));
    const bar = this.root.querySelector('#rating-bar');
    if (bar) {
      bar.setAttribute('aria-hidden', String(!this.flipped));
      bar.querySelectorAll('.rate-btn').forEach((btn) => { btn.disabled = !this.flipped; });
    }
    if (this.flipped) {
      const scroller = this.root.querySelector('#card-back-scroll');
      if (scroller) scroller.scrollTop = 0;
      requestAnimationFrame(() => this._refreshScrollable());
      announce('Answer shown. Four ratings: Forgot, Hard, Almost, or Perfect.');
    } else {
      announce('Question shown.');
    }
  }

  _refreshScrollable() {
    const scroller = this.root.querySelector('#card-back-scroll');
    const cardEl = this.root.querySelector('#flashcard');
    if (!scroller || !cardEl) return;
    this.backScrollable = scroller.scrollHeight > scroller.clientHeight + 4;
    cardEl.classList.toggle('is-scrollable', this.backScrollable);
  }

  /* --------------------------------- rate --------------------------------- */

  rate(rating) {
    if (!this.active || this.mode !== 'cards' || this.busy || !this.flipped) return;
    if (!RATINGS.includes(rating)) return;
    const cardEl = this.root.querySelector('#flashcard');
    if (!cardEl) return;

    this.busy = true;
    const id = this.currentId;
    store.recordReview(id, rating, { when: new Date(), sessionKind: this.kind });
    this.stats.ratings[rating] += 1;
    this.stats.totalRatings += 1;

    // Every card is rated once per session. Red leaves the queue immediately;
    // the store has reserved it for the target Evening session instead.
    this.queue.shift();

    const bar = this.root.querySelector('#rating-bar');
    if (bar) bar.querySelectorAll('.rate-btn').forEach((btn) => { btn.disabled = true; });

    // Color feedback badge (helpful for button taps as well as swipes).
    const overlay = this.root.querySelector('#swipe-overlay');
    if (overlay) {
      const meta = RATING_META[rating];
      overlay.dataset.rating = rating;
      overlay.style.setProperty('--overlay-opacity', '1');
      overlay.querySelector('#swipe-badge').innerHTML = `${icon(meta.icon, '', 20)}<span>${meta.label}</span>`;
      overlay.classList.add('is-visible');
    }

    cardEl.classList.remove('is-dragging');
    cardEl.classList.add(RATING_META[rating].leave);
    cardEl.setAttribute('aria-hidden', 'true');

    const delay = prefersReducedMotion() ? 0 : 230;
    this._timer = setTimeout(() => {
      this._timer = null;
      if (!this.active) return;
      if (!this.queue.length) this._finish();
      else this.renderCurrent({ animateIn: true });
    }, delay);
  }

  /* ------------------------------ gestures -------------------------------- */

  _onPointerDown(event) {
    if (!this.active || this.mode !== 'cards' || this.busy || !this.flipped || this.drag) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const cardEl = event.target.closest && event.target.closest('#flashcard');
    if (!cardEl) return;
    this.drag = {
      pointerId: event.pointerId,
      cardEl,
      startX: event.clientX,
      startY: event.clientY,
      startTime: performance.now(),
      axis: null,
      active: false,
      target: null,
      amount: 0,
    };
  }

  _dragThreshold() {
    const stage = this.root.querySelector('#flashcard-stage');
    const width = stage ? stage.clientWidth : 340;
    return Math.min(128, Math.max(70, width * 0.26));
  }

  _onPointerMove(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (!drag.active) {
      if (Math.max(absX, absY) < 8) return;
      // A vertical drag on an answer that scrolls belongs to the scroller.
      if (absY > absX && this.backScrollable) {
        this.drag = null;
        return;
      }
      drag.active = true;
      drag.axis = absX >= absY ? 'x' : 'y';
      drag.cardEl.classList.add('is-dragging');
      try { drag.cardEl.setPointerCapture(event.pointerId); } catch (err) { /* noop */ }
    }

    if (drag.axis === 'x') {
      drag.amount = Math.abs(dx);
      this._drawDrag(drag, dx, 0);
    } else {
      drag.amount = Math.abs(dy);
      this._drawDrag(drag, 0, dy);
    }
  }

  _drawDrag(drag, x, y) {
    const cardEl = drag.cardEl;
    const rotation = Math.max(-9, Math.min(9, x * 0.04));
    cardEl.style.setProperty('--drag-x', `${x}px`);
    cardEl.style.setProperty('--drag-y', `${y}px`);
    cardEl.style.setProperty('--drag-rot', `${rotation}deg`);

    let target = null;
    if (drag.axis === 'x') target = x < 0 ? 'red' : x > 0 ? 'yellow' : null;
    else target = y < 0 ? 'green' : y > 0 ? 'orange' : null;
    drag.target = target;

    const overlay = this.root.querySelector('#swipe-overlay');
    const badge = this.root.querySelector('#swipe-badge');
    if (!overlay || !badge) return;
    if (!target || drag.amount < 14) {
      overlay.classList.remove('is-visible');
      return;
    }
    const ratio = Math.min(1, drag.amount / this._dragThreshold());
    const meta = RATING_META[target];
    overlay.dataset.rating = target;
    overlay.style.setProperty('--overlay-opacity', String(0.35 + ratio * 0.65));
    badge.innerHTML = `${icon(meta.icon, '', 20)}<span>${meta.label}</span>`;
    overlay.classList.add('is-visible');
  }

  _onPointerUp(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.drag = null;
    if (!drag.active) return; // plain tap: the click handler flips the card

    this.suppressClickUntil = performance.now() + 400;
    const elapsed = Math.max(1, performance.now() - drag.startTime);
    const velocity = drag.amount / elapsed;
    const passed = drag.target && (drag.amount >= this._dragThreshold() || (drag.amount >= 34 && velocity > 0.55));

    if (passed) {
      this.rate(drag.target);
    } else {
      this._clearDragVisual(drag.cardEl);
    }
  }

  _onPointerCancel(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.drag = null;
    if (drag.cardEl && drag.cardEl.isConnected) this._clearDragVisual(drag.cardEl);
  }

  _clearDragVisual(cardEl) {
    cardEl.classList.remove('is-dragging');
    cardEl.style.removeProperty('--drag-x');
    cardEl.style.removeProperty('--drag-y');
    cardEl.style.removeProperty('--drag-rot');
    const overlay = this.root.querySelector('#swipe-overlay');
    if (overlay) overlay.classList.remove('is-visible');
  }

  /* ------------------------------ empty states ----------------------------- */

  _renderEmpty() {
    this.mode = 'empty';
    this._setKindClasses();
    const kind = this.kind;
    const plan = this.planInfo;
    const queueName = QUEUE_LABEL[kind] || '';
    const today = store.getDerived().today;
    const total = plan.total;
    const nextDays = plan.nextDue ? daysBetween(today, plan.nextDue) : null;
    const nextLine = nextDays !== null ? `Next card due ${formatRelativeDay(nextDays)}.` : '';

    let title;
    let text;
    let primary;
    let secondary = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="exit">Back</button>`;

    if (kind === 'morning' || kind === 'evening') {
      if (!total) {
        title = `Your ${queueName} queue is empty`;
        text = `Assign decks, sub-decks, or individual cards to ${queueName}, then come back for a one-tap start. Red ratings also push cards into Evening automatically.`;
        primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="plan-queue" data-session-primary>${icon('calendar', '', 19)} Plan ${queueName} queue</button>`;
      } else {
        title = 'You’re all caught up';
        text = `Nothing in your ${queueName} queue is due right now.${nextLine ? ` ${nextLine}` : ''}`;
        primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="study-ahead" data-session-primary>${icon('play', '', 19)} Study ${pluralize(total, 'card')} ahead</button>`;
      }
    } else if (!total) {
      title = 'No cards in this selection';
      text = 'Pick another deck or import some notes to start reviewing.';
      primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="exit" data-session-primary>${icon('arrowLeft', '', 19)} Go back</button>`;
      secondary = '';
    } else {
      title = 'You’re all caught up';
      text = `Nothing in this selection is due right now.${nextLine ? ` ${nextLine}` : ''}`;
      primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="study-ahead" data-session-primary>${icon('play', '', 19)} Study ${pluralize(total, 'card')} ahead</button>`;
    }

    const iconName = kind === 'morning' ? 'sun' : kind === 'evening' ? 'moon' : 'circleCheck';

    this.root.innerHTML = `
      <div class="session-inner session-inner--special">
        <header class="session-top session-top--special">
          <button type="button" class="session-close" data-session-action="exit" aria-label="Close session">${icon('x', '', 21)}</button>
          <div class="session-heading">
            <span class="session-title">${escapeHtml(this.title)}</span>
            <span class="session-sub">${escapeHtml(this.subtitle)}</span>
          </div>
          <span class="session-count"></span>
        </header>
        <div class="session-special" role="main">
          <div class="session-special__art session-special__art--${kind}" aria-hidden="true">${icon(iconName, '', 38)}</div>
          <p class="session-special__kicker">${escapeHtml(this.title)}</p>
          <h2 class="session-special__title">${escapeHtml(title)}</h2>
          <p class="session-special__text">${escapeHtml(text)}</p>
          <div class="session-special__actions">${primary}${secondary}</div>
        </div>
      </div>`;
    this._focusSpecial();
  }

  /* -------------------------------- finish --------------------------------- */

  _finish() {
    this.mode = 'finish';
    this.busy = false;
    this.flipped = false;
    this.stats.endedAt = Date.now();
    this._setKindClasses();

    const total = this.initialCount;
    const { ratings, totalRatings, startedAt, endedAt } = this.stats;
    const duration = formatDuration(endedAt - startedAt);

    const otherQueue = this.kind === 'morning' ? 'evening' : this.kind === 'evening' ? 'morning' : null;
    let otherButton = '';
    if (otherQueue) {
      const other = store.getQueueSummary(otherQueue);
      if (other.toReview > 0) {
        otherButton = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="start-other" data-queue="${otherQueue}">${icon(otherQueue === 'evening' ? 'moon' : 'sun', '', 19)} Start ${QUEUE_LABEL[otherQueue]} Session · ${other.toReview}</button>`;
      }
    }
    const exitLabel = this._returnTab === 'home' ? 'Back to home' : this._returnTab === 'decks' ? 'Back to decks' : this._returnTab === 'plan' ? 'Back to plan' : 'Done';

    this.root.innerHTML = `
      <div class="session-inner session-inner--special">
        <header class="session-top session-top--special">
          <span class="session-close-spacer" aria-hidden="true"></span>
          <div class="session-heading">
            <span class="session-title">${escapeHtml(this.title)}</span>
            <span class="session-sub">Session complete</span>
          </div>
          <span class="session-count"></span>
        </header>
        <div class="session-special session-finish" role="main">
          <div class="session-finish__burst" aria-hidden="true">${icon('circleCheck', '', 44)}</div>
          <p class="session-special__kicker">${escapeHtml(this.title)} complete</p>
          <h2 class="session-special__title">All done — nice work.</h2>
          <p class="session-special__text">${total === 1 ? 'Your card is' : 'Your cards are'} scheduled. Come back when the next review is due${ratings.red ? ' — Red cards are queued for Evening' : ''}.</p>
          <div class="finish-stats" aria-label="Session summary">
            <div class="finish-stat"><strong>${total}</strong><span>${total === 1 ? 'Card' : 'Cards'}</span></div>
            <div class="finish-stat"><strong>${totalRatings}</strong><span>${totalRatings === 1 ? 'Rating' : 'Ratings'}</span></div>
            <div class="finish-stat"><strong>${ratings.red}</strong><span>Red</span></div>
            <div class="finish-stat"><strong>${escapeHtml(duration)}</strong><span>Time</span></div>
          </div>
          <div class="session-special__actions">
            <button type="button" class="btn btn-primary btn-lg" data-session-action="exit" data-session-primary>${icon('check', '', 19)} ${escapeHtml(exitLabel)}</button>
            ${otherButton}
          </div>
        </div>
      </div>`;
    announce(`${this.title} complete.`);
    this._focusSpecial();
  }

  /* -------------------------------- events --------------------------------- */

  _onClick(event) {
    if (!this.active) return;
    const actionEl = event.target.closest && event.target.closest('[data-session-action]');
    if (actionEl) {
      const action = actionEl.dataset.sessionAction;
      if (action === 'exit') { this.exit(); return; }
      if (action === 'rate') {
        if (this.flipped && !this.busy && !actionEl.disabled) this.rate(actionEl.dataset.rating);
        return;
      }
      if (action === 'study-ahead') {
        this.app.startSession({ ...this.opts, includeAll: true });
        return;
      }
      if (action === 'start-other') {
        const queue = actionEl.dataset.queue;
        this.app.startSession({ kind: queue, queue });
        return;
      }
      if (action === 'plan-queue') {
        this.exit({ tab: 'plan', queue: this.kind });
        return;
      }
      return;
    }

    if (this.mode !== 'cards' || this.busy) return;
    if (performance.now() < this.suppressClickUntil) return;
    const cardEl = event.target.closest && event.target.closest('#flashcard');
    if (!cardEl) return;
    // Let real links inside a card open normally.
    if (event.target.closest('a[href]')) return;
    // Ignore clicks that are actually text selection.
    const selection = window.getSelection ? String(window.getSelection()) : '';
    if (selection) return;
    this.flip();
  }

  _onKeyDown(event) {
    if (!this.active) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    const typing = target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]');
    if (typing) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      this.exit();
      return;
    }

    if (event.key === ' ' || event.key === 'Enter') {
      if (this.mode !== 'cards') return; // let native buttons handle Enter/Space
      const interactive = target && target.closest && target.closest('button, a, [role="button"]');
      const isCard = target && target.closest && target.closest('#flashcard');
      if (interactive && !isCard) return;
      event.preventDefault();
      if (!this.busy) this.flip();
      return;
    }

    if (this.mode !== 'cards' || !this.flipped || this.busy) return;

    // 1–4 = Red, Orange, Yellow, Green. Arrow keys mirror the swipe directions.
    const numberMap = { '1': 'red', '2': 'orange', '3': 'yellow', '4': 'green' };
    if (numberMap[event.key]) {
      event.preventDefault();
      this.rate(numberMap[event.key]);
      return;
    }
    const arrowMap = { ArrowLeft: 'red', ArrowDown: 'orange', ArrowRight: 'yellow', ArrowUp: 'green' };
    if (arrowMap[event.key]) {
      event.preventDefault();
      this.rate(arrowMap[event.key]);
    }
  }

  /* --------------------------------- exit ---------------------------------- */

  exit(destination = null) {
    if (!this.active) return;
    this.active = false;
    this._resetRuntime();
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    this.root.className = '';
    this.root.innerHTML = '';
    document.body.classList.remove('session-active');
    document.documentElement.classList.remove('session-active');
    this.app.onSessionClosed(destination);
  }
}
