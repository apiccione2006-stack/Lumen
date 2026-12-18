/**
 * backupUi.js — export a backup limited to one subject folder.
 */

import * as store from './store.js';
import { icon } from './icons.js';
import { openModal, toast } from './ui.js';
import { dayKey } from './scheduler.js';
import { escapeHtml, slugify } from './utils.js';

function downloadJson(filename, payload) {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function openSubjectBackupModal(app) {
  const derived = store.getDerived();
  const options = [];
  const visit = (id, depth) => {
    const deck = derived.decks.get(id);
    if (!deck) return;
    const info = store.getDecksSummary([deck.id]);
    options.push({ id: deck.id, label: `${'— '.repeat(depth)}${deck.labels.join(' / ')} · ${info.total} cards` });
    for (const childId of deck.childIds) visit(childId, depth + 1);
  };
  for (const rootId of derived.rootIds) visit(rootId, 0);
  if (!options.length) {
    toast('No subjects to export yet.', { tone: 'default' });
    return null;
  }
  const modal = openModal({
    title: 'Export subject backup',
    subtitle: 'Save the cards, progress, tuning, review history, extra plans and exam plans of one subject/sub-folder as a JSON archive.',
    size: 'sm',
    className: 'modal--subject-backup',
    content: `
      <label class="field" for="subject-backup-select">
        <span class="field-label">Subject / folder</span>
        <select id="subject-backup-select" class="input extra-plan-select">
          ${options.map((opt) => `<option value="${escapeHtml(opt.id)}">${escapeHtml(opt.label)}</option>`).join('')}
        </select>
      </label>
      <p class="field-hint" style="margin-top:12px">The archive has the same format as a full Lumen backup, restricted to the selected folder (cards, sources, tuning, logs and plans). Restoring a backup in <b>Settings → Restore backup</b> replaces the current library with the archive contents; keep full backups before restoring.</p>`,
    footer: `<button type="button" class="btn btn-secondary" data-subject-backup-cancel>Cancel</button><button type="button" class="btn btn-primary" data-subject-backup-export>${icon('download', '', 17)} Export JSON</button>`,
  });
  const select = modal.body.querySelector('#subject-backup-select');
  modal.footer.addEventListener('click', (event) => {
    if (event.target.closest('[data-subject-backup-cancel]')) { modal.close('cancel'); return; }
    if (!event.target.closest('[data-subject-backup-export]')) return;
    const deckId = select.value;
    const payload = store.buildBackup({ deckId });
    if (!payload) { toast('Could not build that subject backup.', { tone: 'error' }); return; }
    const deck = derived.decks.get(deckId);
    const name = `lumen-backup-${slugify(deck?.name || deckId)}-${dayKey()}.json`;
    downloadJson(name, payload);
    modal.close('export');
    toast(`Subject backup exported (${payload.state.cards.length} cards).`, { tone: 'success' });
  });
  return modal;
}
