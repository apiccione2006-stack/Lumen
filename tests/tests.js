/**
 * tests/tests.js — zero-dependency browser test runner.
 * Run by serving the app folder and opening /tests/test.html.
 * Fixture checks are skipped automatically if tests/fixtures is absent.
 */

import * as sched from '../js/scheduler.js';
import * as parser from '../js/parser.js';
import * as md from '../js/markdown.js';
import { mergeStates, stableStringify } from '../js/merge.js';
import { parseRepoInput, normalizeToken, normalizeSyncConfig, toBase64Utf8, fromBase64Utf8 } from '../js/github.js';
import { buildMonthCells, getDayCards, shiftMonthKey, summarizeHistory } from '../js/calendarModel.js';
import { buildExtrasIcs } from '../js/calendarExport.js';
import { assessExamLoad, computeExamDates, examDaysRemaining } from '../js/examModel.js';
import { cleanAnkiField, parseDelimitedCards, parseDelimitedRows } from '../js/importers.js';
import { buildForecast, countNewIntroduced, forecastWindow, masteryCounts, summarizeLog } from '../js/statsModel.js';
import { nextOccurrence } from '../js/reminders.js';
import { buildMorningSubjectTree, hasSelectedDescendant, isScopeCoveredByAncestor, toggleScopeSelection } from '../js/morningPicker.js';
import { DIFFICULTY_PRESETS, difficultyPreset, matchDifficulty } from '../js/tuningPresets.js';

const results = [];
let group = 'General';

function section(name) { group = name; }
function record(name, status, error = '') { results.push({ group, name, status, error }); }
function eq(actual, expected, label = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label ? `${label}: ` : ''}expected ${e}, got ${a}`);
}
function ok(value, label = 'assertion failed') { if (!value) throw new Error(label); }
function includes(haystack, needle, label = '') { if (!String(haystack).includes(needle)) throw new Error(`${label || 'missing substring'}: ${needle}`); }
function excludes(haystack, needle, label = '') { if (String(haystack).includes(needle)) throw new Error(`${label || 'unexpected substring'}: ${needle}`); }
function test(name, fn) {
  try { fn(); record(name, 'pass'); }
  catch (err) { record(name, 'fail', err && err.message ? err.message : String(err)); }
}
async function testAsync(name, fn) {
  try { await fn(); record(name, 'pass'); }
  catch (err) { record(name, 'fail', err && err.message ? err.message : String(err)); }
}

const TODAY = '2026-12-18';
const MORNING = new Date(2026, 11, 18, 8, 0);
const EVENING = new Date(2026, 11, 18, 20, 0);
const ctxM = { today: TODAY, now: MORNING, sessionKind: 'morning' };
const ctxE = { today: TODAY, now: EVENING, sessionKind: 'evening' };
const fresh = () => sched.newSrs(TODAY);

/* ============================== scheduler ================================ */

section('Scheduler · dates & seeds');
test('calendar day arithmetic', () => {
  eq(sched.addDays('2026-12-31', 1), '2027-01-01');
  eq(sched.addDays('2026-03-01', -1), '2026-02-28');
  eq(sched.daysBetween('2026-12-18', '2026-12-22'), 4);
  ok(sched.isValidDayKey('2026-02-29') === false, '2026 is not a leap year');
  ok(sched.isValidDayKey('2028-02-29') === true, '2028 is a leap year');
});

test('new card seeds: Orange 1, Yellow 2, Green 4', () => {
  const o = sched.simulateReview(fresh(), 'orange', ctxM);
  const y = sched.simulateReview(fresh(), 'yellow', ctxM);
  const g = sched.simulateReview(fresh(), 'green', ctxM);
  eq([o.interval, o.due], [1, '2026-12-19']);
  eq([y.interval, y.due], [2, '2026-12-20']);
  eq([g.interval, g.due], [4, '2026-12-22']);
  eq([o.reviews, y.reviews, g.reviews], [1, 1, 1]);
  eq([o.pendingQueue, y.pendingQueue, g.pendingQueue], [null, null, null]);
});

test('ease after first ratings', () => {
  eq(sched.simulateReview(fresh(), 'orange', ctxM).ease, 2.38);
  eq(sched.simulateReview(fresh(), 'yellow', ctxM).ease, 2.5);
  eq(sched.simulateReview(fresh(), 'green', ctxM).ease, 2.58);
  eq(sched.simulateReview(fresh(), 'red', ctxM).ease, 2.3);
});

section('Scheduler · Red → next Morning rules');
test('Red in Morning → tomorrow morning retry (never Evening)', () => {
  const r = sched.simulateReview(fresh(), 'red', ctxM);
  eq([r.due, r.pendingQueue, r.interval, r.reps, r.greenStreak], ['2026-12-19', 'morning', 0, 0, 0]);
  eq([r.reviews, r.lapses, r.lastRating], [1, 1, 'red']);
});

test('Red in Evening → tomorrow morning (not tomorrow evening)', () => {
  const r = sched.simulateReview(fresh(), 'red', ctxE);
  eq([r.due, r.pendingQueue, r.lastRating], ['2026-12-19', 'morning', 'red']);
});

test('Red in a deck/custom session always targets tomorrow morning regardless of clock', () => {
  const early = sched.simulateReview(fresh(), 'red', { today: TODAY, now: new Date(2026, 11, 18, 6, 0), sessionKind: 'decks' });
  const late = sched.simulateReview(fresh(), 'red', { today: TODAY, now: new Date(2026, 11, 18, 23, 0), sessionKind: 'decks' });
  eq([early.due, early.pendingQueue], ['2026-12-19', 'morning']);
  eq([late.due, late.pendingQueue], ['2026-12-19', 'morning']);
});

test('first non-red review after Red starts again from 1 / 2 / 4 and clears the push', () => {
  const lapsed = sched.simulateReview(sched.simulateReview(fresh(), 'green', ctxM), 'red', ctxM);
  const o = sched.simulateReview(lapsed, 'orange', ctxM);
  const y = sched.simulateReview(lapsed, 'yellow', ctxE);
  const g = sched.simulateReview(lapsed, 'green', ctxE);
  eq([o.interval, y.interval, g.interval], [1, 2, 4]);
  eq([o.pendingQueue, y.pendingQueue, g.pendingQueue], [null, null, null]);
  eq(g.due, '2026-12-22');
});

test('Red resets streak and lowers ease (clamped at 1.3)', () => {
  let s = fresh();
  for (let i = 0; i < 5; i++) s = sched.simulateReview(s, 'green', ctxM);
  const beforeGreen = s.greenStreak;
  let r = sched.simulateReview(s, 'red', ctxM);
  eq([beforeGreen, r.greenStreak, r.reps], [5, 0, 0]);
  let low = sched.newSrs(TODAY);
  low.ease = 1.35;
  eq(sched.simulateReview(low, 'red', ctxM).ease, 1.3);
});

section('Scheduler · evolving intervals');
test('consecutive Greens grow progressively and cap at 365 days', () => {
  let s = fresh();
  const intervals = [];
  for (let i = 0; i < 6; i++) { s = sched.simulateReview(s, 'green', ctxM); intervals.push(s.interval); }
  eq(intervals, [4, 12, 41, 157, 365, 365]);
  eq(s.greenStreak, 6);
});

test('repeated Yellows grow about ×2.1 without changing ease', () => {
  let s = fresh();
  const intervals = [];
  for (let i = 0; i < 6; i++) { s = sched.simulateReview(s, 'yellow', ctxM); intervals.push(s.interval); }
  eq(intervals, [2, 4, 9, 19, 40, 85]);
  eq(s.ease, 2.5);
});

test('repeated Oranges grow slowly and ease falls', () => {
  let s = fresh();
  const intervals = [];
  for (let i = 0; i < 6; i++) { s = sched.simulateReview(s, 'orange', ctxM); intervals.push(s.interval); }
  eq(intervals, [1, 2, 3, 4, 5, 6]);
  eq(s.ease, 1.78);
});

test('non-Green resets the consecutive-Green streak', () => {
  let s = fresh();
  s = sched.simulateReview(s, 'green', ctxM); // 4, streak 1
  s = sched.simulateReview(s, 'green', ctxM); // 12, streak 2
  s = sched.simulateReview(s, 'yellow', ctxM); // reset streak, ease 2.66 → 12 × 2.66 × .85 = 27.1 → 27
  eq([s.interval, s.greenStreak], [27, 0]);
  s = sched.simulateReview(s, 'green', ctxM); // nextEase 2.74, bonus 1.0 → 27 × 2.74 = 73.98 → 74
  eq([s.interval, s.greenStreak], [74, 1]);
});

test('ease is clamped to 3.0 after many Greens', () => {
  let s = fresh();
  for (let i = 0; i < 15; i++) s = sched.simulateReview(s, 'green', ctxM);
  eq(s.ease, 3);
});

section('Scheduler · deck tuning & previews');
test('slower tuning (0.75×, max 90) produces [4, 9, 23, 66, 90, 90]', () => {
  const ctx = { ...ctxM, tuning: { easeMultiplier: 0.75, maxInterval: 90 } };
  let s = fresh(); const out = [];
  for (let i = 0; i < 6; i++) { s = sched.simulateReview(s, 'green', ctx); out.push(s.interval); }
  eq(out, [4, 9, 23, 66, 90, 90]);
});

test('faster tuning (1.25×, max 365) produces [4, 15, 64, 307, 365]', () => {
  const ctx = { ...ctxM, tuning: { easeMultiplier: 1.25, maxInterval: 365 } };
  let s = fresh(); const out = [];
  for (let i = 0; i < 5; i++) { s = sched.simulateReview(s, 'green', ctx); out.push(s.interval); }
  eq(out, [4, 15, 64, 307, 365]);
});

test('tuning does not change the fixed seed intervals', () => {
  const ctx = { ...ctxM, tuning: { easeMultiplier: 0.5, maxInterval: 30 } };
  eq(sched.simulateReview(fresh(), 'orange', ctx).interval, 1);
  eq(sched.simulateReview(fresh(), 'yellow', ctx).interval, 2);
  eq(sched.simulateReview(fresh(), 'green', ctx).interval, 4);
});

test('preview labels are the same in every session: Red = Tomorrow morning, seeds 1 / 2 / 4 days', () => {
  const expected = { red: 'Tomorrow morning', orange: '1 day', yellow: '2 days', green: '4 days' };
  eq(sched.previewIntervals(fresh(), ctxM), expected);
  eq(sched.previewIntervals(fresh(), ctxE), expected);
  eq(sched.previewIntervals(fresh(), { today: TODAY, now: EVENING, sessionKind: 'decks' }), expected);
});

test('previews evolve with the card and with tuning', () => {
  let s = fresh();
  s = sched.simulateReview(s, 'green', ctxM); // 4 days, ease 2.58, streak 1
  const p = sched.previewIntervals(s, ctxM);
  eq([p.orange, p.yellow, p.green], ['5 days', '9 days', '12 days']);
  const slow = sched.previewIntervals(s, { ...ctxM, tuning: { easeMultiplier: 0.75, maxInterval: 90 } });
  eq(slow.green, '9 days');
});

/* ================================ parser ================================= */

function sampleNote() {
  return `---
course: Test
tags: [flashcards/Bio/Cells]
cards: 4
---
# Cells

#flashcards/Bio/Cells

What is the powerhouse of the cell?
?
The **mitochondrion**.
<!--SR:!2026-12-19,3,250-->

Photosynthesis :: Plants convert light energy into chemical energy.

Inline math is protected :: The value $a::b$ stays inside math and \`x::y\` inside code.

A card with a fenced block:
?
\`\`\`
question::not a card
\`\`\`
<!--SR:!2026-12-20,0,230-->
`;
}

section('Parser · Obsidian Markdown');
test('frontmatter tag + Q/A + :: cards, SR comments stripped, seeds parsed', () => {
  const src = parser.parseSource({ text: sampleNote(), fileName: 'Cells.md', kind: 'file' });
  eq(src.deckId, 'bio/cells');
  eq(src.labels, ['Bio', 'Cells']);
  eq(src.cards.length, 4);
  eq(src.cards[0].front, 'What is the powerhouse of the cell?');
  eq(src.cards[0].back, 'The **mitochondrion**.');
  eq(src.cards[0].seed, { due: '2026-12-19', interval: 3, ease: 250 });
  eq(src.cards[1].front, 'Photosynthesis');
  eq(src.cards[1].seed, null);
  includes(src.cards[2].back, '$a::b$');
  includes(src.cards[2].back, '`x::y`');
  eq(src.cards[3].seed, { due: '2026-12-20', interval: 0, ease: 230 });
  excludes(src.cards[0].back, '<!--SR', 'SR comments must be removed');
});

test('inline :: cards keep same-line SR seeds and strip comments', () => {
  const text = 'A1 :: B1 <!--SR:!2026-12-19,2,250-->\n\nA2 :: B2 <!--SR:!2026-12-20,0,230-->\n\nA3 :: B3';
  const src = parser.parseSource({ text, fileName: 'Inline.md', fallbackDeck: 'X' });
  eq(src.cards.length, 3);
  eq(src.cards[0].front, 'A1');
  eq(src.cards[0].back, 'B1');
  eq(src.cards[0].seed, { due: '2026-12-19', interval: 2, ease: 250 });
  eq(src.cards[1].seed, { due: '2026-12-20', interval: 0, ease: 230 });
  eq(src.cards[2].seed, null);
  excludes(src.cards.map((c) => `${c.front}${c.back}`).join(' '), '<!--SR', 'SR comments must be removed');
});

test('inline :: card with a standalone following SR comment keeps the seed', () => {
  const src = parser.parseSource({ text: 'Only front :: Only back\n<!--SR:!2026-12-21,1,240-->', fileName: 'Solo.md', fallbackDeck: 'X' });
  eq(src.cards.length, 1);
  eq(src.cards[0].back, 'Only back');
  eq(src.cards[0].seed, { due: '2026-12-21', interval: 1, ease: 240 });
});

test('inline deck tag on its own line (no frontmatter)', () => {
  const src = parser.parseSource({ text: '#flashcards/Physics/Waves\n\nFrequency :: Number of cycles per second.\n', fileName: 'waves.md' });
  eq(src.deckId, 'physics/waves');
  eq(src.cards.length, 1);
});

test('folder fallback + filename leaf when no tag exists', () => {
  const src = parser.parseSource({ text: 'Capitals :: Rome is the capital of Italy.\n', fileName: 'Geo.md', relativePath: 'Vault/History/Geo.md' });
  eq(src.labels, ['Vault', 'History', 'Geo']);
  eq(src.deckId, 'vault/history/geo');
  const plain = parser.parseSource({ text: 'A :: B\n', fileName: 'Standalone.md' });
  eq(plain.labels, ['Imported', 'Standalone']);
});

test('pasted note uses fallback deck when no tag is present', () => {
  const src = parser.parseSource({ text: 'Q1 :: A1\nQ2 :: A2', kind: 'paste', fallbackDeck: 'Biology / Cells' });
  eq(src.deckId, 'biology/cells');
  eq(src.cards.length, 2);
});

test('stable ids: same content → same id; different source → different id', () => {
  const a1 = parser.parseSource({ text: sampleNote(), fileName: 'Cells.md' });
  const a2 = parser.parseSource({ text: sampleNote(), fileName: 'Cells.md' });
  const b = parser.parseSource({ text: sampleNote(), fileName: 'Other.md' });
  eq(a1.cards.map((c) => c.id), a2.cards.map((c) => c.id));
  ok(a1.cards[0].id !== b.cards[0].id, 'different files need different card ids');
});

test('hub notes with no cards return zero cards', () => {
  const hub = '# TMM — Flashcards\n\n> This note is a hub only. Use `Question::Answer` or a line with `?`.\n\n| Deck | File |\n|---|---|\n| flashcards/TMM/lecture-1 | [[01 Flashcards]] |\n';
  const src = parser.parseSource({ text: hub, fileName: 'TMM Flashcards.md' });
  eq(src.cards.length, 0);
});

test('single-line ? inside a URL or text is ignored; only a line with ? separates', () => {
  const src = parser.parseSource({ text: 'What is a question? It has a question mark on the same line.\n?\nAnswer.\n\nAnother:: card', fileName: 'x.md', fallbackDeck: 'X' });
  eq(src.cards.length, 2);
  eq(src.cards[0].front, 'What is a question? It has a question mark on the same line.');
});

test('multi-line front/back and duplicate cards get distinct ids', () => {
  const text = 'Line one of front\nline two of front\n?\nLine one of back\nline two of back\n\nDup :: Card\n\nDup :: Card';
  const src = parser.parseSource({ text, fileName: 'd.md', fallbackDeck: 'D' });
  eq(src.cards.length, 3);
  eq(src.cards[0].front, 'Line one of front\nline two of front');
  eq(src.cards[0].back, 'Line one of back\nline two of back');
  ok(src.cards[1].id !== src.cards[2].id, 'duplicate cards need distinct ids');
});

test('sample deck parses eight original cards', () => {
  const src = parser.createSampleSource();
  eq(src.cards.length, 8);
  eq(src.deckId, 'lumen/sample-deck');
  eq(src.id, 'sample:lumen-basics');
});

test('deck tag prettifier keeps acronyms and small words natural', () => {
  eq(parser.prettifyTagSegment('04-Partial-Derivatives-and-Differentiability'), '04 Partial Derivatives and Differentiability');
  eq(parser.prettifyTagSegment('physics-ii'), 'Physics II');
  eq(parser.prettifyTagSegment('FSM'), 'FSM');
  eq(parser.prettifyTagSegment('lecture-5'), 'Lecture 5');
});

/* ============================ schedule import ============================= */

section('Parser · daily schedule import');
const mockDecks = new Map([
  ['analysis-ii', { id: 'analysis-ii', name: 'Analysis II', labels: ['Analysis II'] }],
  ['analysis-ii/04-derivatives', { id: 'analysis-ii/04-derivatives', name: '04 Derivatives', labels: ['Analysis II', '04 Derivatives'] }],
  ['physics-ii', { id: 'physics-ii', name: 'Physics II', labels: ['Physics II'] }],
  ['physics-ii/02-gauss', { id: 'physics-ii/02-gauss', name: '02 Gauss', labels: ['Physics II', '02 Gauss'] }],
  ['analysis-ii/02-gauss', { id: 'analysis-ii/02-gauss', name: '02 Gauss', labels: ['Analysis II', '02 Gauss'] }],
]);
const mockCards = [
  { id: 'c1', front: 'What is entropy?', back: 'A measure of disorder.' },
  { id: 'c2', front: 'State Gauss’s law', back: 'Flux equals enclosed charge over epsilon.' },
];

test('plain-text schedule resolves full paths, courses and cards', () => {
  const text = 'Morning:\n- Analysis II\n- card: What is entropy?\nEvening:\n- Physics II / 02 Gauss';
  const res = parser.parseScheduleInput(text, mockDecks, mockCards);
  ok(res.ok, res.errors.join('; '));
  eq(res.schedule.morning.decks, ['analysis-ii']);
  eq(res.schedule.morning.cards, ['c1']);
  eq(res.schedule.evening.decks, ['physics-ii/02-gauss']);
});

test('JSON schedule accepts arrays and objects, resolves ids/names/card ids', () => {
  const input = JSON.stringify({
    morning: { decks: ['analysis-ii/04-derivatives', 'physics-ii'], cards: ['c2'] },
    evening: ['Physics II'],
  });
  const res = parser.parseScheduleInput(input, mockDecks, mockCards);
  ok(res.ok, res.errors.join('; '));
  eq(res.schedule.morning.decks, ['analysis-ii/04-derivatives', 'physics-ii']);
  eq(res.schedule.morning.cards, ['c2']);
  eq(res.schedule.evening.decks, ['physics-ii']);
});

test('ambiguous leaf names and unknown references produce clear errors', () => {
  const res = parser.parseScheduleInput('Morning:\n- 02 Gauss\n- Nope\nEvening:\n- card: Missing', mockDecks, mockCards);
  ok(!res.ok);
  ok(res.errors.some((e) => e.includes('ambiguous')), 'expected ambiguous error');
  ok(res.errors.some((e) => e.includes('Nope') && e.includes('not found')), 'expected Nope not found');
  ok(res.errors.some((e) => e.includes('Missing') && e.includes('not found')), 'expected Missing not found');
});

test('invalid JSON, missing headings and empty schedules are rejected', () => {
  ok(!parser.parseScheduleInput('{nope', mockDecks, mockCards).ok);
  ok(!parser.parseScheduleInput('Analysis II', mockDecks, mockCards).ok);
  ok(!parser.parseScheduleInput('Morning:\nEvening:', mockDecks, mockCards).ok);
});

/* ================================ markdown =============================== */

section('Markdown · formatting, math & safety');
test('bold, italic, highlight, strike and inline code', () => {
  const html = md.renderMarkdown('**Bold** and *italic* and ==mark== and ~~strike~~ and `x < y`.');
  includes(html, '<strong>Bold</strong>');
  includes(html, '<em>italic</em>');
  includes(html, '<mark>mark</mark>');
  includes(html, '<del>strike</del>');
  includes(html, '<code class="md-code-inline">x &lt; y</code>');
});

test('KaTeX renders $…$, $$…$$, \\(…\\) and \\[…\\] locally', () => {
  const html = md.renderMarkdown('Inline $a^2+b^2=c^2$ and \\(x+y\\).\n\n$$\\frac{a}{b}$$\n\n\\[z = 1\\]');
  ok((html.match(/class="katex"/g) || []).length >= 4, 'expected at least four KaTeX renders');
  includes(html, 'math-block');
  excludes(html, 'katex-error', 'no KaTeX parse errors expected');
});

test('tables, nested lists, blockquotes and headings', () => {
  const html = md.renderMarkdown('# Title\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n\n1. First\n2. Second\n   - nested\n\n> quoted **text**');
  includes(html, '<h2>Title</h2>');
  includes(html, '<table>');
  includes(html, 'text-align:right');
  includes(html, '<ol>');
  includes(html, '<ul><li>nested</li></ul>');
  includes(html, '<blockquote>');
});

test('Obsidian links, attachments and embeds', () => {
  const html = md.renderMarkdown('See [[04 Derivatives#Gradient|the gradient]] and ![[diagram.png]].');
  includes(html, 'md-wikilink');
  includes(html, 'the gradient');
  includes(html, 'md-attachment');
  includes(html, 'diagram.png');
});

test('fenced code keeps Markdown and math literal', () => {
  const html = md.renderMarkdown('```js\nconst x = $a$ * b; // **not bold**\n```');
  includes(html, 'class="language-js"');
  includes(html, 'const x = $a$ * b; // **not bold**');
  excludes(html, '<strong>');
  excludes(html, 'class="katex"');
});

test('raw HTML and script injection are escaped, unsafe links neutralized', () => {
  const evil = 'Hi <img src=x onerror=alert(1)> <script>alert(2)<\/script> [x](javascript:alert(3)) <https://ok.example/a>';
  const html = md.renderMarkdown(evil);
  excludes(html, '<img src=x');
  excludes(html, '<script');
  excludes(html, 'href="javascript:');
  includes(html, '&lt;script&gt;');
  includes(html, 'href="https://ok.example/a"');
});

test('inline SVG is kept but active content is stripped', () => {
  const raw = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60" onload="alert(1)"><script>alert(2)<\/script><circle cx="10" cy="10" r="5" fill="#ff0000" onclick="alert(3)"/><a href="javascript:alert(4)"><text x="1" y="1">ok</text></a><foreignObject><body xmlns="http://www.w3.org/1999/xhtml">bad</body></foreignObject></svg>';
  const html = md.renderMarkdown(raw);
  includes(html, 'md-svg');
  includes(html, '<circle');
  includes(html, 'fill="#ff0000"');
  excludes(html, 'onload');
  excludes(html, 'onclick');
  excludes(html, '<script');
  excludes(html, 'javascript:');
  excludes(html, 'foreignObject');
  excludes(html, 'foreignobject');
});

test('plainText strips formatting and marks math/attachments', () => {
  const plain = md.plainText('**Bold** question with $x^2$ and ![[img.png]]\n\n- second line');
  eq(plain, 'Bold question with [math] and [attachment] second line');
});

/* ============================= live fixtures ============================= */

test('re-importing identical Markdown produces identical card ids', () => {
  const a = parser.parseSource({ text: sampleNote(), fileName: 'Cells.md' });
  const b = parser.parseSource({ text: sampleNote(), fileName: 'Cells.md' });
  eq(a.cards.map((c) => c.id), b.cards.map((c) => c.id));
});

section('Parser · real Obsidian notes (optional fixtures)');
const FIXTURES = [
  ['a04.md', 'Flashcards 04 Partial Derivatives and Differentiability.md', 'analysis-ii/04-partial-derivatives-and-differentiability', 20, 20],
  ['fsm05.md', 'FSM Cards 05 - Internal Actions Diagrams.md', 'fsm/05-internal-actions-diagrams', 11, 2],
  ['p02.md', "Flashcards 02 - Electric Flux and Gauss's Law.md", 'physics-ii/02-gauss', 13, 13],
  ['stm00.md', 'Flashcards 00 - Introduction.md', 'stm/00-introduction', 5, 5],
  ['tmm05.md', '05 Flashcards.md', 'tmm/lecture-5', 10, 0],
];
let fixturesAvailable = true;
try {
  const probe = await fetch('./fixtures/a04.md');
  fixturesAvailable = probe.ok;
} catch (err) {
  fixturesAvailable = false;
}
if (!fixturesAvailable) {
  section('Parser · real Obsidian notes (fixtures not bundled)');
  record('live fixture checks skipped — tests/fixtures was not shipped', 'skip');
} else {
  const parsed = [];
  for (const [local, name, deckId, count, seeded] of FIXTURES) {
    await testAsync(`fixture ${local}: ${count} cards, ${seeded} SR-seeded, deck ${deckId}`, async () => {
      const text = await (await fetch(`./fixtures/${local}`)).text();
      const src = parser.parseSource({ text, fileName: name, kind: 'file' });
      parsed.push(src);
      eq(src.cards.length, count, 'card count');
      eq(src.deckId, deckId, 'deck id');
      eq(src.cards.filter((c) => c.seed).length, seeded, 'seeded cards');
    });
  }
  test('fixture card backs render without KaTeX errors or throws', () => {
    let errors = [];
    let rendered = 0;
    let sawSvg = false;
    for (const src of parsed) {
      for (const c of src.cards) {
        for (const side of [c.front, c.back]) {
          try {
            const html = md.renderMarkdown(side);
            rendered += 1;
            if (html.includes('katex-error')) errors.push(c.front.slice(0, 50));
            if (html.includes('<svg') && html.includes('md-svg')) sawSvg = true;
          } catch (err) { errors.push(`${c.front.slice(0, 30)}: ${err.message}`); }
        }
      }
    }
    ok(rendered >= 100, `expected at least 100 rendered sides, got ${rendered}`);
    eq(errors.slice(0, 5), [], 'KaTeX/render errors');
    ok(sawSvg, 'expected the Analysis II SVG diagram to render');
  });
}

/* ============================ cloud sync helpers ========================= */

section('Cloud sync · pure merge logic');
const T = 1800000000000;
const iso = (ms) => new Date(ms).toISOString();
function makeSrs(over = {}) {
  return {
    due: '2026-12-20', interval: 4, ease: 2.58, reps: 1, reviews: 1, lapses: 0,
    greenStreak: 1, pendingQueue: null, lastReview: '2026-12-18', lastRating: 'green',
    updatedAt: 0, ...over,
  };
}
function makeCard(id = 'c1', over = {}) {
  return {
    id, sourceId: 'file:deck/note', deckId: 'deck', front: 'Question', back: 'Answer',
    createdAt: iso(T - 100000), srs: makeSrs(), ...over,
  };
}
function makeState(over = {}) {
  const meta = { library: T, tuning: T, schedule: T, theme: T, progressResetAt: 0, libraryResetAt: 0, ...(over.meta || {}) };
  const mergedOver = { ...over };
  delete mergedOver.meta;
  return {
    version: 2,
    settings: { theme: 'auto' },
    sources: [{ id: 'file:deck/note', name: 'Note.md', kind: 'file', deckId: 'deck', importedAt: iso(T - 100000), cardCount: 1 }],
    cards: [makeCard()],
    deckLabels: { deck: ['Deck'] },
    deckSettings: {},
    schedule: { morning: { decks: ['deck'], cards: [] }, evening: { decks: ['deck'], cards: [] } },
    reviewLog: [],
    extraPlans: [],
    examPlans: [],
    updatedAt: T,
    meta,
    tombstones: { cards: {}, sources: {} },
    ...mergedOver,
  };
}

test('identical states merge to an identical state', () => {
  const a = makeState();
  eq(stableStringify(mergeStates(a, a)), stableStringify(a));
});

test('cards are unioned and the newer per-card rating wins', () => {
  const local = makeState({
    updatedAt: T + 400,
    cards: [makeCard('c1', { srs: makeSrs({ updatedAt: T + 400, lastRating: 'green', due: '2026-12-22' }) })],
  });
  const remote = makeState({
    updatedAt: T + 500,
    meta: { library: T + 100 },
    sources: [
      { id: 'file:deck/note', name: 'Note.md', kind: 'file', deckId: 'deck', importedAt: iso(T - 100000), cardCount: 1 },
      { id: 'file:deck/note2', name: 'Note2.md', kind: 'file', deckId: 'deck', importedAt: iso(T + 100), cardCount: 1 },
    ],
    cards: [
      makeCard('c1', { srs: makeSrs({ updatedAt: T + 50, lastRating: 'yellow', due: '2026-12-20' }) }),
      makeCard('c2', { sourceId: 'file:deck/note2', createdAt: iso(T + 100), front: 'New Q', back: 'New A', srs: makeSrs({ updatedAt: T + 100 }) }),
    ],
  });
  const merged = mergeStates(local, remote);
  eq(merged.cards.map((c) => c.id), ['c1', 'c2']);
  eq(merged.cards.find((c) => c.id === 'c1').srs.lastRating, 'green');
  eq(merged.cards.find((c) => c.id === 'c1').srs.updatedAt, T + 400);
  eq(merged.sources.map((s) => s.id), ['file:deck/note', 'file:deck/note2']);
});

test('remote newer per-card rating beats local progress (phone → PC)', () => {
  const local = makeState({ updatedAt: T + 400, cards: [makeCard('c1', { srs: makeSrs({ updatedAt: T + 400, lastRating: 'green' }) })] });
  const remote = makeState({
    updatedAt: T + 900,
    cards: [makeCard('c1', { srs: makeSrs({ updatedAt: T + 900, lastRating: 'red', pendingQueue: 'evening', interval: 0, due: '2026-12-18' }) })],
  });
  const card = mergeStates(local, remote).cards[0];
  eq([card.srs.lastRating, card.srs.pendingQueue, card.srs.updatedAt], ['red', 'evening', T + 900]);
});

test('legacy cards without srs.updatedAt fall back to the more-reviewed state', () => {
  const local = makeState({ cards: [makeCard('c1', { srs: makeSrs({ updatedAt: 0, reviews: 1, due: '2026-12-20' }) })] });
  const remote = makeState({ cards: [makeCard('c1', { srs: makeSrs({ updatedAt: 0, reviews: 4, due: '2027-01-10' }) })] });
  eq(mergeStates(local, remote).cards[0].srs.reviews, 4);
});

test('tombstoned cards stay deleted; a newer re-import survives the old tombstone', () => {
  const localDeleted = makeState({
    updatedAt: T + 500,
    meta: { library: T + 500 },
    sources: [],
    cards: [],
    deckLabels: {},
    tombstones: { cards: { c1: T + 500 }, sources: {} },
  });
  const remote = makeState();
  eq(mergeStates(localDeleted, remote).cards.length, 0);

  const localReimported = makeState({
    updatedAt: T + 800,
    meta: { library: T + 800 },
    sources: [{ id: 'file:deck/note', name: 'Note.md', kind: 'file', deckId: 'deck', importedAt: iso(T + 800), cardCount: 1 }],
    cards: [makeCard('c1', { createdAt: iso(T + 800) })],
    tombstones: { cards: {}, sources: {} },
  });
  const remoteOldTombstone = makeState({ tombstones: { cards: { c1: T + 500 }, sources: {} } });
  const merged = mergeStates(localReimported, remoteOldTombstone);
  eq(merged.cards.map((c) => c.id), ['c1']);
  eq(merged.cards[0].createdAt, iso(T + 800));
});

test('source tombstone deletes its older cards on every device', () => {
  const local = makeState({
    meta: { library: T + 600 },
    sources: [],
    cards: [],
    deckLabels: {},
    tombstones: { cards: { c1: T + 600 }, sources: { 'file:deck/note': T + 600 } },
  });
  eq(mergeStates(local, makeState()).cards.length, 0);
});

test('libraryResetAt drops older remote cards but keeps imports made after the reset', () => {
  const localReset = makeState({
    updatedAt: T + 1000,
    meta: { library: T + 1000, libraryResetAt: T + 1000, progressResetAt: T + 1000 },
    sources: [],
    cards: [],
    deckLabels: {},
    tombstones: { cards: {}, sources: {} },
  });
  const remoteNew = makeState({
    updatedAt: T + 1500,
    meta: { library: T + 1500 },
    sources: [
      { id: 'file:deck/new', name: 'New.md', kind: 'file', deckId: 'deck', importedAt: iso(T + 1500), cardCount: 1 },
    ],
    cards: [
      makeCard('old', { createdAt: iso(T + 500) }),
      makeCard('new', { sourceId: 'file:deck/new', createdAt: iso(T + 1500), srs: makeSrs({ updatedAt: T + 1500 }) }),
    ],
  });
  const merged = mergeStates(localReset, remoteNew);
  eq(merged.cards.map((c) => c.id), ['new']);
  eq(merged.sources.map((s) => s.id), ['file:deck/new']);
});

test('schedule, tuning and theme resolve by their own timestamps independent of newer ratings', () => {
  const local = makeState({
    updatedAt: T + 5000, // newest overall (e.g. lots of phone ratings)
    meta: { library: T, schedule: T + 10, tuning: T + 10, theme: T + 10 },
    schedule: { morning: { decks: ['local-deck'], cards: [] }, evening: { decks: [], cards: [] } },
    deckSettings: { deck: { easeMultiplier: 1.1 } },
    settings: { theme: 'light' },
    cards: [makeCard('c1', { srs: makeSrs({ updatedAt: T + 5000 }) })],
  });
  const remote = makeState({
    updatedAt: T + 100,
    meta: { library: T + 2000, schedule: T + 2000, tuning: T + 2000, theme: T + 2000 },
    schedule: { morning: { decks: ['remote-deck'], cards: [] }, evening: { decks: ['deck'], cards: [] } },
    deckSettings: { deck: { easeMultiplier: 0.75, maxInterval: 90 } },
    settings: { theme: 'dark' },
  });
  const merged = mergeStates(local, remote);
  eq(merged.schedule.morning.decks, ['remote-deck']);
  eq(merged.schedule.evening.decks, ['deck']);
  eq(merged.deckSettings.deck, { easeMultiplier: 0.75, maxInterval: 90 });
  eq(merged.settings.theme, 'dark');
  eq(merged.meta.schedule, T + 2000);
  eq(merged.cards[0].srs.updatedAt, T + 5000); // card still comes from local
});

test('review log is unioned, cut by the latest progress reset and sorted by time', () => {
  const local = makeState({
    meta: { progressResetAt: T + 1000 },
    reviewLog: [
      { d: '2026-12-18', t: T + 500, r: 'green', c: 'old' },
      { d: '2026-12-18', t: T + 1500, r: 'green', c: 'c1' },
    ],
  });
  const remote = makeState({
    reviewLog: [
      { d: '2026-12-18', t: T + 500, r: 'green', c: 'old' },
      { d: '2026-12-18', t: T + 1200, r: 'orange', c: 'c2' },
      { d: '2026-12-18', t: T + 1500, r: 'green', c: 'c1' },
    ],
  });
  const merged = mergeStates(local, remote);
  eq(merged.meta.progressResetAt, T + 1000);
  eq(merged.reviewLog.map((e) => `${e.c}@${e.t}`), [`c2@${T + 1200}`, `c1@${T + 1500}`]);
});

test('stableStringify ignores object key order', () => {
  eq(stableStringify({ b: 1, a: { d: 4, c: [2, 1] } }), stableStringify({ a: { c: [2, 1], d: 4 }, b: 1 }));
});

section('Cloud sync · GitHub config helpers');
test('repository input accepts owner/repo and GitHub URLs', () => {
  eq(parseRepoInput('apiccione2006-stack/lumen-sync'), { owner: 'apiccione2006-stack', repo: 'lumen-sync' });
  eq(parseRepoInput('https://github.com/apiccione2006-stack/lumen-sync/'), { owner: 'apiccione2006-stack', repo: 'lumen-sync' });
  eq(parseRepoInput('https://github.com/apiccione2006-stack/lumen-sync.git'), { owner: 'apiccione2006-stack', repo: 'lumen-sync' });
  eq(parseRepoInput('just-a-name'), null);
  eq(parseRepoInput('owner/repo/extra'), null);
});

test('token and config normalization strips whitespace and validates branch', () => {
  eq(normalizeToken(' github_pat_abc123\n'), 'github_pat_abc123');
  const cfg = normalizeSyncConfig({ token: ' github_pat_x ', owner: 'me', repo: 'lumen-sync', branch: '' });
  eq(cfg, { token: 'github_pat_x', owner: 'me', repo: 'lumen-sync', branch: 'main', path: 'lumen-sync.json' });
  eq(normalizeSyncConfig({ token: 'x', owner: 'me', repo: 'r', branch: 'bad branch' }), null);
});

/* =============================== calendar ================================ */

section('Calendar — history & extra plans');

test('month helpers shift across years and build a Monday-first grid', () => {
  eq(shiftMonthKey('2026-12', 1), '2027-01');
  eq(shiftMonthKey('2026-01', -1), '2025-12');
  const cells = buildMonthCells('2026-12', '2026-12-18');
  eq(cells.length, 35); // Dec 2026 starts on Tuesday: 1 pad + 31 days = 32 → 5 rows
  eq(cells[0], null);
  eq(cells[1].dayKey, '2026-12-01');
  eq(cells[1].isToday, false);
  eq(cells[18].dayKey, '2026-12-18');
  eq(cells[18].isToday, true);
  eq(cells[18].isFuture, false);
  eq(cells[19].dayKey, '2026-12-19');
  eq(cells[19].isFuture, true);
});

test('history aggregation counts reviews, unique cards and ratings per day', () => {
  const log = [
    { d: '2026-12-17', t: 1, r: 'green', c: 'c1' },
    { d: '2026-12-18', t: 2, r: 'red', c: 'c1' },
    { d: '2026-12-18', t: 3, r: 'yellow', c: 'c2' },
    { d: '2026-12-18', t: 4, r: 'yellow', c: 'c1' },
    { d: '2026-12-18', t: 5, r: 'green', c: 'c3' },
  ];
  const days = summarizeHistory(log);
  eq(days['2026-12-17'], { total: 1, unique: 1, ratings: { red: 0, orange: 0, yellow: 0, green: 1 } });
  eq(days['2026-12-18'], { total: 4, unique: 3, ratings: { red: 1, orange: 0, yellow: 2, green: 1 } });
  const cards = getDayCards(log, '2026-12-18');
  eq(cards.map((c) => [c.id, c.count, c.lastRating]), [['c3', 1, 'green'], ['c1', 2, 'yellow'], ['c2', 1, 'yellow']]);
});

test('mergeStates unions extra plans, keeps newest edits and deleted tombstones', () => {
  const local = makeState({
    updatedAt: T + 200,
    extraPlans: [
      { id: 'p1', date: '2026-12-20', mode: 'all', deckId: 'deck', createdAt: T, updatedAt: T + 100, doneAt: null, deletedAt: 0 },
      { id: 'p2', date: '2026-12-21', mode: 'known', deckId: null, createdAt: T, updatedAt: T + 100, doneAt: null, deletedAt: 0 },
    ],
  });
  const remote = makeState({
    updatedAt: T + 300,
    extraPlans: [
      { id: 'p1', date: '2026-12-20', mode: 'all', deckId: 'deck', createdAt: T, updatedAt: T + 50, doneAt: null, deletedAt: 0 },
      { id: 'p2', date: '2026-12-21', mode: 'known', deckId: null, createdAt: T, updatedAt: T + 200, doneAt: T + 200, deletedAt: 0 },
      { id: 'p3', date: '2026-12-22', mode: 'learning', deckId: null, createdAt: T, updatedAt: T + 100, doneAt: null, deletedAt: 0 },
    ],
  });
  const plans = mergeStates(local, remote).extraPlans;
  eq(plans.map((p) => p.id), ['p1', 'p2', 'p3']);
  eq(plans[1].doneAt, T + 200);
  const deleted = makeState({
    updatedAt: T + 400,
    extraPlans: [{ id: 'p3', date: '2026-12-22', mode: 'learning', deckId: null, createdAt: T, updatedAt: T + 400, doneAt: null, deletedAt: T + 400 }],
  });
  const merged = mergeStates(remote, deleted).extraPlans.find((p) => p.id === 'p3');
  eq(merged.deletedAt, T + 400);
  eq(mergeStates(deleted, remote).extraPlans.find((p) => p.id === 'p3').deletedAt, T + 400, 'tombstone wins regardless of argument order');
});

test('manual card deck moves merge per card by deckUpdatedAt regardless of library side', () => {
  const localMoved = makeState({
    updatedAt: T + 500,
    cards: [makeCard('c1', { deckId: 'moved', deckUpdatedAt: T + 400 })],
  });
  const remoteLibraryNewer = makeState({
    updatedAt: T + 600,
    meta: { library: T + 600 },
    cards: [makeCard('c1', { deckId: 'deck', deckUpdatedAt: 0 })],
  });
  const merged = mergeStates(localMoved, remoteLibraryNewer).cards[0];
  eq(merged.deckId, 'moved');
  eq(merged.deckUpdatedAt, T + 400);
  eq(mergeStates(remoteLibraryNewer, localMoved).cards[0].deckId, 'moved');

  const localOldMove = makeState({
    updatedAt: T + 500,
    cards: [makeCard('c1', { deckId: 'moved', deckUpdatedAt: T + 200 })],
  });
  const remoteNewMove = makeState({
    updatedAt: T + 520,
    cards: [makeCard('c1', { deckId: 'other', deckUpdatedAt: T + 450 })],
  });
  const merged2 = mergeStates(localOldMove, remoteNewMove).cards[0];
  eq(merged2.deckId, 'other');
  eq(merged2.deckUpdatedAt, T + 450);
});

test('UTF-8 base64 round-trip keeps accents, math symbols and emoji', () => {
  const text = 'Perché ∫ f(x) dx ≠ 0 — flashcard 🚀\n"quotes" & <tags>';
  eq(fromBase64Utf8(toBase64Utf8(text)), text);
});

/* ============================ v1.4 features ============================== */

section('Parser — cloze deletions');

test('==cloze== blocks become one card per cloze; other clozes stay visible', () => {
  const text = 'The capital of Italy is ==Rome== and the river is ==Tiber==.\n\nInline `==code==` stays plain here.\n\nFront :: Back';
  const src = parser.parseSource({ text, fileName: 'Cloze.md', fallbackDeck: 'Geo' });
  eq(src.cards.length, 3);
  const clozeCards = src.cards.filter((c) => c.front.startsWith('The capital'));
  eq(clozeCards.length, 2);
  includes(clozeCards[0].front, '[…]');
  includes(clozeCards[0].front, 'Tiber');
  excludes(clozeCards[0].front, '==Rome==');
  includes(clozeCards[0].back, '==Rome==');
  includes(clozeCards[1].front, 'Rome');
  includes(clozeCards[1].front, '[…]');
  includes(clozeCards[1].back, '==Tiber==');
  eq(src.cards[2].front, 'Front');
});

test('cloze syntax inside fenced code does not create cards', () => {
  const src = parser.parseSource({ text: '```\nconst x = "==not a cloze==";\n```', fileName: 'Code.md', fallbackDeck: 'Code' });
  eq(src.cards.length, 0);
});

test('highlight/cloze marks render safely in Markdown', () => {
  const html = md.renderMarkdown('The answer is ==Rome== & <b>more</b>.');
  includes(html, '<mark>Rome</mark>');
  includes(html, '&lt;b&gt;more&lt;/b&gt;');
  excludes(html, '<b>more</b>');
});

section('Markdown — local images & audio');

test('asset resolver renders local images and audio, missing files stay chips', () => {
  md.setAssetResolver((src) => (src === 'diagram.png' ? 'blob:lumen-img' : src === 'clip.mp3' ? 'blob:lumen-audio' : null));
  try {
    const html = md.renderMarkdown('![[diagram.png]]\n\n![[clip.mp3]]\n\n![alt text](diagram.png)\n\n![[missing.png]]');
    includes(html, '<img class="md-image" src="blob:lumen-img"');
    includes(html, '<audio class="md-audio" controls preload="metadata" src="blob:lumen-audio">');
    includes(html, 'alt="alt text"');
    includes(html, 'missing.png');
    includes(html, 'md-attachment');
  } finally {
    md.setAssetResolver(null);
  }
});

section('Exam planner — model');

test('exam dates follow light/medium/intense and always include the day before', () => {
  eq(computeExamDates('2026-12-18', '2026-12-24', 'light'), ['2026-12-18', '2026-12-21', '2026-12-23']);
  eq(computeExamDates('2026-12-18', '2026-12-24', 'medium'), ['2026-12-18', '2026-12-20', '2026-12-22', '2026-12-23']);
  eq(computeExamDates('2026-12-18', '2026-12-24', 'intense'), ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);
  eq(computeExamDates('2026-12-18', '2026-12-19', 'light'), ['2026-12-18']);
  eq(computeExamDates('2026-12-18', '2026-12-18', 'intense'), []);
  eq(examDaysRemaining('2026-12-18', '2026-12-24'), 6);
});

test('exam workload assessment levels follow cards and sessions', () => {
  eq(assessExamLoad({ totalCards: 50, sessions: 4, examDate: '2026-12-24', today: '2026-12-18' }).level, 'sustainable');
  eq(assessExamLoad({ totalCards: 120, sessions: 4, examDate: '2026-12-24', today: '2026-12-18' }).level, 'moderate');
  eq(assessExamLoad({ totalCards: 220, sessions: 2, examDate: '2026-12-24', today: '2026-12-18' }).level, 'heavy');
  eq(assessExamLoad({ totalCards: 10, sessions: 0, examDate: '2026-12-18', today: '2026-12-18' }).level, 'empty');
  eq(assessExamLoad({ totalCards: 0, sessions: 4, examDate: '2026-12-24', today: '2026-12-18' }).level, 'empty');
});

test('mergeStates unions exam plans, preserves examId and new-card log flag', () => {
  const local = makeState({
    updatedAt: T + 200,
    examPlans: [{ id: 'e1', title: 'Analisi', examDate: '2026-12-24', deckId: 'deck', intensity: 'medium', createdAt: T, updatedAt: T + 100, deletedAt: 0 }],
    extraPlans: [{ id: 'p1', date: '2026-12-20', mode: 'all', deckId: 'deck', examId: 'e1', createdAt: T, updatedAt: T + 100, doneAt: null, deletedAt: 0 }],
    reviewLog: [{ d: '2026-12-18', t: T + 100, r: 'green', c: 'c1', n: 1 }],
  });
  const remote = makeState({
    updatedAt: T + 300,
    examPlans: [{ id: 'e1', title: 'Analisi II', examDate: '2026-12-24', deckId: 'deck', intensity: 'light', createdAt: T, updatedAt: T + 200, deletedAt: 0 }],
    extraPlans: [],
    reviewLog: [{ d: '2026-12-18', t: T + 100, r: 'green', c: 'c1', n: 0 }, { d: '2026-12-17', t: T + 50, r: 'red', c: 'c2', n: 0 }],
  });
  const merged = mergeStates(local, remote);
  eq(merged.examPlans[0].title, 'Analisi II');
  eq(merged.examPlans[0].intensity, 'light');
  eq(merged.extraPlans[0].examId, 'e1');
  eq(merged.reviewLog.length, 2);
  eq(countNewIntroduced(merged.reviewLog, '2026-12-18'), 1);
});

section('Importers — CSV / TSV / Anki');

test('CSV parser handles quotes, commas and embedded newlines', () => {
  const rows = parseDelimitedRows('Front,Back,Folder\n"Capital, Italy?","Rome ""the city""",Geography::Europe\n"Line one\nline two",Answer,');
  eq(rows.length, 3);
  eq(rows[1][0], 'Capital, Italy?');
  eq(rows[1][1], 'Rome "the city"');
  eq(rows[2][0], 'Line one\nline two');
});

test('Anki HTML cleanup converts breaks/entities and strips tags', () => {
  const clean = cleanAnkiField('<div>Question<br>second line</div> &amp; <b>bold</b>');
  eq(clean, 'Question\nsecond line\n & bold');
});

test('parseDelimitedCards groups by folder, skips headers and treats tags as fallback deck', () => {
  const text = 'Front,Back,Folder\n"Capital, Italy?","Rome",Geography::Europe\nPhotosynthesis,"<div>Plants<br>make food</div>",tag1 tag2\nQuestion 2,Answer 2,';
  const res = parseDelimitedCards(text, { fileName: 'Anki.csv', fallbackDeck: 'Anki / Deck' });
  eq(res.rows, 3);
  eq(res.skipped, 0);
  eq(res.sources.length, 2);
  const geo = res.sources.find((s) => s.deckId === 'geography/europe');
  const fallback = res.sources.find((s) => s.deckId === 'anki/deck');
  eq(geo.cards.length, 1);
  eq(geo.cards[0].front, 'Capital, Italy?');
  eq(fallback.cards.length, 2);
  eq(fallback.cards[0].back, 'Plants\nmake food');
});

test('parseDelimitedCards reads Anki TSV separator header', () => {
  const text = '#separator:Tab\n#html:true\nFront\tBack\tTags\nQ1\tA1\ttagA tagB\nQ2\t<div>A2</div>\t\n';
  const res = parseDelimitedCards(text, { fileName: 'Anki.txt', fallbackDeck: 'Anki' });
  eq(res.delimiter, '\t');
  eq(res.rows, 2);
  eq(res.sources[0].cards.map((c) => c.back), ['A1', 'A2']);
});

section('Stats — forecast & retention');

test('forecast buckets overdue/due into today and projects known intervals', () => {
  const mk = (over) => ({ srs: { reviews: 1, interval: 2, lastRating: 'yellow', pendingQueue: null, suspended: false, ...over } });
  const cards = [
    { srs: { reviews: 0, due: '2026-12-18', interval: 0, suspended: false } },
    mk({ due: '2026-12-16' }),
    mk({ due: '2026-12-18' }),
    mk({ due: '2026-12-20' }),
    mk({ due: '2026-12-21', suspended: true }),
    mk({ due: '2026-12-18', interval: 0, lastRating: 'red', pendingQueue: 'morning' }),
  ];
  const f = buildForecast(cards, '2026-12-18', 7);
  eq(f.days.map((d) => d.count), [3, 0, 1, 0, 0, 0, 0]);
  eq(f.overdue, 1);
  eq(f.scheduledTotal, 4);
  const w = forecastWindow(cards, '2026-12-18', 30);
  eq(w.peak, { date: '2026-12-18', count: 3 });
});

test('log summary, mastery and new-card introductions', () => {
  const log = [
    { d: '2026-12-18', t: 1, r: 'red', c: 'a', n: 1 },
    { d: '2026-12-18', t: 2, r: 'green', c: 'b', n: 1 },
    { d: '2026-12-17', t: 0, r: 'yellow', c: 'c', n: 0 },
  ];
  const all = summarizeLog(log);
  eq([all.total, all.activeDays, all.ratings.red, all.ratings.green, all.ratings.yellow], [3, 2, 1, 1, 1]);
  eq(Math.round(all.retention * 100), 67);
  eq(countNewIntroduced(log, '2026-12-18'), 2);
  const cards = [
    { srs: { reviews: 0, interval: 0 } },
    { srs: { reviews: 1, interval: 1, due: '2026-12-18', lastRating: 'orange', pendingQueue: null, suspended: false } },
    { srs: { reviews: 1, interval: 0, due: '2026-12-18', lastRating: 'red', pendingQueue: 'morning', suspended: false } },
    { srs: { reviews: 2, interval: 4, due: '2026-12-20', lastRating: 'green', pendingQueue: null, suspended: true } },
  ];
  eq(masteryCounts(cards, '2026-12-18'), { total: 4, new: 1, learning: 1, known: 1, suspended: 1, due: 2 });
});

section('Morning folders & difficulty presets');

test('Morning scope selection is an antichain of subjects and sub-folders', () => {
  let selected = new Set();
  selected = toggleScopeSelection('analysis', selected);
  eq([...selected], ['analysis']);
  eq(isScopeCoveredByAncestor('analysis/topic-a', selected), 'analysis');
  eq([...toggleScopeSelection('analysis/topic-a', selected)], ['analysis'], 'covered child is a no-op');
  selected = toggleScopeSelection('analysis', selected);
  eq([...selected], []);
  selected = toggleScopeSelection('analysis/topic-a', selected);
  eq([...selected], ['analysis/topic-a']);
  eq(hasSelectedDescendant('analysis', selected), true);
  selected = toggleScopeSelection('analysis', selected);
  eq([...selected], ['analysis'], 'selecting a partial parent replaces descendants');
  selected = toggleScopeSelection('analysis/topic-a', selected);
  eq([...selected], ['analysis']);
  selected = toggleScopeSelection('physics', selected);
  eq([...selected], ['analysis', 'physics']);
});

test('buildMorningSubjectTree keeps only folders with new cards and nests sub-folders', () => {
  const mkDeck = (id, name, depth, childIds = []) => ({ id, name, depth, childIds, labels: [name] });
  const decks = new Map([
    ['analysis', mkDeck('analysis', 'Analysis', 0, ['analysis/topic-a', 'analysis/empty'])],
    ['analysis/topic-a', mkDeck('analysis/topic-a', 'Topic A', 1, ['analysis/topic-a/sub'])],
    ['analysis/topic-a/sub', mkDeck('analysis/topic-a/sub', 'Sub', 2)],
    ['analysis/empty', mkDeck('analysis/empty', 'Empty', 1)],
    ['physics', mkDeck('physics', 'Physics', 0)],
  ]);
  const counts = { analysis: 4, 'analysis/topic-a': 4, 'analysis/topic-a/sub': 1, 'analysis/empty': 0, physics: 2 };
  const tree = buildMorningSubjectTree({ decks, rootIds: ['analysis', 'physics'] }, (id) => counts[id]);
  eq(tree.map((n) => n.id), ['analysis', 'physics']);
  eq(tree[0].newCount, 4);
  eq(tree[0].children.map((n) => n.id), ['analysis/topic-a']);
  eq(tree[0].children[0].children.map((n) => n.id), ['analysis/topic-a/sub']);
  eq(tree[1].children, []);
});

test('difficulty presets match tuning values and expose standard/custom states', () => {
  eq(matchDifficulty({}), 'standard');
  eq(matchDifficulty({ easeMultiplier: null, maxInterval: null }), 'standard');
  eq(matchDifficulty({ easeMultiplier: DIFFICULTY_PRESETS.hard.easeMultiplier, maxInterval: DIFFICULTY_PRESETS.hard.maxInterval }), 'hard');
  eq(matchDifficulty({ easeMultiplier: DIFFICULTY_PRESETS.veryEasy.easeMultiplier, maxInterval: DIFFICULTY_PRESETS.veryEasy.maxInterval }), 'veryEasy');
  eq(matchDifficulty({ easeMultiplier: 0.75 }), 'custom');
  eq(matchDifficulty({ easeMultiplier: 0.75, maxInterval: 365 }), 'custom');
  eq(difficultyPreset('nope').id, 'standard');
  eq([DIFFICULTY_PRESETS.hard.easeMultiplier, DIFFICULTY_PRESETS.hard.maxInterval], [0.75, 90]);
  eq([DIFFICULTY_PRESETS.veryHard.easeMultiplier, DIFFICULTY_PRESETS.veryHard.maxInterval], [0.5, 60]);
});

section('Reminders & calendar export');

test('nextOccurrence picks today if time is still ahead, else tomorrow', () => {
  const morning = new Date(2026, 11, 18, 7, 30);
  const evening = new Date(2026, 11, 18, 21, 0);
  const n1 = nextOccurrence(morning, '08:00');
  eq([n1.getDate(), n1.getHours(), n1.getMinutes()], [18, 8, 0]);
  const n2 = nextOccurrence(evening, '20:00');
  eq([n2.getDate(), n2.getHours(), n2.getMinutes()], [19, 20, 0]);
});

test('buildExtrasIcs exports active future plans as all-day VEVENTs', () => {
  const plans = [
    { id: 'p1', date: '2026-12-20', mode: 'known', deckId: 'analysis', doneAt: null, deletedAt: 0, updatedAt: 123456 },
    { id: 'p2', date: '2026-12-21', mode: 'all', deckId: null, doneAt: 5, deletedAt: 0, updatedAt: 123 },
    { id: 'p3', date: '2026-12-22', mode: 'all', deckId: null, doneAt: null, deletedAt: 9, updatedAt: 123 },
    { id: 'p4', date: '2026-12-18', mode: 'learning', deckId: 'physics', doneAt: null, deletedAt: 0, updatedAt: 123 },
  ];
  const ics = buildExtrasIcs(plans, { today: '2026-12-18', scopeLabel: (p) => (p.deckId === 'analysis' ? 'Analysis, II' : p.deckId || 'All subjects') });
  includes(ics, 'BEGIN:VCALENDAR');
  eq((ics.match(/BEGIN:VEVENT/g) || []).length, 2);
  includes(ics, 'UID:p1@lumen.local');
  includes(ics, 'DTSTART;VALUE=DATE:20261220');
  includes(ics, 'DTEND;VALUE=DATE:20261221');
  includes(ics, 'Analysis\\, II');
  excludes(ics, 'UID:p2@lumen.local');
  excludes(ics, 'UID:p3@lumen.local');
});

/* ================================= render ================================ */

const passed = results.filter((r) => r.status === 'pass').length;
const failed = results.filter((r) => r.status === 'fail').length;
const skipped = results.filter((r) => r.status === 'skip').length;

const summary = document.getElementById('summary');
summary.textContent = failed
  ? `${failed} failed · ${passed} passed${skipped ? ` · ${skipped} skipped` : ''}`
  : `All good — ${passed} passed${skipped ? ` · ${skipped} skipped` : ''}`;
summary.style.color = failed ? '#c33a52' : '#1a8257';

const root = document.getElementById('results');
const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;');
let lastGroup = null;
let openList = false;
let html = '';
for (const r of results) {
  if (r.group !== lastGroup) {
    if (openList) html += '</ul>';
    html += `<div class="group">${esc(r.group)}</div><ul>`;
    openList = true;
    lastGroup = r.group;
  }
  const cls = r.status === 'pass' ? 'ok' : r.status === 'fail' ? 'bad' : 'skip';
  const mark = r.status === 'pass' ? '✓' : r.status === 'fail' ? '✕' : '–';
  html += `<li><span class="${cls}">${mark}</span><div><div>${esc(r.name)}</div>${r.error ? `<pre>${esc(r.error)}</pre>` : ''}</div></li>`;
}
if (openList) html += '</ul>';
root.innerHTML = html;

window.__testResults = { passed, failed, skipped, results };
document.title = `${failed ? 'FAIL' : 'PASS'} · Lumen tests`;
