/**
 * sync.js — cloud sync orchestration (PC ↔ phone) over a private GitHub repo.
 *
 * The sync file lives at  <owner>/<repo>/lumen-sync.json  in the configured
 * branch. Secrets (token) live ONLY in this device's localStorage under
 * `lumen-sync-config-v1`; they are never put into the synced state, backups,
 * exports or logs.
 *
 * Flow of every sync (startup, local change, focus, manual):
 *   1. GET the remote file (or notice it does not exist yet).
 *   2. Normalize the remote state and merge it with the current local state
 *      using merge.mergeStates (per-card SRS timestamps, tombstones, domains).
 *   3. If the merge differs from remote → PUT with the known sha. A 409
 *      conflict means another device saved first: refetch, re-merge, retry.
 *   4. If the merge differs from local (and local did not change during the
 *      network round-trip) → store.applySyncedState(merged) and notify the app.
 *
 * Local mutations are debounced (PUSH_DEBOUNCE_MS) before syncing; failed
 * syncs of retryable kinds retry automatically and on the `online` event.
 */

import * as store from './store.js';
import { mergeStates, stableStringify } from './merge.js';
import {
  normalizeSyncConfig, normalizeToken, parseRepoInput, fetchRemoteState, pushRemoteState,
  buildSyncPayload, GitHubSyncError, SYNC_FILE,
} from './github.js';

export const SYNC_CONFIG_KEY = 'lumen-sync-config-v1';
const DEVICE_KEY = 'lumen-device-id-v1';
const PUSH_DEBOUNCE_MS = 1800;
const FOCUS_THROTTLE_MS = 25000;
const RETRYABLE = new Set(['offline', 'rate', 'server', 'conflict']);
const MAX_CONFLICT_ATTEMPTS = 3;

function safeStorageGet(key) {
  try { return localStorage.getItem(key); } catch (err) { return null; }
}
function safeStorageSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch (err) { return false; }
}
function safeStorageRemove(key) {
  try { localStorage.removeItem(key); } catch (err) { /* ignore */ }
}

function getDeviceId() {
  let id = safeStorageGet(DEVICE_KEY);
  if (!id) {
    try {
      id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? `dev_${crypto.randomUUID().slice(0, 8)}` : `dev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    } catch (err) {
      id = `dev_${Date.now().toString(36)}`;
    }
    safeStorageSet(DEVICE_KEY, id);
  }
  return id;
}

function loadConfig() {
  const raw = safeStorageGet(SYNC_CONFIG_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const base = normalizeSyncConfig(parsed);
    if (!base) return null;
    return {
      ...base,
      path: SYNC_FILE,
      lastSyncedAt: Number(parsed.lastSyncedAt) || 0,
      lastRemoteSha: typeof parsed.lastRemoteSha === 'string' ? parsed.lastRemoteSha : null,
      lastRemoteUpdatedAt: Number(parsed.lastRemoteUpdatedAt) || 0,
    };
  } catch (err) {
    return null;
  }
}

function saveConfig(config) {
  if (!config) {
    safeStorageRemove(SYNC_CONFIG_KEY);
    return;
  }
  const base = normalizeSyncConfig(config);
  if (!base) return;
  safeStorageSet(SYNC_CONFIG_KEY, JSON.stringify({
    ...base,
    path: SYNC_FILE,
    lastSyncedAt: Number(config.lastSyncedAt) || 0,
    lastRemoteSha: config.lastRemoteSha || null,
    lastRemoteUpdatedAt: Number(config.lastRemoteUpdatedAt) || 0,
  }));
}

function errorToStatus(err) {
  if (err instanceof GitHubSyncError) return { message: err.message, kind: err.kind, retryable: RETRYABLE.has(err.kind) };
  const message = err && err.message ? err.message : 'Unexpected sync error.';
  return { message, kind: 'unknown', retryable: false };
}

export class SyncController {
  constructor(app, options = {}) {
    this.app = app;
    this.fetchImpl = options.fetchImpl || null;
    this.config = loadConfig();
    this.deviceId = getDeviceId();
    this._destroyed = false;
    this._started = false;
    this._running = null;
    this._rerun = false;
    this._pushTimer = null;
    this._retryTimer = null;
    this._connecting = false;
    this._connectError = null;
    this._lastAttemptAt = 0;
    this._lastAppliedAt = 0;
    this.status = {
      state: this.config ? 'idle' : 'disabled',
      error: null,
      errorKind: null,
      lastSyncedAt: this.config?.lastSyncedAt || 0,
    };
  }

  /* ------------------------------- status/UI ------------------------------- */

  isConnected() {
    return !!this.config;
  }

  getStatus() {
    return {
      ...this.status,
      connected: !!this.config,
      busy: this._connecting || this.status.state === 'syncing',
      repo: this.config ? `${this.config.owner}/${this.config.repo}` : '',
      branch: this.config?.branch || '',
      lastSyncedAt: this.config?.lastSyncedAt || 0,
    };
  }

  _setStatus(patch) {
    this.status = { ...this.status, ...patch };
    try {
      if (this.app && typeof this.app.onSyncStatusChanged === 'function') this.app.onSyncStatusChanged();
    } catch (err) { /* UI status updates must never break sync */ }
  }

  _request(method, config, ...args) {
    // Tests may inject fetchImpl; production uses window.fetch.
    const fetchImpl = this.fetchImpl || fetch;
    if (method === 'fetch') return fetchRemoteState(config, { fetchImpl });
    const [payload, sha, extra = {}] = args;
    return pushRemoteState(config, payload, sha, { ...extra, fetchImpl });
  }

  /* -------------------------------- lifecycle ------------------------------ */

  start() {
    if (this._started) return;
    this._started = true;
    this._onVisibility = () => {
      if (document.visibilityState === 'visible') this.onForeground();
    };
    this._onOnline = () => this.onOnline();
    document.addEventListener('visibilitychange', this._onVisibility);
    window.addEventListener('online', this._onOnline);
    if (this.config) this.syncNow({ reason: 'startup' });
  }

  destroy() {
    this._destroyed = true;
    this._clearTimers();
    if (this._onVisibility) document.removeEventListener('visibilitychange', this._onVisibility);
    if (this._onOnline) window.removeEventListener('online', this._onOnline);
  }

  _clearTimers() {
    if (this._pushTimer) { clearTimeout(this._pushTimer); this._pushTimer = null; }
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
  }

  _clearRetry() {
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
  }

  _scheduleRetry(kind) {
    if (!this.config || this._destroyed) return;
    this._clearRetry();
    const delay = kind === 'rate' ? 65000 : kind === 'offline' ? 15000 : 20000;
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (this.config) this.syncNow({ reason: 'retry' });
    }, delay);
  }

  /* ------------------------------ connect/disconnect ----------------------- */

  /**
   * Validate credentials, run the first merge/push and persist the config only
   * when the connection actually works. UI form fields:
   *   repo: "owner/name" (or full github.com URL), branch defaults to main.
   */
  async connect({ token, repo, branch = 'main' } = {}) {
    if (this._connecting) return false;
    // Kept in memory only so a failed attempt can re-render the form without
    // wiping what the user typed. Cleared as soon as the connection succeeds.
    this.connectDraft = { token: String(token || ''), repo: String(repo || ''), branch: String(branch || 'main') };
    this._clearTimers();
    this._connectError = null;
    const cleanToken = normalizeToken(token);
    const parsed = parseRepoInput(repo);
    const cleanBranch = String(branch || 'main').trim() || 'main';

    if (!cleanToken) return this._failConnect('Paste your GitHub token first.');
    if (!parsed) return this._failConnect('Repository must look like “username/lumen-sync” (or paste its GitHub URL).');
    const candidate = normalizeSyncConfig({ token: cleanToken, owner: parsed.owner, repo: parsed.repo, branch: cleanBranch, path: SYNC_FILE });
    if (!candidate) return this._failConnect('That branch name is not valid.');

    this._connecting = true;
    this._setStatus({ state: 'connecting', error: null, errorKind: null });
    try {
      const localBefore = stableStringify(store.snapshotState());
      const result = await this._runSync(candidate, { localBefore });
      const config = {
        ...candidate,
        lastSyncedAt: result.config.lastSyncedAt,
        lastRemoteSha: result.config.lastRemoteSha,
        lastRemoteUpdatedAt: result.config.lastRemoteUpdatedAt,
      };
      this.config = config;
      this.connectDraft = null;
      saveConfig(config);
      this._connecting = false;
      this._setStatus({ state: 'idle', error: null, errorKind: null, lastSyncedAt: config.lastSyncedAt });
      if (result.applied) this._notifyApplied(result);
      if (result.rerun) this.onLocalChange();
      return true;
    } catch (err) {
      this._connecting = false;
      return this._failConnect(errorToStatus(err).message, err);
    }
  }

  _failConnect(message, err = null) {
    this._connectError = message;
    this._setStatus({ state: 'disconnected', error: message, errorKind: err instanceof GitHubSyncError ? err.kind : 'validation' });
    if (err && !(err instanceof GitHubSyncError)) console.warn('[Lumen] Sync connection failed:', err);
    return false;
  }

  disconnect() {
    this._clearTimers();
    this.config = null;
    saveConfig(null);
    this._connectError = null;
    this.connectDraft = null;
    this._rerun = false;
    this._setStatus({ state: 'disabled', error: null, errorKind: null, lastSyncedAt: 0 });
  }

  /** "Sync now" button: always attempts immediately. */
  requestSync() {
    if (!this.config) return Promise.resolve(false);
    this._clearRetry();
    return this.syncNow({ reason: 'manual' });
  }

  /* -------------------------------- triggers ------------------------------- */

  /** Called by store whenever a local mutation (or theme change) happens. */
  onLocalChange() {
    if (!this.config || this._destroyed || this._connecting) return;
    if (this._pushTimer) clearTimeout(this._pushTimer);
    this._clearRetry(); // the debounced push below supersedes any scheduled retry
    if (this.status.state !== 'syncing') {
      this._setStatus({ state: 'pending', error: null, errorKind: null });
    }
    this._pushTimer = setTimeout(() => {
      this._pushTimer = null;
      this.syncNow({ reason: 'push' });
    }, PUSH_DEBOUNCE_MS);
  }

  onOnline() {
    if (!this.config || this._destroyed) return;
    this._clearRetry();
    this.syncNow({ reason: 'online' });
  }

  onForeground() {
    if (!this.config || this._destroyed) return;
    // Do not pull while a modal/session is open or the user is typing.
    if (this.app?.session?.active) return;
    if (document.body.classList.contains('modal-open')) return;
    const active = document.activeElement;
    if (active && active.matches && active.matches('input, textarea, select, [contenteditable="true"]')) return;
    if (navigator.onLine === false) return;
    if (Date.now() - this._lastAttemptAt < FOCUS_THROTTLE_MS) return;
    this.syncNow({ reason: 'foreground' });
  }

  /* --------------------------------- engine -------------------------------- */

  /** Single-flight wrapper; concurrent triggers set `_rerun` and one more pass runs. */
  syncNow({ reason = 'manual' } = {}) {
    if (!this.config || this._destroyed) return Promise.resolve(false);
    if (this._running) {
      this._rerun = true;
      return this._running;
    }
    this._lastAttemptAt = Date.now();
    const run = (async () => {
      this._setStatus({ state: 'syncing', error: null, errorKind: null });
      let passes = 0;
      let ok = false;
      while (!this._destroyed && this.config && passes < 3) {
        passes += 1;
        this._rerun = false;
        try {
          const localBefore = stableStringify(store.snapshotState());
          const result = await this._runSync(this.config, { localBefore });
          this.config = {
            ...this.config,
            lastSyncedAt: result.config.lastSyncedAt,
            lastRemoteSha: result.config.lastRemoteSha,
            lastRemoteUpdatedAt: result.config.lastRemoteUpdatedAt,
          };
          saveConfig(this.config);
          ok = true;
          if (result.applied) this._notifyApplied(result);
          if (result.rerun) this._rerun = true;
          this._setStatus({ state: this._rerun ? 'pending' : 'idle', error: null, errorKind: null, lastSyncedAt: this.config.lastSyncedAt });
          if (!this._rerun) break;
        } catch (err) {
          ok = false;
          const info = errorToStatus(err);
          this._setStatus({ state: 'error', error: info.message, errorKind: info.kind, lastSyncedAt: this.config.lastSyncedAt });
          if (info.retryable) this._scheduleRetry(info.kind);
          if (!(err instanceof GitHubSyncError)) console.warn('[Lumen] Sync failed:', err);
          break;
        }
      }
      if (this._rerun && this.config && !this._destroyed) this.onLocalChange();
      return ok;
    })();
    this._running = run;
    run.finally(() => { if (this._running === run) this._running = null; });
    return run;
  }

  _notifyApplied(result) {
    try {
      if (this.app && typeof this.app.onSyncApplied === 'function') this.app.onSyncApplied(result);
    } catch (err) { console.warn('[Lumen] onSyncApplied failed:', err); }
  }

  /**
   * One fetch → merge → push → apply pass.
   * Returns { config, applied, pushed, rerun }.
   */
  async _runSync(baseConfig, { localBefore = null } = {}) {
    let config = { ...baseConfig, path: SYNC_FILE };
    let attempts = 0;

    while (true) {
      attempts += 1;
      const remote = await this._request('fetch', config);
      const localSnap = store.snapshotState();
      const localSnapStr = stableStringify(localSnap);

      let remoteState = null;
      if (remote.exists) {
        const check = store.validateBackup({ state: remote.payload.state });
        if (!check.ok) {
          throw new GitHubSyncError('The sync file contains an invalid Lumen state. Nothing was changed locally or remotely.', { kind: 'invalid' });
        }
        remoteState = check.state;
      }

      // With no remote file yet, canonicalize locally (same sorted shape a
      // merge produces) so the first upload already matches later merges and
      // a second device adopting it does not need an unnecessary extra push.
      const merged = remote.exists ? mergeStates(localSnap, remoteState) : mergeStates(localSnap, localSnap);
      const mergedStr = stableStringify(merged);
      const remoteNormStr = remote.exists ? stableStringify(remoteState) : null;
      const shouldPush = !remote.exists || mergedStr !== remoteNormStr;
      const shouldApplyLocally = mergedStr !== localSnapStr;

      let newSha = remote.sha || null;
      let pushed = false;
      if (shouldPush) {
        const payload = buildSyncPayload(merged, this.deviceId);
        try {
          const res = await this._request('push', config, payload, remote.sha || null, {
            message: remote.exists ? `Sync Lumen from ${this.deviceId}` : `Create Lumen sync from ${this.deviceId}`,
          });
          newSha = res.sha || newSha;
          pushed = true;
        } catch (err) {
          if (err instanceof GitHubSyncError && err.kind === 'conflict' && attempts < MAX_CONFLICT_ATTEMPTS) {
            continue; // another device saved first → fetch, re-merge, retry
          }
          throw err;
        }
      }

      // Apply remote/merged changes locally only when no local mutation happened
      // during the network round-trip. Otherwise flag a rerun and keep local.
      let applied = false;
      let rerun = false;
      const localNow = store.getState();
      const localStillSame = stableStringify(localNow) === localSnapStr;
      // localSnapStr was computed from a snapshot taken AFTER the fetch, so it
      // already includes mutations that happened while the GET was in flight.
      if (shouldApplyLocally) {
        if (localStillSame) {
          applied = store.applySyncedState(merged);
        } else {
          rerun = true;
        }
      }
      if (!localStillSame) rerun = true;

      return {
        config: {
          ...config,
          lastSyncedAt: Date.now(),
          lastRemoteSha: newSha,
          lastRemoteUpdatedAt: Number(merged.updatedAt) || 0,
        },
        applied,
        pushed,
        rerun,
        shouldApplyLocally,
        updatedAt: Number(merged.updatedAt) || 0,
        localChanged: mergedStr !== localSnapStr,
        // kept for callers/tests that want to inspect the comparison
        mergedUpdatedAt: Number(merged.updatedAt) || 0,
      };
    }
  }
}

export function syncFormDefaults() {
  return { repo: '', branch: 'main' };
}
