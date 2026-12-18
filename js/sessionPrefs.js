/**
 * sessionPrefs.js — small per-device study preferences (localStorage only).
 *
 * shuffle: when true, cards are shuffled INSIDE each subject block of a
 * session. Subjects are never mixed: all cards of subject A stay before all
 * cards of subject B. The toggle is also available from the session's
 * Folders & shuffle sheet, which saves the choice here as the new default.
 */

const KEY = 'lumen-session-prefs-v1';

export const DEFAULT_SESSION_PREFS = Object.freeze({ shuffle: false });

export function loadSessionPrefs() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SESSION_PREFS };
    const parsed = JSON.parse(raw);
    return { shuffle: parsed?.shuffle === true };
  } catch (err) {
    return { ...DEFAULT_SESSION_PREFS };
  }
}

export function saveSessionPrefs(patch = {}) {
  const next = { ...loadSessionPrefs(), ...patch };
  const prefs = { shuffle: next.shuffle === true };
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
