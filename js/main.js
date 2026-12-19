/**
 * main.js — application shell, router, theme controller and global actions.
 *
 * Navigation is deliberately lightweight: four tabs rendered into #view, a
 * global click delegate for [data-action] buttons, and an overlay session
 * controller. Views export pure-ish render functions; modals own temporary
 * form state. To add a new tab: create views/<name>.js, add it to TABS, add a
 * case in renderCurrentView(), and (if needed) an action handler below.
 */

import * as store from './store.js';
import { icon, brandMark } from './icons.js';
import { toast, confirmDialog } from './ui.js';
import { dayKey } from './scheduler.js';
import { pluralize, APP_VERSION } from './utils.js';
import { openImportModal, importSampleDeck } from './modals.js';
import { openExtraPlanModal } from './extraPlanModal.js';
import { openExamPlanModal } from './examPlanModal.js';
import { openCardMoveModal } from './cardMoveModal.js';
import { openSubjectBackupModal } from './backupUi.js';
import { renderHome } from './views/home.js';
import { renderDecks } from './views/decks.js';
import { renderPlan } from './views/plan.js';
import { renderCalendar } from './views/calendar.js';
import { renderStats } from './views/stats.js';
import { renderCards, mountCards } from './views/cards.js';
import { renderSettings, mountSettings, renderCloudSyncPanel } from './views/settings.js';
import { SessionController } from './views/session.js';
import { SyncController } from './sync.js';
import { loadSessionPrefs, saveSessionPrefs } from './sessionPrefs.js';
import { openMorningChooser } from './morningChooser.js';
import { shiftMonthKey } from './calendarModel.js';
import { initAssets, clearAssets } from './assets.js';
import { ReminderManager } from './reminders.js';
import { loadResumeSnapshot, clearResumeSnapshot } from './sessionResume.js';
import { buildExtrasIcs } from './calendarExport.js';
import { difficultyPreset } from './tuningPresets.js';

const TABS = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'decks', label: 'Decks', icon: 'layers' },
  { id: 'plan', label: 'Plan', icon: 'bookOpen' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'stats', label: 'Stats', icon: 'barChart' },
  { id: 'settings', label: 'Settings', icon: 'sliders' },
];

const App = {
  ui: {
    tab: 'home',
    deckExpanded: new Set(),
    deckSelectMode: false,
    deckSelection: new Set(),
    tuneExpanded: new Set(),
  },
  els: {},
  session: null,
  sync: null,
  reminders: null,
  themeMedia: null,
  _lastSaveErrorAt: 0,

  /* --------------------------------- boot --------------------------------- */

  async boot() {
    this.els.view = document.getElementById('view');
    this.els.tabbar = document.getElementById('tabbar');
    this.els.modalRoot = document.getElementById('modal-root');
    this.els.sessionRoot = document.getElementById('session-root');
    this.els.metaTheme = document.querySelector('meta[name="theme-color"]');

    this.themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : { matches: false };
    await initAssets();
    await store.initStore();
    store.refreshExamSchedule();
    this.session = new SessionController(this);
    this.sync = new SyncController(this);
    this.reminders = new ReminderManager(this);
    store.setChangeListener(() => { if (this.sync) this.sync.onLocalChange(); });

    this.applyTheme();
    this.buildTabbar();
    this.bindGlobalEvents();
    this.bindLifecycle();
    this.registerServiceWorker();

    this.renderCurrentView({ animate: false, preserveScroll: false });
    this.handleLaunchShortcut();
    this.sync.start();
    this.reminders.start();
  },

  /* -------------------------------- theme --------------------------------- */

  resolvedTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  },

  /** Apply the saved preference (auto | light | dark) to <html> and local mirror. */
  applyTheme() {
    const pref = ['auto', 'light', 'dark'].includes(store.getState().settings.theme) ? store.getState().settings.theme : 'auto';
    const dark = pref === 'dark' || (pref === 'auto' && !!this.themeMedia.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.themePref = pref;
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    try { localStorage.setItem('lumen-theme', pref); } catch (err) { /* private mode */ }
    if (!this.session || !this.session.active) this.setChromeColor(null);
  },

  /** Set the browser/status-bar colour. Pass null to derive it from the theme. */
  setChromeColor(color) {
    if (!this.els.metaTheme) return;
    let value = color;
    if (!value) value = this.resolvedTheme() === 'dark' ? '#0C0E15' : '#F6F5F1';
    this.els.metaTheme.setAttribute('content', value);
  },

  setTheme(theme) {
    store.setTheme(theme);
    this.applyTheme();
  },

  /* ------------------------------- rendering ------------------------------- */

  buildTabbar() {
    this.els.tabbar.innerHTML = TABS.map((tab) => `
      <button type="button" class="tab" data-action="navigate" data-tab="${tab.id}">
        <span class="tab__icon" aria-hidden="true">${icon(tab.icon, '', 23)}</span>
        <span class="tab__label">${tab.label}</span>
      </button>`).join('');
  },

  updateTabbar() {
    let active = this.session && this.session.active ? null : this.ui.tab;
    if (active === 'cards') active = 'decks';
    this.els.tabbar.querySelectorAll('.tab').forEach((btn) => {
      const on = btn.dataset.tab === active;
      btn.classList.toggle('is-active', on);
      if (on) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  },

  renderCurrentView({ animate = false, preserveScroll = false } = {}) {
    const tab = this.ui.tab;
    let html = '';
    let title = 'Lumen';
    switch (tab) {
      case 'decks': html = renderDecks(this); title = 'Decks · Lumen'; break;
      case 'cards': html = renderCards(this); title = 'Cards · Lumen'; break;
      case 'plan': html = renderPlan(); title = 'Plan · Lumen'; break;
      case 'calendar': html = renderCalendar(this); title = 'Calendar · Lumen'; break;
      case 'stats': html = renderStats(this); title = 'Stats · Lumen'; break;
      case 'settings': html = renderSettings(this); title = 'Settings · Lumen'; break;
      case 'home':
      default:
        html = renderHome(this);
        title = 'Lumen · Flashcards';
        break;
    }
    this.els.view.innerHTML = html;
    if (animate) {
      const page = this.els.view.firstElementChild;
      if (page) page.classList.add('page--enter');
    }
    document.title = title;
    this.updateTabbar();

    // View-specific live bindings.
    if (tab === 'settings') mountSettings(this.els.view, this);
    if (tab === 'cards') mountCards(this.els.view, this);
  },

  /** Re-render the current tab in place (keeps scroll by default). */
  refresh({ preserveScroll = true, animate = false } = {}) {
    if (this.session && this.session.active) return;
    this.renderCurrentView({ animate, preserveScroll });
  },

  navigate(tab) {
    if (tab !== 'cards' && !TABS.some((t) => t.id === tab)) return;
    if (this.ui.tab === 'decks' && tab !== 'decks') {
      this.ui.deckSelectMode = false;
      this.ui.deckSelection.clear();
    }
    this.ui.tab = tab;
    this.renderCurrentView({ animate: true, preserveScroll: false });
    window.scrollTo(0, 0);
  },

  resetUiAfterDataChange() {
    this.ui.deckExpanded = new Set();
    this.ui.deckSelection = new Set();
    this.ui.deckSelectMode = false;
    this.ui.tuneExpanded = new Set();
    this.ui.tuneFineOpen = new Set();
    this.ui.cardSearch = '';
    this.ui.cardStatus = 'all';
    this.ui.cardScope = '';
    this.ui.cardLimit = 80;
  },

  /* ------------------------------- cloud sync ------------------------------ */

  /** Called by SyncController whenever its status changes (cheap partial update). */
  onSyncStatusChanged() {
    if (this.ui.tab !== 'settings') return;
    const panel = document.getElementById('cloud-sync-panel');
    if (!panel) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = renderCloudSyncPanel(this).trim();
    const fresh = wrap.firstElementChild;
    if (fresh) panel.replaceWith(fresh);
  },

  /** Called after a cloud merge actually changed this device's store. */
  onSyncApplied() {
    this.applyTheme();
    if (this.session && this.session.active) {
      // An empty session opened before the first sync finished gets rebuilt
      // with the freshly downloaded queue. Active study cards are not touched.
      if (this.session.mode === 'empty' && this.session.opts) this.startSession(this.session.opts);
      return;
    }
    this.refresh({ preserveScroll: true });
  },

  /* -------------------------------- sessions ------------------------------- */

  /** Morning always opens the explicit Red + subject chooser (or starts Red-only if no new cards). */
  launchMorning() {
    openMorningChooser(this);
  },

  startSession(opts) {
    this.session.open(opts);
  },

  /** Called by SessionController after the overlay has been torn down. */
  onSessionClosed(destination) {
    this.applyTheme(); // restore status-bar/meta colour to the app theme
    if (destination && destination.tab) {
      this.navigate(destination.tab);
    } else {
      this.refresh({ preserveScroll: true });
    }
  },

  handleLaunchShortcut() {
    // PWA manifest shortcuts: ./?session=morning and ./?session=evening
    try {
      const params = new URLSearchParams(window.location.search);
      const wanted = params.get('session');
      if (wanted === 'morning' || wanted === 'evening') {
        history.replaceState(null, '', window.location.pathname + window.location.hash);
        this.startSession({ kind: wanted, queue: wanted });
      }
    } catch (err) { /* ignore malformed URLs */ }
  },

  /* ------------------------------- global UI ------------------------------- */

  bindGlobalEvents() {
    document.addEventListener('click', (event) => {
      const el = event.target.closest && event.target.closest('[data-action]');
      if (!el || el.disabled) return;
      if (el.closest('#modal-root') || el.closest('#session-root')) return;
      const handler = actions[el.dataset.action];
      if (handler) {
        event.preventDefault();
        handler.call(this, el, event, this);
      }
    });

    const onSchemeChange = () => {
      if ((store.getState().settings.theme || 'auto') !== 'auto') return;
      this.applyTheme();
      if (!this.session || !this.session.active) this.refresh({ preserveScroll: true });
    };
    if (this.themeMedia && this.themeMedia.addEventListener) this.themeMedia.addEventListener('change', onSchemeChange);
    else if (this.themeMedia && this.themeMedia.addListener) this.themeMedia.addListener(onSchemeChange);

    window.addEventListener('lumen:save-error', () => {
      const now = Date.now();
      if (now - this._lastSaveErrorAt < 5000) return;
      this._lastSaveErrorAt = now;
      toast('Could not save to this device. Storage may be full — export a backup from Settings.', { tone: 'error', duration: 5200 });
    });
  },

  bindLifecycle() {
    window.addEventListener('pagehide', () => { store.flushPersist(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        store.flushPersist();
      } else if (!this.session || !this.session.active) {
        // Coming back the next day: due counts, exam plans and "today" may have changed.
        const dayChanged = store.getDerived().today !== dayKey();
        if (dayChanged) {
          store.refreshExamSchedule();
          this.refresh({ preserveScroll: true });
        }
      }
    });
  },

  registerServiceWorker() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    const register = () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('[Lumen] Service worker registration failed:', err);
      });
    };
    // boot() awaits IndexedDB, so the window "load" event may already have fired.
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  },
};

/* ========================================================================== */
/* Global actions (data-action="…")                                            */
/* ========================================================================== */

function selectDeckForReview(app, deckId) {
  const ui = app.ui;
  const derived = store.getDerived();
  if (!derived.decks.has(deckId)) return;
  const selected = ui.deckSelection;
  // If an ancestor is selected, the child is already fully included.
  const covered = [...selected].some((id) => deckId.startsWith(`${id}/`));
  if (covered) return;
  if (selected.has(deckId)) {
    selected.delete(deckId);
  } else {
    for (const id of [...selected]) if (id.startsWith(`${deckId}/`)) selected.delete(id);
    selected.add(deckId);
  }
}

function triggerBackupDownload(payload) {
  const json = JSON.stringify(payload, null, 2);
  const filename = `lumen-backup-${dayKey()}.json`;
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function shiftCalendarMonth(app, delta) {
  const today = store.getDerived().today;
  const current = /^\d{4}-\d{2}$/.test(app.ui.calendarMonth || '') ? app.ui.calendarMonth : today.slice(0, 7);
  const next = shiftMonthKey(current, delta);
  app.ui.calendarMonth = next;
  app.ui.calendarDay = next === today.slice(0, 7) ? today : `${next}-01`;
  app.renderCurrentView({ animate: false, preserveScroll: false });
  const panel = app.els.view.querySelector('.cal-panel');
  if (panel && panel.scrollIntoView) panel.scrollIntoView({ block: 'nearest', behavior: 'auto' });
}

const actions = {
  navigate(el, event, app) {
    app.navigate(el.dataset.tab);
  },

  'open-import'(el, event, app) {
    openImportModal(app);
  },

  'load-sample'(el, event, app) {
    importSampleDeck(app);
  },

  'start-queue'(el, event, app) {
    if (el.dataset.queue === 'evening') app.startSession({ kind: 'evening', queue: 'evening' });
    else app.launchMorning();
  },

  'toggle-theme'(el, event, app) {
    app.setTheme(app.resolvedTheme() === 'dark' ? 'light' : 'dark');
    app.refresh({ preserveScroll: true });
  },

  'set-theme'(el, event, app) {
    if (el.dataset.theme) {
      app.setTheme(el.dataset.theme);
      app.refresh({ preserveScroll: true });
    }
  },

  'open-deck'(el, event, app) {
    const deckId = el.dataset.deck;
    const deck = store.getDeck(deckId);
    if (!deck) return;
    app.ui.tab = 'decks';
    app.ui.deckSelectMode = false;
    app.ui.deckSelection.clear();
    if (deck.childIds.length) app.ui.deckExpanded.add(deckId);
    app.renderCurrentView({ animate: true, preserveScroll: false });
    window.scrollTo(0, 0);
    // Bring non-root decks into view when navigating from Home.
    if (deck.parentId) {
      requestAnimationFrame(() => {
        const rows = [...app.els.view.querySelectorAll('.deck-main')];
        const target = rows.find((row) => row.dataset.deck === deckId);
        if (target) target.scrollIntoView({ block: 'center', behavior: 'auto' });
      });
    }
  },

  'toggle-deck-expand'(el, event, app) {
    const deckId = el.dataset.deck;
    if (!deckId) return;
    if (app.ui.deckExpanded.has(deckId)) app.ui.deckExpanded.delete(deckId);
    else app.ui.deckExpanded.add(deckId);
    app.refresh({ preserveScroll: true });
  },

  'toggle-deck-select-mode'(el, event, app) {
    app.ui.deckSelectMode = !app.ui.deckSelectMode;
    if (!app.ui.deckSelectMode) app.ui.deckSelection.clear();
    app.refresh({ preserveScroll: true });
  },

  'toggle-deck-select'(el, event, app) {
    if (!el.dataset.deck) return;
    selectDeckForReview(app, el.dataset.deck);
    app.refresh({ preserveScroll: true });
  },

  'start-deck'(el, event, app) {
    const deckId = el.dataset.deck;
    if (!deckId || !store.getDeck(deckId)) return;
    app.startSession({ kind: 'decks', deckIds: [deckId] });
  },

  'start-selected-decks'(el, event, app) {
    const ids = [...app.ui.deckSelection].filter((id) => store.getDeck(id));
    if (!ids.length) return;
    app.startSession({ kind: 'decks', deckIds: ids });
  },

  async 'sync-connect'(el, event, app) {
    if (!app.sync) return;
    const panel = document.getElementById('cloud-sync-panel');
    const token = panel?.querySelector('#sync-token')?.value || '';
    const repo = panel?.querySelector('#sync-repo')?.value || '';
    const branch = panel?.querySelector('#sync-branch')?.value || 'main';
    await app.sync.connect({ token, repo, branch });
  },

  async 'sync-now'(el, event, app) {
    if (!app.sync) return;
    await app.sync.requestSync();
  },

  async 'sync-disconnect'(el, event, app) {
    if (!app.sync || !app.sync.isConnected()) return;
    const ok = await confirmDialog({
      title: 'Disconnect cloud sync?',
      message: 'This device stops syncing with the private GitHub repository. Local cards and progress stay here, and the repository is left untouched. You can reconnect any time with the token.',
      confirmLabel: 'Disconnect',
      tone: 'danger',
      iconName: 'wifiOff',
    });
    if (!ok) return;
    app.sync.disconnect();
    toast('Cloud sync disconnected on this device.', { tone: 'default' });
  },

  'toggle-tune-expand'(el, event, app) {
    const deckId = el.dataset.deck;
    if (!deckId) return;
    if (!(app.ui.tuneExpanded instanceof Set)) app.ui.tuneExpanded = new Set();
    if (app.ui.tuneExpanded.has(deckId)) app.ui.tuneExpanded.delete(deckId);
    else app.ui.tuneExpanded.add(deckId);
    app.refresh({ preserveScroll: true });
  },

  'reset-deck-tuning'(el, event, app) {
    const deckId = el.dataset.deck;
    const deck = store.getDeck(deckId);
    if (!deck) return;
    const scrollY = window.scrollY;
    if (store.resetDeckSetting(deckId)) {
      app.refresh({ preserveScroll: true });
      requestAnimationFrame(() => window.scrollTo(0, scrollY));
      toast(`Difficulty for ${deck.name} reset to inherited/default.`, { tone: 'default', duration: 2200 });
    }
  },

  'set-deck-difficulty'(el, event, app) {
    const deckId = el.dataset.deck;
    const deck = store.getDeck(deckId);
    const preset = difficultyPreset(el.dataset.level);
    if (!deck || !preset) return;
    const scrollY = window.scrollY;
    if (store.setDeckTuning(deckId, { easeMultiplier: preset.easeMultiplier, maxInterval: preset.maxInterval })) {
      app.refresh({ preserveScroll: true });
      requestAnimationFrame(() => window.scrollTo(0, scrollY));
      toast(`${deck.name}: ${preset.label} difficulty saved.`, { tone: 'default', duration: 2000 });
    }
  },

  'toggle-shuffle-pref'(el, event, app) {
    const prefs = loadSessionPrefs();
    saveSessionPrefs({ shuffle: !prefs.shuffle });
    app.refresh({ preserveScroll: true });
  },

  'resume-session'(el, event, app) {
    const snap = loadResumeSnapshot();
    if (!snap || !app.session.resume(snap)) {
      clearResumeSnapshot();
      toast('That session can no longer be resumed.', { tone: 'default' });
      app.refresh({ preserveScroll: true });
    }
  },

  'discard-resume'(el, event, app) {
    clearResumeSnapshot();
    app.refresh({ preserveScroll: true });
    toast('Saved session discarded.', { tone: 'default', duration: 1800 });
  },

  'move-card'(el, event, app) {
    const cardId = el.dataset.card;
    if (cardId) openCardMoveModal(app, cardId);
  },

  async 'delete-card'(el, event, app) {
    const card = store.getCard(el.dataset.card);
    if (!card) return;
    const snippet = String(card.front || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const remainingInSource = store.getState().cards.filter((c) => c.sourceId === card.sourceId).length;
    const path = store.getDeckPath(card.deckId) || card.deckId;
    const ok = await confirmDialog({
      title: 'Delete this flashcard?',
      message: `Delete “${snippet}” from ${path}? Only this card is removed. Cloud sync propagates the deletion to your other devices${remainingInSource === 1 ? '; its import source had no other cards and is removed too' : ''}. Past reviews stay in history as a removed card, and re-importing the original note can bring the card back.`,
      confirmLabel: 'Delete flashcard',
      tone: 'danger',
      iconName: 'trash',
    });
    if (!ok) return;
    const scrollY = window.scrollY;
    if (store.deleteCard(card.id)) {
      app.refresh({ preserveScroll: true });
      requestAnimationFrame(() => window.scrollTo(0, scrollY));
      toast('Flashcard deleted.', { tone: 'success' });
    } else {
      toast('That card no longer exists.', { tone: 'error' });
    }
  },

  'toggle-card-suspend'(el, event, app) {
    const card = store.getCard(el.dataset.card);
    if (!card) return;
    const next = !store.isCardSuspended(card);
    if (store.setCardSuspended(card.id, next)) {
      app.refresh({ preserveScroll: true });
      toast(next ? 'Card suspended — excluded from sessions until resumed.' : 'Card resumed.', { tone: 'default', duration: 2000 });
    }
  },

  async 'reset-card-progress'(el, event, app) {
    const card = store.getCard(el.dataset.card);
    if (!card) return;
    const ok = await confirmDialog({
      title: 'Reset this card?',
      message: 'This card returns to New with no review history schedule for this card only. Its deck, text and other cards are not affected.',
      confirmLabel: 'Reset card',
      tone: 'danger',
      iconName: 'rotateCcw',
    });
    if (!ok) return;
    if (store.resetCardProgress(card.id)) {
      app.refresh({ preserveScroll: true });
      toast('Card reset to New.', { tone: 'success', duration: 2000 });
    }
  },

  'toggle-deck-paused'(el, event, app) {
    const deckId = el.dataset.deck;
    const deck = store.getDeck(deckId);
    if (!deck) return;
    const next = !store.isDeckPaused(deckId);
    if (store.setDeckPaused(deckId, next)) {
      app.refresh({ preserveScroll: true });
      toast(next ? `${deck.name} paused — its cards are excluded from sessions and counts.` : `${deck.name} resumed.`, { tone: 'default', duration: 2400 });
    }
  },

  'cards-filter-difficult'(el, event, app) {
    app.ui.cardStatus = app.ui.cardStatus === 'difficult' ? 'all' : 'difficult';
    app.ui.cardLimit = 80;
    app.refresh({ preserveScroll: true });
  },

  'cards-show-more'(el, event, app) {
    app.ui.cardLimit = (Number(app.ui.cardLimit) || 80) + 80;
    app.refresh({ preserveScroll: true });
  },

  'cards-clear-filters'(el, event, app) {
    app.ui.cardSearch = '';
    app.ui.cardStatus = 'all';
    app.ui.cardScope = '';
    app.ui.cardLimit = 80;
    app.refresh({ preserveScroll: true });
  },

  'open-exam-plan'(el, event, app) {
    openExamPlanModal(app, { examId: el.dataset.exam || null });
  },

  async 'delete-exam-plan'(el, event, app) {
    const exam = store.getExamPlan(el.dataset.exam);
    if (!exam || exam.deletedAt) return;
    const ok = await confirmDialog({
      title: 'Delete this exam plan?',
      message: `Delete “${exam.title}” and its unfinished generated extra reviews? Completed sessions stay as Done records.`,
      confirmLabel: 'Delete exam plan',
      tone: 'danger',
      iconName: 'trash',
    });
    if (!ok) return;
    if (store.deleteExamPlan(exam.id)) {
      app.refresh({ preserveScroll: true });
      toast('Exam plan deleted.', { tone: 'default' });
    }
  },

  'export-extras-ics'(el, event, app) {
    const today = store.getDerived().today;
    const plans = store.getExtraPlans().filter((plan) => !plan.doneAt && plan.date >= today);
    if (!plans.length) {
      toast('No future extra reviews to export yet.', { tone: 'default' });
      return;
    }
    const ics = buildExtrasIcs(plans, {
      today,
      scopeLabel: (plan) => (plan.deckId ? (store.getDeckPath(plan.deckId) || plan.deckId) : 'All subjects'),
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lumen-extra-reviews-${today}.ics`;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(`${pluralize(plans.length, 'planned extra review')} exported as .ics.`, { tone: 'success' });
  },

  'export-subject-backup'(el, event, app) {
    openSubjectBackupModal(app);
  },

  async 'clear-attachments'(el, event, app) {
    const ok = await confirmDialog({
      title: 'Remove all attachments?',
      message: 'This deletes every stored image/audio file from this device. Cards stay, but their embedded images/audio will no longer display until you add the files again.',
      confirmLabel: 'Remove attachments',
      tone: 'danger',
      iconName: 'trash',
    });
    if (!ok) return;
    if (await clearAssets()) {
      app.refresh({ preserveScroll: true });
      toast('All stored attachments removed from this device.', { tone: 'default' });
    } else {
      toast('Could not clear attachments.', { tone: 'error' });
    }
  },

  'calendar-prev-month'(el, event, app) {
    shiftCalendarMonth(app, -1);
  },

  'calendar-next-month'(el, event, app) {
    shiftCalendarMonth(app, 1);
  },

  'calendar-today'(el, event, app) {
    const today = store.getDerived().today;
    app.ui.calendarMonth = today.slice(0, 7);
    app.ui.calendarDay = today;
    app.refresh({ preserveScroll: false });
  },

  'calendar-select-day'(el, event, app) {
    const day = el.dataset.day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return;
    app.ui.calendarDay = day;
    app.ui.calendarMonth = day.slice(0, 7);
    app.refresh({ preserveScroll: true });
  },

  'open-extra-plan'(el, event, app) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(el.dataset.date || '') ? el.dataset.date : store.getDerived().today;
    openExtraPlanModal(app, { date });
  },

  'start-extra-plan'(el, event, app) {
    const plan = store.getExtraPlan(el.dataset.plan);
    const today = store.getDerived().today;
    if (!plan || plan.deletedAt || plan.doneAt || plan.date > today) return;
    app.startSession({ kind: 'extra', planId: plan.id });
  },

  async 'delete-extra-plan'(el, event, app) {
    const plan = store.getExtraPlan(el.dataset.plan);
    if (!plan || plan.deletedAt) return;
    const ok = await confirmDialog({
      title: 'Delete this planned extra review?',
      message: 'The algorithmic Morning and Evening sessions are not affected. Only this extra plan is removed from the calendar.',
      confirmLabel: 'Delete plan',
      tone: 'danger',
      iconName: 'trash',
    });
    if (!ok) return;
    if (store.deleteExtraPlan(plan.id)) {
      if (app.session && app.session.active) return;
      app.refresh({ preserveScroll: true });
      toast('Extra review plan removed.', { tone: 'default' });
    }
  },

  'start-plan-queue'(el, event, app) {
    const queue = el.dataset.queue === 'evening' ? 'evening' : 'morning';
    if (!store.getQueueSummary(queue).total) return;
    if (queue === 'morning') app.launchMorning();
    else app.startSession({ kind: 'evening', queue: 'evening' });
  },

  'start-scope-queue'(el, event, app) {
    const queue = el.dataset.queue === 'evening' ? 'evening' : 'morning';
    const scopeDeckId = el.dataset.scope || null;
    if (!scopeDeckId) return;
    if (queue === 'morning') {
      // Picking a subject here means: all Red retries + this subject's new cards.
      const morning = store.getQueueSummary('morning', { scopeDeckId });
      if (!morning.new) return;
      app.startSession({ kind: 'morning', queue: 'morning', morningSubjects: [scopeDeckId] });
      return;
    }
    if (!store.getQueueSummary('evening', { scopeDeckId }).toReview) return;
    app.startSession({ kind: 'evening', queue: 'evening', scopeDeckId });
  },

  async 'delete-source'(el, event, app) {
    const sourceId = el.dataset.source;
    const source = store.getState().sources.find((s) => s.id === sourceId);
    if (!source) return;
    const count = store.getState().cards.filter((c) => c.sourceId === sourceId).length;
    const deckPath = store.getDeckPath(source.deckId) || source.deckId;
    const ok = await confirmDialog({
      title: 'Delete this source?',
      message: `Delete “${source.name}” and its ${pluralize(count, 'card')} from ${deckPath}? Progress on those cards will be lost. Other sources are not affected.`,
      confirmLabel: 'Delete source',
      tone: 'danger',
      iconName: 'trash',
    });
    if (!ok) return;
    store.deleteSource(sourceId);
    app.refresh({ preserveScroll: true });
    toast(`Deleted ${pluralize(count, 'card')} from ${source.name}.`, { tone: 'default' });
  },

  async 'export-backup'(el, event, app) {
    const payload = store.buildBackup();
    const filename = `lumen-backup-${dayKey()}.json`;
    const json = JSON.stringify(payload, null, 2);
    // On phones/tablets, the native share sheet makes it easy to save to Files
    // or AirDrop. Desktop browsers get a normal file download below.
    try {
      const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      const file = new File([json], filename, { type: 'application/json' });
      if (coarse && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Lumen backup' });
        toast('Backup shared.', { tone: 'success' });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return; // user closed the share sheet
      // otherwise fall through to the download
    }
    try {
      triggerBackupDownload(payload);
      toast('Backup exported. Keep it somewhere safe.', { tone: 'success' });
    } catch (err) {
      toast('Could not export the backup on this browser.', { tone: 'error' });
    }
  },

  'import-backup'(el, event, app) {
    const input = app.els.view.querySelector('#backup-file-input');
    if (input) {
      input.value = '';
      input.click();
    }
  },

  async 'reset-progress'(el, event, app) {
    if (!store.getState().cards.length) return;
    const ok = await confirmDialog({
      title: 'Reset all progress?',
      message: 'Every card becomes new again, and your review history and streak are cleared. Cards, deck tuning, extra plans and exam plans stay. This cannot be undone.',
      confirmLabel: 'Reset progress',
      tone: 'danger',
      iconName: 'rotateCcw',
    });
    if (!ok) return;
    store.resetProgress();
    app.refresh({ preserveScroll: true });
    toast('Progress reset. Every card is new again.', { tone: 'success' });
  },

  async 'delete-all'(el, event, app) {
    const state = store.getState();
    if (!state.cards.length && !state.sources.length) return;
    const ok = await confirmDialog({
      title: 'Delete all data?',
      message: 'This permanently removes all imported cards, sources, review history, extra/exam plans, saved sessions and attachments from this device. Export a backup first if you might want them later.',
      confirmLabel: 'Delete everything',
      tone: 'danger',
      iconName: 'trash',
    });
    if (!ok) return;
    store.clearAllData();
    clearResumeSnapshot();
    await clearAssets();
    app.resetUiAfterDataChange();
    app.applyTheme();
    app.navigate('home');
    toast('All data deleted.', { tone: 'default' });
  },
};

/* ---------------------------------- go ------------------------------------ */

App.boot().catch((err) => {
  console.error('[Lumen] Failed to start:', err);
  const view = document.getElementById('view');
  if (view) {
    view.innerHTML = `
      <div class="boot-error">
        ${brandMark()}
        <h1>Lumen could not start</h1>
        <p>Reload the page to try again. If the problem continues, clear this site’s data in your browser settings.</p>
        <button type="button" class="btn btn-primary" onclick="location.reload()">Reload</button>
      </div>`;
  }
});

// Helpful for debugging in the browser console and for the test page.
window.__lumen = { app: App, store, version: APP_VERSION };
