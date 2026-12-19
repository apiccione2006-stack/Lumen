/**
 * merge.js — deterministic, pure merge of two Lumen states for cloud sync.
 *
 * Why merge instead of last-write-wins?
 *   A student may rate cards offline on a phone while importing new notes or
 *   tuning decks on a PC. Simply overwriting with the newest file would throw
 *   away one side's work. mergeStates() combines both safely:
 *
 *   • Cards: union of ids. Content/labels come from the side with the newer
 *     `meta.library` timestamp; each card's SRS progress comes from the version
 *     with the newer `card.srs.updatedAt` (ties fall back to more reviews,
 *     then local).
 *   • Deletions: tombstones (`tombstones.cards/sources`) and the global
 *     `meta.libraryResetAt` remove deleted cards on every device. Re-imported
 *     content has a newer createdAt and survives older tombstones.
 *   • Queues, deck tuning, theme: each domain is resolved independently using
 *     its own timestamp (`meta.schedule`, `meta.tuning`, `meta.theme`), so a
 *     phone rating spree never overwrites a PC queue/tuning change and vice
 *     versa. Schedule/deck ids are normalized later by store.applySyncedState.
 *   • Review log: union of entries newer than the latest progress reset,
 *     sorted by time and capped at 5,000 (same cap as store.js).
 *
 * Inputs are never mutated; returned state is a fresh object suitable for
 * store.applySyncedState().
 */

import { EXTRA_PLAN_MODES } from './extraPlans.js';
import { EXAM_INTENSITIES } from './examModel.js';

const MAX_REVIEW_LOG = 5000;
const MAX_EXTRA_PLANS = 500;
const MAX_EXAM_PLANS = 100;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function stamp(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? t : 0;
}

/** JSON.stringify with sorted object keys, so equal states compare equal. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/**
 * Extra calendar plans are independent shared records: union by id, newest
 * updatedAt wins, deleted records remain as tombstones so deletions sync.
 */
function mergeExtraPlans(l, r) {
  const byId = new Map();
  const add = (list) => {
    if (!Array.isArray(list)) return;
    for (const p of list) {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) continue;
      if (typeof p.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) continue;
      if (!EXTRA_PLAN_MODES.includes(p.mode)) continue;
      const createdAt = num(p.createdAt);
      const rec = {
        id: p.id,
        date: p.date,
        mode: p.mode,
        deckId: typeof p.deckId === 'string' && p.deckId.trim() ? p.deckId.trim() : null,
        examId: typeof p.examId === 'string' && p.examId.trim() ? p.examId.trim() : null,
        createdAt,
        updatedAt: Math.max(createdAt, num(p.updatedAt)),
        doneAt: num(p.doneAt) || null,
        deletedAt: num(p.deletedAt),
      };
      const prev = byId.get(rec.id);
      if (!prev
        || rec.updatedAt > prev.updatedAt
        || (rec.updatedAt === prev.updatedAt && rec.deletedAt > prev.deletedAt)
        || (rec.updatedAt === prev.updatedAt && rec.deletedAt === prev.deletedAt && stableStringify(rec) > stableStringify(prev))) {
        byId.set(rec.id, rec);
      }
    }
  };
  add(l.extraPlans);
  add(r.extraPlans);
  return [...byId.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .slice(-MAX_EXTRA_PLANS);
}

function mergeExamPlans(l, r) {
  const byId = new Map();
  const add = (list) => {
    if (!Array.isArray(list)) return;
    for (const p of list) {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) continue;
      if (typeof p.examDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.examDate)) continue;
      if (!EXAM_INTENSITIES.includes(p.intensity)) continue;
      const createdAt = num(p.createdAt);
      const rec = {
        id: p.id,
        title: typeof p.title === 'string' && p.title.trim() ? p.title.trim().slice(0, 120) : 'Exam',
        examDate: p.examDate,
        deckId: typeof p.deckId === 'string' && p.deckId.trim() ? p.deckId.trim() : null,
        intensity: p.intensity,
        createdAt,
        updatedAt: Math.max(createdAt, num(p.updatedAt)),
        deletedAt: num(p.deletedAt),
      };
      const prev = byId.get(rec.id);
      if (!prev
        || rec.updatedAt > prev.updatedAt
        || (rec.updatedAt === prev.updatedAt && rec.deletedAt > prev.deletedAt)
        || (rec.updatedAt === prev.updatedAt && rec.deletedAt === prev.deletedAt && stableStringify(rec) > stableStringify(prev))) {
        byId.set(rec.id, rec);
      }
    }
  };
  add(l.examPlans);
  add(r.examPlans);
  return [...byId.values()]
    .sort((a, b) => a.examDate.localeCompare(b.examDate) || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .slice(-MAX_EXAM_PLANS);
}

function maxTombstones(local, remote) {
  const out = { cards: {}, sources: {} };
  for (const bucket of ['cards', 'sources']) {
    const lm = local.tombstones?.[bucket] || {};
    const rm = remote.tombstones?.[bucket] || {};
    const merged = {};
    for (const id of new Set([...Object.keys(lm), ...Object.keys(rm)])) {
      const value = Math.max(num(lm[id]), num(rm[id]));
      if (value > 0) merged[id] = value;
    }
    // Sorted keys keep the result deterministic.
    for (const id of Object.keys(merged).sort()) out[bucket][id] = merged[id];
  }
  return out;
}

function mergedMeta(local, remote) {
  const keys = new Set([...Object.keys(local.meta || {}), ...Object.keys(remote.meta || {})]);
  const out = {};
  for (const key of [...keys].sort()) out[key] = Math.max(num(local.meta?.[key]), num(remote.meta?.[key]));
  return out;
}

/**
 * Which side owns a domain? Higher domain timestamp wins; on a tie the side
 * with the newer overall updatedAt wins; a full tie keeps local.
 */
function pickSide(local, remote, domain) {
  const lm = num(local.meta?.[domain]);
  const rm = num(remote.meta?.[domain]);
  if (rm > lm) return 'remote';
  if (lm > rm) return 'local';
  return num(remote.updatedAt) > num(local.updatedAt) ? 'remote' : 'local';
}

function sideValue(side, local, remote) {
  return side === 'remote' ? remote : local;
}

function chooseSrs(localCard, remoteCard) {
  const lu = num(localCard.srs?.updatedAt);
  const ru = num(remoteCard.srs?.updatedAt);
  if (lu > ru) return localCard.srs;
  if (ru > lu) return remoteCard.srs;
  if (stableStringify(localCard.srs) === stableStringify(remoteCard.srs)) return localCard.srs;
  // Legacy cards (no per-rating timestamp): prefer the further-progressed one.
  const lr = num(localCard.srs?.reviews);
  const rr = num(remoteCard.srs?.reviews);
  if (rr > lr) return remoteCard.srs;
  return localCard.srs;
}

/**
 * Merge two full state objects (as produced by store.snapshotState()).
 * @param {object} local
 * @param {object} remote
 * @returns {object} merged state (raw; normalize via store.applySyncedState)
 */
export function mergeStates(local, remote) {
  const l = local && typeof local === 'object' ? local : {};
  const r = remote && typeof remote === 'object' ? remote : {};

  const meta = mergedMeta(l, r);
  const tombstones = maxTombstones(l, r);
  const librarySide = pickSide(l, r, 'library');
  const otherLibrarySide = librarySide === 'remote' ? 'local' : 'remote';
  const libResetAt = Math.max(num(meta.libraryResetAt), num(l.meta?.libraryResetAt), num(r.meta?.libraryResetAt));

  const lCards = new Map((Array.isArray(l.cards) ? l.cards : []).map((card) => [card.id, card]));
  const rCards = new Map((Array.isArray(r.cards) ? r.cards : []).map((card) => [card.id, card]));
  const allIds = [...new Set([...lCards.keys(), ...rCards.keys()])].sort();

  const cards = [];
  const labels = {};
  const lLabels = l.deckLabels && typeof l.deckLabels === 'object' ? l.deckLabels : {};
  const rLabels = r.deckLabels && typeof r.deckLabels === 'object' ? r.deckLabels : {};

  for (const id of allIds) {
    const lc = lCards.get(id) || null;
    const rc = rCards.get(id) || null;
    const preferred = librarySide === 'remote' ? rc : lc;
    const base = lc && rc ? preferred : (lc || rc);
    if (!base) continue;

    const created = stamp(base.createdAt);
    if (libResetAt && created < libResetAt) continue; // wiped by "Delete all data"
    if (num(tombstones.cards[id]) >= created) continue; // deleted source/card tombstone
    if (num(tombstones.sources[base.sourceId]) >= created) continue;

    const srs = lc && rc ? chooseSrs(lc, rc) : base.srs;
    // Deck membership is per-card: a manual move on either device wins by its
    // deckUpdatedAt stamp, while front/back/source still follow the library.
    const lu = num(lc?.deckUpdatedAt);
    const ru = num(rc?.deckUpdatedAt);
    let deckId = base.deckId;
    if (lc && rc) {
      if (lu > ru) deckId = lc.deckId;
      else if (ru > lu) deckId = rc.deckId;
    }
    if (!deckId) deckId = base.deckId;
    const mergedCard = {
      ...clone(base),
      deckId,
      srs: clone(srs),
    };
    if (lu || ru || Object.prototype.hasOwnProperty.call(base, 'deckUpdatedAt')) {
      mergedCard.deckUpdatedAt = Math.max(lu, ru, num(base.deckUpdatedAt));
    }
    cards.push(mergedCard);

    if (!labels[mergedCard.deckId]) {
      const fromPreferred = librarySide === 'remote' ? rLabels[mergedCard.deckId] : lLabels[mergedCard.deckId];
      const fromOther = otherLibrarySide === 'remote' ? rLabels[mergedCard.deckId] : lLabels[mergedCard.deckId];
      const chosen = fromPreferred || fromOther;
      labels[mergedCard.deckId] = Array.isArray(chosen) && chosen.length
        ? chosen.map((value) => String(value))
        : mergedCard.deckId.split('/');
    }
  }

  const cardCountBySource = new Map();
  for (const card of cards) cardCountBySource.set(card.sourceId, (cardCountBySource.get(card.sourceId) || 0) + 1);

  const lSources = new Map((Array.isArray(l.sources) ? l.sources : []).map((source) => [source.id, source]));
  const rSources = new Map((Array.isArray(r.sources) ? r.sources : []).map((source) => [source.id, source]));
  const sources = [];
  for (const sourceId of [...cardCountBySource.keys()].sort()) {
    const ls = lSources.get(sourceId) || null;
    const rs = rSources.get(sourceId) || null;
    let chosen = null;
    if (ls && rs) {
      // Re-imports update importedAt, so the newer metadata is the right one.
      chosen = stamp(rs.importedAt) > stamp(ls.importedAt) ? rs : ls;
    } else {
      chosen = ls || rs;
    }
    if (!chosen) continue;
    sources.push({ ...clone(chosen), cardCount: cardCountBySource.get(sourceId) });
  }

  /* ---- per-domain settings ---- */
  const scheduleSide = pickSide(l, r, 'schedule');
  const scheduleSrc = sideValue(scheduleSide, l, r);
  const schedule = {
    morning: {
      decks: Array.isArray(scheduleSrc.schedule?.morning?.decks) ? [...scheduleSrc.schedule.morning.decks] : [],
      cards: Array.isArray(scheduleSrc.schedule?.morning?.cards) ? [...scheduleSrc.schedule.morning.cards] : [],
    },
    evening: {
      decks: Array.isArray(scheduleSrc.schedule?.evening?.decks) ? [...scheduleSrc.schedule.evening.decks] : [],
      cards: Array.isArray(scheduleSrc.schedule?.evening?.cards) ? [...scheduleSrc.schedule.evening.cards] : [],
    },
  };

  const tuningSide = pickSide(l, r, 'tuning');
  const tuningSrc = sideValue(tuningSide, l, r);
  const deckSettings = clone(tuningSrc.deckSettings) || {};

  const themeSide = pickSide(l, r, 'theme');
  const themeSrc = sideValue(themeSide, l, r);
  const theme = ['auto', 'light', 'dark'].includes(themeSrc.settings?.theme) ? themeSrc.settings.theme : 'auto';

  /* ---- review log (union newer than latest progress reset) ---- */
  const resetCutoff = Math.max(num(meta.progressResetAt), num(meta.libraryResetAt));
  const logs = new Map();
  const addLogs = (list) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!entry || !entry.c) continue;
      const t = Number(entry.t) || 0;
      if (t <= resetCutoff) continue;
      const key = `${t}|${entry.c}|${entry.r}`;
      const prev = logs.get(key);
      logs.set(key, { d: entry.d, t, r: entry.r, c: entry.c, n: prev?.n || entry.n ? 1 : 0 });
    }
  };
  addLogs(l.reviewLog);
  addLogs(r.reviewLog);
  const reviewLog = [...logs.values()]
    .sort((a, b) => a.t - b.t || String(a.c).localeCompare(String(b.c)) || String(a.r).localeCompare(String(b.r)))
    .slice(-MAX_REVIEW_LOG);

  return {
    version: l.version || r.version || 2,
    settings: { theme },
    sources,
    cards,
    deckLabels: Object.fromEntries(Object.keys(labels).sort().map((key) => [key, labels[key]])),
    deckSettings,
    schedule,
    reviewLog,
    extraPlans: mergeExtraPlans(l, r),
    examPlans: mergeExamPlans(l, r),
    updatedAt: Math.max(num(l.updatedAt), num(r.updatedAt)),
    meta,
    tombstones,
  };
}

export { MAX_REVIEW_LOG as MERGE_MAX_REVIEW_LOG };
