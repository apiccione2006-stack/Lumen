/**
 * sessionResume.js — per-device snapshot of an unfinished card session.
 *
 * Saved in localStorage while a session has at least one rating, so closing
 * the PWA/tab (or hitting the time limit) leaves a "Resume session" card on
 * Home. Cleared on completion or explicit discard. Never synced.
 */

const KEY = 'lumen-active-session-v1';

function ls() {
  try { return window.localStorage; } catch (err) { return null; }
}

export function loadResumeSnapshot() {
  try {
    const store = ls();
    if (!store) return null;
    const raw = store.getItem(KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw);
    if (!snap || typeof snap !== 'object' || !Array.isArray(snap.queue) || !snap.kind) return null;
    if (!snap.stats || !Number.isFinite(Number(snap.stats.totalRatings))) return null;
    return snap;
  } catch (err) {
    return null;
  }
}

export function saveResumeSnapshot(snapshot) {
  if (!snapshot) return false;
  try {
    const store = ls();
    if (!store) return false;
    store.setItem(KEY, JSON.stringify({ ...snapshot, version: 1, savedAt: Date.now() }));
    return true;
  } catch (err) {
    return false;
  }
}

export function clearResumeSnapshot() {
  try {
    const store = ls();
    if (store) store.removeItem(KEY);
  } catch (err) { /* ignore */ }
}

export function hasResumeSnapshot() {
  return !!loadResumeSnapshot();
}
