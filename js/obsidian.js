/**
 * obsidian.js — deep links back to the original Obsidian note (device-local).
 */

const VAULT_KEY = 'lumen-obsidian-vault';

export function loadObsidianVault() {
  try { return (localStorage.getItem(VAULT_KEY) || '').trim(); } catch (err) { return ''; }
}

export function saveObsidianVault(name = '') {
  const clean = String(name || '').trim().slice(0, 120);
  try {
    if (clean) localStorage.setItem(VAULT_KEY, clean);
    else localStorage.removeItem(VAULT_KEY);
  } catch (err) { /* ignore */ }
  return clean;
}

/** Build an obsidian://open URI for an imported source, or null when unavailable. */
export function obsidianUriForSource(source) {
  if (!source || source.kind !== 'file') return null;
  let file = String(source.path || source.name || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!file) return null;
  file = file.replace(/\.md$/i, '');
  const parts = [`file=${encodeURIComponent(file)}`];
  const vault = loadObsidianVault();
  if (vault) parts.push(`vault=${encodeURIComponent(vault)}`);
  return `obsidian://open?${parts.join('&')}`;
}
