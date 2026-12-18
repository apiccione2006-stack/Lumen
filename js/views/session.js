/**
 * views/session.js — the distraction-free study screen.
 *
 * Owns the “session runtime” (remaining queue, flip state, swipe gesture,
 * progress and summary). Card scheduling lives in store/scheduler; this file
 * only decides which card comes next and how the session feels.
 *
 * Four-color ratings (worst → best):
 *   Red    Forgot / Complete blank  → next Morning Session retry
 *   Orange Hard / Barely knew it    → seed 1 day, then Evening review when due
 *   Yellow Almost / Minor error     → seed 2 days, then Evening review when due
 *   Green  Perfect / Recalled fully → seed 4 days, then Evening review when due
 *
 * v1.2 routing: Morning draws new cards + Red retries; Evening reviews only
 * known cards (Orange/Yellow/Green, interval > 0) when due. Both sessions read
 * the same unified library. Within a session cards are ALWAYS grouped by
 * top-level subject (folder): subject A block, then subject B block, etc.
 * Shuffle can randomise cards only inside each subject block. The in-session
 * folder button opens the folder/sub-folder tree and the shuffle switch.
 *
 * Gestures: tap card to flip; swipe left = Red, down = Orange, right = Yellow,
 * up = Green (vertical swipes are disabled on long answers so scrolling wins).
 * Every card is rated exactly once per session; nothing is re-inserted.
 */

import * as store from '../store.js';
import { renderMarkdown } from '../markdown.js';
import { RATINGS, dayKey, previewIntervals, daysBetween } from '../scheduler.js';
import { icon } from '../icons.js';
import { openModal } from '../ui.js';
import { loadSessionPrefs, saveSessionPrefs, shuffledCopy } from '../sessionPrefs.js';
import { extraPlanModeMeta } from '../extraPlans.js';
import { getMorningAllowance, morningQueryOptions, sessionTimeLimitMs } from '../studyLimits.js';
import { loadResumeSnapshot, saveResumeSnapshot, clearResumeSnapshot } from '../sessionResume.js';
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
    this.scopeDeckId = null;
    this.baseDeckIds = [];
    this.morningSubjects = [];
    this.lastAction = null;
    this.planId = null;
    this.shuffle = false;
    this.stats = null;
    this.drag = null;
    this.backScrollable = false;
    this.suppressClickUntil = 0;
    this._timer = null;
    this._ro = null;
    this._limitTimer = null;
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
    clearResumeSnapshot();
    const derived = store.getDerived();
    const kind = ['morning', 'evening', 'decks', 'extra'].includes(opts.kind) ? opts.kind : 'decks';
    const includeAll = !!opts.includeAll;
    const prefs = loadSessionPrefs();
    const shuffle = opts.shuffle !== undefined ? opts.shuffle === true : prefs.shuffle;
    // Morning: Red retries are always included; new cards ONLY from the
    // subjects the user explicitly chose for THIS session. Never auto-add all
    // and never reuse a previous morning's selection. Daily new limit/pause
    // applies to brand-new cards only.
    const morningSubjects = kind === 'morning'
      ? [...new Set(Array.isArray(opts.morningSubjects) ? opts.morningSubjects : [])].filter((id) => derived.decks.has(id))
      : [];
    const scopeDeckId = kind === 'morning' ? null : (opts.scopeDeckId || null);
    const baseDeckIds = kind === 'decks' ? [...new Set(opts.deckIds || [])] : [];
    const planId = kind === 'extra' && typeof opts.planId === 'string' ? opts.planId : null;
    const allowance = kind === 'morning' ? getMorningAllowance(derived.today) : null;
    const plan = kind === 'morning'
      ? store.getQueueSession('morning', {
        includeAll, scopeDeckId: null, morningSubjects,
        newCardLimit: allowance.remaining === null ? null : allowance.remaining,
      })
      : kind === 'evening'
        ? store.getQueueSession('evening', { includeAll, scopeDeckId })
        : kind === 'extra'
          ? store.getExtraSession(planId, { scopeDeckId })
          : store.getDecksSession(baseDeckIds, { includeAll, scopeDeckId });

    this.active = true;
    this.opts = {
      ...opts, kind, includeAll, scopeDeckId, shuffle,
      ...(kind === 'morning' ? { morningSubjects } : {}),
      ...(kind === 'extra' ? { planId } : {}),
    };
    this.kind = kind;
    this.includeAll = includeAll;
    this.scopeDeckId = scopeDeckId;
    this.baseDeckIds = baseDeckIds;
    this.morningSubjects = morningSubjects;
    this.planId = planId;
    this.shuffle = shuffle;
    this.planInfo = plan;
    this._returnTab = this.app.ui.tab || 'home';
    // Group by subject first, then optionally shuffle only inside each block.
    this.queue = this._orderQueue(plan.ids, shuffle);
    this.initialCount = this.queue.length;
    this.currentId = null;
    this.flipped = false;
    this.busy = false;
    this.drag = null;
    this.backScrollable = false;
    this.suppressClickUntil = 0;
    this.lastAction = null;
    this.earlyFinish = false;

    // Titles and context line (cards mode overwrites the subtitle with the
    // current subject · sub-folder in renderCurrent()).
    if (kind === 'morning' || kind === 'evening') {
      this.title = `${QUEUE_LABEL[kind]} Session`;
      this.subtitle = includeAll ? 'Study ahead' : (kind === 'morning' ? 'New cards & Red retries' : 'Known cards due');
    } else if (kind === 'extra') {
      const extraPlan = store.getExtraPlan(planId);
      const meta = extraPlanModeMeta(extraPlan?.mode || 'all');
      const scopeLabel = extraPlan?.deckId ? (store.getDeckPath(extraPlan.deckId) || extraPlan.deckId) : 'All subjects';
      this.title = 'Extra Review';
      this.subtitle = `${meta.short} · ${scopeLabel}`;
    } else {
      const derived = store.getDerived();
      const ids = baseDeckIds.filter((id) => derived.decks.has(id));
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
    this._startTimeLimit();
  }

  /** Restore an unfinished session snapshot saved on this device. */
  resume(snapshot = loadResumeSnapshot()) {
    if (!snapshot || !Array.isArray(snapshot.queue) || !snapshot.kind) return false;
    const kind = ['morning', 'evening', 'decks', 'extra'].includes(snapshot.kind) ? snapshot.kind : null;
    if (!kind) { clearResumeSnapshot(); return false; }
    const opts = { ...(snapshot.opts || {}), kind };
    if (kind === 'extra') {
      const plan = store.getExtraPlan(opts.planId);
      if (!plan || plan.deletedAt || plan.doneAt) { clearResumeSnapshot(); return false; }
    }
    const validQueue = snapshot.queue.filter((id) => {
      const card = store.getCard(id);
      return !!card && !store.isCardSuspended(card) && !store.isDeckPaused(card.deckId);
    });
    if (!validQueue.length) { clearResumeSnapshot(); return false; }
    this._resetRuntime();
    const derived = store.getDerived();
    this.active = true;
    this.kind = kind;
    this.opts = opts;
    this.includeAll = !!opts.includeAll;
    this.scopeDeckId = opts.scopeDeckId || null;
    this.baseDeckIds = kind === 'decks' ? [...new Set(opts.deckIds || [])] : [];
    this.morningSubjects = kind === 'morning' && Array.isArray(opts.morningSubjects)
      ? opts.morningSubjects.filter((id) => derived.decks.has(id))
      : [];
    this.planId = kind === 'extra' ? opts.planId : null;
    this.shuffle = opts.shuffle === true;
    this.queue = validQueue;
    this.initialCount = Math.max(validQueue.length, Number(snapshot.initialCount) || validQueue.length);
    this.title = snapshot.title || 'Review';
    this.subtitle = snapshot.subtitle || '';
    const s = snapshot.stats || {};
    const r = s.ratings || {};
    this.stats = {
      ratings: {
        red: Math.max(0, Number(r.red) || 0),
        orange: Math.max(0, Number(r.orange) || 0),
        yellow: Math.max(0, Number(r.yellow) || 0),
        green: Math.max(0, Number(r.green) || 0),
      },
      totalRatings: Math.max(0, Number(s.totalRatings) || 0),
      startedAt: Number(s.startedAt) || Date.now(),
      endedAt: 0,
    };
    this.planInfo = {
      ids: validQueue.slice(),
      total: this.initialCount,
      dueCount: 0,
      newCount: 0,
      futureCount: 0,
      availableCount: validQueue.length,
      nextDue: null,
      pushedCount: 0,
    };
    this._returnTab = this.app.ui.tab || 'home';
    this.currentId = null;
    this.flipped = false;
    this.busy = false;
    this.drag = null;
    this.backScrollable = false;
    this.suppressClickUntil = 0;
    this.lastAction = null;
    this.earlyFinish = false;
    this.mode = 'cards';
    document.body.classList.add('session-active');
    document.documentElement.classList.add('session-active');
    this.root.className = `session session--${kind}`;
    this.root.dataset.kind = kind;
    this.app.setChromeColor(kind === 'evening' ? '#090B1A' : kind === 'morning' ? '#FFF8EC' : null);
    this._renderShell();
    this.renderCurrent({ animateIn: true });
    this._startTimeLimit();
    return true;
  }

  /* ---------------------------- persistence/limit -------------------------- */

  _saveResume() {
    if (!this.active || this.mode !== 'cards' || !this.stats) return;
    if (!this.stats.totalRatings || !this.queue.length) { clearResumeSnapshot(); return; }
    saveResumeSnapshot({
      kind: this.kind,
      opts: { ...this.opts },
      title: this.title,
      subtitle: this.subtitle,
      queue: this.queue.slice(),
      initialCount: this.initialCount,
      stats: {
        ratings: { ...this.stats.ratings },
        totalRatings: this.stats.totalRatings,
        startedAt: this.stats.startedAt,
        endedAt: 0,
      },
    });
  }

  _clearTimeLimit() {
    if (this._limitTimer) { clearTimeout(this._limitTimer); this._limitTimer = null; }
  }

  _startTimeLimit() {
    this._clearTimeLimit();
    const ms = sessionTimeLimitMs();
    if (!ms || !this.active) return;
    this._limitTimer = setTimeout(() => {
      this._limitTimer = null;
      if (!this.active || this.mode !== 'cards') return;
      if (document.body.classList.contains('modal-open')) {
        // Wait until a sheet/dialog closes, then pause the session.
        this._limitTimer = setTimeout(() => this._pauseForTimeLimit(), 600);
        return;
      }
      this._pauseForTimeLimit();
    }, ms);
  }

  _pauseForTimeLimit() {
    if (!this.active || this.mode !== 'cards') return;
    if (document.body.classList.contains('modal-open')) {
      this._limitTimer = setTimeout(() => this._pauseForTimeLimit(), 500);
      return;
    }
    this._finish({ early: true });
  }

  /** Cards of each top-level subject stay contiguous; shuffle only within a subject. */
  _orderQueue(ids, shuffle) {
    const derived = store.getDerived();
    const rootRank = new Map(derived.rootIds.map((id, index) => [id, index]));
    const groups = new Map();
    for (const id of ids) {
      const card = store.getCard(id);
      if (!card) continue;
      const rootId = card.deckId.split('/')[0];
      if (!groups.has(rootId)) groups.set(rootId, []);
      groups.get(rootId).push(id);
    }
    const roots = [...groups.keys()].sort((a, b) => {
      const ra = rootRank.has(a) ? rootRank.get(a) : Number.MAX_SAFE_INTEGER;
      const rb = rootRank.has(b) ? rootRank.get(b) : Number.MAX_SAFE_INTEGER;
      return ra - rb || a.localeCompare(b);
    });
    const out = [];
    for (const rootId of roots) {
      const block = groups.get(rootId);
      out.push(...(shuffle ? shuffledCopy(block) : block));
    }
    return out;
  }

  /** Eligible remaining cards for this session type, optionally narrowed to a folder. */
  _planIdsFor(scopeDeckId, includeAll = this.includeAll) {
    if (this.kind === 'morning') {
      return store.getQueueSession('morning', { includeAll, morningSubjects: this.morningSubjects }).ids;
    }
    if (this.kind === 'evening') {
      return store.getQueueSession('evening', { includeAll, scopeDeckId }).ids;
    }
    if (this.kind === 'extra') {
      return store.getExtraSession(this.planId, { scopeDeckId }).ids;
    }
    return store.getDecksSession(this.baseDeckIds, { includeAll, scopeDeckId }).ids;
  }

  /** Re-open the same session with a different folder scope and/or shuffle flag. */
  restart(overrides = {}) {
    if (!this.active) return;
    this.open({ ...this.opts, ...overrides });
  }

  /* -------------------------------- runtime ------------------------------- */

  _resetRuntime() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._limitTimer) { clearTimeout(this._limitTimer); this._limitTimer = null; }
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
          <div class="session-top__tools">
            ${showProgress && this.lastAction && this.mode === 'cards' ? `<button type="button" class="session-undo-btn" data-session-action="undo" aria-label="Undo last rating" title="Undo last rating (Ctrl/⌘+Z)">${icon('rotateCcw', '', 18)}</button>` : ''}
            ${showProgress
              ? `<button type="button" class="session-folder-btn" data-session-action="folders" aria-label="${this.kind === 'morning' ? 'Morning subjects and shuffle' : 'Folders and shuffle'}" title="${this.kind === 'morning' ? 'Morning subjects &amp; shuffle' : 'Folders &amp; shuffle'} (F)">${icon('folder', '', 18)}<span id="session-position" aria-live="off">1 / ${this.initialCount}</span></button>`
              : ''}
          </div>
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
    const rootDeckId = card.deckId.split('/')[0];
    const rootDeck = derived.decks.get(rootDeckId);
    const rootName = rootDeck?.name || rootDeckId;
    const deckPath = deck?.labels.join(' / ') || card.deckId;

    // The header subtitle shows the current folder/sub-folder while studying.
    const subEl = this.root.querySelector('#session-sub');
    if (subEl) subEl.textContent = deckName && deckName !== rootName ? `${rootName} · ${deckName}` : rootName;

    // Live previews reflect this card's ease, streak and deck tuning.
    // Red always says "Tomorrow morning" under the v1.2 routing.
    const now = new Date();
    const previewCtx = {
      today: dayKey(now),
      now,
      tuning: store.getDeckTuning(card.deckId),
    };
    const previews = previewIntervals(card.srs, previewCtx);

    const frontHtml = renderMarkdown(card.front);
    const backHtml = renderMarkdown(card.back);
    const pill = `<span class="card-deck-pill" title="${escapeHtml(deckPath)}">${icon('folder', '', 14)}<span>${escapeHtml(deckName)}</span></span>`;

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
        <span class="flip-hint__keys">Space flip · F folders</span>
      </div>
      <div class="rating-bar" id="rating-bar" role="group" aria-label="Rate your recall" aria-hidden="true">
        ${RATINGS.map((rating) => this._ratingButton(rating, previews[rating])).join('')}
      </div>`;

    this._updateProgress();
    this._observeBackScroll();
    this._focusCurrent();
  }

  _updateProgress() {
    const countEl = this.root.querySelector('#session-position');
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
    const liveCard = store.getCard(id);
    this.lastAction = liveCard ? {
      cardId: id,
      prevSrs: JSON.parse(JSON.stringify(liveCard.srs)),
      prevQueue: this.queue.slice(),
      prevStats: {
        ratings: { ...this.stats.ratings },
        totalRatings: this.stats.totalRatings,
        startedAt: this.stats.startedAt,
        endedAt: this.stats.endedAt,
      },
    } : null;
    store.recordReview(id, rating, { when: new Date(), sessionKind: this.kind });
    this.stats.ratings[rating] += 1;
    this.stats.totalRatings += 1;

    // Every card is rated once per session. Red leaves the queue immediately;
    // the store has reserved it for the target Evening session instead.
    this.queue.shift();
    this._saveResume();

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

  /** Undo the most recent rating of this session and return to that card (answer shown). */
  undo() {
    if (!this.active || this.mode !== 'cards' || this.busy || !this.lastAction) return false;
    const action = this.lastAction;
    this.lastAction = null;
    if (!store.undoLastReview(action.cardId, action.prevSrs)) return false;
    this.queue = action.prevQueue.slice();
    this.stats = {
      ratings: { ...action.prevStats.ratings },
      totalRatings: action.prevStats.totalRatings,
      startedAt: action.prevStats.startedAt,
      endedAt: 0,
    };
    this.busy = false;
    this.flipped = false;
    this.currentId = null;
    this.renderCurrent({ animateIn: false });
    if (this.active && this.mode === 'cards' && this.queue[0] === action.cardId) this.flip();
    this._saveResume();
    announce('Last rating undone. Choose another rating.');
    return true;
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

  /* ------------------------- folders & shuffle sheet ----------------------- */

  /** Morning sheet: Red retries are fixed; choose which subjects add new cards + shuffle. */
  _openMorningSheet() {
    const derived = store.getDerived();
    const allowance = getMorningAllowance(derived.today);
    const red = store.getQueueSummary('morning', { includeAll: this.includeAll, morningSubjects: [] });
    const redRemaining = this.includeAll ? red.total : red.toReview;
    const rows = derived.rootIds
      .map((id) => derived.decks.get(id))
      .filter(Boolean)
      .map((deck) => ({ deck, newCount: store.getQueueSummary('morning', { scopeDeckId: deck.id }).new }))
      .filter((row) => row.newCount > 0);
    const validNewIds = new Set(rows.map((row) => row.deck.id));
    const previous = this.morningSubjects.filter((id) => validNewIds.has(id));
    let selected = new Set(previous);
    let draftShuffle = !!this.shuffle;
    const selectedNewCount = () => rows.reduce((sum, row) => sum + (selected.has(row.deck.id) ? row.newCount : 0), 0);
    const cappedNewCount = () => (allowance.remaining === null ? selectedNewCount() : Math.min(selectedNewCount(), allowance.remaining));
    const total = () => redRemaining + cappedNewCount();
    const allowanceNote = allowance.paused
      ? `<p class="morning-limit-note">${icon('info', '', 15)} New cards are paused in Settings — only Red retries will be included.</p>`
      : allowance.limit > 0
        ? `<p class="morning-limit-note">${icon('info', '', 15)} Daily new-card limit: ${allowance.used}/${allowance.limit} introduced today — ${allowance.remaining} left for this session.</p>`
        : '';

    const renderList = () => rows.map(({ deck, newCount }) => {
      const on = selected.has(deck.id);
      const name = escapeHtml(deck.name);
      return `
        <button type="button" class="morning-subject${on ? ' is-selected' : ''}" data-morning-subject="${escapeHtml(deck.id)}" role="checkbox" aria-checked="${on}">
          <span class="morning-check" aria-hidden="true">${on ? icon('check', '', 15) : ''}</span>
          <span class="morning-subject__icon" aria-hidden="true">${icon('folder', '', 18)}</span>
          <span class="morning-subject__copy">
            <strong>${name}</strong>
            <small>${deck.childIds.length} ${deck.childIds.length === 1 ? 'sub-folder' : 'sub-folders'} · ${pluralize(newCount, 'new card')} left</small>
          </span>
          <span class="folder-row__count">${newCount}</span>
        </button>`;
    }).join('');

    const modal = openModal({
      title: 'Morning subjects & shuffle',
      subtitle: 'Red retries are always included. Change which subjects add their new cards, or shuffle inside each subject. Nothing is mixed between subjects.',
      size: 'md',
      className: 'modal--morning',
      content: `
        <div class="morning-fixed">
          <span class="morning-fixed__icon" aria-hidden="true">${icon('rotateCcw', '', 19)}</span>
          <div class="morning-fixed__copy">
            <strong>${redRemaining ? `${pluralize(redRemaining, 'Red card')} always included` : 'No Red retries remaining'}</strong>
            <span>${redRemaining ? 'Red retries cannot be removed from the Morning Session.' : (red.future ? `${pluralize(red.future, 'Red card')} scheduled for a later morning.` : 'No Red retry is waiting right now.')}</span>
          </div>
          ${redRemaining ? `<span class="folder-row__count">${redRemaining}</span>` : ''}
        </div>
        ${rows.length ? `
          <p class="morning-pick-label">Add new cards from these subjects</p>
          <div class="morning-subject-list" id="morning-session-subjects" role="group" aria-label="Subjects with new cards">${renderList()}</div>` : '<div class="mini-empty" style="margin-top:12px">No new cards are left to choose from.</div>'}
        ${allowanceNote}
        <label class="switch-row morning-shuffle-switch">
          <input type="checkbox" id="morning-sheet-shuffle"${draftShuffle ? ' checked' : ''}>
          <span class="switch" aria-hidden="true"></span>
          <span class="switch-row__copy"><strong>Shuffle within each subject</strong><small>Randomises cards only inside the same subject. Subjects are never mixed.</small></span>
        </label>
        <p class="field-hint">Applying restarts this session with the cards still remaining. Cards already rated keep their new schedule.</p>`,
      footer: `<button type="button" class="btn btn-secondary" data-morning-cancel>Cancel</button><button type="button" class="btn btn-primary" data-morning-apply></button>`,
    });

    const listEl = modal.body.querySelector('#morning-session-subjects');
    const applyBtn = modal.footer.querySelector('[data-morning-apply]');
    const updateFooter = () => {
      const count = total();
      applyBtn.disabled = count === 0;
      applyBtn.innerHTML = `${icon('shuffle', '', 17)} Apply &amp; restart · ${pluralize(count, 'card')}`;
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
      if (event.target.id === 'morning-sheet-shuffle') draftShuffle = event.target.checked;
    });
    modal.footer.addEventListener('click', (event) => {
      if (event.target.closest('[data-morning-cancel]')) { modal.close('cancel'); return; }
      if (!event.target.closest('[data-morning-apply]') || applyBtn.disabled) return;
      const subjects = rows.filter((row) => selected.has(row.deck.id)).map((row) => row.deck.id);
      const changed = subjects.join('|') !== previous.join('|') || draftShuffle !== !!this.shuffle;
      saveSessionPrefs({ shuffle: draftShuffle });
      modal.close('apply');
      if (changed) this.restart({ morningSubjects: subjects, shuffle: draftShuffle });
    });
    updateFooter();
  }

  openFolders() {
    if (!this.active || this.mode !== 'cards' || this.busy) return;
    if (this.kind === 'morning') { this._openMorningSheet(); return; }
    const derived = store.getDerived();

    // Remaining cards eligible for this session across every folder in scope.
    const baseIds = this._planIdsFor(null, this.includeAll);
    const counts = new Map();
    for (const id of baseIds) {
      const card = store.getCard(id);
      if (!card) continue;
      const parts = card.deckId.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const did = parts.slice(0, i).join('/');
        counts.set(did, (counts.get(did) || 0) + 1);
      }
    }
    const total = baseIds.length;
    let selectedScope = this.scopeDeckId || null;
    let draftShuffle = !!this.shuffle;
    const expanded = new Set();
    if (selectedScope) {
      const parts = selectedScope.split('/');
      for (let i = 1; i < parts.length; i++) expanded.add(parts.slice(0, i).join('/'));
    }

    const renderList = () => {
      const rows = [];
      rows.push(`
        <div class="folder-row folder-row--all${selectedScope === null ? ' is-selected' : ''}" style="--depth:0">
          <span class="folder-row__chev folder-row__chev--empty" aria-hidden="true"></span>
          <button type="button" class="folder-row__main" data-folder-select="" role="radio" aria-checked="${selectedScope === null}">
            <span class="folder-row__radio" aria-hidden="true"></span>
            <span class="folder-row__icon">${icon('layers', '', 18)}</span>
            <span class="folder-row__copy"><strong>All subjects</strong><small>Subject blocks one after another · never mixed</small></span>
            <span class="folder-row__count">${total}</span>
          </button>
        </div>`);

      const visit = (id) => {
        const deck = derived.decks.get(id);
        if (!deck) return;
        const count = counts.get(id) || 0;
        const hasChildren = deck.childIds.length > 0;
        const isExpanded = expanded.has(id);
        const isSelected = selectedScope === id;
        const disabled = count === 0;
        const chev = hasChildren
          ? `<button type="button" class="folder-row__chev" data-folder-expand="${escapeHtml(id)}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse' : 'Expand'} ${escapeHtml(deck.name)}"${disabled ? ' disabled' : ''}>${icon(isExpanded ? 'chevronDown' : 'chevronRight', '', 17)}</button>`
          : '<span class="folder-row__chev folder-row__chev--empty" aria-hidden="true"></span>';
        rows.push(`
          <div class="folder-row${isSelected ? ' is-selected' : ''}${disabled ? ' is-disabled' : ''}" style="--depth:${deck.depth + 1}">
            ${chev}
            <button type="button" class="folder-row__main" data-folder-select="${escapeHtml(id)}" role="radio" aria-checked="${isSelected}"${disabled ? ' disabled' : ''}>
              <span class="folder-row__radio" aria-hidden="true"></span>
              <span class="folder-row__icon">${icon(hasChildren ? 'folder' : 'fileText', '', 18)}</span>
              <span class="folder-row__copy"><strong>${escapeHtml(deck.name)}</strong>${hasChildren ? `<small>${deck.childIds.length} ${deck.childIds.length === 1 ? 'sub-folder' : 'sub-folders'}</small>` : ''}</span>
              <span class="folder-row__count">${count}</span>
            </button>
          </div>`);
        if (hasChildren && isExpanded) {
          for (const childId of deck.childIds) visit(childId);
        }
      };
      for (const rootId of derived.rootIds) visit(rootId);
      return rows.join('');
    };

    const modal = openModal({
      title: 'Folders & shuffle',
      subtitle: 'Cards always stay grouped by subject. Shuffle changes the order only inside the same subject.',
      size: 'md',
      className: 'modal--folders',
      content: `
        <div class="folder-picker" id="folder-picker-list" role="radiogroup" aria-label="Session folders">${renderList()}</div>
        <label class="switch-row folder-shuffle-switch">
          <input type="checkbox" id="folder-shuffle-toggle"${draftShuffle ? ' checked' : ''}>
          <span class="switch" aria-hidden="true"></span>
          <span class="switch-row__copy"><strong>Shuffle within each subject</strong><small>Randomises the cards of one subject at a time. Two subjects are never mixed together.</small></span>
        </label>`,
      footer: `<button type="button" class="btn btn-secondary" data-folder-cancel>Cancel</button><button type="button" class="btn btn-primary" data-folder-apply>${icon('shuffle', '', 18)} Apply &amp; restart</button>`,
    });

    const listEl = modal.body.querySelector('#folder-picker-list');
    const rerender = () => { listEl.innerHTML = renderList(); };

    modal.body.addEventListener('click', (event) => {
      const expandBtn = event.target.closest('[data-folder-expand]');
      if (expandBtn) {
        const id = expandBtn.dataset.folderExpand;
        if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
        rerender();
        return;
      }
      const selectBtn = event.target.closest('[data-folder-select]');
      if (selectBtn) {
        if (selectBtn.disabled) return;
        selectedScope = selectBtn.dataset.folderSelect || null;
        rerender();
      }
    });
    modal.body.addEventListener('change', (event) => {
      if (event.target.id === 'folder-shuffle-toggle') draftShuffle = event.target.checked;
    });
    modal.footer.addEventListener('click', (event) => {
      if (event.target.closest('[data-folder-cancel]')) { modal.close('cancel'); return; }
      if (!event.target.closest('[data-folder-apply]')) return;
      saveSessionPrefs({ shuffle: draftShuffle });
      const changed = (selectedScope || null) !== (this.scopeDeckId || null) || draftShuffle !== !!this.shuffle;
      modal.close('apply');
      if (changed) this.restart({ scopeDeckId: selectedScope, shuffle: draftShuffle });
    });
  }

  /* ------------------------------ empty states ----------------------------- */

  _renderEmpty() {
    this.mode = 'empty';
    this._setKindClasses();
    const kind = this.kind;
    const plan = this.planInfo;
    const today = store.getDerived().today;
    const total = plan.total;
    const nextDays = plan.nextDue ? daysBetween(today, plan.nextDue) : null;
    const nextLine = nextDays !== null ? `Next card due ${formatRelativeDay(nextDays)}.` : '';
    const scopeDeck = this.scopeDeckId ? store.getDeck(this.scopeDeckId) : null;
    const scopeLabel = scopeDeck ? ` in ${scopeDeck.name}` : '';

    let title;
    let text;
    let primary;
    let secondary = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="exit">Back</button>`;

    if (kind === 'morning') {
      if (!total) {
        const allowance = getMorningAllowance(today);
        const anyNew = store.getQueueSummary('morning').new;
        if (allowance.paused) {
          title = 'New cards are paused';
          text = 'New cards are paused in Settings. Red retries still appear automatically in Morning; resume new cards whenever you are ready.';
          primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="settings" data-session-primary>${icon('sliders', '', 19)} Open Settings</button>`;
        } else if (allowance.limit > 0 && allowance.remaining === 0) {
          title = 'Daily new-card limit reached';
          text = `You have already introduced ${allowance.used} new ${allowance.used === 1 ? 'card' : 'cards'} today (limit ${allowance.limit}). Red retries still run; new cards return tomorrow or you can raise the limit in Settings.`;
          primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="settings" data-session-primary>${icon('sliders', '', 19)} Open Settings</button>`;
        } else if (anyNew > 0) {
          title = 'Choose subjects for this morning';
          text = 'No Red retries are due and no subject is selected for new cards. Pick one or more subjects to add their new cards to Morning.';
          primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="choose-morning" data-session-primary>${icon('sun', '', 19)} Choose subjects</button>`;
        } else {
          title = 'No new cards to learn';
          text = 'Morning retries Red cards and lets you choose subjects to add new cards. Import notes or add cards to get started; known cards are reviewed in the Evening.';
          primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="plan-queue" data-session-primary>${icon('calendar', '', 19)} Open Plan</button>`;
        }
      } else if (!plan.availableCount) {
        title = 'No Red retries due yet';
        text = `Your Red retries are scheduled for a later morning.${nextLine ? ` ${nextLine}` : ''}`;
        primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="study-ahead" data-session-primary>${icon('play', '', 19)} Study ${pluralize(total, 'card')} ahead</button>`;
      } else {
        title = 'You’re all caught up';
        text = `No new cards or Red retries are due${scopeLabel} right now.${nextLine ? ` ${nextLine}` : ''}`;
        primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="study-ahead" data-session-primary>${icon('play', '', 19)} Study ${pluralize(total, 'card')} ahead</button>`;
      }
    } else if (kind === 'evening') {
      if (!total) {
        title = 'No known cards yet';
        text = 'Evening only reviews cards you already know. Rate a card Orange, Yellow or Green in the Morning (or in a deck review) and it moves here for its future evening reviews. Red cards wait for the next Morning.';
        primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="plan-queue" data-session-primary>${icon('calendar', '', 19)} Open Plan</button>`;
      } else if (!plan.availableCount) {
        title = 'No reviews due tonight';
        text = `All your known cards${scopeLabel} are scheduled for later.${nextLine ? ` ${nextLine}` : ''}`;
        primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="study-ahead" data-session-primary>${icon('play', '', 19)} Study ${pluralize(total, 'card')} ahead</button>`;
      } else {
        title = 'You’re all caught up';
        text = `No known cards are due${scopeLabel} right now.${nextLine ? ` ${nextLine}` : ''}`;
        primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="study-ahead" data-session-primary>${icon('play', '', 19)} Study ${pluralize(total, 'card')} ahead</button>`;
      }
    } else if (kind === 'extra') {
      title = 'No cards in this planned review';
      text = 'The planned folder is empty, its cards were removed, or no card matches this review type. Edit or delete this plan in Calendar.';
      primary = `<button type="button" class="btn btn-primary btn-lg" data-session-action="exit" data-session-primary>${icon('arrowLeft', '', 19)} Go back</button>`;
      secondary = '';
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

    const iconName = kind === 'morning' ? 'sun' : kind === 'evening' ? 'moon' : kind === 'extra' ? 'calendar' : 'circleCheck';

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

  _finish({ early = false } = {}) {
    this._clearTimeLimit();
    if (!early && this.kind === 'extra' && this.planId && this.initialCount > 0) store.completeExtraPlan(this.planId);
    if (early) this._saveResume();
    else clearResumeSnapshot();
    this.earlyFinish = early;
    this.lastAction = null;
    this.mode = 'finish';
    this.busy = false;
    this.flipped = false;
    this.stats.endedAt = Date.now();
    this._setKindClasses();

    const total = this.initialCount;
    const { ratings, totalRatings, startedAt, endedAt } = this.stats;
    const duration = formatDuration(endedAt - startedAt);
    const exitLabel = this._returnTab === 'home' ? 'Back to home' : this._returnTab === 'decks' ? 'Back to decks' : this._returnTab === 'plan' ? 'Back to plan' : this._returnTab === 'calendar' ? 'Back to calendar' : this._returnTab === 'cards' ? 'Back to cards' : 'Done';

    if (early) {
      const remaining = this.queue.length;
      const savedResume = totalRatings > 0 && remaining > 0;
      const earlyText = savedResume
        ? `You completed ${totalRatings} of ${total} ${total === 1 ? 'card' : 'cards'}. ${remaining} remaining ${remaining === 1 ? 'card is' : 'cards are'} saved — resume from Home whenever you are ready.`
        : `Time is up before any ratings. You can start the session again whenever you like.`;
      this.root.innerHTML = `
        <div class="session-inner session-inner--special">
          <header class="session-top session-top--special">
            <span class="session-close-spacer" aria-hidden="true"></span>
            <div class="session-heading">
              <span class="session-title">${escapeHtml(this.title)}</span>
              <span class="session-sub">Time limit reached</span>
            </div>
            <span class="session-count"></span>
          </header>
          <div class="session-special session-finish" role="main">
            <div class="session-finish__burst" aria-hidden="true">${icon('clock', '', 44)}</div>
            <p class="session-special__kicker">${escapeHtml(this.title)} paused</p>
            <h2 class="session-special__title">Time’s up for now.</h2>
            <p class="session-special__text">${escapeHtml(earlyText)}</p>
            <div class="finish-stats" aria-label="Session summary">
              <div class="finish-stat"><strong>${totalRatings}</strong><span>${totalRatings === 1 ? 'Rating' : 'Ratings'}</span></div>
              <div class="finish-stat"><strong>${remaining}</strong><span>Left</span></div>
              <div class="finish-stat"><strong>${ratings.red}</strong><span>Red</span></div>
              <div class="finish-stat"><strong>${escapeHtml(duration)}</strong><span>Time</span></div>
            </div>
            <div class="session-special__actions">
              <button type="button" class="btn btn-primary btn-lg" data-session-action="exit" data-session-primary>${icon('check', '', 19)} ${escapeHtml(exitLabel)}</button>
            </div>
          </div>
        </div>`;
      announce('Time limit reached. Session paused and saved for later.');
      this._focusSpecial();
      return;
    }

    const otherQueue = this.kind === 'morning' ? 'evening' : this.kind === 'evening' ? 'morning' : null;
    const morningOpts = morningQueryOptions(store.getDerived().today);
    let otherButton = '';
    if (otherQueue === 'morning') {
      const other = store.getQueueSummary('morning', morningOpts);
      if (other.new > 0) {
        otherButton = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="choose-morning">${icon('sun', '', 19)} Morning · choose subjects (${other.new} new)</button>`;
      } else if (other.toReview > 0) {
        otherButton = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="start-other" data-queue="morning">${icon('sun', '', 19)} Start Morning Session · ${other.toReview}</button>`;
      }
    } else if (otherQueue === 'evening') {
      const other = store.getQueueSummary('evening');
      if (other.toReview > 0) {
        otherButton = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="start-other" data-queue="evening">${icon('moon', '', 19)} Start Evening Session · ${other.toReview}</button>`;
      }
    }
    // Morning: if there are new cards left in subjects the user did not pick,
    // reopen the Morning chooser instead of silently adding them.
    let moreFolders = '';
    if (this.kind === 'morning') {
      const morningLeft = store.getQueueSummary('morning', morningOpts);
      if (morningLeft.new > 0) {
        moreFolders = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="choose-morning">${icon('sun', '', 19)} More subjects · ${pluralize(morningLeft.new, 'new card')}</button>`;
      }
    } else if (this.kind === 'evening' && this.scopeDeckId) {
      const remaining = this._planIdsFor(null, this.includeAll);
      if (remaining.length) {
        moreFolders = `<button type="button" class="btn btn-secondary btn-lg" data-session-action="study-more">${icon('folder', '', 19)} Other folders · ${pluralize(remaining.length, 'card')}</button>`;
      }
    }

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
          <p class="session-special__text">${total === 1 ? 'Your card is' : 'Your cards are'} scheduled. Come back when the next review is due${ratings.red ? ' — Red cards wait for the next Morning Session' : ''}.</p>
          <div class="finish-stats" aria-label="Session summary">
            <div class="finish-stat"><strong>${total}</strong><span>${total === 1 ? 'Card' : 'Cards'}</span></div>
            <div class="finish-stat"><strong>${totalRatings}</strong><span>${totalRatings === 1 ? 'Rating' : 'Ratings'}</span></div>
            <div class="finish-stat"><strong>${ratings.red}</strong><span>Red</span></div>
            <div class="finish-stat"><strong>${escapeHtml(duration)}</strong><span>Time</span></div>
          </div>
          <div class="session-special__actions">
            <button type="button" class="btn btn-primary btn-lg" data-session-action="exit" data-session-primary>${icon('check', '', 19)} ${escapeHtml(exitLabel)}</button>
            ${moreFolders}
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
      if (action === 'folders') { this.openFolders(); return; }
      if (action === 'undo') { this.undo(); return; }
      if (action === 'settings') { this.exit({ tab: 'settings' }); return; }
      if (action === 'study-ahead') {
        this.app.startSession({ ...this.opts, includeAll: true });
        return;
      }
      if (action === 'study-more') {
        this.restart({ scopeDeckId: null });
        return;
      }
      if (action === 'choose-morning') {
        this.app.launchMorning();
        return;
      }
      if (action === 'start-other') {
        const queue = actionEl.dataset.queue;
        if (queue === 'morning') this.app.launchMorning();
        else this.app.startSession({ kind: 'evening', queue: 'evening' });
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
    // A modal above the session (Folders & shuffle, confirm, etc.) owns the keyboard.
    if (document.body.classList.contains('modal-open')) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'z' && this.mode === 'cards' && this.lastAction && !this.busy) {
      event.preventDefault();
      this.undo();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    const typing = target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]');
    if (typing) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      this.exit();
      return;
    }

    if ((event.key === 'f' || event.key === 'F') && this.mode === 'cards' && !this.busy) {
      event.preventDefault();
      this.openFolders();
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
