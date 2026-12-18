/**
 * modals.js — import flows for flashcards and daily study plans.
 *
 * Kept as controllers instead of views because they own temporary, local UI
 * state (selected files, paste buffer, validation errors) that should not leak
 * into the main app store until the user confirms.
 */

import * as store from './store.js';
import { parseSource, parseScheduleInput, createSampleSource } from './parser.js';
import { parseDelimitedCards } from './importers.js';
import { assetKind, saveAssetFiles } from './assets.js';
import { openModal, toast } from './ui.js';
import { icon } from './icons.js';
import { escapeHtml, formatBytes, pluralize } from './utils.js';

const CARD_FILE_RE = /\.(md|markdown|txt)$/i;
const DELIMITED_FILE_RE = /\.(csv|tsv)$/i;

function looksLikeDelimitedText(text) {
  const src = String(text || '');
  if (/^#separator:/im.test(src)) return true;
  const lines = src.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 5);
  if (!lines.length) return false;
  return lines.filter((line) => line.split('\t').length >= 2).length >= Math.ceil(lines.length / 2);
}

function afterImport(app, { navigateOnHome = true } = {}) {
  if (app.ui.tab === 'home' && navigateOnHome) app.navigate('decks');
  else app.refresh({ preserveScroll: true });
}

/** One-click "Try a sample deck" used by empty states. */
export function importSampleDeck(app) {
  const source = createSampleSource();
  const result = store.importSources([source], { useEmbeddedSchedule: false });
  toast(`Sample deck added · ${pluralize(result.cards, 'card')}.`, { tone: 'success' });
  afterImport(app);
}

/* ========================================================================== */
/* Import flashcards (files or pasted text)                                   */
/* ========================================================================== */

export function openImportModal(app) {
  const state = {
    tab: 'files',
    parsing: false,
    fileSources: [],
    fileReports: [],
    attachments: [],
    useEmbedded: true,
    pasteText: '',
    pasteDeck: '',
  };

  const handle = openModal({
    title: 'Import flashcards',
    subtitle: 'Obsidian Markdown, CSV/TSV/Anki text and images/audio · stored only on this device',
    size: 'lg',
    className: 'modal--import',
    content: '',
    footer: `
      <button type="button" class="btn btn-secondary" data-import-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-import-submit disabled>Import</button>`,
    bodyClass: 'modal-body--import',
  });

  /* ------------------------------ derived UI ------------------------------ */

  function currentPasteSource() {
    if (!state.pasteText.trim()) return null;
    const fallback = state.pasteDeck.trim() || 'Imported';
    return parseSource({ text: state.pasteText, kind: 'paste', fallbackDeck: fallback });
  }

  function fileStats() {
    const cards = state.fileSources.reduce((n, s) => n + s.cards.length, 0);
    const decks = new Set(state.fileSources.map((s) => s.deckId)).size;
    const parsedFiles = state.fileReports.filter((r) => !r.skipped).length;
    const skippedFiles = state.fileReports.filter((r) => r.skipped).length;
    const attachments = state.attachments.length;
    const attachmentBytes = state.attachments.reduce((n, a) => n + (Number(a.file?.size) || 0), 0);
    return { cards, decks, parsedFiles, skippedFiles, attachments, attachmentBytes };
  }

  function renderHintGrid() {
    return `
      <div class="import-hints" aria-label="Supported formats">
        <div class="import-hint">
          <span class="import-hint__label">Deck tag</span>
          <code>#flashcards/Course/Topic</code>
        </div>
        <div class="import-hint">
          <span class="import-hint__label">Q / A card</span>
          <code>Question ↵ ? ↵ Answer</code>
        </div>
        <div class="import-hint">
          <span class="import-hint__label">Inline card</span>
          <code>Front :: Back</code>
        </div>
      </div>`;
  }

  function renderSrToggle() {
    return `
      <label class="switch-row">
        <input type="checkbox" id="import-use-sr" ${state.useEmbedded ? 'checked' : ''}>
        <span class="switch" aria-hidden="true"></span>
        <span class="switch-row__copy">
          <strong>Use existing SR schedule comments</strong>
          <small>New cards can inherit an Obsidian <code>SR:!date,interval,ease</code> schedule comment. Cards already in Lumen always keep their progress.</small>
        </span>
      </label>`;
  }

  function renderFilesPanel() {
    const { cards, decks, parsedFiles, skippedFiles, attachments, attachmentBytes } = fileStats();
    const hasReports = state.fileReports.length > 0;
    const hasSelection = hasReports || attachments > 0;

    const attachmentsHtml = attachments ? `
      <div class="import-attachments-note">
        <span class="import-summary__icon">${icon('image', '', 19)}</span>
        <div>
          <strong>${pluralize(attachments, 'attachment')} ready · ${formatBytes(attachmentBytes)}</strong>
          <span>Images/audio will be stored offline on this device (not in the text sync file) and can be embedded with <code>![[file.png]]</code>.</span>
        </div>
      </div>` : '';

    const listHtml = hasReports ? `
      <div class="import-summary">
        <div class="import-summary__main">
          <span class="import-summary__icon">${icon('circleCheck', '', 20)}</span>
          <div>
            <strong>${pluralize(parsedFiles, 'file')} ready · ${pluralize(decks, 'deck')} · ${pluralize(cards, 'card')}</strong>
            <span>${skippedFiles ? `${pluralize(skippedFiles, 'file')} skipped (no flashcards found). ` : ''}Unchanged cards keep their progress when you re-import.</span>
          </div>
        </div>
        <button type="button" class="btn btn-quiet btn-sm" data-import-clear-files>Clear</button>
      </div>
      <ul class="import-file-list" aria-label="Files ready to import">
        ${state.fileReports.map((report) => `
          <li class="import-file${report.skipped ? ' is-skipped' : ''}">
            <span class="import-file__icon">${icon(report.error ? 'alert' : 'fileText', '', 18)}</span>
            <span class="import-file__info">
              <strong class="import-file__name">${escapeHtml(report.name)}</strong>
              <span class="import-file__deck">${escapeHtml(report.error ? 'Could not read this file' : report.path || 'No flashcards found — skipped')}</span>
            </span>
            <span class="import-file__count">${report.skipped ? 'Skipped' : pluralize(report.count, 'card')}</span>
          </li>`).join('')}
      </ul>` : '';

    return `
      <div class="dropzone-wrap">
        <button type="button" class="dropzone${hasSelection ? ' dropzone--compact' : ''}" data-import-browse>
          <span class="dropzone__icon">${icon('upload', '', hasSelection ? 22 : 28)}</span>
          <span class="dropzone__copy">
            <strong>${hasSelection ? 'Choose a different set of files' : 'Drop your .md notes, Anki/CSV or images here'}</strong>
            <span>${hasSelection ? 'Tap to browse — this replaces the current selection' : 'or tap to browse. Notes, CSV/TSV text files, images and audio can be selected together.'}</span>
          </span>
        </button>
        <div class="dropzone-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-import-browse>${icon('fileText', '', 17)} Choose files</button>
          <button type="button" class="btn btn-quiet btn-sm" data-import-folder>${icon('folder', '', 17)} Choose folder</button>
          <span class="dropzone-note">.md · .csv/.tsv · images · audio</span>
        </div>
        <input type="file" id="import-file-input" class="visually-hidden" accept=".md,.markdown,.txt,.csv,.tsv,text/markdown,text/plain,text/csv,image/*,audio/*" multiple tabindex="-1">
        <input type="file" id="import-folder-input" class="visually-hidden" webkitdirectory multiple tabindex="-1">
      </div>
      ${state.parsing ? `<div class="import-loading"><span class="spinner" aria-hidden="true"></span><span>Reading your notes and attachments…</span></div>` : ''}
      ${attachmentsHtml}
      ${listHtml}
      ${!hasSelection ? renderHintGrid() : ''}
      <p class="modal-note">A note’s deck comes from its <code>#flashcards/…</code> tag. Notes without a tag use their folder and file name. CSV/TSV columns: <code>Front, Back, optional Folder</code> (Anki HTML is cleaned). Cloze cards use <code>==answer==</code>.</p>`;
  }

  function renderPastePreviewHtml(source) {
    if (!state.pasteText.trim()) {
      return `<span class="paste-preview__idle">Paste Markdown above to see how many cards are detected.</span>`;
    }
    if (!source || !source.cards.length) {
      return `<span class="paste-preview__empty">${icon('info', '', 16)} No cards detected yet. Cards need a line with only <code>?</code> (between blank lines) or an inline <code>Front :: Back</code>.</span>`;
    }
    return `
      <span class="paste-preview__ok">${icon('circleCheck', '', 17)} <strong>${pluralize(source.cards.length, 'card')}</strong> detected in <strong>${escapeHtml(source.labels.join(' / '))}</strong></span>
      <span class="paste-preview__meta">${source.detectedTag ? `Deck tag: <code>#${escapeHtml(source.detectedTag)}</code>` : 'Deck name comes from the field above.'} First card: “${escapeHtml(source.cards[0].front.replace(/\s+/g, ' ').slice(0, 62))}${source.cards[0].front.length > 62 ? '…' : ''}”</span>`;
  }

  function renderPastePanel() {
    const placeholder = `#flashcards/Biology/Cells

What is the powerhouse of the cell?
?
The mitochondrion.

Photosynthesis :: Plants convert light energy into chemical energy.`;
    return `
      <label class="field" for="import-paste-deck">
        <span class="field-label">Deck name <span class="field-optional">used when there is no <code>#flashcards/…</code> tag</span></span>
        <input type="text" id="import-paste-deck" class="input" value="${escapeHtml(state.pasteDeck)}" placeholder="e.g. Biology / Cells" autocomplete="off" autocapitalize="words" spellcheck="false">
      </label>
      <label class="field" for="import-paste-text">
        <span class="field-label">Markdown <span class="field-optional">separate Q/A cards with a blank line</span></span>
        <textarea id="import-paste-text" class="textarea textarea--code" rows="10" placeholder="${escapeHtml(placeholder)}" spellcheck="false" autocapitalize="sentences">${escapeHtml(state.pasteText)}</textarea>
      </label>
      <div class="paste-preview" id="import-paste-preview" aria-live="polite">${renderPastePreviewHtml(currentPasteSource())}</div>
      ${renderHintGrid()}`;
  }

  function renderBody() {
    handle.body.innerHTML = `
      <div class="import-tabs" role="tablist" aria-label="Import method">
        <button type="button" class="import-tab${state.tab === 'files' ? ' is-active' : ''}" data-import-tab="files" role="tab" aria-selected="${state.tab === 'files'}">${icon('folder', '', 18)} Files</button>
        <button type="button" class="import-tab${state.tab === 'paste' ? ' is-active' : ''}" data-import-tab="paste" role="tab" aria-selected="${state.tab === 'paste'}">${icon('clipboard', '', 18)} Paste text</button>
      </div>
      <div class="import-panel" data-import-panel="files" role="tabpanel"${state.tab === 'files' ? '' : ' hidden'}>${renderFilesPanel()}</div>
      <div class="import-panel" data-import-panel="paste" role="tabpanel"${state.tab === 'paste' ? '' : ' hidden'}>${renderPastePanel()}</div>
      ${renderSrToggle()}`;
  }

  function updateFooter() {
    if (!handle.footer) return;
    const submit = handle.footer.querySelector('[data-import-submit]');
    if (!submit) return;
    if (state.tab === 'files') {
      const { cards, attachments } = fileStats();
      submit.disabled = state.parsing || (cards === 0 && attachments === 0);
      if (state.parsing) submit.innerHTML = '<span class="spinner spinner--sm" aria-hidden="true"></span> Reading…';
      else if (cards && attachments) submit.textContent = `Import ${pluralize(cards, 'card')} + ${pluralize(attachments, 'attachment')}`;
      else if (attachments) submit.textContent = `Store ${pluralize(attachments, 'attachment')}`;
      else submit.textContent = cards ? `Import ${pluralize(cards, 'card')}` : 'Import cards';
    } else {
      const source = currentPasteSource();
      const count = source ? source.cards.length : 0;
      submit.disabled = count === 0;
      submit.textContent = count ? `Import ${pluralize(count, 'card')}` : 'Import cards';
    }
  }

  function refreshPastePreview() {
    const preview = handle.body.querySelector('#import-paste-preview');
    if (preview) preview.innerHTML = renderPastePreviewHtml(currentPasteSource());
  }

  function switchTab(tab) {
    if (tab !== 'files' && tab !== 'paste') return;
    state.tab = tab;
    renderBody();
    updateFooter();
  }

  /* ------------------------------ file reading ----------------------------- */

  async function handleFiles(fileList) {
    const all = [...fileList];
    const picked = all.filter((file) => CARD_FILE_RE.test(file.name) || DELIMITED_FILE_RE.test(file.name) || assetKind(file.type || file.name));
    if (!picked.length) {
      toast('Choose Obsidian notes (.md/.txt), CSV/TSV/Anki text files, or image/audio attachments.', { tone: 'error' });
      return;
    }
    state.parsing = true;
    state.fileReports = [];
    state.fileSources = [];
    state.attachments = [];
    renderBody();
    updateFooter();

    const reports = [];
    const byId = new Map();
    const attachments = [];
    for (const file of picked) {
      const relativePath = file.webkitRelativePath || file.name;
      if (assetKind(file.type || file.name)) {
        attachments.push({ file, path: relativePath });
        continue;
      }
      try {
        const text = await file.text();
        const treatAsDelimited = DELIMITED_FILE_RE.test(file.name) || (file.name.toLowerCase().endsWith('.txt') && looksLikeDelimitedText(text));
        if (treatAsDelimited) {
          const fallback = file.name.replace(/\.[^.]+$/, '') || 'Imported';
          const parsed = parseDelimitedCards(text, { fileName: file.name, kind: 'file', fallbackDeck: fallback });
          if (parsed.sources.length) {
            for (const source of parsed.sources) {
              source.path = relativePath;
              byId.set(source.id, source);
            }
            reports.push({
              name: file.name,
              path: parsed.sources.map((s) => s.labels.join(' / ')).join(' · '),
              count: parsed.rows,
              skipped: false,
              error: false,
            });
          } else {
            reports.push({ name: file.name, skipped: true, error: false, count: 0 });
          }
        } else {
          const source = parseSource({ text, fileName: file.name, relativePath: file.webkitRelativePath || '', kind: 'file' });
          source.path = relativePath;
          if (source.cards.length) {
            byId.set(source.id, source);
            reports.push({
              name: file.name,
              path: source.labels.join(' / '),
              count: source.cards.length,
              skipped: false,
              error: false,
            });
          } else {
            reports.push({ name: file.name, skipped: true, error: false, count: 0 });
          }
        }
      } catch (err) {
        reports.push({ name: file.name, skipped: true, error: true, count: 0 });
      }
    }

    state.fileSources = [...byId.values()];
    state.fileReports = reports;
    state.attachments = attachments;
    state.parsing = false;
    if (state.tab === 'files') renderBody();
    updateFooter();
  }

  /* ------------------------------ event wiring ----------------------------- */

  handle.body.addEventListener('click', (event) => {
    const tabBtn = event.target.closest('[data-import-tab]');
    if (tabBtn) { switchTab(tabBtn.dataset.importTab); return; }

    if (event.target.closest('[data-import-browse]')) {
      const input = handle.body.querySelector('#import-file-input');
      if (input) input.click();
      return;
    }
    if (event.target.closest('[data-import-folder]')) {
      const input = handle.body.querySelector('#import-folder-input');
      if (input) input.click();
      return;
    }
    if (event.target.closest('[data-import-clear-files]')) {
      state.fileSources = [];
      state.fileReports = [];
      state.attachments = [];
      renderBody();
      updateFooter();
    }
  });

  handle.body.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'import-file-input' || target.id === 'import-folder-input') {
      const files = [...(target.files || [])];
      target.value = '';
      if (files.length) handleFiles(files);
      return;
    }
    if (target.id === 'import-use-sr') {
      state.useEmbedded = target.checked;
    }
  });

  handle.body.addEventListener('input', (event) => {
    const target = event.target;
    if (target.id === 'import-paste-text') {
      state.pasteText = target.value;
      refreshPastePreview();
      updateFooter();
    } else if (target.id === 'import-paste-deck') {
      state.pasteDeck = target.value;
      refreshPastePreview();
      updateFooter();
    }
  });

  // Drag & drop (desktop/iPad with a trackpad or mouse).
  const setDragState = (on) => {
    const zone = handle.body.querySelector('.dropzone');
    if (zone) zone.classList.toggle('is-dragover', on);
  };
  handle.body.addEventListener('dragover', (event) => {
    if (state.tab === 'files' && event.dataTransfer && [...event.dataTransfer.types].includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDragState(true);
    }
  });
  handle.body.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget || !handle.body.contains(event.relatedTarget)) setDragState(false);
  });
  handle.body.addEventListener('drop', (event) => {
    if (state.tab !== 'files') return;
    event.preventDefault();
    setDragState(false);
    const files = [...(event.dataTransfer?.files || [])];
    if (files.length) handleFiles(files);
  });

  /* --------------------------------- footer -------------------------------- */

  handle.footer.addEventListener('click', async (event) => {
    if (event.target.closest('[data-import-cancel]')) {
      handle.close('cancel');
      return;
    }
    const submit = event.target.closest('[data-import-submit]');
    if (!submit || submit.disabled) return;
    submit.disabled = true;

    let sources = [];
    if (state.tab === 'files') {
      sources = state.fileSources;
    } else {
      const source = currentPasteSource();
      if (source && source.cards.length) sources = [source];
    }
    const attachments = state.tab === 'files' ? state.attachments : [];
    if (!sources.length && !attachments.length) return;

    const parts = [];
    if (attachments.length) {
      const assetRes = await saveAssetFiles(attachments);
      if (assetRes.saved) parts.push(`${pluralize(assetRes.saved, 'attachment')} stored offline`);
      if (!assetRes.saved && !sources.length) {
        toast(assetRes.error || 'Could not store those attachments.', { tone: 'error' });
        return;
      }
    }
    if (sources.length) {
      const result = store.importSources(sources, { useEmbeddedSchedule: state.useEmbedded });
      if (result.cards) {
        let cardPart = `Imported ${pluralize(result.cards, 'card')} into ${pluralize(result.deckCount, 'deck')}`;
        if (result.kept) cardPart += ` · ${result.kept} kept their progress`;
        if (result.seeded) cardPart += ` · ${result.seeded} used their Obsidian schedule`;
        parts.unshift(cardPart);
      } else if (!parts.length) {
        toast('Nothing could be imported from that selection.', { tone: 'error' });
        return;
      }
    }
    handle.close('imported');
    toast(`${parts.join(' · ')}.`, { tone: 'success', duration: 3800 });
    afterImport(app);
  });

  // Initial paint.
  renderBody();
  updateFooter();
  return handle;
}

/* ========================================================================== */
/* Import daily schedule (JSON or plain text)                                 */
/* ========================================================================== */

export function openScheduleModal(app) {
  const derived = store.getDerived();
  const decks = derived.decks;
  const cards = store.getState().cards;
  const roots = derived.rootIds.map((id) => decks.get(id)).filter(Boolean);
  const first = roots[0] || null;
  const second = roots[1] || roots[0] || null;

  const jsonExample = JSON.stringify({
    morning: { decks: [first ? first.labels.join(' / ') : 'Course / Deck'], cards: [] },
    evening: { decks: [second ? second.labels.join(' / ') : 'Course / Other deck'], cards: [] },
  }, null, 2);
  const textExample = `Morning:\n- ${first ? first.labels.join(' / ') : 'Course / Deck'}\nEvening:\n- ${second ? second.labels.join(' / ') : 'Course / Other deck'}`;
  const canExample = Boolean(first);

  let value = '';
  const handle = openModal({
    title: 'Import study plan',
    subtitle: 'Replace Morning and Evening queues from JSON or plain text.',
    size: 'md',
    className: 'modal--schedule',
    content: `
      <div class="schedule-help">
        <p class="schedule-help__lead">List decks by course, full path, sub-deck name, or deck ID. A deck includes all its sub-decks. Use <code>card: &lt;front text&gt;</code> for a single card.</p>
        <div class="schedule-examples">
          <div class="schedule-example">
            <div class="schedule-example__head"><span>Plain text</span><button type="button" class="btn btn-quiet btn-xs" data-schedule-example="text"${canExample ? '' : ' disabled'}>Use example</button></div>
            <pre><code>${escapeHtml(textExample)}</code></pre>
          </div>
          <div class="schedule-example">
            <div class="schedule-example__head"><span>JSON</span><button type="button" class="btn btn-quiet btn-xs" data-schedule-example="json"${canExample ? '' : ' disabled'}>Use example</button></div>
            <pre><code>${escapeHtml(jsonExample)}</code></pre>
          </div>
        </div>
      </div>
      <label class="field schedule-field" for="schedule-input">
        <span class="field-label">Schedule <span class="field-optional">replaces both current queues when applied</span></span>
        <textarea id="schedule-input" class="textarea textarea--code" rows="11" placeholder="${escapeHtml(textExample)}" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
      </label>
      <div class="form-errors" id="schedule-errors" role="alert" hidden></div>`,
    footer: `
      <button type="button" class="btn btn-secondary" data-schedule-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-schedule-apply disabled>${icon('check', '', 18)} Apply plan</button>`,
  });

  const textarea = handle.body.querySelector('#schedule-input');
  const errorBox = handle.body.querySelector('#schedule-errors');
  const applyBtn = handle.footer.querySelector('[data-schedule-apply]');

  const clearErrors = () => {
    errorBox.hidden = true;
    errorBox.innerHTML = '';
  };

  const showErrors = (errors) => {
    errorBox.hidden = false;
    errorBox.innerHTML = `<strong>${icon('alert', '', 17)} Check your schedule</strong><ul>${errors.slice(0, 8).map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>${errors.length > 8 ? `<p>…and ${errors.length - 8} more.</p>` : ''}`;
    errorBox.scrollIntoView({ block: 'nearest' });
  };

  textarea.addEventListener('input', () => {
    value = textarea.value;
    applyBtn.disabled = !value.trim();
    if (!errorBox.hidden) clearErrors();
  });

  handle.body.addEventListener('click', (event) => {
    const exampleBtn = event.target.closest('[data-schedule-example]');
    if (!exampleBtn) return;
    value = exampleBtn.dataset.scheduleExample === 'json' ? jsonExample : textExample;
    textarea.value = value;
    applyBtn.disabled = false;
    clearErrors();
    textarea.focus();
  });

  applyBtn.addEventListener('click', () => {
    const parsed = parseScheduleInput(value, decks, cards);
    if (!parsed.ok) {
      showErrors(parsed.errors);
      return;
    }
    const summary = store.replaceSchedule(parsed.schedule);
    handle.close('applied');
    toast(
      `Study plan saved · Morning: ${pluralize(summary.morning.toReview, 'card')} to review · Evening: ${pluralize(summary.evening.toReview, 'card')} to review.`,
      { tone: 'success', duration: 3400 },
    );
    app.refresh({ preserveScroll: true });
  });

  handle.footer.addEventListener('click', (event) => {
    if (event.target.closest('[data-schedule-cancel]')) handle.close('cancel');
  });

  requestAnimationFrame(() => textarea.focus({ preventScroll: true }));
  return handle;
}
