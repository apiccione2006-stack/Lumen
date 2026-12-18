/**
 * views/decks.js — expandable Deck > Sub-deck tree with multi-select review.
 */

import * as store from '../store.js';
import { icon } from '../icons.js';
import { escapeHtml, pluralize } from '../utils.js';

function computeSelectionStates(selectedSet, deckMap) {
  const hasSelectedBelow = new Set();
  for (const id of selectedSet) {
    const parts = id.split('/');
    for (let i = 1; i < parts.length; i++) hasSelectedBelow.add(parts.slice(0, i).join('/'));
  }
  const states = new Map();
  for (const id of deckMap.keys()) {
    const parts = id.split('/');
    let coveredBy = null;
    for (let i = parts.length - 1; i >= 1; i--) {
      const ancestor = parts.slice(0, i).join('/');
      if (selectedSet.has(ancestor)) { coveredBy = ancestor; break; }
    }
    const explicit = selectedSet.has(id);
    const checked = explicit || !!coveredBy;
    states.set(id, {
      explicit,
      coveredBy,
      checked,
      indeterminate: !checked && hasSelectedBelow.has(id),
    });
  }
  return states;
}

function countsHtml(deck) {
  return `
    <span class="deck-counts" aria-label="${deck.due} due, ${deck.new} new, ${deck.total} total">
      <span class="deck-count ${deck.due ? 'is-due' : 'is-zero'}">${deck.due}</span>
      <span class="deck-count ${deck.new ? 'is-new' : 'is-zero'}">${deck.new}</span>
      <span class="deck-count deck-count--total">${deck.total}</span>
    </span>`;
}

function renderNode(deck, ctx) {
  const { decks, expanded, selectMode, selectionStates } = ctx;
  const hasChildren = deck.childIds.length > 0;
  const isExpanded = expanded.has(deck.id);
  const name = escapeHtml(deck.name);
  const id = escapeHtml(deck.id);
  const subMeta = hasChildren ? `${deck.childIds.length} ${deck.childIds.length === 1 ? 'sub-deck' : 'sub-decks'}` : '';

  const chevron = hasChildren
    ? `<button type="button" class="deck-chevron" data-action="toggle-deck-expand" data-deck="${id}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse' : 'Expand'} ${name}">${icon(isExpanded ? 'chevronDown' : 'chevronRight', '', 19)}</button>`
    : `<span class="deck-chevron deck-chevron--empty" aria-hidden="true"></span>`;

  let html;
  if (!selectMode) {
    html = `
      <div class="deck-row" style="--depth:${deck.depth}">
        ${chevron}
        <button type="button" class="deck-main" data-action="${hasChildren ? 'toggle-deck-expand' : 'start-deck'}" data-deck="${id}" aria-label="${hasChildren ? `${isExpanded ? 'Collapse' : 'Expand'} ${name}` : `Review ${name}`}">
          <span class="deck-main__icon${deck.parentId ? ' deck-main__icon--child' : ''}" aria-hidden="true">${icon(deck.parentId ? 'folder' : 'layers', '', 19)}</span>
          <span class="deck-main__titles">
            <span class="deck-main__name">${name}</span>
            ${subMeta ? `<span class="deck-main__meta">${subMeta}</span>` : ''}
          </span>
        </button>
        ${countsHtml(deck)}
        <button type="button" class="deck-play" data-action="start-deck" data-deck="${id}" aria-label="Review ${name}">${icon('play', '', 17)}</button>
      </div>`;
  } else {
    const sel = selectionStates.get(deck.id) || { checked: false, indeterminate: false, coveredBy: null };
    const disabled = !!sel.coveredBy;
    const ancestorName = disabled ? decks.get(sel.coveredBy)?.name || sel.coveredBy : '';
    const ariaChecked = sel.checked ? 'true' : sel.indeterminate ? 'mixed' : 'false';
    const meta = disabled ? `Included via ${escapeHtml(ancestorName)}` : subMeta;
    html = `
      <div class="deck-row deck-row--select${sel.checked ? ' is-checked' : ''}${disabled ? ' is-covered' : ''}" style="--depth:${deck.depth}">
        ${chevron}
        <button type="button" class="check${sel.checked ? ' is-checked' : ''}${sel.indeterminate ? ' is-indeterminate' : ''}" role="checkbox" aria-checked="${ariaChecked}" aria-label="Select ${name}" data-action="toggle-deck-select" data-deck="${id}"${disabled ? ' disabled' : ''}>
          ${sel.checked ? icon('check', '', 16) : sel.indeterminate ? icon('minus', '', 16) : ''}
        </button>
        <button type="button" class="deck-main" data-action="toggle-deck-select" data-deck="${id}"${disabled ? ' disabled' : ''}>
          <span class="deck-main__titles">
            <span class="deck-main__name">${name}</span>
            ${meta ? `<span class="deck-main__meta">${meta}</span>` : ''}
          </span>
        </button>
        ${countsHtml(deck)}
      </div>`;
  }

  if (hasChildren && isExpanded) {
    for (const childId of deck.childIds) {
      const child = decks.get(childId);
      if (child) html += renderNode(child, ctx);
    }
  }
  return html;
}

export function renderDecks(app) {
  const ui = app.ui;
  const derived = store.getDerived();
  const { decks, rootIds } = derived;
  const totalCards = store.getState().cards.length;

  // Drop stale ids (decks can disappear after deleting a source).
  for (const id of [...ui.deckSelection]) if (!decks.has(id)) ui.deckSelection.delete(id);
  for (const id of [...ui.deckExpanded]) if (!decks.has(id)) ui.deckExpanded.delete(id);
  if (!decks.size) {
    ui.deckSelectMode = false;
    ui.deckSelection.clear();
  }
  const selectMode = !!ui.deckSelectMode && totalCards > 0;
  const selectedIds = [...ui.deckSelection].filter((id) => decks.has(id));
  const selectionStates = computeSelectionStates(new Set(selectedIds), decks);
  const ctx = { decks, expanded: ui.deckExpanded, selectMode, selectionStates };
  const summary = selectedIds.length ? store.getDecksSummary(selectedIds) : null;

  const header = `
    <header class="page-header">
      <div class="page-header__copy">
        <p class="eyebrow">Library</p>
        <h1>Decks</h1>
        <p class="page-sub">Review one deck, or select several to combine.</p>
      </div>
      ${totalCards > 0 ? `
      <div class="page-actions">
        <button type="button" class="btn btn-secondary${selectMode ? ' is-active' : ''}" data-action="toggle-deck-select-mode">${selectMode ? 'Cancel' : 'Select'}</button>
        <button type="button" class="btn btn-primary" data-action="open-import">${icon('plus', '', 18)} Import</button>
      </div>` : ''}
    </header>`;

  if (!totalCards) {
    return `
      <div class="page decks">
        ${header}
        <section class="empty-state panel">
          <div class="empty-state__art" aria-hidden="true">${icon('layers', '', 34)}</div>
          <h2>No decks yet</h2>
          <p>Import your Obsidian <code>.md</code> notes or paste Markdown to build your first deck. Tags like <code>#flashcards/Course/Topic</code> and folder names shape the tree automatically.</p>
          <div class="empty-state__actions">
            <button type="button" class="btn btn-primary btn-lg" data-action="open-import">${icon('upload', '', 19)} Import flashcards</button>
            <button type="button" class="btn btn-secondary btn-lg" data-action="load-sample">${icon('sparkles', '', 19)} Try a sample deck</button>
          </div>
        </section>
      </div>`;
  }

  const treeRows = rootIds.map((id) => renderNode(decks.get(id), ctx)).join('');

  return `
    <div class="page decks${selectMode ? ' is-selecting' : ''}">
      ${header}
      ${selectMode ? `<div class="select-hint">${icon('info', '', 17)}<span>Tap decks to combine them. Choosing a course includes all its sub-decks.</span></div>` : ''}
      ${!selectMode ? `
        <div class="deck-legend" aria-hidden="true">
          <span></span><span></span>
          <span class="deck-legend__counts"><span>Due</span><span>New</span><span>Total</span></span>
          <span></span>
        </div>` : ''}
      <section class="panel deck-tree${selectMode ? ' deck-tree--select' : ''}" aria-label="Decks">
        ${treeRows}
      </section>
      ${selectMode && selectedIds.length && summary ? `
        <div class="select-dock" role="region" aria-label="Selected decks">
          <div class="select-dock__info">
            <strong>${pluralize(selectedIds.length, 'deck')} selected</strong>
            <span>${summary.toReview > 0 ? `${summary.due} due · ${summary.new} new · ${summary.total} cards` : `${summary.total} cards · nothing due now`}</span>
          </div>
          <button type="button" class="btn btn-primary select-dock__go" data-action="start-selected-decks">${icon('play', '', 17)} Start review</button>
        </div>` : ''}
    </div>`;
}
