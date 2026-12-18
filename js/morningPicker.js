/**
 * morningPicker.js — interactive subject + sub-folder picker for Morning.
 *
 * Shared by the Morning start chooser and the in-session Morning subjects
 * sheet. A parent selection covers all of its sub-folders; to choose only a
 * sub-folder, uncheck the parent and check that sub-folder. Selecting a
 * partially-checked parent selects the whole parent. The selection is always
 * an antichain (no selected scope is nested inside another).
 */

import { icon } from './icons.js';
import { escapeHtml, pluralize } from './utils.js';

export function isScopeCoveredByAncestor(id, selected) {
  for (const scope of selected || []) {
    if (scope && scope !== id && id.startsWith(`${scope}/`)) return scope;
  }
  return null;
}

export function hasSelectedDescendant(id, selected) {
  for (const scope of selected || []) {
    if (scope && scope !== id && scope.startsWith(`${id}/`)) return true;
  }
  return false;
}

/** Pure scope toggle (returns a new Set). */
export function toggleScopeSelection(id, selected) {
  const next = new Set(selected || []);
  if (isScopeCoveredByAncestor(id, next)) return next;
  if (next.has(id)) {
    next.delete(id);
    return next;
  }
  for (const scope of [...next]) {
    if (scope.startsWith(`${id}/`)) next.delete(scope);
  }
  next.add(id);
  return next;
}

/** Build the tree of subjects/folders that currently have new cards. */
export function buildMorningSubjectTree(derived, getNewCount) {
  const build = (deck) => {
    if (!deck) return null;
    const newCount = Math.max(0, Number(getNewCount(deck.id)) || 0);
    if (!newCount) return null;
    const children = deck.childIds.map((id) => build(derived.decks.get(id))).filter(Boolean);
    return { id: deck.id, name: deck.name, depth: deck.depth, newCount, children };
  };
  return derived.rootIds.map((id) => build(derived.decks.get(id))).filter(Boolean);
}

function collectNodes(nodes, map) {
  for (const node of nodes) {
    map.set(node.id, node);
    collectNodes(node.children, map);
  }
}

function renderNodes(nodes, picker) {
  return nodes.map((node) => {
    const coveredBy = isScopeCoveredByAncestor(node.id, picker.selected);
    const selected = picker.selected.has(node.id) || !!coveredBy;
    const partial = !selected && hasSelectedDescendant(node.id, picker.selected);
    const hasChildren = node.children.length > 0;
    const expanded = picker.expanded.has(node.id);
    const name = escapeHtml(node.name);
    const id = escapeHtml(node.id);
    const meta = hasChildren
      ? `${node.children.length} ${node.children.length === 1 ? 'sub-folder' : 'sub-folders'} · ${pluralize(node.newCount, 'new card')}`
      : pluralize(node.newCount, 'new card');
    const row = `
      <div class="morning-node-row" style="--depth:${Math.min(node.depth || 0, 4)}">
        ${hasChildren
          ? `<button type="button" class="morning-node__chev" data-morning-expand="${id}" aria-expanded="${expanded}" aria-label="${expanded ? 'Collapse' : 'Expand'} ${name}">${icon(expanded ? 'chevronDown' : 'chevronRight', '', 16)}</button>`
          : '<span class="morning-node__chev morning-node__chev--empty" aria-hidden="true"></span>'}
        <button type="button" class="morning-subject morning-node${selected ? ' is-selected' : ''}${partial ? ' is-partial' : ''}${coveredBy ? ' is-inherited' : ''}" data-morning-subject="${id}" role="checkbox" aria-checked="${partial ? 'mixed' : selected}"${coveredBy ? ' aria-disabled="true" title="Included by the parent folder"' : ''}>
          <span class="morning-check" aria-hidden="true">${partial ? icon('minus', '', 14) : (selected ? icon('check', '', 15) : '')}</span>
          <span class="morning-subject__icon" aria-hidden="true">${icon(hasChildren ? 'folder' : 'fileText', '', 18)}</span>
          <span class="morning-subject__copy">
            <strong>${name}</strong>
            <small>${meta}</small>
          </span>
          <span class="folder-row__count">${node.newCount}</span>
        </button>
      </div>`;
    return row + (hasChildren && expanded ? renderNodes(node.children, picker) : '');
  }).join('');
}

export class MorningSubjectPicker {
  constructor({ container, tree, selected = [], onChange = null, expanded = null }) {
    this.container = container;
    this.tree = tree || [];
    this.nodeById = new Map();
    collectNodes(this.tree, this.nodeById);
    // Keep an antichain: ignore ids not in the tree and drop a child already covered by a selected parent.
    this.selected = new Set();
    for (const id of selected || []) {
      if (!this.nodeById.has(id)) continue;
      if ([...this.selected].some((scope) => id.startsWith(`${scope}/`))) continue;
      for (const scope of [...this.selected]) if (scope.startsWith(`${id}/`)) this.selected.delete(scope);
      this.selected.add(id);
    }
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.expanded = new Set(expanded || this.tree.filter((node) => node.children.length).map((node) => node.id));
    this._onClick = (event) => this._handleClick(event);
    this.container.addEventListener('click', this._onClick);
    this.render();
  }

  render() {
    this.container.innerHTML = `<div class="morning-tree">${renderNodes(this.tree, this)}</div>`;
  }

  _changed() {
    this.render();
    if (this.onChange) this.onChange(this.getSelected());
  }

  _handleClick(event) {
    const expandBtn = event.target.closest('[data-morning-expand]');
    if (expandBtn) {
      const id = expandBtn.dataset.morningExpand;
      if (this.expanded.has(id)) this.expanded.delete(id); else this.expanded.add(id);
      this.render();
      return;
    }
    const btn = event.target.closest('[data-morning-subject]');
    if (!btn) return;
    const id = btn.dataset.morningSubject;
    if (!this.nodeById.has(id)) return;
    if (isScopeCoveredByAncestor(id, this.selected)) return;
    this.selected = toggleScopeSelection(id, this.selected);
    this._changed();
  }

  getSelected() {
    return [...this.selected];
  }

  getSelectedNewCount() {
    let total = 0;
    for (const id of this.selected) {
      const node = this.nodeById.get(id);
      if (node) total += node.newCount;
    }
    return total;
  }

  destroy() {
    this.container.removeEventListener('click', this._onClick);
  }
}
