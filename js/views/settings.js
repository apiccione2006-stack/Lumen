/**
 * views/settings.js — appearance, deck tuning, library, backup and reset.
 */

import * as store from '../store.js';
import { icon } from '../icons.js';
import { toast, confirmDialog, alertDialog } from '../ui.js';
import { escapeHtml, formatBytes, formatShortDate, pluralize, APP_VERSION } from '../utils.js';
import { loadSessionPrefs, saveSessionPrefs } from '../sessionPrefs.js';
import { loadReminderPrefs, saveReminderPrefs, reminderPermission } from '../reminders.js';
import { loadObsidianVault, saveObsidianVault } from '../obsidian.js';
import { assetsSummary, listAssets, saveAssetFiles } from '../assets.js';

const SOURCE_ICONS = { file: 'fileText', paste: 'clipboard', sample: 'sparkles' };

const EASE_OPTIONS = [
  [0.5, '0.5× · gentle'],
  [0.75, '0.75× · slower'],
  [1, '1.0× · standard'],
  [1.25, '1.25× · faster'],
  [1.5, '1.5× · intense'],
];
const MAX_INTERVAL_OPTIONS = [
  [30, '30 days'],
  [60, '60 days'],
  [90, '90 days'],
  [180, '6 months'],
  [365, '1 year'],
  [540, '18 months'],
  [730, '2 years'],
  [1095, '3 years'],
];

function fmtMultiplier(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '1.0×';
  return `${Number.isInteger(n * 10) ? n.toFixed(1) : String(n)}×`;
}

function formatMaxInterval(days) {
  const known = MAX_INTERVAL_OPTIONS.find(([value]) => value === Number(days));
  if (known) return known[1];
  const n = Number(days) || 0;
  if (n % 365 === 0) return `${n / 365} ${n === 365 ? 'year' : 'years'}`;
  if (n >= 30) return `${Math.round(n / 30)} months`;
  return `${n} days`;
}

function sourceRow(source) {
  const deckPath = store.getDeckPath(source.deckId) || source.deckId || 'Unknown deck';
  const imported = formatShortDate(source.importedAt);
  return `
    <li class="source-row">
      <span class="source-row__icon" aria-hidden="true">${icon(SOURCE_ICONS[source.kind] || 'fileText', '', 19)}</span>
      <span class="source-row__info">
        <strong class="source-row__name">${escapeHtml(source.name)}</strong>
        <span class="source-row__meta">${escapeHtml(deckPath)} · ${pluralize(source.cardCount || 0, 'card')}${imported ? ` · ${escapeHtml(imported)}` : ''}</span>
      </span>
      <button type="button" class="icon-btn icon-btn--ghost-danger source-row__delete" data-action="delete-source" data-source="${escapeHtml(source.id)}" aria-label="Delete source ${escapeHtml(source.name)} and its cards" title="Delete source">${icon('trash', '', 18)}</button>
    </li>`;
}

/* ------------------------------ deck tuning ------------------------------- */

function collectVisibleTuningDecks(derived, expanded) {
  const out = [];
  const visit = (id) => {
    const deck = derived.decks.get(id);
    if (!deck) return;
    out.push(deck);
    if (expanded.has(id)) deck.childIds.forEach(visit);
  };
  derived.rootIds.forEach(visit);
  return out;
}

function tuningSelect({ field, deck, ownValue, options, formatValue }) {
  const list = options.map(([value, label]) => ({ value: String(value), label }));
  if (ownValue !== undefined && !list.some((o) => Number(o.value) === Number(ownValue))) {
    list.push({ value: String(ownValue), label: `${formatValue(ownValue)} · custom` });
  }
  list.sort((a, b) => Number(a.value) - Number(b.value));
  const label = field === 'easeMultiplier' ? 'Ease multiplier' : 'Max interval';
  const firstLabel = deck.parentId ? 'Inherit' : 'Default';
  const isOwn = ownValue !== undefined;
  return `
    <select class="tune-select" data-tuning-field="${field}" data-deck="${escapeHtml(deck.id)}" aria-label="${label} for ${escapeHtml(deck.name)}">
      <option value=""${isOwn ? '' : ' selected'}>${firstLabel}</option>
      ${list.map((o) => `<option value="${o.value}"${isOwn && Number(o.value) === Number(ownValue) ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
    </select>`;
}

function tuningRow(deck, ctx) {
  const info = store.getDeckTuningInfo(deck.id);
  const { own, effective, sources } = info;
  const ownAny = Object.keys(own).length > 0;
  const hasChildren = deck.childIds.length > 0;
  const isExpanded = ctx.expanded.has(deck.id);
  const inheritedFrom = [...new Set(
    [sources.easeMultiplier, sources.maxInterval].filter((id) => id && id !== deck.id),
  )].map((id) => ctx.derived.decks.get(id)?.name || id);

  const note = inheritedFrom.length
    ? ` · inherited from ${escapeHtml(inheritedFrom.join(' & '))}`
    : ownAny ? ' · custom' : ' · default';

  const chevron = hasChildren
    ? `<button type="button" class="deck-chevron" data-action="toggle-tune-expand" data-deck="${escapeHtml(deck.id)}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse' : 'Expand'} ${escapeHtml(deck.name)}">${icon(isExpanded ? 'chevronDown' : 'chevronRight', '', 19)}</button>`
    : `<span class="deck-chevron deck-chevron--empty" aria-hidden="true"></span>`;

  const name = escapeHtml(deck.name);
  const id = escapeHtml(deck.id);

  return `
    <div class="tune-row${ownAny ? ' is-custom' : ''}" style="--depth:${deck.depth}">
      ${chevron}
      <div class="tune-row__main">
        <div class="tune-row__title">
          <strong class="tune-row__name">${name}</strong>
          ${ownAny ? `<span class="tune-badge">Custom</span><button type="button" class="btn btn-quiet btn-xs tune-reset" data-action="reset-deck-tuning" data-deck="${id}" aria-label="Reset tuning for ${name}">Reset</button>` : ''}
        </div>
        <span class="tune-row__effective">Effective ${fmtMultiplier(effective.easeMultiplier)} growth · max ${formatMaxInterval(effective.maxInterval)}${note}</span>
      </div>
      <div class="tune-row__controls">
        <label class="tune-control">
          <span class="tune-control__label">Ease multiplier</span>
          ${tuningSelect({ field: 'easeMultiplier', deck, ownValue: own.easeMultiplier, options: EASE_OPTIONS, formatValue: fmtMultiplier })}
        </label>
        <label class="tune-control">
          <span class="tune-control__label">Max interval</span>
          ${tuningSelect({ field: 'maxInterval', deck, ownValue: own.maxInterval, options: MAX_INTERVAL_OPTIONS, formatValue: formatMaxInterval })}
        </label>
      </div>
    </div>`;
}

function renderTuningPanel(app) {
  const derived = store.getDerived();
  const expanded = app.ui && app.ui.tuneExpanded instanceof Set ? app.ui.tuneExpanded : new Set();
  const decks = collectVisibleTuningDecks(derived, expanded);
  return `
    <section class="panel settings-panel" aria-labelledby="set-tuning">
      <div class="panel-head">
        <div>
          <h2 id="set-tuning">Scheduling by deck</h2>
          <p>New cards start at <b>Orange 1 day · Yellow 2 days · Green 4 days</b>. Tune later growth and the maximum gap for harder or easier subjects; sub-decks inherit the nearest tuned parent.</p>
        </div>
      </div>
      ${decks.length
        ? `<div class="tune-tree" role="group" aria-label="Deck scheduling settings">${decks.map((deck) => tuningRow(deck, { derived, expanded })).join('')}</div>`
        : `<div class="mini-empty">No decks yet. Import notes to tune their scheduling.</div>`}
      <p class="field-hint">The ease multiplier scales intervals <em>after</em> a card’s first successful review (0.75× is gentler, 1.25× is faster). Max interval caps how long any card can wait. Changes apply from the next rating — existing due dates are untouched.</p>
    </section>`;
}

function renderStudyLimitsPanel() {
  const prefs = loadSessionPrefs();
  const rem = loadReminderPrefs();
  const permission = reminderPermission();
  const active = rem.enabled && permission === 'granted';
  const limitChoices = [0, 10, 15, 20, 25, 30, 45, 60, 90];
  if (prefs.sessionTimeLimit && !limitChoices.includes(Number(prefs.sessionTimeLimit))) limitChoices.push(Number(prefs.sessionTimeLimit));
  limitChoices.sort((a, b) => a - b);
  const permissionLabel = permission === 'granted'
    ? 'Notifications allowed on this device'
    : permission === 'denied'
      ? 'Notifications blocked — allow them in browser/site settings'
      : permission === 'unsupported'
        ? 'Notifications are not supported in this browser'
        : 'Enabling asks for notification permission';
  return `
    <section class="panel settings-panel" aria-labelledby="set-limits">
      <div class="panel-head">
        <div>
          <h2 id="set-limits">Study limits &amp; reminders</h2>
          <p>Device-local limits for new cards and session length, plus optional local study reminders.</p>
        </div>
      </div>
      <div class="study-limit-grid">
        <label class="field" for="study-daily-new">
          <span class="field-label">Daily new-card limit <span class="field-optional">0 = no limit</span></span>
          <input type="number" id="study-daily-new" class="input" min="0" max="999" step="1" inputmode="numeric" data-study-pref="dailyNewLimit" value="${prefs.dailyNewLimit}">
        </label>
        <label class="field" for="study-time-limit">
          <span class="field-label">Session time limit <span class="field-optional">pauses &amp; saves session</span></span>
          <select id="study-time-limit" class="input" data-study-pref="sessionTimeLimit">
            ${limitChoices.map((m) => `<option value="${m}"${Number(prefs.sessionTimeLimit) === m ? ' selected' : ''}>${m === 0 ? 'No time limit' : `${m} minutes`}</option>`).join('')}
          </select>
        </label>
      </div>
      <label class="switch-row study-pause-switch">
        <input type="checkbox" id="study-pause-new" data-study-pref="pauseNew"${prefs.pauseNew ? ' checked' : ''}>
        <span class="switch" aria-hidden="true"></span>
        <span class="switch-row__copy"><strong>Pause new cards</strong><small>Morning keeps retrying Red/learning cards only; no new cards are added until you turn this off.</small></span>
      </label>
      <p class="field-hint" id="study-limits-status" role="status">The daily new-card limit counts first-time new cards in Morning; Red retries are never limited. A time limit pauses the session and saves it for Resume on Home.</p>

      <div class="study-reminders">
        <div class="study-reminders__head">
          <div>
            <strong>${icon('bell', '', 17)} Study reminders</strong>
            <span class="study-reminders__status${active ? ' is-on' : ''}">${active ? 'On' : 'Off'} · ${escapeHtml(permissionLabel)}</span>
          </div>
          <div class="button-row">
            <button type="button" class="btn btn-sm ${active ? 'btn-secondary' : 'btn-primary'}" data-reminder-toggle>${active ? 'Turn off' : 'Enable reminders'}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-reminder-test>${icon('bell', '', 15)} Test</button>
          </div>
        </div>
        <div class="study-reminders__times">
          <label class="field" for="reminder-morning"><span class="field-label">Morning</span><input type="time" id="reminder-morning" class="input" data-reminder-time="morning" value="${rem.morning}"></label>
          <label class="field" for="reminder-evening"><span class="field-label">Evening</span><input type="time" id="reminder-evening" class="input" data-reminder-time="evening" value="${rem.evening}"></label>
          <label class="field" for="reminder-extras"><span class="field-label">Extra plans</span><input type="time" id="reminder-extras" class="input" data-reminder-time="extras" value="${rem.extras}"></label>
        </div>
        <p class="field-hint">Reminders are local notifications (no server/push). They fire while Lumen is open — including an installed PWA left in the background — and only when there is something ready to review or planned for that day. If the OS fully closes the app, open Lumen to see your sessions and plans.</p>
      </div>
    </section>`;
}

function renderAttachmentsPanel() {
  const summary = assetsSummary();
  const list = listAssets();
  const vault = loadObsidianVault();
  return `
    <section class="panel settings-panel" aria-labelledby="set-attachments">
      <div class="panel-head panel-head--row">
        <div>
          <h2 id="set-attachments">Attachments &amp; Obsidian links</h2>
          <p>Images and audio embedded in your cards are stored offline in IndexedDB on this device (not in the text sync file).</p>
        </div>
        <span class="attachment-summary">${summary.count ? `${pluralize(summary.count, 'attachment')} · ${formatBytes(summary.bytes)}` : 'No attachments yet'}</span>
      </div>
      <label class="field" for="obsidian-vault-input">
        <span class="field-label">Obsidian vault name <span class="field-optional">optional, used for “Open in Obsidian” links</span></span>
        <input type="text" id="obsidian-vault-input" class="input" value="${escapeHtml(vault)}" placeholder="e.g. Università" autocomplete="off" spellcheck="false">
      </label>
      <div class="button-row attachment-actions">
        <button type="button" class="btn btn-secondary" data-attachments-browse>${icon('image', '', 17)} Add images / audio</button>
        ${summary.count ? `<button type="button" class="btn btn-danger-soft" data-action="clear-attachments">${icon('trash', '', 17)} Remove all attachments</button>` : ''}
        <input type="file" id="assets-file-input" class="visually-hidden" accept="image/*,audio/*" multiple tabindex="-1">
      </div>
      ${list.length ? `<ul class="asset-list">${list.slice(0, 12).map((asset) => `<li><span class="asset-list__icon">${icon(asset.kind === 'audio' ? 'clock' : 'image', '', 16)}</span><span class="asset-list__name">${escapeHtml(asset.name)}</span><small>${formatBytes(asset.size)}</small></li>`).join('')}${list.length > 12 ? `<li class="asset-list__more">+${list.length - 12} more attachments</li>` : ''}</ul>` : ''}
      <p class="field-hint">Folder imports in <b>Import flashcards</b> automatically register image/audio files next to your notes; you can also add them here. Use <code>![[diagram.png]]</code> or <code>![[clip.mp3]]</code> in a card. Attachments stay device-local: add them on the phone too if you sync cards.</p>
    </section>`;
}

/* ------------------------------- cloud sync ------------------------------- */

function formatSyncTime(ts) {
  if (!ts) return 'Never';
  try {
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
  } catch (err) {
    return new Date(ts).toLocaleString();
  }
}

function cloudHelpHtml() {
  return `
    <details class="cloud-help">
      <summary>${icon('info', '', 16)}<span>How to set up the private sync repository</span></summary>
      <ol class="cloud-help__steps">
        <li>On GitHub create a <strong>private</strong> repository (for example <code>lumen-sync</code>) and tick <strong>Add a README</strong> so its branch exists. Keep it separate from the public app repository.</li>
        <li>Open <a class="md-link" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Fine-grained personal access tokens → Generate new token</a>. Set <strong>Repository access → Only select repositories → lumen-sync</strong> and <strong>Permissions → Contents → Read and write</strong> (Metadata read-only is added automatically). Generate and copy the token.</li>
        <li>Paste the token and <code>your-username/lumen-sync</code> here, then <strong>Connect &amp; sync</strong>. On your other device enter the same token and repository: it downloads everything automatically.</li>
      </ol>
      <p class="cloud-help__note">The token is saved only in this browser on this device. Synced data lives in your private repository and never includes the token.</p>
    </details>`;
}

export function renderCloudSyncPanel(app = {}) {
  const sync = app.sync;
  const status = sync && typeof sync.getStatus === 'function'
    ? sync.getStatus()
    : { state: 'disabled', connected: false, busy: false, error: null, repo: '', branch: 'main', lastSyncedAt: 0 };

  if (!status.connected) {
    const busy = status.busy || status.state === 'connecting';
    const draft = sync && sync.connectDraft ? sync.connectDraft : { token: '', repo: '', branch: 'main' };
    const errorHtml = status.error && status.state !== 'connecting'
      ? `<div class="cloud-error" role="alert">${icon('alert', '', 18)}<div><strong>Connection failed</strong><span>${escapeHtml(status.error)}</span></div></div>`
      : '';
    return `
      <section class="panel settings-panel cloud-panel" id="cloud-sync-panel" data-sync-state="${escapeHtml(status.state)}" aria-labelledby="set-cloud">
        <div class="panel-head">
          <div>
            <h2 id="set-cloud">Cloud sync</h2>
            <p>Keep cards, progress, review history, extra plans and deck tuning aligned between your PC and phone through one private GitHub repository.</p>
          </div>
        </div>
        ${errorHtml}
        <div class="cloud-form">
          <label class="field" for="sync-token">
            <span class="field-label">GitHub token <span class="field-optional">fine-grained · Contents: Read and write</span></span>
            <input id="sync-token" class="input" type="password" value="${escapeHtml(draft.token || '')}" placeholder="github_pat_…" autocomplete="off" autocapitalize="none" spellcheck="false"${busy ? ' disabled' : ''}>
          </label>
          <div class="cloud-form__row">
            <label class="field" for="sync-repo">
              <span class="field-label">Private sync repository <span class="field-optional">owner/repo</span></span>
              <input id="sync-repo" class="input" type="text" value="${escapeHtml(draft.repo || '')}" placeholder="owner/lumen-sync" autocomplete="off" autocapitalize="none" spellcheck="false"${busy ? ' disabled' : ''}>
            </label>
            <label class="field field--branch" for="sync-branch">
              <span class="field-label">Branch</span>
              <input id="sync-branch" class="input" type="text" value="${escapeHtml(draft.branch || 'main')}" placeholder="main" autocomplete="off" autocapitalize="none" spellcheck="false"${busy ? ' disabled' : ''}>
            </label>
          </div>
        </div>
        <div class="button-row cloud-actions">
          <button type="button" class="btn btn-primary" data-action="sync-connect"${busy ? ' disabled' : ''}>${busy ? '<span class="spinner spinner--sm"></span> Connecting…' : `${icon('cloudUpload', '', 19)} Connect &amp; sync`}</button>
        </div>
        <p class="field-hint">The token stays in this browser on this device only. It is never written into the sync repository, exported backups or the app itself.</p>
        ${cloudHelpHtml()}
      </section>`;
  }

  const state = ['idle', 'pending', 'syncing', 'error'].includes(status.state) ? status.state : 'idle';
  const busy = status.busy || state === 'syncing';
  let tone = 'ok';
  let badgeIcon = icon('circleCheck', '', 16);
  let badgeLabel = 'Sync on';
  let cardIcon = icon('circleCheck', '', 22);
  let title = 'Everything is up to date';
  let detail = status.lastSyncedAt ? `Synced ${formatSyncTime(status.lastSyncedAt)}` : 'Connected to GitHub.';

  if (state === 'syncing') {
    tone = 'syncing';
    badgeIcon = '<span class="spinner spinner--xs" aria-hidden="true"></span>';
    badgeLabel = 'Syncing';
    cardIcon = icon('cloudUpload', '', 22);
    title = 'Syncing with GitHub…';
    detail = 'Merging changes made on this device and your other devices.';
  } else if (state === 'pending') {
    tone = 'pending';
    badgeIcon = icon('cloud', '', 16);
    badgeLabel = 'Saving';
    cardIcon = icon('cloud', '', 22);
    title = 'Changes queued';
    detail = 'Sync starts automatically in a moment.';
  } else if (state === 'error') {
    tone = 'error';
    badgeIcon = icon('alert', '', 16);
    badgeLabel = 'Needs attention';
    cardIcon = icon('alert', '', 22);
    title = 'The last sync did not finish';
    detail = status.error || 'Check your connection and try Sync now.';
  }

  return `
    <section class="panel settings-panel cloud-panel" id="cloud-sync-panel" data-sync-state="${escapeHtml(state)}" aria-labelledby="set-cloud">
      <div class="panel-head panel-head--row">
        <div>
          <h2 id="set-cloud">Cloud sync</h2>
          <p>Cards, progress, review history, planned extras and tuning stay aligned across your devices through your private GitHub repository.</p>
        </div>
        <span class="cloud-badge cloud-badge--${tone}">${badgeIcon}<span>${badgeLabel}</span></span>
      </div>
      <div class="cloud-card cloud-card--${tone}" role="status">
        <span class="cloud-card__icon" aria-hidden="true">${cardIcon}</span>
        <div class="cloud-card__copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}</span></div>
      </div>
      <dl class="cloud-meta">
        <div><dt>Repository</dt><dd>${escapeHtml(status.repo)}</dd></div>
        <div><dt>Branch</dt><dd>${escapeHtml(status.branch)}</dd></div>
        <div><dt>Device</dt><dd><code>${escapeHtml(sync?.deviceId || '')}</code></dd></div>
        <div><dt>Last sync</dt><dd>${escapeHtml(formatSyncTime(status.lastSyncedAt))}</dd></div>
      </dl>
      <div class="button-row cloud-actions">
        <button type="button" class="btn btn-primary" data-action="sync-now"${busy ? ' disabled' : ''}>${busy ? '<span class="spinner spinner--sm"></span> Syncing…' : `${icon('rotateCcw', '', 18)} Sync now`}</button>
        <button type="button" class="btn btn-secondary" data-action="sync-disconnect"${busy ? ' disabled' : ''}>Disconnect</button>
      </div>
      <p class="field-hint">Auto-sync runs shortly after every change, at launch, and when you come back online. Offline changes from two devices are merged card by card the next time they sync. The token is stored only on this device and never written to GitHub or backups.</p>
    </section>`;
}

/* --------------------------------- render --------------------------------- */

export function renderSettings(app = {}) {
  const state = store.getState();
  const derived = store.getDerived();
  const themePref = state.settings.theme || 'auto';
  const sources = [...state.sources].sort((a, b) => String(b.importedAt || '').localeCompare(String(a.importedAt || '')));
  const dataSize = new Blob([JSON.stringify(state)]).size;
  const deckCount = derived.decks.size;

  return `
    <div class="page settings">
      <header class="page-header">
        <div class="page-header__copy">
          <p class="eyebrow">Preferences</p>
          <h1>Settings</h1>
          <p class="page-sub">Make Lumen feel right on this device.</p>
        </div>
      </header>

      <div class="settings-stack">
        <section class="panel settings-panel" aria-labelledby="set-appearance">
          <div class="panel-head">
            <div>
              <h2 id="set-appearance">Appearance</h2>
              <p>Auto follows your iPhone or iPad appearance. Evening sessions always use a calm dark palette.</p>
            </div>
          </div>
          <div class="segmented theme-segment" role="radiogroup" aria-label="Appearance">
            <button type="button" class="segment${themePref === 'auto' ? ' is-active' : ''}" role="radio" aria-checked="${themePref === 'auto'}" data-action="set-theme" data-theme="auto">Auto</button>
            <button type="button" class="segment${themePref === 'light' ? ' is-active' : ''}" role="radio" aria-checked="${themePref === 'light'}" data-action="set-theme" data-theme="light">${icon('sun', '', 17)} Light</button>
            <button type="button" class="segment${themePref === 'dark' ? ' is-active' : ''}" role="radio" aria-checked="${themePref === 'dark'}" data-action="set-theme" data-theme="dark">${icon('moon', '', 17)} Dark</button>
          </div>
        </section>

        ${renderStudyLimitsPanel()}

        ${renderCloudSyncPanel(app)}

        ${renderTuningPanel(app)}

        <section class="panel settings-panel" aria-labelledby="set-study">
          <div class="panel-head">
            <div>
              <h2 id="set-study">Study tips</h2>
              <p>A quick reminder of how sessions behave.</p>
            </div>
          </div>
          <ul class="tips-list">
            <li><span class="tips-list__icon">${icon('rotateCcw', '', 18)}</span><div><strong>Tap to flip</strong><p>Tap anywhere on the card to reveal the answer; tap again to see the question.</p></div></li>
            <li><span class="tips-list__icon">${icon('arrowLeft', '', 18)}</span><div><strong>Swipe or tap a color</strong><p>Swipe left for <b>Red</b>, right for <b>Yellow</b>, down for <b>Orange</b>, up for <b>Green</b> — or tap the four buttons. Vertical swipes work when the answer fits on screen; swipe sideways or use buttons on long answers.</p></div></li>
            <li><span class="tips-list__icon">${icon('clock', '', 18)}</span><div><strong>What each color does</strong><p><b>Red</b> (complete blank) resets the card and schedules it for the <b>next Morning Session</b> — never Evening. <b>Orange</b> (1 day), <b>Yellow</b> (2 days), and <b>Green</b> (4 days) make the card <em>known</em>; its later reviews happen in the Evening when due, growing from ease, streak and deck tuning.</p></div></li>
            <li><span class="tips-list__icon">${icon('folder', '', 18)}</span><div><strong>One deck, two smart sessions</strong><p><b>Morning</b> always retries Red cards and lets you choose which subjects add new cards. <b>Evening</b> reviews only known cards (Orange, Yellow, Green) that are due. Inside a session, tap the folder button at the top right (or press <b>F</b>) to choose a subject/sub-folder or turn on <b>Shuffle within each subject</b>; two subjects are never mixed.</p></div></li>
            <li><span class="tips-list__icon">${icon('calendar', '', 18)}</span><div><strong>Calendar &amp; extra reviews</strong><p>The <b>Calendar</b> tab shows which flashcards you reviewed each day. From today or a future day you can plan an extra review (full folder, known only, or new &amp; Red only) for a subject or sub-folder; on the day it appears on Home and Plan as an extra session alongside the algorithm’s Morning/Evening work.</p></div></li>
          </ul>
        </section>

        <section class="panel settings-panel" aria-labelledby="set-library">
          <div class="panel-head panel-head--row">
            <div>
              <h2 id="set-library">Library</h2>
              <p>${pluralize(sources.length, 'source')} · ${pluralize(state.cards.length, 'card')} · ${pluralize(deckCount, 'deck')}. Stored only on this device (${formatBytes(dataSize)}).</p>
            </div>
            <div class="button-row">
              <button type="button" class="btn btn-secondary btn-sm" data-action="navigate" data-tab="cards">${icon('search', '', 17)} Browse cards</button>
              <button type="button" class="btn btn-primary btn-sm" data-action="open-import">${icon('plus', '', 17)} Import</button>
            </div>
          </div>
          ${sources.length ? `<ul class="source-list">${sources.map(sourceRow).join('')}</ul>` : `<div class="mini-empty">No sources yet. Imported notes and pasted Markdown will appear here.</div>`}
        </section>

        ${renderAttachmentsPanel()}

        <section class="panel settings-panel" aria-labelledby="set-install">
          <div class="panel-head">
            <div>
              <h2 id="set-install">Use it like an app</h2>
              <p>Install Lumen on your iPhone or iPad home screen.</p>
            </div>
          </div>
          <ol class="install-steps">
            <li><span>1</span><p>Open this page in <strong>Safari</strong>.</p></li>
            <li><span>2</span><p>Tap <strong>Share</strong> ${icon('share', '', 16)} and choose <strong>Add to Home Screen</strong>.</p></li>
            <li><span>3</span><p>Open Lumen from its icon. It runs full screen, remembers your progress, and works offline.</p></li>
          </ol>
          <p class="field-hint">On a computer, use the install icon in the address bar of Chrome or Edge.</p>
        </section>

        <section class="panel settings-panel" aria-labelledby="set-backup">
          <div class="panel-head">
            <div>
              <h2 id="set-backup">Backup</h2>
              <p>Keep a copy of your cards, tuning, review history, and progress.</p>
            </div>
          </div>
          <div class="button-row">
            <button type="button" class="btn btn-secondary" data-action="export-backup">${icon('download', '', 18)} Export backup</button>
            <button type="button" class="btn btn-secondary" data-action="export-subject-backup">${icon('folder', '', 18)} Export subject…</button>
            <button type="button" class="btn btn-secondary" data-action="import-backup">${icon('upload', '', 18)} Restore backup</button>
          </div>
          <input type="file" id="backup-file-input" class="visually-hidden" accept="application/json,.json" tabindex="-1">
          <p class="field-hint">Backups are JSON files saved on your device. Restoring replaces everything currently in Lumen.</p>
        </section>

        <section class="panel settings-panel settings-panel--danger" aria-labelledby="set-reset">
          <div class="panel-head">
            <div>
              <h2 id="set-reset">Reset</h2>
              <p>These actions cannot be undone. Export a backup first.</p>
            </div>
          </div>
          <div class="button-row">
            <button type="button" class="btn btn-danger-soft" data-action="reset-progress"${state.cards.length ? '' : ' disabled'}>${icon('rotateCcw', '', 18)} Reset progress</button>
            <button type="button" class="btn btn-danger-soft" data-action="delete-all"${state.cards.length || state.sources.length ? '' : ' disabled'}>${icon('trash', '', 18)} Delete all data</button>
          </div>
        </section>

        <footer class="settings-footer">
          <span class="settings-footer__brand">${icon('shield', '', 15)} Lumen ${APP_VERSION}</span>
          <span>Private by design · optional GitHub sync · works offline</span>
        </footer>
      </div>
    </div>`;
}

/** Read a chosen backup file, validate it, confirm, then restore. */
export async function handleBackupFile(app, file) {
  if (!file) return;
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch (err) {
    await alertDialog({ title: 'Could not restore backup', message: 'That file is not valid JSON. Choose a Lumen backup exported from Settings.' });
    return;
  }
  const check = store.validateBackup(payload);
  if (!check.ok) {
    await alertDialog({ title: 'Could not restore backup', message: check.error });
    return;
  }
  const when = check.exportedAt ? formatShortDate(check.exportedAt) : '';
  const ok = await confirmDialog({
    title: 'Restore this backup?',
    message: `Replace everything in Lumen with this backup (${pluralize(check.cardCount, 'card')}, ${pluralize(check.sourceCount, 'source')}${when ? `, exported ${when}` : ''})? Your current cards, deck tuning, review history, plans, and progress will be overwritten.`,
    confirmLabel: 'Restore backup',
    tone: 'danger',
    iconName: 'upload',
  });
  if (!ok) return;

  store.restoreNormalizedState(check.state);
  app.resetUiAfterDataChange();
  app.applyTheme();
  app.navigate('home');
  toast('Backup restored.', { tone: 'success' });
}

export function mountSettings(root, app) {
  const input = root.querySelector('#backup-file-input');
  if (input) {
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file) await handleBackupFile(app, file);
    });
  }

  // Deck tuning selects save immediately and re-render the panel in place.
  root.querySelectorAll('select[data-tuning-field]').forEach((select) => {
    select.addEventListener('change', () => {
      const deckId = select.dataset.deck;
      const field = select.dataset.tuningField;
      const value = select.value === '' ? null : Number(select.value);
      const scrollY = window.scrollY;
      store.setDeckSetting(deckId, field, value);
      app.refresh({ preserveScroll: true });
      requestAnimationFrame(() => window.scrollTo(0, scrollY));
    });
  });

  // Study limits (device-local session prefs).
  root.querySelectorAll('[data-study-pref]').forEach((el) => {
    el.addEventListener('change', () => {
      const field = el.dataset.studyPref;
      let value;
      if (el.type === 'checkbox') value = el.checked;
      else if (field === 'dailyNewLimit') {
        value = Math.max(0, Math.min(999, Math.floor(Number(el.value) || 0)));
        el.value = String(value);
      } else value = Number(el.value) || 0;
      saveSessionPrefs({ [field]: value });
      const status = root.querySelector('#study-limits-status');
      if (status) {
        const msg = field === 'pauseNew'
          ? (value ? 'New cards paused. Red retries still run in Morning.' : 'New cards resumed.')
          : field === 'dailyNewLimit'
            ? (value ? `Daily new-card limit set to ${value}.` : 'Daily new-card limit removed.')
            : (value ? `Session time limit set to ${value} minutes.` : 'Session time limit removed.');
        status.textContent = `${msg} Saved on this device.`;
      }
    });
  });

  // Reminder enable/disable + test.
  const remToggle = root.querySelector('[data-reminder-toggle]');
  if (remToggle) {
    remToggle.addEventListener('click', async () => {
      const prefs = loadReminderPrefs();
      const scrollY = window.scrollY;
      if (prefs.enabled) {
        app.reminders.disable();
        toast('Study reminders turned off.', { tone: 'default' });
      } else {
        const res = await app.reminders.enable();
        if (res.ok) toast('Study reminders enabled on this device.', { tone: 'success' });
        else if (res.permission === 'unsupported') toast('Notifications are not supported in this browser.', { tone: 'error' });
        else if (res.permission === 'denied') toast('Notifications are blocked. Allow them in browser/site settings and try again.', { tone: 'error', duration: 4200 });
        else toast('Notification permission was not granted.', { tone: 'error' });
      }
      app.refresh({ preserveScroll: true });
      requestAnimationFrame(() => window.scrollTo(0, scrollY));
    });
  }
  const remTest = root.querySelector('[data-reminder-test]');
  if (remTest) {
    remTest.addEventListener('click', async () => {
      const res = await app.reminders.sendTest();
      if (res.ok) toast('Test notification sent.', { tone: 'success' });
      else if (res.permission === 'unsupported') toast('Notifications are not supported in this browser.', { tone: 'error' });
      else if (res.permission === 'denied') toast('Notifications are blocked in browser/site settings.', { tone: 'error', duration: 4200 });
      else toast('Notification permission was not granted.', { tone: 'error' });
    });
  }
  root.querySelectorAll('[data-reminder-time]').forEach((el) => {
    el.addEventListener('change', () => {
      const field = el.dataset.reminderTime;
      saveReminderPrefs({ [field]: el.value });
      app.reminders.reschedule();
      toast('Reminder time saved.', { tone: 'default', duration: 1800 });
    });
  });

  // Obsidian vault name for deep links.
  const vaultInput = root.querySelector('#obsidian-vault-input');
  if (vaultInput) {
    vaultInput.addEventListener('change', () => {
      saveObsidianVault(vaultInput.value);
      toast(vaultInput.value.trim() ? 'Obsidian vault name saved on this device.' : 'Obsidian vault name cleared.', { tone: 'default', duration: 2000 });
    });
  }

  // Direct attachment import.
  const assetsInput = root.querySelector('#assets-file-input');
  const assetsBrowse = root.querySelector('[data-attachments-browse]');
  if (assetsBrowse && assetsInput) assetsBrowse.addEventListener('click', () => assetsInput.click());
  if (assetsInput) {
    assetsInput.addEventListener('change', async () => {
      const files = [...(assetsInput.files || [])];
      assetsInput.value = '';
      if (!files.length) return;
      const result = await saveAssetFiles(files.map((file) => ({ file, path: file.webkitRelativePath || file.name })));
      const scrollY = window.scrollY;
      if (result.saved) toast(`${pluralize(result.saved, 'attachment')} stored offline on this device.`, { tone: 'success' });
      else toast(result.error || 'No supported image/audio files were selected.', { tone: 'error' });
      app.refresh({ preserveScroll: true });
      requestAnimationFrame(() => window.scrollTo(0, scrollY));
    });
  }
}
