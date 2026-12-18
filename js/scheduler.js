/**
 * scheduler.js — Lumen's adaptive, four-color spaced repetition scheduler.
 *
 * Ratings (worst → best):
 *   red     Complete blank / Forgot   → no interval growth; pushed to an Evening session
 *   orange  Hard / Barely knew it     → first interval 1 day
 *   yellow  Almost / Minor error      → first interval 2 days
 *   green   Perfect / Recalled fully  → first interval 4 days
 *
 * For brand-new cards (or cards reset by Red) the first non-red interval is
 * always exactly the seed above. After that, intervals grow multiplicatively:
 *
 *   growth(orange) = max(1.15, ease × 0.55) × tuning.easeMultiplier
 *   growth(yellow) = ease × 0.85 × tuning.easeMultiplier
 *   growth(green)  = ease × (1 + 0.12 × greenStreak) × tuning.easeMultiplier
 *
 *   next interval = clamp(round(previous × growth), previous + 1, maxInterval)
 *
 * Ease starts at 2.50 and moves with each rating:
 *   red −0.20 · orange −0.12 · yellow ±0 · green +0.08   (clamped to 1.30–3.00)
 *
 * Red is special and strict:
 *   • Red during a Morning Session  → Evening queue, same day     ("Tonight")
 *   • Red during an Evening Session → Evening queue, next day     ("Tomorrow evening")
 *   • Red during a deck / custom session → behaves like Evening when the
 *     review happens at/after 17:00 local time, otherwise like Morning.
 * The card is stored with pendingQueue = 'evening' and due = target day. Queue
 * sessions respect that reservation; no Red card is re-inserted into the
 * session it was just rated in.
 *
 * Every rating function is pure. Date logic uses local calendar days
 * ("YYYY-MM-DD") so 11pm and 7am behave the way a student expects.
 */

export const RATINGS = ['red', 'orange', 'yellow', 'green'];

export const DEFAULT_EASE = 2.5;
export const MIN_EASE = 1.3;
export const MAX_EASE = 3.0;

export const DEFAULT_EASE_MULTIPLIER = 1.0;
export const DEFAULT_MAX_INTERVAL = 365; // days
export const MIN_EASE_MULTIPLIER = 0.5;
export const MAX_EASE_MULTIPLIER = 1.5;
export const MIN_MAX_INTERVAL = 30;
export const MAX_MAX_INTERVAL = 1095;

/** Seed intervals for the first non-red review (after new / Red). */
export const INITIAL_INTERVALS = { orange: 1, yellow: 2, green: 4 };

export const EASE_DELTA = { red: -0.2, orange: -0.12, yellow: 0, green: 0.08 };
export const GREEN_STREAK_STEP = 0.12;
export const GREEN_STREAK_CAP = 4;
export const ORANGE_MIN_GROWTH = 1.15;
export const ORANGE_EASE_GROWTH = 0.55;
export const YELLOW_EASE_GROWTH = 0.85;

/** Deck/custom sessions count as "evening-style" from 17:00 local time for Red pushes. */
export const EVENING_START_HOUR = 17;

/** Legacy names from v1 of the app (kept only so old local data/backups migrate cleanly). */
export const LEGACY_RATING_MAP = { again: 'red', hard: 'orange', good: 'yellow', easy: 'green' };

function pad2(n) {
  return String(n).padStart(2, '0');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/* --------------------------------- dates ---------------------------------- */

/** Local date -> "YYYY-MM-DD". */
export function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** "YYYY-MM-DD" -> local Date at noon (avoids DST edges when adding days). */
export function parseDay(key) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

export function isValidDayKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key || ''))) return false;
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** Add (or subtract) whole calendar days from a day key. */
export function addDays(key, amount) {
  const dt = parseDay(key);
  dt.setDate(dt.getDate() + amount);
  return dayKey(dt);
}

/** Whole days from a -> b (b - a). */
export function daysBetween(a, b) {
  const da = parseDay(a);
  const db = parseDay(b);
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

/* ------------------------------ card state -------------------------------- */

/** Fresh scheduling state for a brand-new card. */
export function newSrs(today = dayKey()) {
  return {
    due: today,
    interval: 0, // days; 0 = new or reset by Red (no active interval yet)
    ease: DEFAULT_EASE, // ease / stability multiplier
    reps: 0, // consecutive non-red reviews
    reviews: 0, // lifetime ratings (0 => brand-new card)
    lapses: 0, // Red count
    greenStreak: 0, // consecutive Greens (drives the streak bonus)
    pendingQueue: null, // 'evening' when a Red pushed the card to an Evening session
    lastReview: null,
    lastRating: null,
    updatedAt: 0, // epoch ms of the last schedule change (used by cloud sync merging)
  };
}

export function normalizeRating(rating) {
  if (RATINGS.includes(rating)) return rating;
  return LEGACY_RATING_MAP[rating] || null;
}

export function isNew(card, srs = card?.srs) {
  return !srs || !srs.reviews;
}

export function isDue(card, today = dayKey()) {
  const srs = card?.srs;
  if (!srs || !srs.reviews) return false;
  return srs.due <= today;
}

export function isAvailable(card, today = dayKey()) {
  return isNew(card) || isDue(card, today);
}

/** Clamp/complete a tuning object. Never mutates the input. */
export function normalizeTuning(tuning) {
  const src = tuning && typeof tuning === 'object' ? tuning : {};
  const mult = Number(src.easeMultiplier);
  const maxInt = Number(src.maxInterval);
  return {
    easeMultiplier: Number.isFinite(mult)
      ? Math.min(MAX_EASE_MULTIPLIER, Math.max(MIN_EASE_MULTIPLIER, mult))
      : DEFAULT_EASE_MULTIPLIER,
    maxInterval: Number.isFinite(maxInt)
      ? Math.min(MAX_MAX_INTERVAL, Math.max(MIN_MAX_INTERVAL, Math.round(maxInt)))
      : DEFAULT_MAX_INTERVAL,
  };
}

/** 'morning' | 'evening' for Red's target. Queue sessions are explicit; decks use local time. */
export function resolveSessionMode(sessionKind, now = new Date()) {
  if (sessionKind === 'morning' || sessionKind === 'evening') return sessionKind;
  return now.getHours() >= EVENING_START_HOUR ? 'evening' : 'morning';
}

/* ------------------------------- transitions ------------------------------ */

/**
 * Pure transition for one rating.
 *
 * @param {object|null} srs       Current card.srs
 * @param {'red'|'orange'|'yellow'|'green'} rating
 * @param {object} [context]
 * @param {string} [context.today]         Day key of the review (defaults to dayKey(now))
 * @param {Date}   [context.now]           Clock for deck-session Red cutoff
 * @param {'morning'|'evening'|'decks'} [context.sessionKind='decks']
 * @param {{easeMultiplier?:number,maxInterval?:number}} [context.tuning]
 * @returns {object} next SRS state
 */
export function simulateReview(srs, rating, context = {}) {
  const safeRating = normalizeRating(rating);
  if (!safeRating) throw new Error(`Unknown rating: ${rating}`);

  const now = context.now instanceof Date ? context.now : new Date();
  const today = isValidDayKey(context.today) ? context.today : dayKey(now);
  const sessionKind = context.sessionKind || 'decks';
  const tuning = normalizeTuning(context.tuning);
  const base = srs ? { ...newSrs(today), ...srs } : newSrs(today);

  const prevInterval = Math.max(0, Number(base.interval) || 0);
  const prevEase = Number.isFinite(base.ease) ? base.ease : DEFAULT_EASE;
  const prevReps = Math.max(0, Number(base.reps) || 0);
  const prevReviews = Math.max(0, Number(base.reviews) || 0);
  const prevLapses = Math.max(0, Number(base.lapses) || 0);
  const prevGreenStreak = Math.max(0, Number(base.greenStreak) || 0);

  /* ---- Red: reset + strict Evening-session push ---- */
  if (safeRating === 'red') {
    const mode = resolveSessionMode(sessionKind, now);
    const targetDay = mode === 'morning' ? today : addDays(today, 1);
    return {
      ...base,
      due: targetDay,
      interval: 0,
      ease: round2(Math.max(MIN_EASE, prevEase + EASE_DELTA.red)),
      reps: 0,
      reviews: prevReviews + 1,
      lapses: prevLapses + 1,
      greenStreak: 0,
      pendingQueue: 'evening',
      lastReview: today,
      lastRating: 'red',
      updatedAt: now.getTime(),
    };
  }

  /* ---- Orange / Yellow / Green ---- */
  const nextEase = round2(Math.min(MAX_EASE, Math.max(MIN_EASE, prevEase + EASE_DELTA[safeRating])));
  const nextGreenStreak = safeRating === 'green' ? prevGreenStreak + 1 : 0;
  let interval;

  if (prevInterval <= 0) {
    // Brand-new card, or the first successful pass after a Red reset.
    interval = INITIAL_INTERVALS[safeRating];
  } else {
    let growth;
    if (safeRating === 'orange') {
      growth = Math.max(ORANGE_MIN_GROWTH, nextEase * ORANGE_EASE_GROWTH);
    } else if (safeRating === 'yellow') {
      growth = nextEase * YELLOW_EASE_GROWTH;
    } else {
      // Consecutive Greens earn an extra step before the cap:
      // 1st Green uses +0%, 2nd +12%, 3rd +24%, 4th +36%, 5th+ +48%.
      const streakBonus = 1 + GREEN_STREAK_STEP * Math.min(prevGreenStreak, GREEN_STREAK_CAP);
      growth = nextEase * streakBonus;
    }
    growth *= tuning.easeMultiplier;
    interval = Math.max(prevInterval + 1, Math.round(prevInterval * growth));
  }

  // Ease multipliers never alter seed intervals; the cap always applies.
  interval = Math.max(1, Math.min(tuning.maxInterval, interval));

  return {
    ...base,
    due: addDays(today, interval),
    interval,
    ease: nextEase,
    reps: prevReps + 1,
    reviews: prevReviews + 1,
    lapses: prevLapses,
    greenStreak: nextGreenStreak,
    pendingQueue: null,
    lastReview: today,
    lastRating: safeRating,
    updatedAt: now.getTime(),
  };
}

/* ---------------------------- preview formatting --------------------------- */

/** Read an Obsidian Spaced Repetition comment: <!--SR:!2026-12-19,3,250-->. */
export function parseSrComment(text = '') {
  const re = /<!--\s*SR:!([^,\s]+)\s*,\s*(\d+)\s*,\s*(\d+)\s*-->/g;
  let match;
  let last = null;
  while ((match = re.exec(text))) {
    if (!isValidDayKey(match[1])) continue;
    last = {
      due: match[1],
      interval: Math.max(0, Number(match[2]) || 0),
      ease: Math.max(130, Math.min(350, Number(match[3]) || 250)),
    };
  }
  return last;
}

/** Convert an embedded Obsidian SR comment into an initial Lumen SRS object. */
export function seedToSrs(seed, today = dayKey()) {
  if (!seed || !isValidDayKey(seed.due)) return null;
  const interval = Math.max(0, Number(seed.interval) || 0);
  const ease = Math.max(MIN_EASE, Math.min(MAX_EASE, (Number(seed.ease) || 250) / 100));
  return {
    ...newSrs(today),
    due: seed.due,
    interval,
    ease,
    reps: interval > 0 ? 1 : 0,
    reviews: 1, // a card with an SR comment has been seen at least once
    lastReview: null,
    lastRating: null,
  };
}

/** Compact interval label for buttons: "1 day", "12 days", "2.4 mo", "1.3 yr". */
export function formatInterval(days, rating = null) {
  if (rating === 'red') return 'Tonight'; // callers showing Red should use previewIntervals() for context
  const d = Math.max(1, Math.round(Number(days) || 1));
  if (d === 1) return '1 day';
  if (d < 30) return `${d} days`;
  if (d < 365) {
    const months = d / 30.4375;
    return `${months >= 10 ? Math.round(months) : months.toFixed(1).replace(/\.0$/, '')} mo`;
  }
  const years = d / 365.25;
  return `${years >= 10 ? Math.round(years) : years.toFixed(1).replace(/\.0$/, '')} yr`;
}

/** Spelled-out interval for aria labels / explanations. */
export function formatIntervalLong(days) {
  const d = Math.max(1, Math.round(Number(days) || 1));
  if (d === 1) return '1 day';
  if (d < 30) return `${d} days`;
  return `${d} days (${formatInterval(d)})`;
}

/**
 * Labels for all four buttons, computed from the card's live SRS and tuning.
 * Red shows the exact session target: "Tonight" or "Tomorrow evening".
 */
export function previewIntervals(srs, context = {}) {
  const now = context.now instanceof Date ? context.now : new Date();
  const today = isValidDayKey(context.today) ? context.today : dayKey(now);
  const baseCtx = {
    today,
    now,
    sessionKind: context.sessionKind || 'decks',
    tuning: normalizeTuning(context.tuning),
  };
  const out = {};
  for (const rating of RATINGS) {
    const next = simulateReview(srs, rating, baseCtx);
    if (rating === 'red') {
      out.red = next.due === today ? 'Tonight' : 'Tomorrow evening';
    } else {
      out[rating] = formatInterval(next.interval, rating);
    }
  }
  return out;
}

/** "New" / "Due" / "Evening push" / "in 4d" for compact card lists. */
export function dueStatus(card, today = dayKey()) {
  if (isNew(card)) return { kind: 'new', label: 'New', days: null };
  if (isDue(card, today)) {
    const overdue = daysBetween(card.srs.due, today);
    if (card.srs.pendingQueue === 'evening') {
      return { kind: 'due', label: overdue > 0 ? `Evening push (${overdue}d late)` : 'Pushed to Evening', days: 0 };
    }
    return { kind: 'due', label: overdue > 0 ? `Due (${overdue}d late)` : 'Due today', days: 0 };
  }
  const away = daysBetween(today, card.srs.due);
  if (card.srs.pendingQueue === 'evening') {
    return { kind: 'later', label: away === 1 ? 'Evening push · tomorrow' : `Evening push · in ${away}d`, days: away };
  }
  return { kind: 'later', label: away === 1 ? 'Due tomorrow' : `Due in ${away}d`, days: away };
}
