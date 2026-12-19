/**
 * store.js — the single source of truth for Lumen.
 *
 * State shape (version 2):
 *   settings:     { theme: 'auto' | 'light' | 'dark' }
 *   sources:      imported notes/pastes (metadata only)
 *   cards:        [{ id, sourceId, deckId, front, back, createdAt, srs }]
 *   deckLabels:   { [deckId]: ['Analysis II', '04 Partial Derivatives…'] }
 *   deckSettings: { [deckId]: { easeMultiplier?: number, maxInterval?: number } }
 *   schedule:     { morning: { decks: [], cards: [] }, evening: { decks: [], cards: [] } }
 *   reviewLog:    [{ d: 'YYYY-MM-DD', t: epochMs, r: rating, c: cardId }]
 *   extraPlans:   [{ id, date, mode, deckId, createdAt, updatedAt, doneAt, deletedAt }]
 *                 Calendar-planned extra reviews (deleted records stay as tombstones).
 *
 * Deck IDs are slash-separated slugs: "analysis-ii/04-partial-derivatives".
 *
 * v1.2 single-deck routing (see isKnownCard / getQueueSession):
 *   • Morning = new cards + not-known cards (Red retries / interval 0) when due.
 *   • Evening = known cards (Orange/Yellow/Green, interval > 0) when due.
 *   • Red always sets pendingQueue='morning' and due = tomorrow; it never
 *     enters Evening and never re-enters the session it was rated in.
 * `schedule` is kept only for reading older state/backups and cloud merges;
 * sessions no longer require assigning decks to queues.
 *
 * A review log entry is tiny (short keys) and is capped at 5,000 reviews.
 *
 * Cloud-sync metadata (all optional, default 0/empty for older data):
 *   updatedAt:   epoch ms of the last local mutation
 *   meta:        per-domain timestamps used by mergeStates():
 *                library, schedule, tuning, theme, progressResetAt
 *   tombstones:  { cards: {id: ts}, sources: {id: ts} } so deletions propagate
 *   card.srs.updatedAt: epoch ms of the last rating on that card
 */

import {
  DEFAULT_EASE, MIN_EASE, MAX_EASE, DEFAULT_EASE_MULTIPLIER, DEFAULT_MAX_INTERVAL,
  MIN_EASE_MULTIPLIER, MAX_EASE_MULTIPLIER, MIN_MAX_INTERVAL, MAX_MAX_INTERVAL,
  dayKey, addDays, newSrs, isValidDayKey, simulateReview, seedToSrs, isNew, isDue, normalizeRating,
} from './scheduler.js';
import { clamp, hashString } from './utils.js';
import { loadPersistedState, queueSave, flushSave } from './storage.js';
import { EXTRA_PLAN_MODES, EXTRA_PLAN_ID_PREFIX } from './extraPlans.js';
import { EXAM_INTENSITIES, computeExamDates } from './examModel.js';

export const STATE_VERSION = 2;
export const QUEUES = ['morning', 'evening'];
export const TUNING_FIELDS = ['easeMultiplier', 'maxInterval'];
const MAX_REVIEW_LOG = 5000;
const META_FIELDS = ['library', 'schedule', 'tuning', 'theme', 'progressResetAt', 'libraryResetAt'];
const MAX_TOMBSTONE_AGE = 365 * 24 * 60 * 60 * 1000;

let state = blankState();
let derived = { decks: null, rootIds: [], cardById: new Map(), sourceById: new Map(), today: null };
let changeListener = null;

/* ------------------------------ state helpers ----------------------------- */

function blankState() {
  return {
    version: STATE_VERSION,
    settings: { theme: 'auto' },
    sources: [],
    cards: [],
    deckLabels: {},
    deckSettings: {},
    schedule: {
      morning: { decks: [], cards: [] },
      evening: { decks: [], cards: [] },
    },
    reviewLog: [],
    extraPlans: [],
    examPlans: [],
    updatedAt: 0,
    meta: { library: 0, schedule: 0, tuning: 0, theme: 0, progressResetAt: 0, libraryResetAt: 0 },
    tombstones: { cards: {}, sources: {} },
  };
}

function sanitizeMeta(raw) {
  const out = {};
  for (const field of META_FIELDS) out[field] = Number.isFinite(Number(raw?.[field])) ? Math.max(0, Number(raw[field])) : 0;
  return out;
}

function sanitizeTombstones(raw, now = Date.now()) {
  const out = { cards: {}, sources: {} };
  for (const bucket of ['cards', 'sources']) {
    const src = raw && typeof raw[bucket] === 'object' ? raw[bucket] : {};
    for (const [id, ts] of Object.entries(src)) {
      const stamp = Number(ts);
      if (!id || !Number.isFinite(stamp) || stamp <= 0) continue;
      if (now - stamp > MAX_TOMBSTONE_AGE) continue;
      out[bucket][id] = stamp;
    }
  }
  return out;
}

function sanitizeSrs(raw, today) {
  const base = newSrs(today);
  if (!raw || typeof raw !== 'object') return base;
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  return {
    due: isValidDayKey(raw.due) ? raw.due : today,
    interval: Math.max(0, Math.round(num(raw.interval, 0))),
    ease: clamp(num(raw.ease, DEFAULT_EASE), MIN_EASE, MAX_EASE),
    reps: Math.max(0, Math.round(num(raw.reps, 0))),
    reviews: Math.max(0, Math.round(num(raw.reviews, 0))),
    lapses: Math.max(0, Math.round(num(raw.lapses, 0))),
    greenStreak: Math.max(0, Math.round(num(raw.greenStreak, 0))),
    pendingQueue: raw.pendingQueue === 'morning' ? 'morning' : null,
    lastReview: isValidDayKey(raw.lastReview) ? raw.lastReview : null,
    lastRating: normalizeRating(raw.lastRating),
    suspended: raw.suspended === true,
    updatedAt: Math.max(0, num(raw.updatedAt, 0)), // 0 for data created before cloud sync existed
  };
}

const MAX_EXTRA_PLANS = 500;
const MAX_PLAN_TOMBSTONE_AGE = 365 * 24 * 60 * 60 * 1000;

function sanitizeExtraPlan(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  if (!id || !isValidDayKey(raw.date) || !EXTRA_PLAN_MODES.includes(raw.mode)) return null;
  const deckId = typeof raw.deckId === 'string' && raw.deckId.trim()
    ? raw.deckId.trim().replace(/^\/+|\/+$/g, '')
    : null;
  const createdAt = Math.max(0, Number(raw.createdAt) || 0);
  const updatedAt = Math.max(createdAt, Number(raw.updatedAt) || createdAt);
  const doneAt = Number.isFinite(Number(raw.doneAt)) && Number(raw.doneAt) > 0 ? Number(raw.doneAt) : null;
  const deletedAt = Number.isFinite(Number(raw.deletedAt)) && Number(raw.deletedAt) > 0 ? Number(raw.deletedAt) : 0;
  const examId = typeof raw.examId === 'string' && raw.examId.trim() ? raw.examId.trim() : null;
  return { id, date: raw.date, mode: raw.mode, deckId, examId, createdAt, updatedAt, doneAt, deletedAt, _index: index };
}

/** Validate/merge plan records by id (newest updatedAt wins; deleted records stay as tombstones). */
function sanitizeExtraPlans(raw, now = Date.now()) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map();
  raw.forEach((entry, index) => {
    const rec = sanitizeExtraPlan(entry, index);
    if (!rec) return;
    if (rec.deletedAt && now - rec.deletedAt > MAX_PLAN_TOMBSTONE_AGE) return;
    const prev = byId.get(rec.id);
    if (!prev) { byId.set(rec.id, rec); return; }
    if (rec.updatedAt > prev.updatedAt
      || (rec.updatedAt === prev.updatedAt && rec.deletedAt > prev.deletedAt)
      || (rec.updatedAt === prev.updatedAt && rec.deletedAt === prev.deletedAt && rec._index > prev._index)) {
      byId.set(rec.id, rec);
    }
  });
  return [...byId.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .slice(-MAX_EXTRA_PLANS)
    .map(({ _index, ...plan }) => plan);
}

const MAX_EXAM_PLANS = 100;

function sanitizeExamPlans(raw, now = Date.now()) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map();
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : '';
    if (!id || !isValidDayKey(entry.examDate) || !EXAM_INTENSITIES.includes(entry.intensity)) return;
    const deckId = typeof entry.deckId === 'string' && entry.deckId.trim()
      ? entry.deckId.trim().replace(/^\/+|\/+$/g, '')
      : null;
    const createdAt = Math.max(0, Number(entry.createdAt) || 0);
    const updatedAt = Math.max(createdAt, Number(entry.updatedAt) || createdAt);
    const deletedAt = Number.isFinite(Number(entry.deletedAt)) && Number(entry.deletedAt) > 0 ? Number(entry.deletedAt) : 0;
    if (deletedAt && now - deletedAt > MAX_PLAN_TOMBSTONE_AGE) return;
    const rec = {
      id,
      title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim().slice(0, 120) : 'Exam',
      examDate: entry.examDate,
      deckId,
      intensity: entry.intensity,
      createdAt,
      updatedAt,
      deletedAt,
      _index: index,
    };
    const prev = byId.get(id);
    if (!prev
      || rec.updatedAt > prev.updatedAt
      || (rec.updatedAt === prev.updatedAt && rec.deletedAt > prev.deletedAt)
      || (rec.updatedAt === prev.updatedAt && rec.deletedAt === prev.deletedAt && rec._index > prev._index)) {
      byId.set(id, rec);
    }
  });
  return [...byId.values()]
    .sort((a, b) => a.examDate.localeCompare(b.examDate) || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .slice(-MAX_EXAM_PLANS)
    .map(({ _index, ...plan }) => plan);
}

function sanitizeDeckSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [deckId, cfg] of Object.entries(raw)) {
    if (!deckId || !cfg || typeof cfg !== 'object') continue;
    const clean = {};
    const mult = Number(cfg.easeMultiplier);
    if (Number.isFinite(mult) && cfg.easeMultiplier !== null && cfg.easeMultiplier !== '') {
      clean.easeMultiplier = Math.min(MAX_EASE_MULTIPLIER, Math.max(MIN_EASE_MULTIPLIER, mult));
    }
    const maxInt = Number(cfg.maxInterval);
    if (Number.isFinite(maxInt) && cfg.maxInterval !== null && cfg.maxInterval !== '') {
      clean.maxInterval = Math.min(MAX_MAX_INTERVAL, Math.max(MIN_MAX_INTERVAL, Math.round(maxInt)));
    }
    if (cfg.paused === true) clean.paused = true;
    if (Object.keys(clean).length) out[deckId] = clean;
  }
  return out;
}

/** Validate + normalize loaded/backup data. Returns null when it is not usable. */
function normalizeLoaded(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.cards)) return null;
  const today = dayKey();
  const out = blankState();
  out.settings.theme = ['auto', 'light', 'dark'].includes(raw.settings?.theme) ? raw.settings.theme : 'auto';
  out.updatedAt = Math.max(0, Number(raw.updatedAt) || 0);
  out.meta = sanitizeMeta(raw.meta);
  out.tombstones = sanitizeTombstones(raw.tombstones);

  if (raw.deckLabels && typeof raw.deckLabels === 'object') {
    for (const [id, labels] of Object.entries(raw.deckLabels)) {
      if (Array.isArray(labels) && labels.length) out.deckLabels[id] = labels.map((s) => String(s));
    }
  }

  // Per-deck scheduling overrides (ease growth multiplier and max interval).
  out.deckSettings = sanitizeDeckSettings(raw.deckSettings);

  const seenIds = new Set();
  for (const rc of raw.cards) {
    if (!rc || typeof rc !== 'object') continue;
    const front = typeof rc.front === 'string' ? rc.front : '';
    const back = typeof rc.back === 'string' ? rc.back : '';
    const deckId = typeof rc.deckId === 'string' ? rc.deckId.trim().replace(/^\/+|\/+$/g, '') : '';
    if (!front.trim() || !back.trim() || !deckId) continue;
    const sourceId = typeof rc.sourceId === 'string' && rc.sourceId ? rc.sourceId : 'backup';
    let id = typeof rc.id === 'string' && rc.id ? rc.id : `c_${hashString(`${sourceId}|${front}|${back}`)}`;
    while (seenIds.has(id)) id = `c_${hashString(`${id}|${front}|${back}`)}`;
    seenIds.add(id);
    if (!out.deckLabels[deckId] || out.deckLabels[deckId].length !== deckId.split('/').length) {
      out.deckLabels[deckId] = deckId.split('/');
    }
    const srs = sanitizeSrs(rc.srs, today);
    // Migration from v1.0/1.1: Red pushes formerly targeted Evening. Under the
    // v1.2 rules Red always waits for the NEXT morning, so an old pending
    // evening push moves to tomorrow morning's retry pool.
    if (rc.srs && rc.srs.pendingQueue === 'evening') {
      if (srs.lastRating === 'red' || (srs.interval || 0) <= 0) {
        srs.pendingQueue = 'morning';
        if (srs.due <= today) srs.due = addDays(today, 1);
      }
    }
    out.cards.push({
      id,
      sourceId,
      deckId,
      front,
      back,
      createdAt: typeof rc.createdAt === 'string' ? rc.createdAt : new Date().toISOString(),
      deckUpdatedAt: Math.max(0, Number(rc.deckUpdatedAt) || 0),
      srs,
    });
  }

  // Sources: keep valid metadata, and synthesize missing entries so every card
  // belongs to a source (important for Settings -> delete source).
  const sourceMap = new Map();
  if (Array.isArray(raw.sources)) {
    for (const s of raw.sources) {
      if (!s || typeof s !== 'object' || !s.id) continue;
      const card = out.cards.find((c) => c.sourceId === s.id);
      sourceMap.set(String(s.id), {
        id: String(s.id),
        name: typeof s.name === 'string' && s.name ? s.name : 'Imported note',
        kind: ['file', 'paste', 'sample'].includes(s.kind) ? s.kind : 'file',
        deckId: typeof s.deckId === 'string' && s.deckId ? s.deckId : (card?.deckId || ''),
        path: typeof s.path === 'string' ? s.path : '',
        importedAt: typeof s.importedAt === 'string' ? s.importedAt : new Date().toISOString(),
      });
    }
  }
  const counts = new Map();
  for (const c of out.cards) counts.set(c.sourceId, (counts.get(c.sourceId) || 0) + 1);
  for (const c of out.cards) {
    if (sourceMap.has(c.sourceId)) continue;
    const isPaste = c.sourceId.startsWith('paste:');
    const isSample = c.sourceId.startsWith('sample:');
    sourceMap.set(c.sourceId, {
      id: c.sourceId,
      name: isSample ? 'Sample deck' : isPaste ? 'Pasted note' : 'Imported note',
      kind: isSample ? 'sample' : isPaste ? 'paste' : 'file',
      deckId: c.deckId,
      path: '',
      importedAt: c.createdAt,
    });
  }
  out.sources = [...sourceMap.values()]
    .filter((s) => counts.has(s.id))
    .map((s) => {
      const first = out.cards.find((c) => c.sourceId === s.id);
      return { ...s, deckId: s.deckId || first?.deckId || '', cardCount: counts.get(s.id) || 0 };
    });

  for (const queue of QUEUES) {
    const src = raw.schedule && typeof raw.schedule === 'object' ? raw.schedule[queue] : null;
    out.schedule[queue] = {
      decks: Array.isArray(src?.decks) ? [...new Set(src.decks.filter((s) => typeof s === 'string'))] : [],
      cards: Array.isArray(src?.cards) ? [...new Set(src.cards.filter((s) => typeof s === 'string'))] : [],
    };
  }

  if (Array.isArray(raw.reviewLog)) {
    out.reviewLog = raw.reviewLog
      .filter((e) => e && isValidDayKey(e.d) && typeof e.c === 'string')
      .slice(-MAX_REVIEW_LOG)
      // Legacy v1 ratings (again/hard/good/easy) are mapped to the color scale.
      // n = 1 marks the first-ever review of a card (used for daily new limits).
      .map((e) => ({ d: e.d, t: Number(e.t) || 0, r: normalizeRating(e.r) || 'yellow', c: e.c, n: e.n ? 1 : 0 }));
  }
  out.extraPlans = sanitizeExtraPlans(raw.extraPlans);
  out.examPlans = sanitizeExamPlans(raw.examPlans);
  return out;
}

/* ------------------------------ derived data ------------------------------ */

export function isCardSuspended(card) {
  return card?.srs?.suspended === true;
}

/** True when the deck or any ancestor subject is paused (tuning domain). */
export function isDeckPaused(deckId) {
  const parts = String(deckId || '').split('/').filter(Boolean);
  for (let i = parts.length; i >= 1; i--) {
    if (state.deckSettings?.[parts.slice(0, i).join('/')]?.paused === true) return true;
  }
  return false;
}

function rebuildDerived(today = dayKey()) {
  const deckMap = new Map();
  const rootIds = [];
  const cardById = new Map();

  const ensurePath = (deckId, labels) => {
    const ids = deckId.split('/').filter(Boolean);
    for (let i = 0; i < ids.length; i++) {
      const id = ids.slice(0, i + 1).join('/');
      const pathLabels = labels && labels.length === ids.length ? labels.slice(0, i + 1) : ids.slice(0, i + 1);
      let deck = deckMap.get(id);
      if (!deck) {
        deck = {
          id,
          name: pathLabels[i] || ids[i],
          labels: pathLabels,
          parentId: i > 0 ? ids.slice(0, i).join('/') : null,
          childIds: [],
          depth: i,
          due: 0,
          new: 0,
          total: 0,
        };
        deckMap.set(id, deck);
        if (i === 0) {
          rootIds.push(id);
        } else {
          const parent = deckMap.get(ids.slice(0, i).join('/'));
          if (parent && !parent.childIds.includes(id)) parent.childIds.push(id);
        }
      } else if (labels && labels.length === ids.length) {
        deck.labels = pathLabels;
        deck.name = pathLabels[i] || ids[i];
      }
    }
    return deckMap.get(deckId);
  };

  for (const card of state.cards) {
    const deckId = card.deckId;
    let labels = state.deckLabels[deckId];
    if (!Array.isArray(labels) || labels.length !== deckId.split('/').length) {
      labels = deckId.split('/');
    }
    ensurePath(deckId, labels);
    cardById.set(card.id, card);

    const fresh = isNew(card);
    const due = !fresh && card.srs.due <= today;
    const inactive = card.srs?.suspended === true || isDeckPaused(deckId);
    const ids = deckId.split('/');
    for (let i = 0; i < ids.length; i++) {
      const deck = deckMap.get(ids.slice(0, i + 1).join('/'));
      deck.total += 1;
      if (!inactive) {
        if (fresh) deck.new += 1;
        else if (due) deck.due += 1;
      }
    }
  }

  const cmp = (a, b) => {
    const da = deckMap.get(a);
    const db = deckMap.get(b);
    return da.name.localeCompare(db.name, undefined, { numeric: true, sensitivity: 'base' });
  };
  for (const deck of deckMap.values()) deck.childIds.sort(cmp);
  rootIds.sort(cmp);

  derived = {
    decks: deckMap,
    rootIds,
    cardById,
    sourceById: new Map(state.sources.map((s) => [s.id, s])),
    today,
  };
}

function ensureDerived() {
  if (!derived.decks || derived.today !== dayKey()) rebuildDerived();
  return derived;
}

function pruneDeckLabels() {
  for (const key of Object.keys(state.deckLabels)) {
    if (!derived.decks.has(key)) delete state.deckLabels[key];
  }
}

function pruneDeckSettings() {
  for (const key of Object.keys(state.deckSettings || {})) {
    if (!derived.decks.has(key)) delete state.deckSettings[key];
  }
}

/**
 * Remove redundancies and dangling references from both queues:
 * valid deck ids only, no child under an already-assigned ancestor, no single
 * card inside an already-assigned deck.
 */
function normalizeAllQueues() {
  for (const queue of QUEUES) {
    const q = state.schedule[queue];
    const deckIds = [...new Set((q.decks || []).filter((id) => derived.decks.has(id)))];
    const cleanDecks = deckIds.filter((id) => !deckIds.some((other) => other !== id && id.startsWith(`${other}/`)));
    const cardIds = [...new Set(q.cards || [])];
    const cleanCards = cardIds.filter((id) => {
      const card = derived.cardById.get(id);
      if (!card) return false;
      return !cleanDecks.some((deckId) => isInDeck(card, deckId));
    });
    q.decks = cleanDecks;
    q.cards = cleanCards;
  }
}

/** Mark a domain as locally modified (used by cloud-sync merging). */
function touchMeta(domain, ts = Date.now()) {
  if (!state.meta) state.meta = { library: 0, schedule: 0, tuning: 0, theme: 0, progressResetAt: 0, libraryResetAt: 0 };
  state.meta[domain] = Math.max(Number(state.meta[domain]) || 0, ts);
  return ts;
}

function setTombstone(kind, id, ts = Date.now()) {
  if (!id) return;
  if (!state.tombstones) state.tombstones = { cards: {}, sources: {} };
  if (!state.tombstones[kind]) state.tombstones[kind] = {};
  state.tombstones[kind][id] = Math.max(Number(state.tombstones[kind][id]) || 0, ts);
}

function clearTombstone(kind, id) {
  if (state.tombstones?.[kind]) delete state.tombstones[kind][id];
}

function notifyChange() {
  if (typeof changeListener !== 'function') return;
  try { changeListener(); } catch (err) { console.warn('[Lumen] change listener failed:', err); }
}

/** Rebuild derived data, clean queues, and schedule a debounced save. */
function commit() {
  state.updatedAt = Date.now();
  rebuildDerived();
  normalizeAllQueues();
  pruneDeckLabels();
  pruneDeckSettings();
  queueSave(state);
  notifyChange();
}

/** Register the cloud-sync hook. Pass null to remove it. */
export function setChangeListener(listener) {
  changeListener = typeof listener === 'function' ? listener : null;
}

/* --------------------------------- init ---------------------------------- */

export async function initStore() {
  let loaded = null;
  try {
    loaded = await loadPersistedState();
  } catch (err) {
    loaded = null;
  }
  const normalized = normalizeLoaded(loaded);
  state = normalized || blankState();
  rebuildDerived();
  normalizeAllQueues();
  pruneDeckLabels();
  pruneDeckSettings();
  return state;
}

export function flushPersist() {
  return flushSave();
}

/* ------------------------------- selectors -------------------------------- */

export function getState() {
  return state;
}

export function getDerived() {
  return ensureDerived();
}

export function getDeck(deckId) {
  return ensureDerived().decks.get(deckId) || null;
}

export function getCard(cardId) {
  return ensureDerived().cardById.get(cardId) || null;
}

export function getDeckPath(deckId) {
  const deck = getDeck(deckId);
  return deck ? deck.labels.join(' / ') : String(deckId || '');
}

/** True when card lives directly in deckId or in any of its sub-decks. */
export function isInDeck(card, deckId) {
  return !!deckId && !!card && (card.deckId === deckId || card.deckId.startsWith(`${deckId}/`));
}

/** Flatten the deck tree in display order (used by trees and export-ish views). */
export function getDeckTreeList() {
  const d = ensureDerived();
  const out = [];
  const visit = (id) => {
    const deck = d.decks.get(id);
    if (!deck) return;
    out.push(deck);
    for (const child of deck.childIds) visit(child);
  };
  for (const root of d.rootIds) visit(root);
  return out;
}

/* -------------------------------- settings -------------------------------- */

export function setTheme(theme) {
  if (!['auto', 'light', 'dark'].includes(theme)) return;
  const ts = Date.now();
  state.settings.theme = theme;
  state.updatedAt = ts;
  touchMeta('theme', ts);
  queueSave(state);
  notifyChange();
}

/* ----------------------------- deck tuning -------------------------------- */

/**
 * Effective scheduling tuning for a deck. Each field (ease multiplier / max
 * interval) is inherited independently: the nearest deck on the path
 * (leaf → root) that defines it wins, else the global default applies.
 * Existing card intervals are untouched; new reviews use the new tuning.
 */
export function getDeckTuningInfo(deckId) {
  const d = ensureDerived();
  const parts = String(deckId || '').split('/').filter(Boolean);
  const ownRaw = state.deckSettings?.[deckId] || {};
  const own = {};
  if (Number.isFinite(Number(ownRaw.easeMultiplier))) own.easeMultiplier = Number(ownRaw.easeMultiplier);
  if (Number.isFinite(Number(ownRaw.maxInterval))) own.maxInterval = Number(ownRaw.maxInterval);

  const info = {
    own,
    effective: {
      easeMultiplier: DEFAULT_EASE_MULTIPLIER,
      maxInterval: DEFAULT_MAX_INTERVAL,
    },
    // deckId that supplied each effective value (null = built-in default)
    sources: { easeMultiplier: null, maxInterval: null },
  };

  for (let i = parts.length; i >= 1; i--) {
    const id = parts.slice(0, i).join('/');
    const cfg = state.deckSettings?.[id];
    if (!cfg) continue;
    if (info.sources.easeMultiplier === null && Number.isFinite(Number(cfg.easeMultiplier))) {
      info.effective.easeMultiplier = Number(cfg.easeMultiplier);
      info.sources.easeMultiplier = id;
    }
    if (info.sources.maxInterval === null && Number.isFinite(Number(cfg.maxInterval))) {
      info.effective.maxInterval = Number(cfg.maxInterval);
      info.sources.maxInterval = id;
    }
  }
  return info;
}

/** Shortcut for scheduler calls: just { easeMultiplier, maxInterval }. */
export function getDeckTuning(deckId) {
  return getDeckTuningInfo(deckId).effective;
}

/**
 * Set or clear one tuning field for a specific deck/sub-deck.
 * Pass value = null or '' to inherit again. Returns false for invalid input.
 */
export function setDeckSetting(deckId, field, value) {
  const d = ensureDerived();
  if (!d.decks.has(deckId) || !TUNING_FIELDS.includes(field)) return false;
  const settings = state.deckSettings || (state.deckSettings = {});
  const cfg = { ...(settings[deckId] || {}) };

  if (value === null || value === undefined || value === '') {
    delete cfg[field];
  } else {
    const num = Number(value);
    if (!Number.isFinite(num)) return false;
    if (field === 'easeMultiplier') {
      cfg.easeMultiplier = Math.round(Math.min(MAX_EASE_MULTIPLIER, Math.max(MIN_EASE_MULTIPLIER, num)) * 100) / 100;
    } else {
      cfg.maxInterval = Math.min(MAX_MAX_INTERVAL, Math.max(MIN_MAX_INTERVAL, Math.round(num)));
    }
  }

  if (Object.keys(cfg).length) settings[deckId] = cfg;
  else delete settings[deckId];
  touchMeta('tuning');
  commit();
  return true;
}

/** Set/clear several tuning fields for one deck in a single commit (presets use this). */
export function setDeckTuning(deckId, patch = {}) {
  const d = ensureDerived();
  if (!d.decks.has(deckId) || !patch || typeof patch !== 'object') return false;
  const settings = state.deckSettings || (state.deckSettings = {});
  const cfg = { ...(settings[deckId] || {}) };
  let touched = false;
  for (const field of TUNING_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
    const value = patch[field];
    touched = true;
    if (value === null || value === undefined || value === '') {
      delete cfg[field];
      continue;
    }
    const num = Number(value);
    if (!Number.isFinite(num)) return false;
    if (field === 'easeMultiplier') {
      cfg.easeMultiplier = Math.round(Math.min(MAX_EASE_MULTIPLIER, Math.max(MIN_EASE_MULTIPLIER, num)) * 100) / 100;
    } else {
      cfg.maxInterval = Math.min(MAX_MAX_INTERVAL, Math.max(MIN_MAX_INTERVAL, Math.round(num)));
    }
  }
  if (!touched) return false;
  if (Object.keys(cfg).length) settings[deckId] = cfg;
  else delete settings[deckId];
  touchMeta('tuning');
  commit();
  return true;
}

/** Remove all tuning overrides from a deck (a pause flag, if any, is preserved). */
export function resetDeckSetting(deckId) {
  const cfg = state.deckSettings?.[deckId];
  if (!cfg) return false;
  const paused = cfg.paused === true;
  if (paused) state.deckSettings[deckId] = { paused: true };
  else delete state.deckSettings[deckId];
  touchMeta('tuning');
  commit();
  return true;
}

/** Pause/unpause a whole subject/sub-folder (cards stay in the library, excluded from sessions). */
export function setDeckPaused(deckId, paused) {
  const d = ensureDerived();
  if (!d.decks.has(deckId)) return false;
  const settings = state.deckSettings || (state.deckSettings = {});
  const cfg = { ...(settings[deckId] || {}) };
  const next = paused === true;
  if (next) cfg.paused = true;
  else delete cfg.paused;
  if (Object.keys(cfg).length) settings[deckId] = cfg;
  else delete settings[deckId];
  touchMeta('tuning');
  commit();
  return true;
}

/* --------------------------------- import --------------------------------- */

/**
 * Import (or re-import) parsed sources. Existing cards with the same stable id
 * keep their SRS progress; removed cards are dropped; new cards start as new
 * (or seeded from their Obsidian `<!--SR:…-->` comment when enabled).
 */
export function importSources(sources, { useEmbeddedSchedule = true } = {}) {
  const ts = Date.now();
  const today = dayKey(new Date(ts));
  const nowIso = new Date(ts).toISOString();
  const result = { cards: 0, newCards: 0, kept: 0, seeded: 0, sourceCount: 0, deckCount: 0 };
  const touchedDecks = new Set();

  for (const src of sources || []) {
    if (!src || !src.id || !Array.isArray(src.cards) || !src.cards.length) continue;

    const oldSourceCards = new Map();
    for (const card of state.cards) {
      if (card.sourceId === src.id) oldSourceCards.set(card.id, card);
    }

    const remaining = state.cards.filter((card) => card.sourceId !== src.id);
    const seenIds = new Set();

    for (const parsed of src.cards) {
      if (!parsed || seenIds.has(parsed.id)) continue;
      if (!parsed.front?.trim() || !parsed.back?.trim()) continue;
      seenIds.add(parsed.id);
      clearTombstone('cards', parsed.id);
      const old = oldSourceCards.get(parsed.id);
      if (old) {
        // Cards manually moved to another deck/sub-folder keep that override on
        // re-import; untouched cards follow their note's deck again.
        const manuallyMoved = Number(old.deckUpdatedAt) > 0;
        remaining.push({ ...old, deckId: manuallyMoved ? old.deckId : src.deckId, front: parsed.front, back: parsed.back });
        result.kept += 1;
      } else {
        const seeded = useEmbeddedSchedule && parsed.seed ? seedToSrs(parsed.seed, today) : null;
        remaining.push({
          id: parsed.id,
          sourceId: src.id,
          deckId: src.deckId,
          front: parsed.front,
          back: parsed.back,
          createdAt: nowIso,
          deckUpdatedAt: 0,
          srs: seeded || newSrs(today),
        });
        if (seeded) result.seeded += 1;
        result.newCards += 1;
      }
      result.cards += 1;
    }

    if (!seenIds.size) continue; // nothing usable in this source
    // Cards removed by this re-import get tombstones so cloud sync deletes
    // them on other devices instead of resurrecting them from the remote copy.
    for (const oldId of oldSourceCards.keys()) {
      if (!seenIds.has(oldId)) setTombstone('cards', oldId, ts);
    }
    clearTombstone('sources', src.id);
    state.cards = remaining;
    state.deckLabels[src.deckId] = src.labels.slice();
    state.sources = state.sources.filter((s) => s.id !== src.id);
    state.sources.push({
      id: src.id,
      name: src.name || 'Imported note',
      kind: src.kind || 'file',
      deckId: src.deckId,
      path: typeof src.path === 'string' ? src.path : (typeof src.relativePath === 'string' ? src.relativePath : ''),
      importedAt: nowIso,
      cardCount: seenIds.size,
    });
    result.sourceCount += 1;
    touchedDecks.add(src.deckId);
  }

  result.deckCount = touchedDecks.size;
  if (result.sourceCount) touchMeta('library', ts);
  commit();
  return result;
}

export function deleteSource(sourceId) {
  const ts = Date.now();
  const removed = state.cards.filter((c) => c.sourceId === sourceId);
  for (const card of removed) setTombstone('cards', card.id, ts);
  setTombstone('sources', sourceId, ts);
  state.cards = state.cards.filter((c) => c.sourceId !== sourceId);
  state.sources = state.sources.filter((s) => s.id !== sourceId);
  touchMeta('library', ts);
  commit();
  return removed.length;
}

/**
 * Delete one flashcard only. Records its tombstone for sync; if it was the
 * last card of a source, that empty source metadata is removed too. Review
 * history stays (shown as a removed card in Calendar/Stats).
 */
export function deleteCard(cardId) {
  const card = getCard(cardId);
  if (!card) return false;
  const ts = Date.now();
  setTombstone('cards', card.id, ts);
  state.cards = state.cards.filter((c) => c.id !== card.id);
  const remaining = state.cards.filter((c) => c.sourceId === card.sourceId).length;
  if (remaining === 0) {
    setTombstone('sources', card.sourceId, ts);
    state.sources = state.sources.filter((s) => s.id !== card.sourceId);
  } else {
    const source = state.sources.find((s) => s.id === card.sourceId);
    if (source) source.cardCount = remaining;
  }
  touchMeta('library', ts);
  commit();
  return true;
}

/**
 * Move one flashcard to another existing deck/sub-folder. Its review progress
 * and source history stay; the deck override survives source re-imports and
 * syncs per card through deckUpdatedAt.
 */
export function moveCardToDeck(cardId, targetDeckId) {
  const d = ensureDerived();
  const card = d.cardById.get(cardId);
  if (!card) return false;
  const cleanTarget = typeof targetDeckId === 'string' ? targetDeckId.trim().replace(/^\/+|\/+$/g, '') : '';
  if (!cleanTarget || !d.decks.has(cleanTarget) || card.deckId === cleanTarget) return false;
  const ts = Date.now();
  state.deckLabels[cleanTarget] = d.decks.get(cleanTarget).labels.slice();
  card.deckId = cleanTarget;
  card.deckUpdatedAt = ts;
  touchMeta('library', ts);
  commit();
  return true;
}

export function resetProgress() {
  const ts = Date.now();
  const today = dayKey(new Date(ts));
  // Stamping each card's SRS makes the reset win over older remote progress
  // during a cloud-sync merge, while still allowing genuinely newer ratings.
  for (const card of state.cards) card.srs = { ...newSrs(today), updatedAt: ts };
  state.reviewLog = [];
  touchMeta('progressResetAt', ts);
  commit();
}

export function clearAllData() {
  const ts = Date.now();
  const prev = state;
  const keepTheme = prev.settings.theme;
  // Keep extra-plan tombstones so "Delete all data" also clears plans on synced devices.
  const planTombstones = (prev.extraPlans || [])
    .filter((plan) => !plan.deletedAt)
    .map((plan) => ({ ...plan, updatedAt: ts, deletedAt: ts }));
  const examTombstones = (prev.examPlans || [])
    .filter((exam) => !exam.deletedAt)
    .map((exam) => ({ ...exam, updatedAt: ts, deletedAt: ts }));
  state = blankState();
  state.settings.theme = keepTheme;
  state.extraPlans = planTombstones;
  state.examPlans = examTombstones;
  // Keep existing tombstones (e.g. deleted sources) then tombstone everything
  // currently present; libraryResetAt also covers cards this device never saw.
  for (const bucket of ['cards', 'sources']) {
    for (const [id, stamp] of Object.entries(prev.tombstones?.[bucket] || {})) setTombstone(bucket, id, stamp);
  }
  for (const card of prev.cards) setTombstone('cards', card.id, ts);
  for (const source of prev.sources) setTombstone('sources', source.id, ts);
  touchMeta('library', ts);
  touchMeta('schedule', ts);
  touchMeta('tuning', ts);
  touchMeta('theme', ts);
  touchMeta('progressResetAt', ts);
  touchMeta('libraryResetAt', ts);
  commit();
}

/* -------------------------------- queues ---------------------------------- */

/**
 * For every deck: is it checked / covered by an assigned ancestor / partially
 * covered by selected sub-decks or individual cards? Used by the Plan tree.
 */
export function getQueueDeckStates(queue) {
  const d = ensureDerived();
  const q = state.schedule[queue];
  const deckSet = new Set(q.decks);
  const cardSet = new Set(q.cards);
  const hasDeckBelow = new Set();
  const hasCardBelow = new Set();

  for (const id of deckSet) {
    const parts = id.split('/');
    for (let i = 1; i < parts.length; i++) hasDeckBelow.add(parts.slice(0, i).join('/'));
  }
  for (const cardId of cardSet) {
    const card = d.cardById.get(cardId);
    if (!card) continue;
    // A card reserved for Evening is not currently active in the Morning plan.
    if (queue === 'morning' && card.srs?.pendingQueue === 'evening') continue;
    const parts = card.deckId.split('/');
    for (let i = 1; i <= parts.length; i++) hasCardBelow.add(parts.slice(0, i).join('/'));
  }

  const out = new Map();
  for (const id of d.decks.keys()) {
    const parts = id.split('/');
    let covered = false;
    for (let i = 1; i < parts.length; i++) {
      if (deckSet.has(parts.slice(0, i).join('/'))) { covered = true; break; }
    }
    const explicit = deckSet.has(id);
    const checked = explicit || covered;
    const indeterminate = !checked && (hasDeckBelow.has(id) || hasCardBelow.has(id));
    out.set(id, { explicit, coveredByAncestor: covered, checked, indeterminate });
  }
  return out;
}

/** Add/remove a whole deck (and all its sub-decks / cards) from a queue. */
export function setDeckInQueue(queue, deckId, on) {
  const d = ensureDerived();
  if (!QUEUES.includes(queue) || !d.decks.has(deckId)) return false;
  const q = state.schedule[queue];

  if (on) {
    // Selecting a parent replaces any explicitly selected descendants.
    q.decks = q.decks.filter((id) => !(id === deckId || id.startsWith(`${deckId}/`)));
    q.decks.push(deckId);
    q.cards = q.cards.filter((cardId) => {
      const card = d.cardById.get(cardId);
      return card && !isInDeck(card, deckId);
    });
  } else {
    q.decks = q.decks.filter((id) => id !== deckId);
    q.cards = q.cards.filter((cardId) => {
      const card = d.cardById.get(cardId);
      return !(card && isInDeck(card, deckId));
    });
  }
  touchMeta('schedule');
  commit();
  return true;
}

/** Add/remove one card from a queue. No-op when the card's deck is assigned. */
export function setCardInQueue(queue, cardId, on) {
  const d = ensureDerived();
  if (!QUEUES.includes(queue)) return false;
  const card = d.cardById.get(cardId);
  if (!card) return false;
  const q = state.schedule[queue];
  if (q.decks.some((deckId) => isInDeck(card, deckId))) return false;
  if (on) {
    if (!q.cards.includes(cardId)) q.cards.push(cardId);
  } else {
    q.cards = q.cards.filter((id) => id !== cardId);
  }
  touchMeta('schedule');
  commit();
  return true;
}

export function clearQueue(queue) {
  if (!QUEUES.includes(queue)) return;
  state.schedule[queue] = { decks: [], cards: [] };
  touchMeta('schedule');
  commit();
}

/** Replace both queues at once (used by JSON/text schedule import). */
export function replaceSchedule(schedule) {
  state.schedule = {
    morning: {
      decks: [...new Set(schedule?.morning?.decks || [])],
      cards: [...new Set(schedule?.morning?.cards || [])],
    },
    evening: {
      decks: [...new Set(schedule?.evening?.decks || [])],
      cards: [...new Set(schedule?.evening?.cards || [])],
    },
  };
  touchMeta('schedule');
  commit();
  return { morning: getQueueSummary('morning'), evening: getQueueSummary('evening') };
}

/* ------------------------- session eligibility ---------------------------- */

/**
 * A card is "known" once it has been recalled at least once with Orange,
 * Yellow or Green (interval > 0 and last rating not Red). New cards, Red
 * cards, cards reset by Red and seeded learning cards with interval 0 are
 * "not known yet" and belong to Morning.
 */
export function isKnownCard(card) {
  const srs = card?.srs;
  if (!srs || !srs.reviews) return false;
  if (srs.lastRating === 'red' || srs.pendingQueue === 'morning') return false;
  return (Number(srs.interval) || 0) > 0;
}

function emptyPlan() {
  return {
    ids: [], total: 0, dueCount: 0, newCount: 0, futureCount: 0,
    availableCount: 0, nextDue: null, pushedCount: 0,
  };
}

function inScopeDeck(card, scopeDeckId) {
  return !scopeDeckId || isInDeck(card, scopeDeckId);
}

function sortBuckets(dueNow, fresh, future) {
  dueNow.sort((a, b) => a.srs.due.localeCompare(b.srs.due) || a.srs.ease - b.srs.ease || a.id.localeCompare(b.id));
  fresh.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
  future.sort((a, b) => a.srs.due.localeCompare(b.srs.due) || a.id.localeCompare(b.id));
}

/**
 * Unified single-deck routing (v1.2+):
 *   • Evening = known cards (Orange / Yellow / Green history, interval > 0)
 *     once due.
 *   • Morning = Red retries / interval-0 learning cards once due (ALWAYS
 *     included) + NEW cards only from the subjects/sub-folders the user chose.
 *     Pass `morningSubjects` (array of any deck/sub-folder ids) to choose
 *     which folders contribute new cards; an empty array means Red retries
 *     only. A parent scope includes its sub-folders; overlapping scopes never
 *     duplicate cards. Omit `morningSubjects` (undefined) for overview counts,
 *     where all new cards are counted as available potential.
 * The two sessions are disjoint; no queue assignment is needed.
 * `scopeDeckId` optionally narrows Evening/custom counts to a folder.
 */
export function getQueueSession(queue, { includeAll = false, scopeDeckId = null, morningSubjects, newCardLimit = null } = {}) {
  const d = ensureDerived();
  if (!QUEUES.includes(queue)) return emptyPlan();
  const today = d.today;
  const morning = queue === 'morning';
  const chosenMorning = morning && Array.isArray(morningSubjects) ? new Set(morningSubjects) : null;
  const members = state.cards.filter((card) => {
    if (card.srs?.suspended === true || isDeckPaused(card.deckId)) return false;
    if (!inScopeDeck(card, scopeDeckId)) return false;
    if (morning) {
      if (isKnownCard(card)) return false;
      if (chosenMorning && isNew(card)) {
        for (const scope of chosenMorning) {
          if (scope && (card.deckId === scope || card.deckId.startsWith(`${scope}/`))) return true;
        }
        return false;
      }
      return true;
    }
    return isKnownCard(card);
  });

  const dueNow = [];
  let fresh = [];
  const future = [];
  for (const card of members) {
    if (morning && isNew(card)) fresh.push(card);
    else if (card.srs.due <= today) dueNow.push(card);
    else future.push(card);
  }
  sortBuckets(dueNow, fresh, future);
  // Daily new-card limit / pause-new applies only to brand-new cards in
  // Morning; Red retries and future retries are always kept.
  if (morning && newCardLimit !== null && newCardLimit !== undefined) {
    const cap = Math.max(0, Math.floor(Number(newCardLimit) || 0));
    fresh = fresh.slice(0, cap);
  }
  const ordered = includeAll ? [...dueNow, ...fresh, ...future] : [...dueNow, ...fresh];
  return {
    ids: ordered.map((c) => c.id),
    total: dueNow.length + fresh.length + future.length,
    dueCount: dueNow.length,
    newCount: fresh.length,
    futureCount: future.length,
    availableCount: dueNow.length + fresh.length,
    nextDue: future.length ? future[0].srs.due : null,
    pushedCount: 0,
  };
}

/**
 * Custom review from Decks / multi-select: union of the given decks (sub-decks
 * included, no duplicates) and all cards currently available in either stage
 * (new + Red retries + known cards due today). `includeAll` adds future cards.
 */
export function getDecksSession(deckIds, { includeAll = false, scopeDeckId = null } = {}) {
  const d = ensureDerived();
  const wanted = [...new Set(deckIds || [])].filter((id) => d.decks.has(id));
  if (!wanted.length) return emptyPlan();
  const today = d.today;
  const members = state.cards.filter((card) => (
    card.srs?.suspended !== true
    && !isDeckPaused(card.deckId)
    && inScopeDeck(card, scopeDeckId)
    && wanted.some((deckId) => isInDeck(card, deckId))
  ));

  const dueNow = [];
  const fresh = [];
  const future = [];
  for (const card of members) {
    if (isNew(card)) fresh.push(card);
    else if (card.srs.due <= today) dueNow.push(card);
    else future.push(card);
  }
  sortBuckets(dueNow, fresh, future);
  const ordered = includeAll ? [...dueNow, ...fresh, ...future] : [...dueNow, ...fresh];
  return {
    ids: ordered.map((c) => c.id),
    total: members.length,
    dueCount: dueNow.length,
    newCount: fresh.length,
    futureCount: future.length,
    availableCount: dueNow.length + fresh.length,
    nextDue: future.length ? future[0].srs.due : null,
    pushedCount: 0,
  };
}

export function getQueueSummary(queue, options = {}) {
  const plan = getQueueSession(queue, options);
  return {
    total: plan.total,
    due: plan.dueCount,
    new: plan.newCount,
    toReview: plan.availableCount,
    future: plan.futureCount,
    nextDue: plan.nextDue,
    pushed: 0,
  };
}

export function getDecksSummary(deckIds, options = {}) {
  const plan = getDecksSession(deckIds, options);
  return {
    total: plan.total,
    due: plan.dueCount,
    new: plan.newCount,
    toReview: plan.availableCount,
    future: plan.futureCount,
    nextDue: plan.nextDue,
    pushed: 0,
  };
}

/* --------------------------- calendar extra plans ------------------------ */

function extraModeMatches(card, mode) {
  if (mode === 'known') return isKnownCard(card);
  if (mode === 'learning') return !isKnownCard(card);
  return true; // 'all'
}

function collectExtraCards(mode, deckId, scopeDeckId = null) {
  const d = ensureDerived();
  if (!EXTRA_PLAN_MODES.includes(mode)) return [];
  if (deckId && !d.decks.has(deckId)) return [];
  return state.cards.filter((card) => (
    card.srs?.suspended !== true
    && !isDeckPaused(card.deckId)
    && (!deckId || isInDeck(card, deckId))
    && inScopeDeck(card, scopeDeckId)
    && extraModeMatches(card, mode)
  ));
}

/** Live card counts for a prospective extra review (used by the plan modal). */
export function getExtraPoolSummary({ mode = 'all', deckId = null, scopeDeckId = null } = {}) {
  const cards = collectExtraCards(mode, deckId || null, scopeDeckId);
  return {
    total: cards.length,
    newCount: cards.filter((c) => isNew(c)).length,
    knownCount: cards.filter((c) => isKnownCard(c)).length,
    learningCount: cards.filter((c) => !isKnownCard(c) && !isNew(c)).length,
  };
}

/** Active extra plans (optionally for one day key). Sorted by date/creation. */
export function getExtraPlans({ date = null, includeDeleted = false } = {}) {
  const list = state.extraPlans || [];
  return list.filter((plan) => (includeDeleted || !plan.deletedAt) && (!date || plan.date === date));
}

export function getExtraPlansOn(date, { includeDeleted = false } = {}) {
  return getExtraPlans({ date, includeDeleted });
}

export function getExtraPlan(planId) {
  if (!planId) return null;
  return (state.extraPlans || []).find((plan) => plan.id === planId) || null;
}

/**
 * Plan an extra review for today or a future day.
 * Duplicate active plans (same date + mode + folder) return the existing one.
 */
export function addExtraPlan({ date, mode = 'all', deckId = null } = {}) {
  const d = ensureDerived();
  if (!isValidDayKey(date) || date < d.today) return null;
  if (!EXTRA_PLAN_MODES.includes(mode)) return null;
  const cleanDeckId = typeof deckId === 'string' && deckId.trim() ? deckId.trim().replace(/^\/+|\/+$/g, '') : null;
  if (cleanDeckId && !d.decks.has(cleanDeckId)) return null;
  const existing = (state.extraPlans || []).find((plan) => !plan.deletedAt && plan.date === date && plan.mode === mode && (plan.deckId || null) === cleanDeckId);
  if (existing) return existing;

  const ts = Date.now();
  let id = `${EXTRA_PLAN_ID_PREFIX}${ts.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  while ((state.extraPlans || []).some((plan) => plan.id === id)) {
    id = `${EXTRA_PLAN_ID_PREFIX}${ts.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
  const plan = { id, date, mode, deckId: cleanDeckId, examId: null, createdAt: ts, updatedAt: ts, doneAt: null, deletedAt: 0 };
  state.extraPlans = [...(state.extraPlans || []), plan];
  commit();
  return plan;
}

export function completeExtraPlan(planId) {
  const plan = getExtraPlan(planId);
  if (!plan || plan.deletedAt || plan.doneAt) return false;
  const ts = Date.now();
  plan.doneAt = ts;
  plan.updatedAt = ts;
  commit();
  return true;
}

export function deleteExtraPlan(planId) {
  const plan = getExtraPlan(planId);
  if (!plan || plan.deletedAt) return false;
  const ts = Date.now();
  plan.deletedAt = ts;
  plan.updatedAt = ts;
  commit();
  return true;
}

/* ----------------------------- exam planning ----------------------------- */

export function getExamPlans({ includeDeleted = false } = {}) {
  return (state.examPlans || [])
    .filter((exam) => includeDeleted || !exam.deletedAt)
    .slice()
    .sort((a, b) => a.examDate.localeCompare(b.examDate) || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function getExamPlan(examId) {
  if (!examId) return null;
  return (state.examPlans || []).find((exam) => exam.id === examId) || null;
}

/**
 * Materialize / rebalance the extra sessions generated by exam plans.
 * Idempotent when the desired dates/folders already match; when a day is
 * skipped (today moved on) or the exam settings change, future undone
 * generated plans are replaced with the new schedule. Completed sessions stay.
 */
function syncExamScheduleInternal(today, ts) {
  let changed = false;
  const plans = state.extraPlans || (state.extraPlans = []);
  const activeExams = (state.examPlans || []).filter((exam) => !exam.deletedAt);
  const activeIds = new Set(activeExams.map((exam) => exam.id));
  const plansById = new Map(plans.map((plan) => [plan.id, plan]));
  const existingByExam = new Map();
  for (const plan of plans) {
    if (!plan.examId || plan.deletedAt) continue;
    if (!existingByExam.has(plan.examId)) existingByExam.set(plan.examId, []);
    existingByExam.get(plan.examId).push(plan);
  }
  // Generated sessions belonging to a deleted exam: remove unfinished ones.
  for (const [examId, list] of existingByExam) {
    if (activeIds.has(examId)) continue;
    for (const plan of list) {
      if (!plan.doneAt) { plan.deletedAt = ts; plan.updatedAt = ts; changed = true; }
    }
  }
  for (const exam of activeExams) {
    const poolOk = collectExtraCards('all', exam.deckId || null).length > 0;
    const desired = poolOk ? computeExamDates(today, exam.examDate, exam.intensity) : [];
    const existing = existingByExam.get(exam.id) || [];
    const doneDates = new Set(existing.filter((p) => p.doneAt).map((p) => p.date));
    const needed = desired.filter((date) => !doneDates.has(date)).sort();
    const neededSet = new Set(needed);
    const activeUndone = existing.filter((p) => !p.doneAt);
    const keepByDate = new Map();
    // Keep still-valid plans (same date/deck/mode), tombstone the rest.
    for (const plan of activeUndone) {
      const valid = neededSet.has(plan.date)
        && plan.mode === 'all'
        && (plan.deckId || null) === (exam.deckId || null)
        && !keepByDate.has(plan.date);
      if (valid) keepByDate.set(plan.date, plan);
      else { plan.deletedAt = ts; plan.updatedAt = ts; changed = true; }
    }
    for (const date of needed) {
      if (keepByDate.has(date)) continue;
      // Deterministic id per exam+date: two synced devices generating the
      // same day's session produce the same record instead of duplicates.
      const id = `p_exam_${exam.id}_${date}`;
      const prior = plansById.get(id);
      if (prior) {
        prior.date = date;
        prior.mode = 'all';
        prior.deckId = exam.deckId || null;
        prior.examId = exam.id;
        prior.doneAt = null;
        prior.deletedAt = 0;
        prior.updatedAt = ts;
      } else {
        const plan = {
          id,
          date,
          mode: 'all',
          deckId: exam.deckId || null,
          examId: exam.id,
          createdAt: ts,
          updatedAt: ts,
          doneAt: null,
          deletedAt: 0,
        };
        plans.push(plan);
        plansById.set(id, plan);
      }
      keepByDate.set(date, plansById.get(id));
      changed = true;
    }
  }
  return changed;
}

/** Create or update an exam plan and regenerate its extra sessions. */
export function saveExamPlan({ id = null, title = '', examDate, deckId = null, intensity = 'medium' } = {}) {
  const d = ensureDerived();
  if (!isValidDayKey(examDate) || examDate < d.today) return null;
  if (!EXAM_INTENSITIES.includes(intensity)) return null;
  const cleanDeckId = typeof deckId === 'string' && deckId.trim() ? deckId.trim().replace(/^\/+|\/+$/g, '') : null;
  if (cleanDeckId && !d.decks.has(cleanDeckId)) return null;
  const cleanTitle = String(title || '').trim().slice(0, 120) || 'Exam';
  const ts = Date.now();
  if (!Array.isArray(state.examPlans)) state.examPlans = [];
  let plan = null;
  if (id) {
    plan = state.examPlans.find((exam) => exam.id === id && !exam.deletedAt);
    if (!plan) return null;
    plan.title = cleanTitle;
    plan.examDate = examDate;
    plan.deckId = cleanDeckId;
    plan.intensity = intensity;
    plan.updatedAt = ts;
  } else {
    let newId = `e_${ts.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    while (state.examPlans.some((exam) => exam.id === newId)) newId = `e_${ts.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    plan = {
      id: newId, title: cleanTitle, examDate, deckId: cleanDeckId, intensity,
      createdAt: ts, updatedAt: ts, deletedAt: 0,
    };
    state.examPlans.push(plan);
  }
  syncExamScheduleInternal(d.today, ts);
  commit();
  return plan;
}

export function deleteExamPlan(examId) {
  const plan = state.examPlans?.find((exam) => exam.id === examId && !exam.deletedAt);
  if (!plan) return false;
  const ts = Date.now();
  plan.deletedAt = ts;
  plan.updatedAt = ts;
  syncExamScheduleInternal(ensureDerived().today, ts);
  commit();
  return true;
}

/** Rebalance exam schedules for the current day (or a supplied test day). */
export function refreshExamSchedule({ today = null } = {}) {
  const day = today && isValidDayKey(today) ? today : ensureDerived().today;
  const changed = syncExamScheduleInternal(day, Date.now());
  if (changed) commit();
  return changed;
}

/**
 * Cards for a planned extra session. Unlike Morning/Evening, extra plans
 * intentionally include cards even when they are not due yet — that is what
 * makes it an extra review added on top of the algorithm's scheduled work.
 */
export function getExtraSession(planId, { scopeDeckId = null } = {}) {
  const plan = getExtraPlan(planId);
  if (!plan || plan.deletedAt) return emptyPlan();
  const cards = collectExtraCards(plan.mode, plan.deckId, scopeDeckId);
  const now = ensureDerived().today;
  const dueCount = cards.filter((c) => !isNew(c) && c.srs.due <= now).length;
  return {
    ids: cards.map((card) => card.id),
    total: cards.length,
    dueCount,
    newCount: cards.filter((c) => isNew(c)).length,
    futureCount: 0,
    availableCount: cards.length,
    nextDue: null,
    pushedCount: 0,
  };
}

/* -------------------------------- reviews --------------------------------- */

/**
 * Apply a rating to one card, log it and persist. Returns the new SRS object.
 *
 * @param {string} cardId
 * @param {'red'|'orange'|'yellow'|'green'} rating
 * @param {{when?: Date, sessionKind?: 'morning'|'evening'|'decks'}} [context]
 */
export function recordReview(cardId, rating, context = {}) {
  const d = ensureDerived();
  const card = d.cardById.get(cardId);
  const safeRating = normalizeRating(rating);
  if (!card || !safeRating) return null;

  const when = context.when instanceof Date ? context.when : new Date();
  const sessionKind = ['morning', 'evening', 'decks', 'extra'].includes(context.sessionKind) ? context.sessionKind : 'decks';
  const today = dayKey(when);
  const tuning = getDeckTuning(card.deckId);
  const wasNew = !card.srs || !card.srs.reviews;
  card.srs = simulateReview(card.srs, safeRating, { today, now: when, sessionKind, tuning });

  state.reviewLog.push({ d: today, t: when.getTime(), r: safeRating, c: cardId, n: wasNew ? 1 : 0 });
  if (state.reviewLog.length > MAX_REVIEW_LOG) {
    state.reviewLog.splice(0, state.reviewLog.length - MAX_REVIEW_LOG);
  }
  commit();
  return card.srs;
}

/** Undo the most recent rating of one card (restores its previous SRS + removes the log row). */
export function undoLastReview(cardId, previousSrs) {
  const card = getCard(cardId);
  if (!card || !previousSrs || typeof previousSrs !== 'object') return false;
  const log = state.reviewLog || [];
  let index = -1;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i]?.c === cardId) { index = i; break; }
  }
  if (index < 0) return false;
  log.splice(index, 1);
  const restored = sanitizeSrs(previousSrs, dayKey());
  restored.updatedAt = Math.max(Date.now(), Number(restored.updatedAt) || 0);
  card.srs = restored;
  commit();
  return true;
}

/** Suspend or resume one card (suspension travels with the card's sync timestamp). */
export function setCardSuspended(cardId, suspended) {
  const card = getCard(cardId);
  if (!card) return false;
  const ts = Date.now();
  card.srs = { ...card.srs, suspended: suspended === true, updatedAt: Math.max(Number(card.srs?.updatedAt) || 0, ts) };
  commit();
  return true;
}

/** Reset one card to a brand-new schedule (keeps its suspended flag, source and content). */
export function resetCardProgress(cardId) {
  const card = getCard(cardId);
  if (!card) return false;
  const ts = Date.now();
  const today = dayKey(new Date(ts));
  const suspended = card.srs?.suspended === true;
  card.srs = { ...newSrs(today), suspended, updatedAt: ts };
  commit();
  return true;
}

/** Cards that can appear in sessions (not individually suspended, no paused ancestor). */
export function getActiveCards() {
  ensureDerived();
  return state.cards.filter((card) => card.srs?.suspended !== true && !isDeckPaused(card.deckId));
}

/** Number of brand-new cards introduced on a day (from log entries marked n=1). */
export function getNewIntroducedOn(date) {
  let count = 0;
  for (const entry of state.reviewLog || []) {
    if (entry && entry.d === date && entry.n) count += 1;
  }
  return count;
}

/** Dashboard/statistics helper: due, new, reviewed today and streak. */
export function getTodayStats() {
  const d = ensureDerived();
  const today = d.today;
  let due = 0;
  let fresh = 0;
  for (const card of state.cards) {
    if (card.srs?.suspended === true || isDeckPaused(card.deckId)) continue;
    if (isNew(card)) fresh += 1;
    else if (isDue(card, today)) due += 1;
  }
  const reviewedToday = new Set();
  const activeDays = new Set();
  let todayReviews = 0;
  for (const entry of state.reviewLog) {
    activeDays.add(entry.d);
    if (entry.d === today) {
      reviewedToday.add(entry.c);
      todayReviews += 1;
    }
  }
  let streak = 0;
  // A streak stays alive until today ends: if nothing was reviewed yet today,
  // count back from yesterday.
  let cursor = activeDays.has(today) ? today : addDaysKey(today, -1);
  while (activeDays.has(cursor)) {
    streak += 1;
    cursor = addDaysKey(cursor, -1);
  }
  return {
    due,
    new: fresh,
    total: state.cards.length,
    reviewedToday: reviewedToday.size,
    todayReviews,
    streak,
  };
}

function addDaysKey(key, amount) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12);
  dt.setDate(dt.getDate() + amount);
  return dayKey(dt);
}

/* -------------------------------- backup ---------------------------------- */

/** Serializable backup payload for Settings -> Export backup (optionally one subject folder). */
export function buildBackup({ deckId = null } = {}) {
  if (!deckId) {
    return {
      app: 'lumen-flashcards',
      version: STATE_VERSION,
      exportedAt: new Date().toISOString(),
      state: JSON.parse(JSON.stringify(state)),
    };
  }
  const d = ensureDerived();
  if (!d.decks.has(deckId)) return null;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const selectedDeck = d.decks.get(deckId);
  const cards = state.cards.filter((card) => isInDeck(card, deckId));
  const cardIds = new Set(cards.map((card) => card.id));
  const sourceIds = new Set(cards.map((card) => card.sourceId));
  const deckLabels = {};
  const includeDeckLabel = (id) => {
    if (!id || deckLabels[id]) return;
    const known = state.deckLabels[id] || d.decks.get(id)?.labels || id.split('/');
    deckLabels[id] = Array.isArray(known) ? known.map(String) : id.split('/');
  };
  for (const card of cards) {
    includeDeckLabel(card.deckId);
    const parts = card.deckId.split('/');
    for (let i = 1; i < parts.length; i++) includeDeckLabel(parts.slice(0, i).join('/'));
  }
  includeDeckLabel(deckId);
  const selectedParts = deckId.split('/');
  for (let i = 1; i < selectedParts.length; i++) includeDeckLabel(selectedParts.slice(0, i).join('/'));

  const deckSettings = {};
  for (const [id, cfg] of Object.entries(state.deckSettings || {})) {
    if (id === deckId || id.startsWith(`${deckId}/`) || deckId.startsWith(`${id}/`)) deckSettings[id] = clone(cfg);
  }
  const related = (otherDeckId) => !!otherDeckId && (
    otherDeckId === deckId || otherDeckId.startsWith(`${deckId}/`) || deckId.startsWith(`${otherDeckId}/`)
  );
  const countsBySource = new Map();
  for (const card of cards) countsBySource.set(card.sourceId, (countsBySource.get(card.sourceId) || 0) + 1);
  const sources = state.sources
    .filter((source) => sourceIds.has(source.id))
    .map((source) => ({ ...clone(source), cardCount: countsBySource.get(source.id) || 0 }));
  const reviewLog = (state.reviewLog || []).filter((entry) => cardIds.has(entry.c));
  const extraPlans = (state.extraPlans || []).filter((plan) => related(plan.deckId));
  const examPlans = (state.examPlans || []).filter((exam) => related(exam.deckId));
  const tombstones = { cards: {}, sources: {} };
  for (const id of Object.keys(state.tombstones?.cards || {})) if (cardIds.has(id)) tombstones.cards[id] = state.tombstones.cards[id];
  for (const id of Object.keys(state.tombstones?.sources || {})) if (sourceIds.has(id)) tombstones.sources[id] = state.tombstones.sources[id];

  const subset = {
    ...clone(state),
    cards: clone(cards),
    sources,
    deckLabels,
    deckSettings,
    reviewLog: clone(reviewLog),
    extraPlans: clone(extraPlans),
    examPlans: clone(examPlans),
    tombstones,
  };
  return {
    app: 'lumen-flashcards',
    version: STATE_VERSION,
    exportedAt: new Date().toISOString(),
    subset: { deckId, label: selectedDeck.labels.join(' / ') },
    state: subset,
  };
}

/** Validate an imported backup without changing anything. */
export function validateBackup(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'That file does not contain a Lumen backup.' };
  }
  if (payload.app && payload.app !== 'lumen-flashcards') {
    return { ok: false, error: 'That JSON file was not created by Lumen.' };
  }
  const rawState = payload.state && typeof payload.state === 'object' ? payload.state : payload;
  const normalized = normalizeLoaded(rawState);
  if (!normalized) return { ok: false, error: 'The backup file is missing valid card data.' };
  return {
    ok: true,
    state: normalized,
    exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : null,
    cardCount: normalized.cards.length,
    sourceCount: normalized.sources.length,
  };
}

/**
 * Replace everything with a validated backup.
 * Note: does not re-read the file; callers should pass validateBackup().state.
 */
export function restoreNormalizedState(normalized) {
  if (!normalized) return false;
  state = normalized;
  rebuildDerived();
  normalizeAllQueues();
  pruneDeckLabels();
  pruneDeckSettings();
  queueSave(state);
  return true;
}

/* ------------------------------ cloud sync -------------------------------- */

/**
 * Validate and adopt a state produced by cloud-sync merging.
 * Unlike restoreNormalizedState(), this accepts a raw (un-normalized) state,
 * never bumps updatedAt, and does not fire the local-change listener — so it
 * cannot cause a push loop. The caller (SyncManager) decides whether to push.
 */
export function applySyncedState(rawState) {
  const normalized = normalizeLoaded(rawState);
  if (!normalized) return false;
  state = normalized;
  rebuildDerived();
  normalizeAllQueues();
  pruneDeckLabels();
  pruneDeckSettings();
  queueSave(state);
  return true;
}

/** Deep-clone the current state for merge/sync (does not include secrets). */
export function snapshotState() {
  return JSON.parse(JSON.stringify(state));
}
