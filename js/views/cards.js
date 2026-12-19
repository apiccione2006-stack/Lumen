/**
 * views/cards.js — searchable card browser with suspension, pause-folder,
 * leech detection, single-card reset and Obsidian deep links.
 */

import * as store from '../store.js';
import { icon } from '../icons.js';
import { plainText } from '../markdown.js';
import { cardIsKnown, cardIsNew, cardIsSuspended } from '../statsModel.js';
import { obsidianUriForSource } from '../obsidian.js';
import { escapeHtml, pluralize } from '../utils.js';

export const LEECH_THRESHOLD = 4;
const PAGE_SIZE = 80;

function ensureUi(app) {
  const ui = app.ui;
  if (typeof ui.cardSearch !== 'string') ui.cardSearch = '';
  if (typeof ui.cardStatus !== 'string') ui.cardStatus = 'all';
  if (typeof ui.cardScope !== 'string') ui.cardScope = '';
  if (!Number.isFinite(ui.cardLimit) || ui.cardLimit < PAGE_SIZE) ui.cardLimit = PAGE_SIZE;
  const derived = store.getDerived();
  if (ui.cardScope && !derived.decks.has(ui.cardScope)) ui.cardScope = '';
  return ui;
}

function scopeOptions(derived, selected) {
  const out = [`<option value="">All subjects</option>`];
  const visit = (id, depth) => {
    const deck = derived.decks.get(id);
    if (!deck) return;
    const paused = store.isDeckPaused(id);
    out.push(`<option value="${escapeHtml(id)}"${id === selected ? ' selected' : ''}>${'&nbsp;&nbsp;'.repeat(depth)}${depth ? '↳ ' : ''}${escapeHtml(deck.name)}${paused ? ' (paused)' : ''}</option>`);
    for (const childId of deck.childIds) visit(childId, depth + 1);
  };
  for (const rootId of derived.rootIds) visit(rootId, 0);
  return out.join('');
}

function inScope(card, scope) {
  return !scope || card.deckId === scope || card.deckId.startsWith(`${scope}/`);
}

export function renderCards(app) {
  const state = store.getState();
  const derived = store.getDerived();
  const today = derived.today;
  const ui = ensureUi(app);
  const roots = derived.rootIds.map((id) => derived.decks.get(id)).filter(Boolean);

  const all = state.cards.map((card) => {
    const srs = card.srs || {};
    const deckPath = store.getDeckPath(card.deckId) || card.deckId;
    const suspended = cardIsSuspended(card);
    const deckPaused = store.isDeckPaused(card.deckId);
    const isNew = cardIsNew(card);
    const known = cardIsKnown(card);
    const due = !isNew && srs.due <= today;
    const lapses = Number(srs.lapses) || 0;
    return { card, srs, deckPath, suspended, deckPaused, isNew, known, due, lapses, leech: lapses >= LEECH_THRESHOLD };
  });
  const difficultTotal = all.filter((r) => r.leech && !r.suspended).length;

  const query = ui.cardSearch.trim().toLowerCase();
  const filtered = all.filter((r) => {
    if (!inScope(r.card, ui.cardScope)) return false;
    if (query) {
      const hay = `${r.card.front}\n${r.card.back}\n${r.deckPath}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    switch (ui.cardStatus) {
      case 'new': return r.isNew && !r.suspended && !r.deckPaused;
      case 'learning': return !r.isNew && !r.known && !r.suspended && !r.deckPaused;
      case 'known': return r.known && !r.suspended && !r.deckPaused;
      case 'due': return r.due && !r.suspended && !r.deckPaused;
      case 'difficult': return r.leech && !r.suspended;
      case 'suspended': return r.suspended;
      case 'paused': return r.deckPaused && !r.suspended;
      default: return true;
    }
  }).sort((a, b) => a.deckPath.localeCompare(b.deckPath, undefined, { numeric: true, sensitivity: 'base' }) || String(a.card.front).localeCompare(String(b.card.front)) || a.card.id.localeCompare(b.card.id));

  const totalMatching = filtered.length;
  const visible = filtered.slice(0, ui.cardLimit);
  const scopeDeck = ui.cardScope ? derived.decks.get(ui.cardScope) : null;
  const scopePaused = scopeDeck ? store.isDeckPaused(ui.cardScope) : false;
  const pausedRootCount = roots.filter((deck) => store.isDeckPaused(deck.id)).length;
  const suspendedTotal = all.filter((r) => r.suspended).length;

  const searchBar = `
    <div class="cards-toolbar panel" role="search">
      <div class="search-field cards-search">
        <span class="search-field__icon" aria-hidden="true">${icon('search', '', 19)}</span>
        <input type="search" id="cards-search-input" class="search-field__input" value="${escapeHtml(ui.cardSearch)}" placeholder="Search front, back or folder…" aria-label="Search cards" autocomplete="off" spellcheck="false">
      </div>
      <div class="cards-filters">
        <label class="cards-filter">
          <span>Status</span>
          <select id="cards-status-filter" class="input cards-select">
            <option value="all"${ui.cardStatus === 'all' ? ' selected' : ''}>All cards</option>
            <option value="new"${ui.cardStatus === 'new' ? ' selected' : ''}>New</option>
            <option value="learning"${ui.cardStatus === 'learning' ? ' selected' : ''}>Learning / Red</option>
            <option value="known"${ui.cardStatus === 'known' ? ' selected' : ''}>Known</option>
            <option value="due"${ui.cardStatus === 'due' ? ' selected' : ''}>Due now</option>
            <option value="difficult"${ui.cardStatus === 'difficult' ? ' selected' : ''}>Difficult (≥${LEECH_THRESHOLD} Red)</option>
            <option value="suspended"${ui.cardStatus === 'suspended' ? ' selected' : ''}>Suspended</option>
            <option value="paused"${ui.cardStatus === 'paused' ? ' selected' : ''}>In paused folders</option>
          </select>
        </label>
        <label class="cards-filter">
          <span>Folder</span>
          <select id="cards-scope-filter" class="input cards-select">
            ${scopeOptions(derived, ui.cardScope)}
          </select>
        </label>
      </div>
      ${ui.cardScope ? `
        <div class="cards-scope-bar">
          <span>${icon('folder', '', 16)} ${escapeHtml(scopeDeck?.labels.join(' / ') || ui.cardScope)}${scopePaused ? ' · paused' : ''}</span>
          <button type="button" class="btn btn-sm ${scopePaused ? 'btn-primary' : 'btn-secondary'}" data-action="toggle-deck-paused" data-deck="${escapeHtml(ui.cardScope)}">${icon(scopePaused ? 'play' : 'pause', '', 15)} ${scopePaused ? 'Resume folder' : 'Pause folder'}</button>
        </div>` : ''}
    </div>`;

  const leechBanner = difficultTotal ? `
    <section class="cards-leech panel" aria-label="Difficult cards">
      <span class="cards-leech__icon" aria-hidden="true">${icon('alert', '', 20)}</span>
      <div class="cards-leech__copy">
        <strong>${pluralize(difficultTotal, 'difficult card')} · ${LEECH_THRESHOLD}+ Red lapses</strong>
        <p>Cards forgotten repeatedly are usually too dense. Open the original note, simplify them, suspend them temporarily, or reset a single card without touching its deck.</p>
      </div>
      <button type="button" class="btn btn-sm btn-secondary" data-action="cards-filter-difficult">${ui.cardStatus === 'difficult' ? 'Show all' : 'Show difficult'}</button>
    </section>` : '';

  const rowsHtml = visible.map((r) => {
    const card = r.card;
    const id = escapeHtml(card.id);
    const source = state.sources.find((s) => s.id === card.sourceId);
    const uri = obsidianUriForSource(source);
    const badges = [];
    if (r.suspended) badges.push('<span class="card-badge card-badge--paused">Suspended</span>');
    if (r.deckPaused && !r.suspended) badges.push('<span class="card-badge card-badge--paused">Folder paused</span>');
    if (!r.suspended && !r.deckPaused) {
      if (r.isNew) badges.push('<span class="card-badge card-badge--new">New</span>');
      else if (!r.known) badges.push('<span class="card-badge card-badge--learning">Learning / Red</span>');
      else badges.push('<span class="card-badge card-badge--known">Known</span>');
      if (r.due) badges.push('<span class="card-badge card-badge--due">Due</span>');
    }
    if (r.leech && !r.suspended) badges.push(`<span class="card-badge card-badge--leech">Difficult · ${r.lapses} Red</span>`);
    const front = plainText(card.front, 150) || '(empty question)';
    const meta = `${escapeHtml(r.deckPath)}${r.lapses ? ` · ${r.lapses} Red lapse${r.lapses === 1 ? '' : 's'}` : ''}${!r.isNew ? ` · due ${escapeHtml(r.srs.due || '')}` : ''}`;
    return `
      <li class="card-row${r.suspended || r.deckPaused ? ' is-inactive' : ''}">
        <div class="card-row__main">
          <p class="card-row__front" title="${escapeHtml(front)}">${escapeHtml(front)}</p>
          <div class="card-row__meta">
            <span class="card-row__badges">${badges.join('')}</span>
            <small>${meta}</small>
          </div>
        </div>
        <div class="card-row__actions">
          ${uri ? `<a class="icon-btn card-row__action card-row__open" href="${escapeHtml(uri)}" target="_blank" rel="noopener noreferrer" aria-label="Open original note in Obsidian: ${escapeHtml(card.front.slice(0, 40))}" title="Open in Obsidian">${icon('externalLink', '', 17)}</a>` : ''}
          <button type="button" class="icon-btn card-row__action" data-action="move-card" data-card="${id}" aria-label="Move card: ${escapeHtml(front.slice(0, 40))}" title="Move to another deck / sub-folder">${icon('folder', '', 17)}</button>
          <button type="button" class="icon-btn card-row__action" data-action="toggle-card-suspend" data-card="${id}" aria-label="${r.suspended ? 'Resume card' : 'Suspend card'}: ${escapeHtml(front.slice(0, 40))}" title="${r.suspended ? 'Resume card' : 'Suspend card'}">${icon(r.suspended ? 'play' : 'pause', '', 17)}</button>
          <button type="button" class="icon-btn card-row__action card-row__action--danger" data-action="reset-card-progress" data-card="${id}" aria-label="Reset progress for this card" title="Reset this card's progress">${icon('rotateCcw', '', 17)}</button>
          <button type="button" class="icon-btn card-row__action card-row__action--danger" data-action="delete-card" data-card="${id}" aria-label="Delete card: ${escapeHtml(front.slice(0, 40))}" title="Delete this flashcard">${icon('trash', '', 17)}</button>
        </div>
      </li>`;
  }).join('');

  const emptyFiltered = !all.length ? `
    <section class="empty-state panel">
      <div class="empty-state__art" aria-hidden="true">${icon('search', '', 32)}</div>
      <h2>No cards in your library</h2>
      <p>Import your Obsidian notes to browse, search and manage individual cards.</p>
      <div class="empty-state__actions">
        <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 19)} Import flashcards</button>
        <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 19)} Try a sample deck</button>
      </div>
    </section>` : (totalMatching ? '' : `<section class="panel cards-empty"><div class="empty-state__art" aria-hidden="true">${icon('search', '', 28)}</div><h2>No cards match these filters</h2><p>Try a different search, status or folder.</p><button type="button" class="btn btn-secondary" data-action="cards-clear-filters">Clear filters</button></section>`);

  return `
    <div class="page cards-page">
      <header class="page-header">
        <div class="page-header__copy">
          <p class="eyebrow">Library</p>
          <h1>Cards</h1>
          <p class="page-sub">Search every card, move it to another deck or sub-folder, delete a single flashcard, suspend difficult ones, pause an entire folder and jump back to the original Obsidian note.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-secondary" data-action="navigate" data-tab="decks">${icon('arrowLeft', '', 17)} Decks</button>
          <button type="button" class="btn btn-primary" data-action="open-import">${icon('plus', '', 17)} Import</button>
        </div>
      </header>

      ${searchBar}
      ${leechBanner}

      <div class="cards-summary">
        <span>${all.length ? `Showing <b>${visible.length}</b> of <b>${totalMatching}</b> matching card${totalMatching === 1 ? '' : 's'}` : 'No cards'}</span>
        <span>${suspendedTotal ? `${pluralize(suspendedTotal, 'suspended card')}` : 'No suspended cards'}${pausedRootCount ? ` · ${pluralize(pausedRootCount, 'paused subject')}` : ''}</span>
      </div>

      ${emptyFiltered || `<ul class="card-list panel" aria-label="Cards">${rowsHtml}</ul>`}
      ${totalMatching > visible.length ? `<div class="cards-more"><button type="button" class="btn btn-secondary" data-action="cards-show-more">Show ${Math.min(PAGE_SIZE, totalMatching - visible.length)} more cards</button></div>` : ''}
    </div>`;
}

/** Live bindings for search/filter inputs on the Cards view. */
export function mountCards(root, app) {
  const search = root.querySelector('#cards-search-input');
  if (search) {
    search.addEventListener('input', () => {
      const pos = search.selectionStart;
      app.ui.cardSearch = search.value;
      app.ui.cardLimit = PAGE_SIZE;
      app.refresh({ preserveScroll: true });
      requestAnimationFrame(() => {
        const fresh = document.getElementById('cards-search-input');
        if (fresh) {
          fresh.focus({ preventScroll: true });
          try { fresh.setSelectionRange(pos, pos); } catch (err) { /* noop */ }
        }
      });
    });
  }
  const status = root.querySelector('#cards-status-filter');
  if (status) status.addEventListener('change', () => {
    app.ui.cardStatus = status.value;
    app.ui.cardLimit = PAGE_SIZE;
    app.refresh({ preserveScroll: true });
  });
  const scope = root.querySelector('#cards-scope-filter');
  if (scope) scope.addEventListener('change', () => {
    app.ui.cardScope = scope.value;
    app.ui.cardLimit = PAGE_SIZE;
    app.refresh({ preserveScroll: true });
  });
}
