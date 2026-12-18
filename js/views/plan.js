/**
 * views/plan.js — daily overview for the single-deck smart sessions (v1.2+).
 *
 * Every card lives in one library and the algorithm routes by knowledge state:
 *   • Morning = Red retries / interval-0 learning cards (always included)
 *     + ONLY the new cards of the subjects the user explicitly picks.
 *     No subject is selected automatically and no choice is remembered.
 *   • Evening = known cards (Orange / Yellow / Green history) when due.
 * This page shows both session pools, per-subject counts, quick starts, and
 * the default "shuffle inside each subject" preference. Folder/sub-folder
 * selection also lives inside every session.
 */

import * as store from '../store.js';
import { icon } from '../icons.js';
import { loadSessionPrefs } from '../sessionPrefs.js';
import { getMorningAllowance, morningQueryOptions } from '../studyLimits.js';
import { renderExtraPlanRow } from '../extraPlanUi.js';
import { escapeHtml, pluralize, hashString } from '../utils.js';

function subjectRow(deck, index, morningOpts) {
  const m = store.getQueueSummary('morning', { scopeDeckId: deck.id, ...morningOpts });
  const e = store.getQueueSummary('evening', { scopeDeckId: deck.id });
  const tone = (hashString(deck.id) + index) % 6;
  const name = escapeHtml(deck.name);
  return `
    <div class="plan-subject-row">
      <span class="deck-badge deck-badge--tone-${tone}" aria-hidden="true">${icon(deck.childIds.length ? 'folder' : 'layers', '', 20)}</span>
      <div class="plan-subject-info">
        <strong class="plan-subject-name">${name}</strong>
        <small class="plan-subject-meta">
          <span class="ps-morning">${m.new} new · ${m.due} red</span>
          <span class="ps-evening">${e.toReview} evening</span>
          <span>${deck.total} cards</span>
        </small>
      </div>
      <div class="plan-subject-actions">
        <button type="button" class="btn btn-sm plan-subject-btn plan-subject-btn--morning" data-action="start-scope-queue" data-queue="morning" data-scope="${escapeHtml(deck.id)}" aria-label="Start Morning with new cards from ${name} plus all Red retries${m.new ? '' : ' (no new cards in this subject)'}" title="All Red retries + this subject's new cards"${m.new ? '' : ' disabled'}>
          ${icon('sun', '', 16)}<span>${m.new}</span>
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
  const allowance = getMorningAllowance(derived.today);
  const morningOpts = morningQueryOptions(derived.today);
  const morningPotential = store.getQueueSummary('morning');
  const morning = store.getQueueSummary('morning', morningOpts);
  const evening = store.getQueueSummary('evening');
  const prefs = loadSessionPrefs();
  const roots = derived.rootIds.map((id) => derived.decks.get(id)).filter(Boolean);

  const header = `
    <header class="page-header">
      <div class="page-header__copy">
        <p class="eyebrow">Daily rhythm</p>
        <h1>Plan your day</h1>
        <p class="page-sub">One shared deck, two smart sessions. Morning always retries Red cards and lets you choose which subjects add new cards; Evening reviews only the cards you already know.</p>
      </div>
    </header>`;

  if (!totalCards) {
    return `
      <div class="page plan">
        ${header}
        <section class="empty-state panel">
          <div class="empty-state__art" aria-hidden="true">${icon('calendar', '', 32)}</div>
          <h2>No cards to plan yet</h2>
          <p>Import your Obsidian notes first. Red cards are always retried in Morning; there you choose which subjects add new cards, while Evening reviews known cards when due.</p>
          <div class="empty-state__actions">
            <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 19)} Import flashcards</button>
            <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 19)} Try a sample deck</button>
          </div>
        </section>
      </div>`;
  }

  const newSubjectCount = roots.filter((deck) => store.getQueueSummary('morning', { scopeDeckId: deck.id }).new > 0).length;
  const morningReady = morning.due + morning.new;
  const limitBlocked = allowance.paused || (allowance.limit > 0 && allowance.remaining === 0 && morningPotential.new > 0);
  let morningDetail;
  if (morningReady > 0 || limitBlocked) {
    const parts = [];
    if (allowance.paused) parts.push('New cards paused in Settings');
    else if (allowance.limit > 0) parts.push(`New-card limit: ${allowance.used}/${allowance.limit} used · ${allowance.remaining} left today`);
    if (morning.due > 0) parts.push(`${pluralize(morning.due, 'Red retry', 'Red retries')} always included`);
    else parts.push('No Red retries due');
    if (morning.new > 0) parts.push(`${pluralize(morning.new, 'new card')} across ${pluralize(newSubjectCount, 'subject')} to choose from`);
    else if (limitBlocked) parts.push('no new cards can be added now');
    else parts.push('no new cards waiting');
    if (morning.future > 0) parts.push(`${morning.future} later`);
    morningDetail = parts.join(' · ');
  } else if (morning.future > 0) {
    morningDetail = `Nothing due right now · ${pluralize(morning.future, 'Red retry', 'Red retries')} scheduled for later`;
  } else {
    morningDetail = 'No Red retries or new cards right now.';
  }
  const eveningDetail = evening.total
    ? `${evening.due} due · ${evening.total} known cards${evening.future ? ` · ${evening.future} later` : ''}`
    : 'No known cards yet. They arrive after an Orange, Yellow or Green rating.';
  const todayPlans = store.getExtraPlansOn(derived.today);

  return `
    <div class="page plan">
      ${header}

      <div class="plan-sessions">
        <section class="plan-summary plan-summary--morning plan-summary--session" aria-label="Morning session plan">
          <div class="plan-summary__main">
            <span class="plan-summary__icon" aria-hidden="true">${icon('sun', '', 26)}</span>
            <div class="plan-summary__copy">
              <p class="plan-summary__eyebrow">Morning · Red retries + your subjects</p>
              <h2>${morning.due} <small>${morning.due === 1 ? 'Red retry due' : 'Red retries due'}</small></h2>
              <p>${escapeHtml(morningDetail)}</p>
            </div>
          </div>
          <div class="plan-summary__actions">
            <button type="button" class="btn plan-summary__start" data-action="start-plan-queue" data-queue="morning"${morningReady ? '' : ' disabled'}>${icon('play', '', 17)} ${morning.new > 0 ? 'Choose Morning subjects' : 'Start Morning'}</button>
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
            <button type="button" class="btn plan-summary__start" data-action="start-plan-queue" data-queue="evening"${evening.toReview ? '' : ' disabled'}>${icon('play', '', 17)} Start Evening</button>
          </div>
        </section>
      </div>

      <section class="panel plan-extras" aria-labelledby="plan-extras-title">
        <div class="panel-head plan-extras__head">
          <div>
            <h2 id="plan-extras-title">Extra reviews planned today</h2>
            <p>Planned from Calendar. They are added alongside the algorithmic sessions and only reschedule cards when you rate them.</p>
          </div>
          <div class="plan-extras__actions">
            <button type="button" class="btn btn-sm btn-secondary" data-action="navigate" data-tab="calendar">${icon('calendar', '', 16)} Calendar</button>
            <button type="button" class="btn btn-sm btn-primary" data-action="open-extra-plan" data-date="${derived.today}">${icon('plus', '', 16)} Add extra</button>
          </div>
        </div>
        ${todayPlans.length
          ? `<div class="extra-plan-list">${todayPlans.map((plan) => renderExtraPlanRow(plan, { today: derived.today })).join('')}</div>`
          : `<p class="plan-extras__empty">${icon('info', '', 16)} Nothing extra planned for today. Open Calendar to plan one for a future day.</p>`}
      </section>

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
            <p>Sun adds that subject's new cards to Morning — all Red retries are always included. Moon starts Evening reviews for that subject's known cards when due. Inside any session, the folder button (top right) narrows to a sub-folder or changes shuffle.</p>
          </div>
        </div>
        <div class="plan-subject-list">
          ${roots.map((deck, index) => subjectRow(deck, index, morningOpts)).join('')}
        </div>
      </section>

      <p class="plan-footnote">${icon('info', '', 14)} Morning never pulls in new cards automatically: every morning you choose the subjects (or tap one sun button here). Red retries are always included and never enter Evening. Known cards due belong to Evening. Inside a session, cards of one subject are shown in a block before moving to the next subject; shuffle only reorders cards within the same subject.</p>
    </div>`;
}
