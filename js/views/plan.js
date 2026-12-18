/**
 * views/plan.js — daily overview for the single-deck smart sessions (v1.2).
 *
 * There is no manual Morning/Evening queue assignment any more: every card
 * lives in one library and the algorithm routes by knowledge state:
 *   • Morning = new cards + cards not known yet (Red retries / interval 0).
 *   • Evening = known cards (Orange / Yellow / Green history) when due.
 * This page shows both session pools, per-subject counts, quick starts for a
 * single subject, and the default "shuffle inside each subject" preference.
 * Folder/sub-folder selection also lives inside every session.
 */

import * as store from '../store.js';
import { icon } from '../icons.js';
import { loadSessionPrefs } from '../sessionPrefs.js';
import { escapeHtml, pluralize, hashString } from '../utils.js';

function subjectRow(deck, index) {
  const m = store.getQueueSummary('morning', { scopeDeckId: deck.id });
  const e = store.getQueueSummary('evening', { scopeDeckId: deck.id });
  const tone = (hashString(deck.id) + index) % 6;
  const name = escapeHtml(deck.name);
  return `
    <div class="plan-subject-row">
      <span class="deck-badge deck-badge--tone-${tone}" aria-hidden="true">${icon(deck.childIds.length ? 'folder' : 'layers', '', 20)}</span>
      <div class="plan-subject-info">
        <strong class="plan-subject-name">${name}</strong>
        <small class="plan-subject-meta">
          <span class="ps-morning">${m.toReview} morning</span>
          <span class="ps-evening">${e.toReview} evening</span>
          <span>${deck.total} cards</span>
        </small>
      </div>
      <div class="plan-subject-actions">
        <button type="button" class="btn btn-sm plan-subject-btn plan-subject-btn--morning" data-action="start-scope-queue" data-queue="morning" data-scope="${escapeHtml(deck.id)}" aria-label="Start Morning Session for ${name}: ${pluralize(m.toReview, 'card')}"${m.toReview ? '' : ' disabled'}>
          ${icon('sun', '', 16)}<span>${m.toReview}</span>
        </button>
        <button type="button" class="btn btn-sm plan-subject-btn plan-subject-btn--evening" data-action="start-scope-queue" data-queue="evening" data-scope="${escapeHtml(deck.id)}" aria-label="Start Evening Session for ${name}: ${pluralize(e.toReview, 'card')}"${e.toReview ? '' : ' disabled'}>
          ${icon('moon', '', 16)}<span>${e.toReview}</span>
        </button>
      </div>
    </div>`;
}

export function renderPlan() {
  const state = store.getState();
  const derived = store.getDerived();
  const totalCards = state.cards.length;
  const morning = store.getQueueSummary('morning');
  const evening = store.getQueueSummary('evening');
  const prefs = loadSessionPrefs();
  const roots = derived.rootIds.map((id) => derived.decks.get(id)).filter(Boolean);

  const header = `
    <header class="page-header">
      <div class="page-header__copy">
        <p class="eyebrow">Daily rhythm</p>
        <h1>Plan your day</h1>
        <p class="page-sub">One shared deck, two smart sessions. Morning teaches new cards and retries Red ones; Evening reviews only the cards you already know.</p>
      </div>
    </header>`;

  if (!totalCards) {
    return `
      <div class="page plan">
        ${header}
        <section class="empty-state panel">
          <div class="empty-state__art" aria-hidden="true">${icon('calendar', '', 32)}</div>
          <h2>No cards to plan yet</h2>
          <p>Import your Obsidian notes first. Lumen will sort them automatically: new and Red cards go to Morning, known cards to Evening.</p>
          <div class="empty-state__actions">
            <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 19)} Import flashcards</button>
            <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 19)} Try a sample deck</button>
          </div>
        </section>
      </div>`;
  }

  const morningDetail = morning.total
    ? `${pluralize(morning.new, 'new card')} · ${morning.due} Red to retry${morning.future ? ` · ${morning.future} later` : ''}`
    : 'No new cards or Red retries right now.';
  const eveningDetail = evening.total
    ? `${evening.due} due · ${evening.total} known cards${evening.future ? ` · ${evening.future} later` : ''}`
    : 'No known cards yet. They arrive after an Orange, Yellow or Green rating.';

  return `
    <div class="page plan">
      ${header}

      <div class="plan-sessions">
        <section class="plan-summary plan-summary--morning plan-summary--session" aria-label="Morning session plan">
          <div class="plan-summary__main">
            <span class="plan-summary__icon" aria-hidden="true">${icon('sun', '', 26)}</span>
            <div class="plan-summary__copy">
              <p class="plan-summary__eyebrow">Morning · Learn &amp; retry</p>
              <h2>${morning.toReview} <small>${morning.toReview === 1 ? 'card ready' : 'cards ready'}</small></h2>
              <p>${escapeHtml(morningDetail)}</p>
            </div>
          </div>
          <div class="plan-summary__actions">
            <button type="button" class="btn plan-summary__start" data-action="start-plan-queue" data-queue="morning"${morning.total ? '' : ' disabled'}>${icon('play', '', 17)} Start Morning</button>
          </div>
        </section>

        <section class="plan-summary plan-summary--evening plan-summary--session" aria-label="Evening session plan">
          <div class="plan-summary__main">
            <span class="plan-summary__icon" aria-hidden="true">${icon('moon', '', 26)}</span>
            <div class="plan-summary__copy">
              <p class="plan-summary__eyebrow">Evening · Known review</p>
              <h2>${evening.toReview} <small>${evening.toReview === 1 ? 'known card due' : 'known cards due'}</small></h2>
              <p>${escapeHtml(eveningDetail)}</p>
            </div>
          </div>
          <div class="plan-summary__actions">
            <button type="button" class="btn plan-summary__start" data-action="start-plan-queue" data-queue="evening"${evening.total ? '' : ' disabled'}>${icon('play', '', 17)} Start Evening</button>
          </div>
        </section>
      </div>

      <section class="panel plan-shuffle-panel" aria-label="Shuffle preference">
        <div class="plan-shuffle-row">
          <span class="plan-shuffle-icon" aria-hidden="true">${icon('shuffle', '', 20)}</span>
          <div class="plan-shuffle-copy">
            <strong>Shuffle inside each subject</strong>
            <p>Randomises card order only inside the current subject. Two subjects are never mixed: Analysis II cards stay together, FSM stays together, and so on. You can also change this from the folder button during any session.</p>
          </div>
          <button type="button" class="toggle-switch${prefs.shuffle ? ' is-on' : ''}" role="switch" aria-checked="${prefs.shuffle}" aria-label="Shuffle within each subject" data-action="toggle-shuffle-pref"><span aria-hidden="true"></span></button>
        </div>
      </section>

      <section class="panel plan-subjects" aria-labelledby="plan-subjects-title">
        <div class="panel-head">
          <div>
            <h2 id="plan-subjects-title">Subjects &amp; folders</h2>
            <p>Both sessions read this same single deck. Tap a sun/moon count to start that session for one subject, or open a session and use the folder button (top right) to pick a sub-folder or shuffle inside the subject.</p>
          </div>
        </div>
        <div class="plan-subject-list">
          ${roots.map(subjectRow).join('')}
        </div>
      </section>

      <p class="plan-footnote">${icon('info', '', 14)} Morning and Evening never duplicate a card: new and Red cards belong to Morning, known due cards to Evening. Red is always retried in the next Morning Session — never in the Evening. Inside a session, cards of one subject are shown in a block before moving to the next subject.</p>
    </div>`;
}
