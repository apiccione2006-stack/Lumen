/**
 * cardMoveModal.js — move one flashcard to another deck or sub-folder.
 */

import * as store from './store.js';
import { icon } from './icons.js';
import { openModal, toast } from './ui.js';
import { plainText } from './markdown.js';
import { escapeHtml } from './utils.js';

function targetOptions(derived, currentDeckId) {
  const out = [];
  const visit = (id) => {
    const deck = derived.decks.get(id);
    if (!deck) return;
    if (id !== currentDeckId) {
      out.push(`<option value="${escapeHtml(id)}">${escapeHtml(deck.labels.join(' / '))} · ${deck.total} ${deck.total === 1 ? 'card' : 'cards'}</option>`);
    }
    for (const childId of deck.childIds) visit(childId);
  };
  for (const rootId of derived.rootIds) visit(rootId);
  return out.join('');
}

export function openCardMoveModal(app, cardId) {
  const card = store.getCard(cardId);
  if (!card) {
    toast('That card no longer exists.', { tone: 'error' });
    return null;
  }
  const derived = store.getDerived();
  const currentPath = store.getDeckPath(card.deckId) || card.deckId;
  const options = targetOptions(derived, card.deckId);
  const preview = plainText(card.front, 110) || '(empty question)';

  const modal = openModal({
    title: 'Move flashcard',
    subtitle: 'Choose another deck or sub-folder. Progress, review history and sync stay with the card.',
    size: 'sm',
    className: 'modal--move-card',
    content: `
      <div class="move-card-preview">
        <span class="move-card-preview__icon" aria-hidden="true">${icon('fileText', '', 19)}</span>
        <div class="move-card-preview__copy">
          <strong>${escapeHtml(preview)}</strong>
          <small>Currently in <b>${escapeHtml(currentPath)}</b></small>
        </div>
      </div>
      ${options ? `
        <label class="field" for="move-card-deck">
          <span class="field-label">Move to deck / sub-folder</span>
          <select id="move-card-deck" class="input extra-plan-select">
            <option value="">Choose a destination…</option>
            ${options}
          </select>
        </label>
        <div class="move-card-target" id="move-card-target" role="status"></div>
        <p class="field-hint">The card leaves <b>${escapeHtml(currentPath)}</b> immediately and its counts move to the destination. Re-importing the original note keeps this destination for the card.</p>` : `
        <div class="mini-empty">There is no other deck or sub-folder to move this card to yet. Import another note first.</div>`}`,
    footer: `<button type="button" class="btn btn-secondary" data-move-cancel>Cancel</button><button type="button" class="btn btn-primary" data-move-confirm${options ? ' disabled' : ''}>${icon('folder', '', 17)} Move card</button>`,
  });

  const select = modal.body.querySelector('#move-card-deck');
  const targetInfo = modal.body.querySelector('#move-card-target');
  const confirmBtn = modal.footer.querySelector('[data-move-confirm]');

  if (select) {
    const sync = () => {
      const target = select.value ? derived.decks.get(select.value) : null;
      confirmBtn.disabled = !target;
      if (targetInfo) {
        targetInfo.innerHTML = target
          ? `${icon('arrowRight', '', 15)}<span>New location: <b>${escapeHtml(target.labels.join(' / '))}</b> · ${target.total} ${target.total === 1 ? 'card' : 'cards'} there now</span>`
          : '';
        targetInfo.classList.toggle('is-ready', !!target);
      }
    };
    select.addEventListener('change', sync);
    sync();
  }

  modal.footer.addEventListener('click', (event) => {
    if (event.target.closest('[data-move-cancel]')) { modal.close('cancel'); return; }
    if (!event.target.closest('[data-move-confirm]') || confirmBtn.disabled) return;
    const targetId = select ? select.value : '';
    const targetDeck = targetId ? derived.decks.get(targetId) : null;
    if (!targetDeck) return;
    const moved = store.moveCardToDeck(cardId, targetId);
    modal.close('move');
    if (moved) {
      app.refresh({ preserveScroll: true });
      toast(`Card moved to ${targetDeck.labels.join(' / ')}.`, { tone: 'success', duration: 2400 });
    } else {
      toast('Could not move that card.', { tone: 'error' });
    }
  });

  return modal;
}
