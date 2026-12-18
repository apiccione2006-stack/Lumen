/**
 * sessionPrefs.js — per-device study preferences (localStorage only).
 *
 * shuffle: when true, cards are shuffled INSIDE each subject block of a
 *   session. Subjects are never mixed.
 * dailyNewLimit: max new cards introduced per day (0 = unlimited).
 * pauseNew: temporarily exclude all new cards from Morning; Red retries stay.
 * sessionTimeLimit: minutes before a card session pauses and can be resumed
 *   (0 = no limit).
 *
 * Morning subject selection is deliberately NOT stored or pre-selected:
 * Red retries are always included, and each morning the user explicitly
 * picks which subjects add their new cards to the session.
 */

const KEY = 'lumen-session-prefs-v1';

export const DEFAULT_SESSION_PREFS = Object.freeze({
  shuffle: false,
  dailyNewLimit: 0,
  pauseNew: false,
  sessionTimeLimit: 0,
});

function cleanNumber(value, max = 999) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.round(n * 100) / 100);
}

function normalizePrefs(raw) {
  return {
    shuffle: raw?.shuffle === true,
    dailyNewLimit: Math.floor(cleanNumber(raw?.dailyNewLimit, 999)),
    pauseNew: raw?.pauseNew === true,
    sessionTimeLimit: cleanNumber(raw?.sessionTimeLimit, 240),
  };
}

export function loadSessionPrefs() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SESSION_PREFS };
    return normalizePrefs(JSON.parse(raw));
  } catch (err) {
    return { ...DEFAULT_SESSION_PREFS };
  }
}

export function saveSessionPrefs(patch = {}) {
  const next = { ...loadSessionPrefs(), ...patch };
  const prefs = normalizePrefs(next);
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (err) { /* private mode */ }
  return prefs;
}

/** Fisher–Yates shuffle; returns a new array. */
export function shuffledCopy(items) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
