/**
 * parser.js — turns Obsidian Markdown into decks and flashcards, plus the
 * lightweight daily-schedule importers.
 *
 * Supported card syntaxes (Obsidian Spaced Repetition plugin compatible):
 *
 *   Question line(s)                  Front :: Back
 *   ?                                 (one inline card per line)
 *   Answer line(s)
 *
 * Cards in Q/A style are separated by blank lines. `<!--SR:!due,interval,ease-->`
 * comments are stripped; optionally their schedule is used for newly imported
 * cards. A note's deck comes from, in order:
 *   1. a `flashcards/...` tag in frontmatter or on its own line in the note,
 *   2. a fallback deck name (for pasted notes),
 *   3. the folder structure + file name.
 */

import { hashString, slugify, matchKey } from './utils.js';
import { parseSrComment } from './scheduler.js';

const SMALL_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'nor',
  'of', 'on', 'or', 'over', 'per', 'the', 'to', 'via', 'vs', 'with',
]);
const ROMAN = { i: 'I', ii: 'II', iii: 'III', iv: 'IV', v: 'V', vi: 'VI', vii: 'VII', viii: 'VIII', ix: 'IX', x: 'X' };

/** Turn a tag segment such as "04-Partial-Derivatives-and-Differentiability" into a readable label. */
export function prettifyTagSegment(segment) {
  const parts = String(segment || '').replace(/^#/, '').split(/[-_]+/).filter(Boolean);
  return parts.map((part, index) => {
    const lower = part.toLowerCase();
    if (/^\d+$/.test(part)) return part;
    // Leave short all-caps acronyms alone: FSM, STM, DC, TMM. (Also keeps Roman numerals.)
    if (/^[A-Z0-9]{2,5}$/.test(part) && /[A-Z]/.test(part) && !ROMAN[lower]) return part;
    if (ROMAN[lower] && (index > 0 || part === part.toUpperCase())) return ROMAN[lower];
    if (index > 0 && SMALL_WORDS.has(lower)) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(' ');
}

function stripExtension(name = '') {
  return String(name).replace(/\.(md|markdown|txt)$/i, '');
}

function unquote(value = '') {
  const v = String(value).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

/** Minimal YAML frontmatter reader — enough for tags, titles and block lists. */
export function parseFrontmatter(text) {
  const source = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?=\n|$)/.exec(source);
  if (!match) return { data: {}, body: source, raw: '' };
  const data = {};
  const lines = match[1].split('\n');
  let currentKey = null;

  for (const line of lines) {
    const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
    if (kv) {
      currentKey = kv[1];
      const value = kv[2].trim();
      if (value === '') {
        data[currentKey] = []; // may be followed by "- item" lines
      } else if (value.startsWith('[') && value.endsWith(']')) {
        data[currentKey] = value.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
      } else {
        data[currentKey] = unquote(value);
      }
      continue;
    }
    const listItem = /^[ \t]*-[ \t]+(.+)$/.exec(line);
    if (listItem && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      data[currentKey].push(unquote(listItem[1].trim()));
    } else if (/^[ \t]+/.test(line) && currentKey && typeof data[currentKey] === 'string') {
      data[currentKey] += ` ${line.trim()}`;
    }
  }
  return { data, body: source.slice(match[0].length), raw: match[1] };
}

/** Find the deck tag (`flashcards/...`) in frontmatter or as a standalone line before the cards. */
function pickFlashcardTag(frontmatter, body) {
  const rawTags = frontmatter?.tags;
  const tags = Array.isArray(rawTags)
    ? rawTags
    : typeof rawTags === 'string' ? rawTags.split(/[,\s]+/) : [];
  for (const raw of tags) {
    const tag = String(raw).trim().replace(/^#/, '').replace(/\/+$/, '');
    if (/^flashcards(\/|$)/i.test(tag)) return tag;
  }

  // Standalone inline tag (ignores tags mentioned inside prose or inline code).
  const lines = String(body || '').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '?') break; // cards have started
    if (/^#(flashcards(?:\/[A-Za-z0-9_\-/]+)?)$/.exec(trimmed)) {
      return trimmed.slice(1).replace(/\/+$/, '');
    }
  }
  return null;
}

function makeDeck(labels) {
  const clean = labels.map((s) => String(s || '').trim()).filter(Boolean);
  if (!clean.length) clean.push('General');
  return { deckId: clean.map(slugify).join('/'), labels: clean };
}

function deckFromTag(tag) {
  const parts = String(tag).replace(/^#/, '').replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length && parts[0].toLowerCase() === 'flashcards') parts.shift();
  const labels = parts.length ? parts.map(prettifyTagSegment) : ['General'];
  return { ...makeDeck(labels), source: 'tag' };
}

function resolveDeck({ tag, fileName, relativePath, fallbackDeck }) {
  if (tag) return deckFromTag(tag);

  if (fallbackDeck && String(fallbackDeck).trim()) {
    const labels = String(fallbackDeck).split('/').map((s) => s.trim()).filter(Boolean);
    return { ...makeDeck(labels), source: 'fallback' };
  }

  // Folder structure: folder picker paths keep their directories; a plain file
  // pick falls back to "Imported / <note name>".
  const base = stripExtension(String(fileName || 'Note').replace(/\\/g, '/').split('/').pop()) || 'Note';
  let dirs = [];
  if (relativePath) {
    const parts = String(relativePath).replace(/\\/g, '/').split('/').filter(Boolean);
    parts.pop(); // file name
    dirs = parts;
  }
  if (!dirs.length) dirs = ['Imported'];
  return { ...makeDeck([...dirs, base]), source: 'folder' };
}

function stripSrComments(text) {
  return String(text || '')
    .replace(/[ \t]*<!--\s*SR:[\s\S]*?-->/g, '')
    .replace(/<!--\s*SR:[\s\S]*?-->/g, '')
    .trim();
}

/**
 * Split Markdown into blank-line separated blocks, without splitting inside
 * fenced code blocks. Obsidian SR's Q/A syntax uses these blocks as cards.
 */
function splitBlocks(body) {
  const lines = String(body || '').split('\n');
  const blocks = [];
  let current = [];
  let fence = null;

  for (const line of lines) {
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      current.push(line);
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) {
        const rest = line.trim().slice(fenceMatch[1].length).trim();
        if (!rest) fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      current.push(line);
      continue;
    }
    if (line.trim() === '') {
      if (current.length) {
        blocks.push(current);
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length) blocks.push(current);
  return blocks;
}

/** Mask inline code, math and escaped characters so `::` inside them is ignored. */
function maskProtectedInline(line) {
  const spaces = (m) => ' '.repeat(m.length);
  return line
    .replace(/(`+)([\s\S]*?)\1/g, spaces)
    .replace(/\$\$[\s\S]*?\$\$/g, spaces)
    .replace(/\$[^$\n]+\$/g, spaces)
    .replace(/\\\([\s\S]*?\\\)/g, spaces)
    .replace(/\\\[[\s\S]*?\\\]/g, spaces);
}

function findQuestionSeparator(lines) {
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && !line.trim().slice(fenceMatch[1].length).trim()) fence = null;
      continue;
    }
    if (fenceMatch) { fence = fenceMatch[1]; continue; }
    if (line.trim() === '?') return i;
  }
  return -1;
}

function trimBlankLines(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start++;
  while (end > start && lines[end - 1].trim() === '') end--;
  return lines.slice(start, end);
}

/** Find `==cloze==` spans outside fenced/inline code and math. */
function findClozeMatches(blockRaw) {
  const lines = String(blockRaw || '').split('\n');
  let fence = null;
  let offset = 0;
  const matches = [];
  for (const rawLine of lines) {
    const lineStart = offset;
    offset += rawLine.length + 1;
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(rawLine);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && !rawLine.trim().slice(fenceMatch[1].length).trim()) fence = null;
      continue;
    }
    if (fenceMatch) { fence = fenceMatch[1]; continue; }
    const masked = maskProtectedInline(rawLine);
    const re = /==([^=\n](?:[^\n]*?[^=\n])?)==/g;
    let m;
    while ((m = re.exec(masked))) {
      const start = lineStart + m.index;
      const end = start + m[0].length;
      const content = rawLine.slice(m.index + 2, m.index + m[0].length - 2);
      if (content.trim()) matches.push({ start, end, content });
    }
  }
  return matches;
}

/** Obsidian Spaced Repetition clozes (`==answer==`): one card per cloze. */
function extractClozeCards(blockRaw, blockSeed) {
  const trimmedBlock = String(blockRaw || '').trim();
  if (!trimmedBlock || /^(>|#{1,6}\s|\||<!--)/.test(trimmedBlock)) return [];
  const matches = findClozeMatches(blockRaw);
  if (!matches.length) return [];
  const out = [];
  for (let target = 0; target < matches.length; target++) {
    let front = '';
    let cursor = 0;
    matches.forEach((m, index) => {
      front += blockRaw.slice(cursor, m.start);
      front += index === target ? '[…]' : blockRaw.slice(m.start + 2, m.end - 2);
      cursor = m.end;
    });
    front += blockRaw.slice(cursor);
    const cleanFront = front.trim();
    const cleanBack = trimmedBlock; // keep ==…== so the renderer highlights the answers
    if (cleanFront && cleanBack) out.push({ front: cleanFront, back: cleanBack, seed: blockSeed || null });
  }
  return out;
}

/** Extract raw {front, back, seed} cards from the note body (frontmatter already removed). */
export function extractCards(body) {
  const cards = [];
  const warnings = [];

  for (const block of splitBlocks(body)) {
    const blockRaw = block.join('\n');
    const blockSeed = parseSrComment(blockRaw);
    const blockClean = stripSrComments(blockRaw);
    if (!blockClean) continue;
    const lines = trimBlankLines(blockClean.split('\n'));
    if (!lines.length) continue;

    // Style 1: multi-line Q/A with a line containing only "?".
    const sepIndex = findQuestionSeparator(lines);
    if (sepIndex >= 0) {
      const front = lines.slice(0, sepIndex).join('\n').trim();
      const back = lines.slice(sepIndex + 1).join('\n').trim();
      if (front && back) cards.push({ front, back, seed: blockSeed });
      else if (front || back) warnings.push('Skipped a Q/A card with an empty side.');
      continue;
    }

    // Style 2: one inline `Front :: Back` card per line. Keep the raw lines
    // here because SR comments may sit on the same line as the card.
    const cardsBeforeInline = cards.length;
    let fence = null;
    const rawLines = trimBlankLines(blockRaw.split('\n'));
    const contentLines = rawLines.filter((line) => {
      const t = line.trim();
      return t && !/^(>|#{1,6}\s|\||<!--)/.test(t);
    });
    const singleCardBlock = contentLines.length === 1;
    for (const rawLine of rawLines) {
      const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(rawLine);
      if (fence) {
        if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && !rawLine.trim().slice(fenceMatch[1].length).trim()) fence = null;
        continue;
      }
      if (fenceMatch) { fence = fenceMatch[1]; continue; }

      const trimmedRaw = rawLine.trim();
      if (!trimmedRaw || trimmedRaw.startsWith('<!--')) continue;
      const lineSeed = parseSrComment(rawLine) || (singleCardBlock ? blockSeed : null);
      const cleanLine = stripSrComments(rawLine);
      const trimmed = cleanLine.trim();
      if (!trimmed) continue;
      // Avoid turning hub-note blockquotes, headings, tables or rules into cards.
      if (/^(>|#{1,6}\s|\||<!--)/.test(trimmed)) continue;
      if (/^([-*_])\1{2,}$/.test(trimmed.replace(/\s+/g, ''))) continue;

      const masked = maskProtectedInline(cleanLine);
      const idx = masked.indexOf('::');
      if (idx < 0) continue;

      const front = cleanLine.slice(0, idx).trim();
      const back = cleanLine.slice(idx + 2).trim();
      if (front && back) cards.push({ front, back, seed: lineSeed });
      else if (front || back) warnings.push('Skipped an inline card with an empty side.');
    }

    // Style 3: cloze deletion blocks (`The capital is ==Rome==.`).
    if (cards.length === cardsBeforeInline) {
      const clozes = extractClozeCards(blockRaw, blockSeed);
      if (clozes.length) cards.push(...clozes);
    }
  }

  return { cards, warnings };
}

function normalizeFileKey(fileName) {
  return String(fileName || 'note.md').replace(/\\/g, '/').split('/').pop().trim().toLowerCase() || 'note.md';
}

/**
 * Parse one note/paste into an importable source object.
 *
 * @param {object} input
 * @param {string} input.text            Markdown source
 * @param {string} [input.fileName]      Note file name (for files)
 * @param {string} [input.relativePath]  webkitRelativePath or similar folder path
 * @param {'file'|'paste'|'sample'} [input.kind]
 * @param {string} [input.fallbackDeck]  Deck name used when there is no deck tag
 * @param {string} [input.sourceId]      Override for built-in/sample imports
 * @param {string} [input.name]          Display name override
 */
export function parseSource(input = {}) {
  const {
    text = '', fileName = '', relativePath = '', kind = 'file', fallbackDeck = '',
    sourceId = null, name = null,
  } = input;

  const normalized = String(text ?? '');
  const fm = parseFrontmatter(normalized);
  const tag = pickFlashcardTag(fm.data, fm.body);
  const deck = resolveDeck({ tag, fileName, relativePath, fallbackDeck });
  const { cards: rawCards, warnings } = extractCards(fm.body);

  const baseName = String(fileName || '').replace(/\\/g, '/').split('/').pop();
  const sourceKey = sourceId || (kind === 'paste'
    ? `paste:${deck.deckId}`
    : `file:${deck.deckId}/${normalizeFileKey(baseName)}`);

  // Stable card ids: same source + same content => same id => progress survives re-import.
  const seen = new Set();
  const cards = rawCards.map((raw) => {
    const base = `${sourceKey}|${raw.front}|${raw.back}`;
    let id = `c_${hashString(base)}`;
    let occurrence = 2;
    while (seen.has(id)) {
      id = `c_${hashString(`${base}|${occurrence}`)}`;
      occurrence += 1;
    }
    seen.add(id);
    return { id, front: raw.front, back: raw.back, seed: raw.seed || null };
  });

  const displayName = name || (kind === 'paste' ? 'Pasted note' : baseName || 'Imported note');
  return {
    id: sourceKey,
    name: displayName,
    kind,
    deckId: deck.deckId,
    labels: deck.labels,
    deckSource: deck.source,
    detectedTag: tag || null,
    cards,
    warnings,
  };
}

/** A tiny built-in deck so someone can try Lumen before importing their vault. */
export function createSampleSource() {
  const markdown = `What does the **SM-2** algorithm decide?
?
It decides **when to show a card again**, based on your rating and the card's *ease factor*.

Photosynthesis :: The process by which plants convert light energy into chemical energy.

Differentiate $x^3$ with respect to $x$.
?
$$\\frac{d}{dx}x^3 = 3x^2$$

What are the four color ratings in a review session?
?
**Red — Forgot** (complete blank), **Orange — Hard** (barely knew it), **Yellow — Almost** (minor error), **Green — Perfect** (recalled fully). The colors are ordered from hardest to easiest.

Complete Euler's identity:
?
$$e^{i\\pi} + 1 = 0$$

Which tag prefix marks an Obsidian deck?
?
A tag beginning with \`#flashcards/\`, for example \`#flashcards/Biology/Cells\`.

What happens when you rate a card **Red**?
?
It leaves the current session and is scheduled for the **next Morning Session**. Red never goes to Evening: Evening only reviews cards you already know (Orange, Yellow, Green).

What are the starting intervals for Orange, Yellow, and Green?
?
**1 day**, **2 days**, and **4 days**, after which the card is known and reviewed in Evening when due. Intervals then grow from its ease factor and consecutive Greens — and from the tuning you set for its deck.`;

  return parseSource({
    text: markdown,
    kind: 'sample',
    fallbackDeck: 'Lumen / Sample Deck',
    sourceId: 'sample:lumen-basics',
    name: 'Lumen sample deck',
  });
}

/* -------------------------------------------------------------------------- */
/* Daily schedule import (JSON or plain text)                                 */
/* -------------------------------------------------------------------------- */

function buildResolutionIndex(decks, cards) {
  const deckList = [...decks.values()];
  const exactIds = new Map(deckList.map((d) => [d.id, d.id]));
  const fullDisplay = new Map();
  const leafNames = new Map();

  const add = (map, key, id) => {
    const k = matchKey(key);
    if (!k) return;
    if (!map.has(k)) map.set(k, new Set());
    map.get(k).add(id);
  };

  for (const deck of deckList) {
    add(fullDisplay, deck.id, deck.id);
    add(fullDisplay, deck.labels.join(' / '), deck.id);
    add(fullDisplay, deck.labels.join('/'), deck.id);
    add(fullDisplay, deck.labels.join(' > '), deck.id);
    add(leafNames, deck.name, deck.id);
  }

  const cardById = new Map(cards.map((c) => [c.id, c]));
  const cardFronts = new Map();
  const addCard = (map, key, id) => {
    const k = matchKey(key);
    if (!k) return;
    if (!map.has(k)) map.set(k, []);
    if (!map.get(k).includes(id)) map.get(k).push(id);
  };
  for (const card of cards) addCard(cardFronts, card.front, card.id);

  const cleanToken = (value) => String(value || '').trim().replace(/^["']|["']$/g, '').trim();

  function resolveDeck(value) {
    const token = cleanToken(value);
    if (!token) return { error: 'Empty deck reference.' };
    // 1. Prefer a literal id match (case-insensitive).
    const lower = token.toLowerCase();
    for (const deck of deckList) {
      if (deck.id.toLowerCase() === lower) return { id: deck.id };
    }
    const key = matchKey(token);
    const full = fullDisplay.get(key);
    if (full && full.size === 1) return { id: [...full][0] };
    const leaf = leafNames.get(key);
    if (leaf && leaf.size === 1) return { id: [...leaf][0] };
    const combined = new Set([...(full || []), ...(leaf || [])]);
    if (combined.size > 1) return { error: `deck "${token}" is ambiguous (${combined.size} matches)` };
    return { error: `deck "${token}" was not found` };
  }

  function resolveCard(value) {
    const token = cleanToken(value);
    if (!token) return { error: 'Empty card reference.' };
    if (cardById.has(token)) return { id: token };
    const key = matchKey(token);
    let ids = cardFronts.get(key) || [];
    if (!ids.length && key.length >= 4) {
      // Unique front-text substring fallback: convenient for short schedules.
      ids = cards.filter((c) => matchKey(c.front).includes(key)).map((c) => c.id);
    }
    if (ids.length === 1) return { id: ids[0] };
    if (ids.length > 1) return { error: `card "${token}" is ambiguous (${ids.length} matches)` };
    return { error: `card "${token}" was not found` };
  }

  return { resolveDeck, resolveCard };
}

/**
 * Parse a JSON or plain-text schedule into { morning:{decks,cards}, evening:{decks,cards} }.
 *
 * JSON:
 *   { "morning": { "decks": ["..."], "cards": ["..."] }, "evening": ["..."] }
 *   (a queue may also be a plain array of deck references)
 *
 * Text:
 *   Morning:
 *   - Analysis II
 *   - Physics II / 02 Gauss
 *   - card: What is entropy?
 *   Evening:
 *   - STM
 */
export function parseScheduleInput(input, decks, cards) {
  const text = String(input ?? '').trim();
  const empty = () => ({ morning: { decks: [], cards: [] }, evening: { decks: [], cards: [] } });
  const schedule = empty();
  const errors = [];

  if (!text) return { ok: false, schedule, errors: ['Paste a schedule first.'] };

  const { resolveDeck, resolveCard } = buildResolutionIndex(decks, cards);

  const isJson = text.startsWith('{') || text.startsWith('[');
  if (isJson) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      return { ok: false, schedule, errors: [`Invalid JSON: ${err.message}`] };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, schedule, errors: ['JSON must be an object with "morning" and/or "evening".'] };
    }
    const hasQueue = ['morning', 'evening'].some((q) => q in data);
    if (!hasQueue) return { ok: false, schedule, errors: ['JSON needs a "morning" and/or "evening" key.'] };

    for (const queue of ['morning', 'evening']) {
      if (!(queue in data) || data[queue] == null) continue;
      const raw = data[queue];
      let deckRefs = [];
      let cardRefs = [];
      if (Array.isArray(raw)) {
        deckRefs = raw;
      } else if (typeof raw === 'object') {
        deckRefs = Array.isArray(raw.decks) ? raw.decks : [];
        cardRefs = Array.isArray(raw.cards) ? raw.cards : [];
      } else {
        errors.push(`${queue}: expected a list or an object with decks/cards.`);
        continue;
      }
      for (const ref of deckRefs) {
        const res = resolveDeck(ref);
        if (res.error) errors.push(`${queue}: ${res.error}`);
        else if (!schedule[queue].decks.includes(res.id)) schedule[queue].decks.push(res.id);
      }
      for (const ref of cardRefs) {
        const res = resolveCard(ref);
        if (res.error) errors.push(`${queue}: ${res.error}`);
        else if (!schedule[queue].cards.includes(res.id)) schedule[queue].cards.push(res.id);
      }
    }
  } else {
    let section = null;
    const lines = text.split('\n');
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) continue;

      const heading = /^(morning|evening)(?:\s+(?:queue|session))?\s*:?\s*(.*)$/i.exec(trimmed);
      if (heading) {
        section = heading[1].toLowerCase();
        const rest = heading[2].trim();
        if (rest) {
          const cardRest = /^(?:card|front)\s*:\s*(.+)$/i.exec(rest);
          if (cardRest) {
            const res = resolveCard(cardRest[1]);
            if (res.error) errors.push(`${section}: ${res.error}`);
            else if (!schedule[section].cards.includes(res.id)) schedule[section].cards.push(res.id);
          } else {
            const res = resolveDeck(rest);
            if (res.error) errors.push(`${section}: ${res.error}`);
            else if (!schedule[section].decks.includes(res.id)) schedule[section].decks.push(res.id);
          }
        }
        continue;
      }

      if (!section) {
        errors.push(`Put "${trimmed.slice(0, 32)}" under a "Morning:" or "Evening:" heading.`);
        continue;
      }

      let item = trimmed.replace(/^[-*•]\s*/, '').replace(/^\[[ xX]\]\s*/, '').trim();
      if (!item) continue;
      const cardRef = /^(?:card|front)\s*:\s*(.+)$/i.exec(item);
      if (cardRef) {
        const res = resolveCard(cardRef[1]);
        if (res.error) errors.push(`${section}: ${res.error}`);
        else if (!schedule[section].cards.includes(res.id)) schedule[section].cards.push(res.id);
      } else {
        const res = resolveDeck(item);
        if (res.error) errors.push(`${section}: ${res.error}`);
        else if (!schedule[section].decks.includes(res.id)) schedule[section].decks.push(res.id);
      }
    }
    if (!section && !errors.length) errors.push('Start with "Morning:" or "Evening:".');
  }

  const total = ['morning', 'evening'].reduce((n, q) => n + schedule[q].decks.length + schedule[q].cards.length, 0);
  if (!errors.length && total === 0) errors.push('No decks or cards were found in that schedule.');

  return { ok: errors.length === 0, schedule, errors };
}
