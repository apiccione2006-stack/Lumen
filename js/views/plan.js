/**
 * views/plan.js — Morning/Evening queue planner.
 * Left: assign decks & sub-decks (tri-state checkboxes).
 * Right: search and assign individual cards.
 */

import * as store from '../store.js';
import { plainText } from '../markdown.js';
import { dueStatus, daysBetween } from '../scheduler.js';
import { icon } from '../icons.js';
import { escapeHtml, pluralize } from '../utils.js';

const PAGE_SIZE = 20;

export function getPlanUi(app) {
  const ui = app.ui;
  if (!ui.plan || typeof ui.plan !== 'object') ui.plan = {};
  const plan = ui.plan;
  if (!['morning', 'evening'].includes(plan.queue)) plan.queue = 'morning';
  if (!plan.expanded || typeof plan.expanded !== 'object') plan.expanded = {};
  for (const queue of ['morning', 'evening']) {
    if (!(plan.expanded[queue] instanceof Set)) plan.expanded[queue] = new Set();
  }
  if (typeof plan.search !== 'string') plan.search = '';
  if (!Number.isFinite(plan.limit) || plan.limit < PAGE_SIZE) plan.limit = PAGE_SIZE;
  return plan;
}

function flattenVisibleDecks(derived, expandedSet) {
  const out = [];
  const visit = (id) => {
    const deck = derived.decks.get(id);
    if (!deck) return;
    out.push(deck);
    if (expandedSet.has(id)) deck.childIds.forEach(visit);
  };
  derived.rootIds.forEach(visit);
  return out;
}

function coveringAncestorName(deckId, assignedDeckSet, decks) {
  const parts = deckId.split('/');
  for (let i = parts.length - 1; i >= 1; i--) {
    const ancestor = parts.slice(0, i).join('/');
    if (assignedDeckSet.has(ancestor)) return decks.get(ancestor)?.name || ancestor;
  }
  return null;
}

function renderDeckRows(app, queue) {
  const plan = getPlanUi(app);
  const derived = store.getDerived();
  const expanded = plan.expanded[queue];
  const deckStates = store.getQueueDeckStates(queue);
  const assignedDeckSet = new Set(store.getState().schedule[queue].decks);
  const visible = flattenVisibleDecks(derived, expanded);
  if (!visible.length) return `<div class="mini-empty">No decks yet. Import a note first.</div>`;

  return visible.map((deck) => {
    const state = deckStates.get(deck.id) || { checked: false, indeterminate: false, coveredByAncestor: false };
    const hasChildren = deck.childIds.length > 0;
    const isExpanded = expanded.has(deck.id);
    const disabled = !!state.coveredByAncestor;
    const ancestorName = disabled ? coveringAncestorName(deck.id, assignedDeckSet, derived.decks) : null;
    const ariaChecked = state.checked ? 'true' : state.indeterminate ? 'mixed' : 'false';
    const name = escapeHtml(deck.name);
    const id = escapeHtml(deck.id);

    let meta = '';
    if (disabled) meta = `Included via ${escapeHtml(ancestorName || 'parent deck')}`;
    else if (hasChildren) meta = `${deck.childIds.length} ${deck.childIds.length === 1 ? 'sub-deck' : 'sub-decks'}${state.indeterminate ? ' · some selected' : ''}`;
    else if (state.indeterminate) meta = 'Some cards selected';

    const chevron = hasChildren
      ? `<button type="button" class="deck-chevron" data-action="plan-toggle-expand" data-deck="${id}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse' : 'Expand'} ${name}">${icon(isExpanded ? 'chevronDown' : 'chevronRight', '', 19)}</button>`
      : `<span class="deck-chevron deck-chevron--empty" aria-hidden="true"></span>`;

    return `
      <div class="plan-deck-row${state.checked ? ' is-checked' : ''}${disabled ? ' is-covered' : ''}" style="--depth:${deck.depth}">
        ${chevron}
        <button type="button" class="check check--sm${state.checked ? ' is-checked' : ''}${state.indeterminate ? ' is-indeterminate' : ''}" role="checkbox" aria-checked="${ariaChecked}" aria-label="${state.checked ? 'Remove' : 'Add'} ${name} ${state.checked ? 'from' : 'to'} ${queue === 'morning' ? 'Morning' : 'Evening'} queue" data-action="plan-toggle-deck" data-deck="${id}"${disabled ? ' disabled' : ''}>
          ${state.checked ? icon('check', '', 15) : state.indeterminate ? icon('minus', '', 15) : ''}
        </button>
        <button type="button" class="plan-deck-main" data-action="plan-toggle-deck" data-deck="${id}"${disabled ? ' disabled' : ''}>
          <span class="plan-deck-main__name">${name}</span>
          ${meta ? `<span class="plan-deck-main__meta">${meta}</span>` : ''}
        </button>
        <span class="deck-counts" aria-label="${deck.due} due, ${deck.new} new, ${deck.total} total">
          <span class="deck-count ${deck.due ? 'is-due' : 'is-zero'}">${deck.due}</span>
          <span class="deck-count ${deck.new ? 'is-new' : 'is-zero'}">${deck.new}</span>
          <span class="deck-count deck-count--total">${deck.total}</span>
        </span>
      </div>`;
  }).join('');
}

/** HTML for the searchable individual-cards list (also used on live search). */
export function renderPlanCardsList(app) {
  const plan = getPlanUi(app);
  const queue = plan.queue;
  const derived = store.getDerived();
  const today = derived.today;
  const state = store.getState();
  const q = state.schedule[queue];
  const cardSet = new Set(q.cards);
  const query = plan.search.trim().toLowerCase();

  if (!state.cards.length) {
    return `<div class="mini-empty">No cards yet. Import notes to assign individual cards.</div>`;
  }

  const records = [];
  for (const card of state.cards) {
    // Red pushes are not stored in the regular plan, but they do control which
    // Evening session a card belongs to. Reflect that truthfully in this list:
    //   • Evening + due Red push  → already included, locked checked ("Pushed by Red")
    //   • Morning + Red push      → reserved for Evening, locked unchecked
    const pendingEvening = card.srs?.pendingQueue === 'evening' && card.srs.reviews > 0;
    const forcedHere = queue === 'evening' && pendingEvening && card.srs.due <= today;
    const reservedMorning = queue === 'morning' && pendingEvening;
    const coveringDeckId = forcedHere || reservedMorning
      ? null
      : q.decks.find((deckId) => store.isInDeck(card, deckId)) || null;
    const checked = forcedHere || (!reservedMorning && (!!coveringDeckId || cardSet.has(card.id)));
    const blocked = forcedHere || reservedMorning || !!coveringDeckId;

    if (query) {
      const frontText = plainText(card.front, 600);
      const backText = plainText(card.back, 600);
      const haystack = `${frontText}\n${backText}\n${card.front}\n${card.back}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }
    const status = dueStatus(card, today);
    const rank = status.kind === 'due' ? 0 : status.kind === 'new' ? 1 : 2;

    let metaHtml;
    if (forcedHere) {
      const late = Math.max(0, daysBetween(card.srs.due, today));
      metaHtml = `Pushed by Red · ${late > 0 ? `Due (${late}d late)` : 'Due today'}`;
    } else if (reservedMorning) {
      metaHtml = 'Reserved for Evening · Red push';
    } else {
      const prefix = coveringDeckId
        ? `Included via ${derived.decks.get(coveringDeckId)?.name || coveringDeckId}`
        : derived.decks.get(card.deckId)?.name || card.deckId;
      metaHtml = `${prefix} · ${status.label}`;
    }

    records.push({
      card,
      checked,
      blocked,
      forcedHere,
      reservedMorning,
      coveringDeckId,
      coveringName: coveringDeckId ? derived.decks.get(coveringDeckId)?.name || coveringDeckId : null,
      deckName: derived.decks.get(card.deckId)?.name || card.deckId,
      status,
      metaHtml,
      rank,
      frontPreview: plainText(card.front, 120) || 'Untitled card',
    });
  }

  records.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.rank === 1) {
      return String(a.card.createdAt || '').localeCompare(String(b.card.createdAt || '')) || a.card.id.localeCompare(b.card.id);
    }
    return String(a.card.srs?.due || '').localeCompare(String(b.card.srs?.due || '')) || a.card.id.localeCompare(b.card.id);
  });

  if (!records.length) {
    return `<div class="mini-empty">No cards match “${escapeHtml(plan.search.trim())}”.</div>`;
  }

  const visible = records.slice(0, plan.limit);
  const remaining = records.length - visible.length;

  const queueName = queue === 'morning' ? 'Morning' : 'Evening';
  const rows = visible.map((rec) => {
    const label = escapeHtml(rec.frontPreview);
    let aria;
    if (rec.forcedHere) aria = `${label} is pushed to Evening by a Red rating`;
    else if (rec.reservedMorning) aria = `${label} is reserved for Evening after a Red rating`;
    else aria = `${rec.checked ? 'Remove' : 'Add'} card ${label} ${rec.checked ? 'from' : 'to'} ${queueName} queue`;
    return `
      <div class="plan-card-row${rec.checked ? ' is-checked' : ''}${rec.blocked ? ' is-covered' : ''}">
        <button type="button" class="check check--sm${rec.checked ? ' is-checked' : ''}" role="checkbox" aria-checked="${rec.checked}" aria-label="${escapeHtml(aria)}" data-action="plan-toggle-card" data-card="${escapeHtml(rec.card.id)}"${rec.blocked ? ' disabled' : ''}>
          ${rec.checked ? icon('check', '', 15) : ''}
        </button>
        <div class="plan-card-row__main">
          <span class="plan-card-row__front">${label}</span>
          <span class="plan-card-row__meta">
            <span class="status-dot status-dot--${rec.status.kind}" aria-hidden="true"></span>
            <span class="plan-card-row__meta-text">${escapeHtml(rec.metaHtml)}</span>
          </span>
        </div>
      </div>`;
  }).join('');

  return `
    <div class="plan-card-list" role="group" aria-label="Cards${query ? ` matching ${escapeHtml(plan.search.trim())}` : ''}">
      ${rows}
    </div>
    <div class="plan-cards-foot">
      <span>Showing ${visible.length} of ${pluralize(records.length, 'card')}${query ? ' matching' : ''}</span>
      ${remaining > 0 ? `<button type="button" class="btn btn-secondary btn-sm" data-action="plan-load-more">Show ${Math.min(PAGE_SIZE, remaining)} more</button>` : ''}
    </div>`;
}

export function renderPlan(app) {
  const plan = getPlanUi(app);
  const queue = plan.queue;
  const state = store.getState();
  const morning = store.getQueueSummary('morning');
  const evening = store.getQueueSummary('evening');
  const summary = queue === 'morning' ? morning : evening;
  const queueName = queue === 'morning' ? 'Morning' : 'Evening';
  const hasCards = state.cards.length > 0;

  return `
    <div class="page plan plan--${queue}" data-queue="${queue}">
      <header class="page-header">
        <div class="page-header__copy">
          <p class="eyebrow">Daily rhythm</p>
          <h1>Plan your day</h1>
          <p class="page-sub">Choose decks or single cards for each study window. Sessions review what is due or new.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-secondary" data-action="open-schedule-import">${icon('upload', '', 18)} Import schedule</button>
        </div>
      </header>

      <div class="segmented plan-switch" role="tablist" aria-label="Queue to plan">
        <button type="button" class="segment${queue === 'morning' ? ' is-active' : ''}" role="tab" aria-selected="${queue === 'morning'}" data-action="plan-set-queue" data-queue="morning">
          ${icon('sun', '', 18)} <span>Morning</span> <span class="segment__count">${morning.toReview}</span>
        </button>
        <button type="button" class="segment${queue === 'evening' ? ' is-active' : ''}" role="tab" aria-selected="${queue === 'evening'}" data-action="plan-set-queue" data-queue="evening">
          ${icon('moon', '', 18)} <span>Evening</span> <span class="segment__count">${evening.toReview}</span>
        </button>
      </div>

      <section class="plan-summary plan-summary--${queue}" aria-label="${queueName} queue summary">
        <div class="plan-summary__main">
          <span class="plan-summary__icon" aria-hidden="true">${icon(queue === 'morning' ? 'sun' : 'moon', '', 26)}</span>
          <div class="plan-summary__copy">
            <h2>${queueName} Queue</h2>
            <p>${summary.total
              ? `${summary.due} due · ${summary.new} new · ${summary.total} in queue${summary.pushed ? ` · ${summary.pushed} pushed by Red` : ''}${summary.future ? ` · ${summary.future} later` : ''}`
              : 'Nothing assigned yet. Pick decks or cards below.'}</p>
          </div>
        </div>
        <div class="plan-summary__actions">
          ${summary.total ? `<button type="button" class="btn btn-quiet plan-summary__clear" data-action="plan-clear-queue" data-queue="${queue}">Clear</button>` : ''}
          <button type="button" class="btn plan-summary__start" data-action="start-plan-queue" data-queue="${queue}"${summary.total ? '' : ' disabled'}>${icon('play', '', 17)} Start session</button>
        </div>
      </section>

      ${hasCards ? `
      <div class="plan-grid">
        <section class="panel plan-panel" aria-labelledby="plan-decks-title">
          <div class="panel-head">
            <div>
              <h2 id="plan-decks-title">Decks &amp; sub-decks</h2>
              <p>Toggle a deck to include all of its cards.</p>
            </div>
          </div>
          <div class="plan-deck-tree">
            ${renderDeckRows(app, queue)}
          </div>
        </section>

        <section class="panel plan-panel plan-panel--cards" aria-labelledby="plan-cards-title">
          <div class="panel-head">
            <div>
              <h2 id="plan-cards-title">Individual cards</h2>
              <p>Fine-tune ${queueName} with single cards.</p>
            </div>
          </div>
          <div class="search-field">
            <span class="search-field__icon" aria-hidden="true">${icon('search', '', 18)}</span>
            <input type="search" id="plan-card-search" class="input search-field__input" placeholder="Search cards by text…" value="${escapeHtml(plan.search)}" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Search cards">
            <button type="button" class="search-clear" data-plan-clear-search aria-label="Clear search"${plan.search ? '' : ' hidden'}>${icon('x', '', 16)}</button>
          </div>
          <div id="plan-cards-list" class="plan-cards-list">${renderPlanCardsList(app)}</div>
        </section>
      </div>` : `
      <section class="empty-state panel">
        <div class="empty-state__art" aria-hidden="true">${icon('calendar', '', 32)}</div>
        <h2>No cards to plan yet</h2>
        <p>Import your Obsidian notes first, then assign decks and individual cards to Morning and Evening.</p>
        <div class="empty-state__actions">
          <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 19)} Import flashcards</button>
          <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 19)} Try a sample deck</button>
        </div>
      </section>`}

      <p class="plan-footnote">${icon('info', '', 14)} Queues stay on this device and carry over day to day. Sessions include cards that are due or new, plus any card pushed to Evening by a Red rating — even if its deck is not assigned to Evening. If nothing is due, you can still study ahead.</p>
    </div>`;
}

/**
 * Live search wiring. Only the card list is replaced while typing, so the
 * search input never loses focus or the iOS keyboard.
 */
export function mountPlan(root, app) {
  const input = root.querySelector('#plan-card-search');
  const clearBtn = root.querySelector('[data-plan-clear-search]');
  const list = root.querySelector('#plan-cards-list');
  if (!input || !list) return;
  const plan = getPlanUi(app);

  const refresh = () => {
    plan.search = input.value;
    plan.limit = PAGE_SIZE;
    if (clearBtn) clearBtn.hidden = input.value.length === 0;
    list.innerHTML = renderPlanCardsList(app);
  };

  input.addEventListener('input', refresh);
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      input.value = '';
      refresh();
      input.focus({ preventScroll: true });
    });
  }
}
