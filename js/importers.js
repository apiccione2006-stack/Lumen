/**
 * importers.js — CSV / TSV / Anki plain-text imports.
 *
 * Expected columns: Front, Back, optional Folder (3rd column). The folder is
 * used when it looks like a deck path (e.g. "Analysis II / Limits",
 * "Analysis II::Limits", "#flashcards/Analysis/Limits"); otherwise a 3rd
 * column is treated as Anki tags and ignored. Anki HTML in Front/Back is
 * converted to plain text/newlines before Markdown rendering.
 */

import { hashString, slugify } from './utils.js';
import { prettifyTagSegment } from './parser.js';

function detectDelimiter(text) {
  const sepHeader = /^#separator:\s*(tab|comma|semicolon)/im.exec(text);
  if (sepHeader) {
    const kind = sepHeader[1].toLowerCase();
    return kind === 'tab' ? '\t' : kind === 'semicolon' ? ';' : ',';
  }
  const first = String(text).split(/\r?\n/).find((line) => line.trim() && !line.trim().startsWith('#')) || '';
  if (first.includes('\t')) return '\t';
  const commas = (first.match(/,/g) || []).length;
  const semis = (first.match(/;/g) || []).length;
  return semis > commas ? ';' : ',';
}

/** RFC-4180-ish parser with quoted fields and embedded newlines. */
export function parseDelimitedRows(text, delimiter = null) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const delim = delimiter || detectDelimiter(src);
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 1; }
        else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') { inQuotes = true; continue; }
    if (ch === delim) { row.push(cell); cell = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      rows.push(row); row = [];
      continue;
    }
    cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function decodeEntities(text) {
  const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, entity) => {
    const key = entity.toLowerCase();
    if (named[key] !== undefined) return named[key];
    if (key.startsWith('#x')) {
      const code = parseInt(key.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    if (key.startsWith('#')) {
      const code = parseInt(key.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return m;
  });
}

/** Convert simple Anki HTML to Markdown-friendly text. */
export function cleanAnkiField(raw = '') {
  let s = String(raw ?? '');
  if (/<\/?[a-z][^>]*>/i.test(s)) {
    s = s
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(div|p|li|tr|h[1-6])>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ')
      .replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
  }
  return s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function folderFromField(value) {
  let raw = String(value || '').trim();
  if (!raw) return null;
  if (/^#?flashcards\//i.test(raw)) raw = raw.replace(/^#?flashcards\//i, '');
  const looksLikePath = /[\\/]|::/.test(raw);
  if (!looksLikePath) return null; // likely Anki tags, not a folder
  const labels = raw.split(/::|[\\/]/).map((part) => part.trim()).filter(Boolean).map((part) => prettifyTagSegment(part));
  return labels.length ? labels : null;
}

/**
 * Parse CSV/TSV/Anki text into Lumen source objects grouped by folder.
 * @returns {{ sources: object[], rows: number, skipped: number, delimiter: string }}
 */
export function parseDelimitedCards(text, { fileName = 'Import.csv', kind = 'file', fallbackDeck = 'Imported' } = {}) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(src);
  const rows = parseDelimitedRows(src, delimiter);
  const groups = new Map();
  let skipped = 0;
  const firstDataIndex = rows.findIndex((row) => (row[0] || '').trim() && !(row[0] || '').trim().startsWith('#'));
  const headerRow = firstDataIndex >= 0
    && /^(front|question|term|word|expression)$/i.test((rows[firstDataIndex][0] || '').trim().replace(/<[^>]+>/g, ''))
    && /^(back|answer|definition|meaning|translation)$/i.test((rows[firstDataIndex][1] || '').trim().replace(/<[^>]+>/g, ''));
  rows.forEach((row, rowIndex) => {
    if (rowIndex === firstDataIndex && headerRow) return;
    const firstRaw = (row[0] || '').trim();
    if (!firstRaw || firstRaw.startsWith('#')) return;
    const front = cleanAnkiField(row[0]);
    const back = cleanAnkiField(row[1] ?? '');
    if (!front || !back) { skipped += 1; return; }
    const folder = folderFromField(row[2]) || String(fallbackDeck || 'Imported').split('/').map((s) => s.trim()).filter(Boolean);
    const deckPath = folder.join(' / ');
    const labels = folder;
    if (!groups.has(deckPath)) groups.set(deckPath, { labels, cards: [] });
    groups.get(deckPath).cards.push({ front, back });
  });
  if (!groups.size) return { sources: [], rows: 0, skipped, delimiter };

  const sources = [];
  let totalRows = 0;
  for (const [deckPath, group] of groups) {
    const deckId = group.labels.map((label) => slugify(label)).join('/');
    const baseName = String(fileName || 'Import.csv').replace(/\\/g, '/').split('/').pop() || 'Import.csv';
    const sourceKey = kind === 'paste'
      ? `paste:${deckId}`
      : `file:${deckId}/${baseName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
    const seenIds = new Set();
    const cards = group.cards.map((c) => {
      const base = `${sourceKey}|${c.front}|${c.back}`;
      let id = `c_${hashString(base)}`;
      let occurrence = 2;
      while (seenIds.has(id)) { id = `c_${hashString(`${base}|${occurrence}`)}`; occurrence += 1; }
      seenIds.add(id);
      return { id, front: c.front, back: c.back, seed: null };
    });
    totalRows += cards.length;
    sources.push({
      id: sourceKey,
      name: baseName,
      kind: kind === 'paste' ? 'paste' : 'file',
      deckId,
      labels: group.labels,
      deckSource: 'fallback',
      detectedTag: null,
      cards,
      warnings: [],
    });
  }
  return { sources, rows: totalRows, skipped, delimiter };
}
