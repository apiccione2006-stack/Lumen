/**
 * storage.js — local persistence adapter.
 *
 * Primary store: IndexedDB (large quota, async, works in installed PWAs).
 * Fallback:     localStorage (smaller quota, but available almost everywhere).
 *
 * Both stores keep an envelope { savedAt, data }. On load we pick whichever
 * copy is newest, so a temporary IndexedDB failure can never silently roll the
 * user back to older data.
 */

const DB_NAME = 'lumen-flashcards';
const DB_VERSION = 1;
const OBJECT_STORE = 'kv';
const RECORD_KEY = 'state';
const LS_KEY = 'lumen-state-v1';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OBJECT_STORE)) db.createObjectStore(OBJECT_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

async function idbGet() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OBJECT_STORE, 'readonly');
    const req = tx.objectStore(OBJECT_STORE).get(RECORD_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
  });
}

async function idbPut(envelope) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OBJECT_STORE, 'readwrite');
    tx.objectStore(OBJECT_STORE).put(envelope, RECORD_KEY);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
  });
}

function readLocalEnvelope() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data && typeof parsed.savedAt === 'number') return parsed;
    // Very old/plain state without envelope.
    return { savedAt: 0, data: parsed };
  } catch (err) {
    return null;
  }
}

function writeLocalEnvelope(envelope) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(envelope));
    return true;
  } catch (err) {
    return false;
  }
}

/** Load the newest saved app state, or null on first run. */
export async function loadPersistedState() {
  let idbEnvelope = null;
  try {
    idbEnvelope = await idbGet();
    if (idbEnvelope && !('data' in idbEnvelope)) idbEnvelope = { savedAt: 0, data: idbEnvelope };
  } catch (err) {
    idbEnvelope = null;
  }
  const localEnvelope = readLocalEnvelope();

  if (idbEnvelope && localEnvelope) {
    if (localEnvelope.savedAt > (idbEnvelope.savedAt || 0)) {
      // Heal IndexedDB from the newer fallback copy.
      idbPut(localEnvelope).catch(() => {});
      return localEnvelope.data;
    }
    return idbEnvelope.data;
  }
  if (idbEnvelope) return idbEnvelope.data;
  if (localEnvelope) {
    // Migrate a localStorage-only state into IndexedDB.
    idbPut(localEnvelope).catch(() => {});
    return localEnvelope.data;
  }
  return null;
}

let pendingState = null;
let saveTimer = null;
let flushing = null;

async function writeState(state) {
  const envelope = { savedAt: Date.now(), data: state };
  try {
    await idbPut(envelope);
  } catch (idbError) {
    if (!writeLocalEnvelope(envelope)) {
      window.dispatchEvent(new CustomEvent('lumen:save-error', { detail: idbError }));
    }
  }
}

/** Queue a debounced save. The state object is read when the timer fires. */
export function queueSave(state) {
  pendingState = state;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushSave();
  }, 120);
}

/** Flush immediately (used on pagehide / visibilitychange / before backup). */
export function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (pendingState) {
    const snapshot = pendingState;
    pendingState = null;
    flushing = writeState(snapshot).catch(() => {});
  }
  return flushing || Promise.resolve();
}
