/**
 * utils.js — small, dependency-free helpers shared across Lumen.
 */

export const APP_VERSION = '1.4.0';

/** Escape text before putting it into HTML. Used everywhere user/Markdown text is rendered. */
export function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

/** Fast, deterministic 53-bit string hash (cyrb53), returned as base36. */
export function hashString(str = '') {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Stable id fragment for a deck label ("Analysis II" -> "analysis-ii"). Unicode friendly. */
export function slugify(value = '') {
  let out = '';
  try {
    out = String(value)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '');
  } catch {
    out = String(value).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  return out || 'deck';
}

/** Normalize a loose string for matching deck/card references ("Analysis II" == "analysis-ii"). */
export function matchKey(value = '') {
  let s = String(value).trim().replace(/^#/, '').replace(/^flashcards\//i, '').toLowerCase();
  try {
    s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    return s.replace(/[^\p{L}\p{N}]+/gu, '');
  } catch {
    return s.replace(/[^a-z0-9]+/g, '');
  }
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Join class names, dropping falsy values. */
export function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

/** Long localized date, e.g. "Friday, 18 December". */
export function formatLongDate(date = new Date()) {
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(date);
  } catch {
    return date.toDateString();
  }
}

/** Short localized date, e.g. "18 Dec 2026". */
export function formatShortDate(value) {
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(dt);
  } catch {
    return dt.toDateString();
  }
}

/** Pick a greeting for the dashboard hero. */
export function greetingForHour(hour = new Date().getHours()) {
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Human-readable "in 3 days" style label from a day key difference. */
export function formatRelativeDay(days) {
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}
