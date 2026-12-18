/**
 * tests/tests.js — zero-dependency browser test runner.
 * Run by serving the app folder and opening /tests/test.html.
 * Fixture checks are skipped automatically if tests/fixtures is absent.
 */

import * as sched from '../js/scheduler.js';
import * as parser from '../js/parser.js';
import * as md from '../js/markdown.js';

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

section('Scheduler · Red / Evening rules');
test('Red in Morning → tonight’s Evening (same day, pending evening)', () => {
  const r = sched.simulateReview(fresh(), 'red', ctxM);
  eq([r.due, r.pendingQueue, r.interval, r.reps, r.greenStreak], [TODAY, 'evening', 0, 0, 0]);
  eq([r.reviews, r.lapses, r.lastRating], [1, 1, 'red']);
});

test('Red in Evening → tomorrow evening', () => {
  const r = sched.simulateReview(fresh(), 'red', ctxE);
  eq([r.due, r.pendingQueue], ['2026-12-19', 'evening']);
});

test('Red in a deck session: before 17:00 → tonight, at/after 17:00 → tomorrow', () => {
  eq(sched.simulateReview(fresh(), 'red', { today: TODAY, now: new Date(2026, 11, 18, 16, 59), sessionKind: 'decks' }).due, TODAY);
  eq(sched.simulateReview(fresh(), 'red', { today: TODAY, now: new Date(2026, 11, 18, 17, 0), sessionKind: 'decks' }).due, '2026-12-19');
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

test('preview labels match the spec examples', () => {
  eq(sched.previewIntervals(fresh(), ctxM), { red: 'Tonight', orange: '1 day', yellow: '2 days', green: '4 days' });
  eq(sched.previewIntervals(fresh(), ctxE), { red: 'Tomorrow evening', orange: '1 day', yellow: '2 days', green: '4 days' });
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
