/**
 * github.js — tiny GitHub Contents API client used as Lumen's cloud sync
 * storage (one JSON file inside a private repository).
 *
 * No SDK and no backend: requests go straight from the PWA to api.github.com
 * with the user's fine-grained token (Contents: Read and write on that single
 * repository). GitHub's REST API allows browser CORS requests.
 *
 *   Repository layout:  <owner>/<repo>  /  lumen-sync.json  on branch <branch>
 *
 * The token is NEVER placed in the synced file or exported backups.
 */

export const SYNC_FILE = 'lumen-sync.json';
export const SYNC_APP = 'lumen-sync';
export const SYNC_SCHEMA = 1;

/** Overridable only for automated tests (local mock server). */
function apiBase() {
  return (typeof globalThis !== 'undefined' && globalThis.__LUMEN_GITHUB_API__) || 'https://api.github.com';
}

export class GitHubSyncError extends Error {
  constructor(message, { kind = 'unknown', status = 0, cause = null } = {}) {
    super(message);
    this.name = 'GitHubSyncError';
    this.kind = kind;
    this.status = status;
    if (cause) this.cause = cause;
  }
}

/* ------------------------------ validation -------------------------------- */

/** Accept "owner/repo" or a pasted https://github.com/owner/repo URL. */
export function parseRepoInput(input) {
  let text = String(input || '').trim();
  text = text.replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/g, '');
  const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]+)$/.exec(text);
  return match ? { owner: match[1], repo: match[2] } : null;
}

/** Normalize a token pasted from GitHub (strip accidental spaces/newlines). */
export function normalizeToken(token) {
  return String(token || '').replace(/\s+/g, '');
}

/** Validate and clean a sync config. Returns null if owner/repo/branch/token are invalid. */
export function normalizeSyncConfig(input) {
  if (!input || typeof input !== 'object') return null;
  const token = normalizeToken(input.token);
  const owner = String(input.owner || '').trim();
  const repo = String(input.repo || '').trim();
  const branch = String(input.branch || 'main').trim() || 'main';
  if (!token || !/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo)) return null;
  if (branch.length > 200 || /[\u0000-\u001f\u007f\s]/.test(branch)) return null;
  return { token, owner, repo, branch, path: SYNC_FILE };
}

/* ------------------------------ base64 UTF-8 ------------------------------ */

export function toBase64Utf8(text) {
  const bytes = new TextEncoder().encode(String(text));
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64Utf8(base64) {
  const clean = String(base64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/* --------------------------------- errors --------------------------------- */

function rateLimited(response) {
  if (response.status === 429) return true;
  const remaining = response.headers && response.headers.get ? response.headers.get('x-ratelimit-remaining') : null;
  return response.status === 403 && remaining === '0';
}

function errorFromResponse(response, context = '') {
  const status = response.status;
  const suffix = context ? ` (${context})` : '';
  if (status === 401) {
    return new GitHubSyncError(`GitHub rejected the token (401)${suffix}. Check that it is complete and has not expired.`, { kind: 'auth', status });
  }
  if (rateLimited(response)) {
    return new GitHubSyncError('GitHub API rate limit reached. Wait a few minutes and try again.', { kind: 'rate', status });
  }
  if (status === 403) {
    return new GitHubSyncError(`GitHub denied access (403)${suffix}. The token needs “Contents: Read and write” on the private sync repository.`, { kind: 'forbidden', status });
  }
  if (status === 404) {
    return new GitHubSyncError(`Repository, branch or file not found (404)${suffix}. Check “owner/repo”, the branch, and that the token can access that private repository.`, { kind: 'notfound', status });
  }
  if (status === 409) {
    return new GitHubSyncError('The sync file changed on another device while saving (409). Retrying will merge the changes.', { kind: 'conflict', status });
  }
  if (status === 422) {
    return new GitHubSyncError('GitHub could not accept the update (422). Make sure the repository is initialized with a README and the branch exists.', { kind: 'branch', status });
  }
  if (status >= 500) {
    return new GitHubSyncError(`GitHub is temporarily unavailable (HTTP ${status}). Sync will retry automatically.`, { kind: 'server', status });
  }
  return new GitHubSyncError(`GitHub sync request failed (HTTP ${status})${suffix}.`, { kind: 'unknown', status });
}

/* -------------------------------- requests -------------------------------- */

async function rawRequest(config, url, { method = 'GET', headers = {}, body = null, fetchImpl = fetch, context = '' } = {}) {
  const base = apiBase();
  const fullUrl = url.startsWith('http') ? url : `${base}${url}`;
  const responseHeaders = {
    Authorization: `Bearer ${config.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    ...headers,
  };
  let response;
  try {
    response = await fetchImpl(fullUrl, { method, headers: responseHeaders, body, cache: 'no-store' });
  } catch (err) {
    throw new GitHubSyncError('No connection to GitHub. Sync will retry when you are back online.', { kind: 'offline', cause: err });
  }
  return response;
}

function contentsPath(config) {
  return String(config.path || SYNC_FILE).split('/').map(encodeURIComponent).join('/');
}

function baseRepoPath(config) {
  return `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
}

/* ------------------------------- operations ------------------------------- */

/**
 * Read the sync file from GitHub.
 *
 * @returns {Promise<{exists:false, sha:null, payload:null}|{exists:true, sha:string, payload:object, size:number}>}
 */
export async function fetchRemoteState(config, { fetchImpl = fetch } = {}) {
  const cfg = normalizeSyncConfig(config);
  if (!cfg) throw new GitHubSyncError('Invalid sync configuration.', { kind: 'config' });
  const repoPath = baseRepoPath(cfg);
  const filePath = `${repoPath}/contents/${contentsPath(cfg)}?ref=${encodeURIComponent(cfg.branch)}`;
  const jsonHeaders = { Accept: 'application/vnd.github+json' };

  const res = await rawRequest(cfg, filePath, { fetchImpl, headers: jsonHeaders, context: `${cfg.owner}/${cfg.repo}@${cfg.branch}` });
  if (res.status === 404) {
    // Disambiguate: is the repository/branch inaccessible, or is the file
    // simply not created yet? A 404 for a private repo without access is
    // common, so check the repository endpoint too.
    const repoRes = await rawRequest(cfg, repoPath, { fetchImpl, headers: jsonHeaders, context: `${cfg.owner}/${cfg.repo}` });
    if (!repoRes.ok) throw errorFromResponse(repoRes, `${cfg.owner}/${cfg.repo}`);
    let info = null;
    try { info = await repoRes.json(); } catch (err) { info = null; }
    const branchRes = await rawRequest(cfg, `${repoPath}/branches/${encodeURIComponent(cfg.branch)}`, { fetchImpl, headers: jsonHeaders });
    if (branchRes.status === 404) {
      if (info && info.default_branch && cfg.branch === info.default_branch) {
        throw new GitHubSyncError('The repository is empty. On GitHub open the sync repository, click “Add a README” (or create any first file) so the branch exists, then connect again.', { kind: 'branch', status: 404 });
      }
      const suggestion = info && info.default_branch ? ` Use “${info.default_branch}” or create that branch.` : '';
      throw new GitHubSyncError(`Branch “${cfg.branch}” was not found in ${cfg.owner}/${cfg.repo}.${suggestion}`, { kind: 'branch', status: 404 });
    }
    if (!branchRes.ok) throw errorFromResponse(branchRes, `${cfg.owner}/${cfg.repo}@${cfg.branch}`);
    return { exists: false, sha: null, payload: null };
  }
  if (!res.ok) throw errorFromResponse(res, `${cfg.owner}/${cfg.repo}`);

  let meta;
  try { meta = await res.json(); } catch (err) { throw new GitHubSyncError('GitHub returned an unreadable response.', { kind: 'invalid' }); }
  if (Array.isArray(meta)) throw new GitHubSyncError('The sync path points to a folder, not a file.', { kind: 'invalid' });

  const expectedSize = Number(meta.size) || 0;
  let text = null;
  if (typeof meta.content === 'string' && meta.content.length && meta.encoding === 'base64') {
    try { text = fromBase64Utf8(meta.content); } catch (err) { text = null; }
    // >1 MB files are returned with content:"" by the Contents API.
    if (text !== null && expectedSize && new TextEncoder().encode(text).length < expectedSize) text = null;
  }
  if (text === null) {
    const raw = await rawRequest(cfg, filePath, {
      fetchImpl,
      headers: { Accept: 'application/vnd.github.raw+json' },
      context: `${cfg.owner}/${cfg.repo}`,
    });
    if (!raw.ok) throw errorFromResponse(raw, `${cfg.owner}/${cfg.repo}`);
    text = await raw.text();
  }

  let payload;
  try { payload = JSON.parse(text); } catch (err) {
    throw new GitHubSyncError('The sync file exists but is not valid JSON. Delete lumen-sync.json from the sync repository or use a different repository.', { kind: 'invalid' });
  }
  if (!payload || payload.app !== SYNC_APP || !payload.state || !Array.isArray(payload.state.cards)) {
    throw new GitHubSyncError('The repository file is not a Lumen sync file. Use an empty private sync repository (or delete lumen-sync.json there).', { kind: 'invalid' });
  }
  return { exists: true, sha: meta.sha || null, payload, size: expectedSize || text.length };
}

/**
 * Create or update lumen-sync.json on GitHub.
 * Always sends the current sha (when the file exists) so concurrent edits from
 * two devices produce a 409 conflict instead of silently overwriting.
 *
 * @returns {Promise<{sha:string|null, commitSha:string|null}>}
 */
export async function pushRemoteState(config, payload, sha = null, { fetchImpl = fetch, message = 'Sync Lumen flashcards' } = {}) {
  const cfg = normalizeSyncConfig(config);
  if (!cfg) throw new GitHubSyncError('Invalid sync configuration.', { kind: 'config' });
  const body = JSON.stringify({
    message,
    content: toBase64Utf8(JSON.stringify(payload)),
    branch: cfg.branch,
    ...(sha ? { sha } : {}),
  });
  const res = await rawRequest(cfg, `${baseRepoPath(cfg)}/contents/${contentsPath(cfg)}`, {
    method: 'PUT',
    headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body,
    fetchImpl,
    context: `${cfg.owner}/${cfg.repo}@${cfg.branch}`,
  });
  if (res.status === 409) throw errorFromResponse(res);
  if (!res.ok) throw errorFromResponse(res, `${cfg.owner}/${cfg.repo}@${cfg.branch}`);
  let data = null;
  try { data = await res.json(); } catch (err) { data = null; }
  return { sha: data?.content?.sha || null, commitSha: data?.commit?.sha || null };
}

/** Build the remote JSON envelope. The state itself never contains the token. */
export function buildSyncPayload(state, deviceId) {
  return {
    app: SYNC_APP,
    schema: SYNC_SCHEMA,
    updatedAt: Number(state?.updatedAt) || 0,
    deviceId: deviceId || 'unknown',
    savedAt: new Date().toISOString(),
    state,
  };
}
