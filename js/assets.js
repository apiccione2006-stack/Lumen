/**
 * assets.js — device-local images/audio embedded in cards (IndexedDB blobs).
 *
 * Attachments are not synced through the GitHub state JSON (which stays
 * small and text-only); they live in a separate IndexedDB database on this
 * device and render offline through cached blob URLs.
 */

const DB_NAME = 'lumen-assets';
const DB_VERSION = 1;
const STORE = 'assets';

let dbPromise = null;
let loaded = false;
let byPath = new Map();
let byName = new Map();
let records = [];
let totalBytes = 0;

function normPath(value = '') {
  return String(value || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim()
    .toLowerCase();
}

function baseName(path = '') {
  const parts = String(path || '').replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || '';
}

export function assetKind(nameOrType = '') {
  const s = String(nameOrType || '').toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|bmp|avif)(?:[?#].*)?$/.test(s) || s.startsWith('image/')) return 'image';
  if (/\.(mp3|wav|m4a|aac|ogg|oga|flac|opus)(?:[?#].*)?$/.test(s) || s.startsWith('audio/')) return 'audio';
  return null;
}

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open assets database'));
  }).catch((err) => { dbPromise = null; throw err; });
  return dbPromise;
}

function idbTx(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    try { result = fn(store); } catch (err) { reject(err); return; }
    tx.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
    tx.onerror = () => reject(tx.error || new Error('Assets database error'));
    tx.onabort = () => reject(tx.error || new Error('Assets transaction aborted'));
  }));
}

function reqResult(req) { return { __req: req }; }

function makeUrl(blob) {
  try { return URL.createObjectURL(blob); } catch (err) { return ''; }
}

/** Load stored attachments and prepare blob URLs (safe to call repeatedly). */
export async function initAssets() {
  if (loaded) return { count: records.length, bytes: totalBytes };
  try {
    const list = await idbTx('readonly', (store) => reqResult(store.getAll()));
    records = Array.isArray(list) ? list : [];
  } catch (err) {
    records = [];
  }
  byPath = new Map();
  byName = new Map();
  totalBytes = 0;
  for (const rec of records) {
    if (!rec || !rec.blob) continue;
    totalBytes += Number(rec.size) || rec.blob.size || 0;
    if (!rec.url) rec.url = makeUrl(rec.blob);
    if (rec.path) byPath.set(normPath(rec.path), rec);
    const name = normPath(rec.name || baseName(rec.path || ''));
    if (name) byName.set(name, rec);
  }
  loaded = true;
  return { count: records.length, bytes: totalBytes };
}

/** Store selected image/audio files; returns { saved, skipped, bytes }. */
export async function saveAssetFiles(items = []) {
  let saved = 0;
  let skipped = 0;
  let bytes = 0;
  const accepted = [];
  for (const item of items || []) {
    const file = item?.file || item;
    if (!file || typeof file !== 'object') { skipped += 1; continue; }
    const name = item.name || file.name || 'asset';
    const type = item.type || file.type || '';
    const kind = assetKind(type || name);
    if (!kind) { skipped += 1; continue; }
    const path = normPath(item.path || file.webkitRelativePath || name);
    const key = item.key || path || `${Date.now()}-${Math.random().toString(36).slice(2)}-${normPath(name)}`;
    accepted.push({
      key,
      name: baseName(name),
      path,
      type,
      kind,
      size: Number(file.size) || 0,
      blob: file,
      updatedAt: Date.now(),
    });
  }
  if (!accepted.length) return { saved: 0, skipped, bytes: 0 };
  try {
    await idbTx('readwrite', (store) => {
      for (const rec of accepted) store.put(rec);
      return true;
    });
  } catch (err) {
    return { saved: 0, skipped, bytes: 0, error: err?.message || 'Could not store attachments' };
  }
  for (const rec of accepted) {
    const old = byPath.get(rec.path) || byName.get(normPath(rec.name));
    if (old?.url) { try { URL.revokeObjectURL(old.url); } catch (err) { /* noop */ } }
    rec.url = makeUrl(rec.blob);
    byPath.set(normPath(rec.path), rec);
    byName.set(normPath(rec.name), rec);
    saved += 1;
    bytes += rec.size;
  }
  // Refresh deduped record list/size when a key was overwritten.
  const map = new Map();
  for (const rec of [...byPath.values(), ...byName.values()]) map.set(rec.key, rec);
  records = [...map.values()];
  totalBytes = records.reduce((n, rec) => n + (Number(rec.size) || 0), 0);
  loaded = true;
  return { saved, skipped, bytes };
}

/** Resolve an Obsidian embed/markdown path to a cached blob URL (or null). */
export function resolveAssetUrl(src = '') {
  let raw = String(src || '').trim().replace(/\\/g, '/');
  if (!raw) return null;
  try { raw = decodeURIComponent(raw); } catch (err) { /* keep raw */ }
  raw = raw.replace(/[?#].*$/, '').replace(/^\.\//, '').replace(/^\/+/, '');
  const lower = raw.toLowerCase();
  const rec = byPath.get(lower) || byName.get(lower) || byName.get(normPath(baseName(raw)));
  return rec?.url || null;
}

/** Metadata for one attachment (for chips/tooltips/management). */
export function getAssetInfo(src = '') {
  let raw = String(src || '').trim().replace(/\\/g, '/');
  try { raw = decodeURIComponent(raw); } catch (err) { /* keep raw */ }
  const lower = raw.toLowerCase().replace(/[?#].*$/, '').replace(/^\.\//, '').replace(/^\/+/, '');
  const rec = byPath.get(lower) || byName.get(lower) || byName.get(normPath(baseName(raw)));
  return rec ? { key: rec.key, name: rec.name, path: rec.path, type: rec.type, kind: rec.kind, size: rec.size, url: rec.url } : null;
}

export function listAssets() {
  return [...new Map(records.map((r) => [r.key, r])).values()]
    .map((r) => ({ key: r.key, name: r.name, path: r.path, type: r.type, kind: r.kind, size: r.size }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function assetsSummary() {
  const list = listAssets();
  return { count: list.length, bytes: list.reduce((n, r) => n + (Number(r.size) || 0), 0) };
}

export async function deleteAsset(key) {
  const rec = records.find((r) => r.key === key);
  try { await idbTx('readwrite', (store) => { store.delete(key); return true; }); } catch (err) { return false; }
  if (rec) {
    if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (err) { /* noop */ } }
    records = records.filter((r) => r.key !== key);
    byPath = new Map([...byPath.entries()].filter(([, r]) => r.key !== key));
    byName = new Map([...byName.entries()].filter(([, r]) => r.key !== key));
    totalBytes = records.reduce((n, r) => n + (Number(r.size) || 0), 0);
  }
  return true;
}

export async function clearAssets() {
  try { await idbTx('readwrite', (store) => { store.clear(); return true; }); } catch (err) { return false; }
  for (const rec of records) { if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (err) { /* noop */ } } }
  records = []; byPath = new Map(); byName = new Map(); totalBytes = 0;
  return true;
}

/** Reset in-memory state (used by tests / after deleting all device data). */
export function resetAssetsCache() {
  for (const rec of records) { if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (err) { /* noop */ } } }
  records = []; byPath = new Map(); byName = new Map(); totalBytes = 0; loaded = false;
}
