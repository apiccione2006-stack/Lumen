/**
 * markdown.js — safe, dependency-light Markdown + LaTeX rendering for cards.
 *
 * Security model: imported markdown is untrusted input.
 *   1. We never inject raw HTML. Everything is escaped unless it came from one
 *      of our own renderers below.
 *   2. Inline `<svg>` diagrams (used by some Obsidian notes) pass through a
 *      strict tag/attribute allow-list before being displayed.
 *   3. KaTeX runs with trust:false, so \href, \htmlClass, etc. stay inert.
 *
 * Rendering pipeline:
 *   preprocess: strip comments, lift fenced code + inline SVG, then replace
 *               math, code spans, links, embeds and escapes with safe tokens.
 *   blocks:     headings, rules, quotes, tables, nested lists, paragraphs.
 *   inline:     bold/italic/highlight/strike + token renderers (KaTeX, etc.).
 */

import { escapeHtml } from './utils.js';
import { assetKind, resolveAssetUrl } from './assets.js';

let assetResolver = null;

/** Override attachment resolution (tests can pass a fake resolver; null restores IndexedDB). */
export function setAssetResolver(fn) {
  assetResolver = typeof fn === 'function' ? fn : null;
}

function resolveAsset(src) {
  try {
    return (assetResolver || resolveAssetUrl)(src);
  } catch (err) {
    return null;
  }
}
import { icon } from './icons.js';

const PH_OPEN = '\uE000';
const PH_CLOSE = '\uE001';
const PH_RE = /\uE000(\d+)\uE001/g;
const PH_ONLY_RE = /^[ \t]*\uE000(\d+)\uE001[ \t]*$/;

/* ----------------------------- token store ------------------------------- */

function createStore(rawSource) {
  // Private-use placeholder characters are reserved for our token markers.
  const source = String(rawSource ?? '').replace(/\r\n?/g, '\n').replace(/[\uE000\uE001]/g, '');
  const tokens = [];
  return {
    source,
    tokens,
    add(token) {
      tokens.push(token);
      return `${PH_OPEN}${tokens.length - 1}${PH_CLOSE}`;
    },
  };
}

/* ----------------------------- preprocessing ----------------------------- */

function extractFencedCode(text, store) {
  const lines = text.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const open = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (open) {
      const markerChar = open[1][0];
      const markerLen = open[1].length;
      let closeAt = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const close = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[j]);
        if (close && close[1][0] === markerChar && close[1].length >= markerLen) {
          closeAt = j;
          break;
        }
      }
      if (closeAt !== -1) {
        const code = lines.slice(i + 1, closeAt).join('\n');
        const lang = (open[2] || '').trim().split(/\s+/)[0].replace(/[^A-Za-z0-9_+#.-]/g, '');
        const mark = store.add({ type: 'codeblock', code, lang });
        out.push('', mark, '');
        i = closeAt + 1;
        continue;
      }
    }
    out.push(lines[i]);
    i += 1;
  }
  return out.join('\n');
}

function extractInlineSvg(text, store) {
  return text.replace(/<svg\b[\s\S]*?<\/svg\s*>/gi, (raw) => {
    const mark = store.add({ type: 'svg', raw });
    return `\n\n${mark}\n\n`;
  });
}

function findClosing(text, from, delimiter) {
  let j = from;
  const last = text.length - delimiter.length;
  while (j <= last) {
    // Check the delimiter first so backslash delimiters (\) and \]) can close.
    if (text.startsWith(delimiter, j)) return j;
    if (text[j] === '\\') { j += 2; continue; }
    j += 1;
  }
  return -1;
}

function countRun(text, at, char) {
  let n = 0;
  while (text[at + n] === char) n += 1;
  return n;
}

/**
 * Convert inline constructs to token markers. The remaining plain text can
 * then be escaped and formatted without ever touching math/code/link content.
 */
function tokenizeInline(text, store) {
  let out = '';
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];

    // LaTeX delimiters \[ ... \] and \( ... \) come before Markdown escaping.
    if (ch === '\\' && text[i + 1] === '[') {
      const close = findClosing(text, i + 2, '\\]');
      if (close !== -1) {
        const latex = text.slice(i + 2, close).trim();
        if (latex) {
          out += store.add({ type: 'math', latex, display: true });
          i = close + 2;
          continue;
        }
      }
    }
    if (ch === '\\' && text[i + 1] === '(') {
      const close = findClosing(text, i + 2, '\\)');
      if (close !== -1) {
        const latex = text.slice(i + 2, close).trim();
        if (latex) {
          out += store.add({ type: 'math', latex, display: false });
          i = close + 2;
          continue;
        }
      }
    }

    // Backslash escapes for Markdown punctuation become literal tokens.
    if (ch === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!|$~=<>&]/.test(text[i + 1])) {
      out += store.add({ type: 'literal', value: text[i + 1] });
      i += 2;
      continue;
    }

    // Inline code spans (matching run of backticks).
    if (ch === '`') {
      const n = countRun(text, i, '`');
      const ticks = '`'.repeat(n);
      let j = text.indexOf(ticks, i + n);
      while (j !== -1 && (text[j - 1] === '`' || text[j + n] === '`')) {
        j = text.indexOf(ticks, j + 1);
      }
      if (j !== -1) {
        let code = text.slice(i + n, j).replace(/\n/g, ' ');
        if (code.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
          code = code.slice(1, -1);
        }
        out += store.add({ type: 'code', code });
        i = j + n;
        continue;
      }
      out += ticks;
      i += n;
      continue;
    }

    // Display math: $$ ... $$ or \[ ... \]
    if (ch === '$' && text[i + 1] === '$') {
      const close = findClosing(text, i + 2, '$$');
      if (close !== -1) {
        const latex = text.slice(i + 2, close).trim();
        if (latex) {
          out += store.add({ type: 'math', latex, display: true });
          i = close + 2;
          continue;
        }
      }
      out += '$$';
      i += 2;
      continue;
    }

    // Inline math: $ ... $ (same line, sensible spacing, not $$).
    if (ch === '$' && text[i + 1] !== '$' && i + 1 < len && !/\s/.test(text[i + 1])) {
      let j = i + 1;
      let close = -1;
      while (j < len && text[j] !== '\n') {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '$') {
          if (text[j + 1] === '$') { j += 2; continue; }
          const before = text[j - 1];
          const after = text[j + 1] || '';
          if (j > i + 1 && before && !/\s/.test(before) && !/[0-9]/.test(after)) { close = j; break; }
        }
        j += 1;
      }
      if (close !== -1) {
        const latex = text.slice(i + 1, close).trim();
        if (latex) {
          out += store.add({ type: 'math', latex, display: false });
          i = close + 1;
          continue;
        }
      }
    }

    // Obsidian embeds: ![[file.png]] / ![[note#heading|alias]]
    if (ch === '!' && text[i + 1] === '[' && text[i + 2] === '[') {
      const close = text.indexOf(']]', i + 3);
      const nl = text.indexOf('\n', i + 3);
      if (close !== -1 && (nl === -1 || close < nl)) {
        const inner = text.slice(i + 3, close);
        const target = inner.split('|')[0].trim();
        if (target) {
          out += store.add({ type: 'embed', target });
          i = close + 2;
          continue;
        }
      }
    }

    // Obsidian wikilinks: [[note]], [[note|alias]], [[note#heading]]
    if (ch === '[' && text[i + 1] === '[') {
      const close = text.indexOf(']]', i + 2);
      const nl = text.indexOf('\n', i + 2);
      if (close !== -1 && (nl === -1 || close < nl)) {
        const inner = text.slice(i + 2, close);
        const pipe = inner.indexOf('|');
        const target = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
        const alias = pipe === -1 ? '' : inner.slice(pipe + 1).trim();
        if (target) {
          out += store.add({ type: 'wikilink', target, alias });
          i = close + 2;
          continue;
        }
      }
    }

    // Markdown image: ![alt](https://...)
    if (ch === '!' && text[i + 1] === '[') {
      const m = /^!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/.exec(text.slice(i));
      if (m) {
        out += store.add({ type: 'image', alt: m[1], src: m[2] });
        i += m[0].length;
        continue;
      }
    }

    // Markdown link: [label](https://...)
    if (ch === '[') {
      const m = /^\[([^\]\n]+)\]\(\s*([^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/.exec(text.slice(i));
      if (m) {
        out += store.add({ type: 'link', label: m[1], href: m[2] });
        i += m[0].length;
        continue;
      }
    }

    // Autolink: <https://example.com>
    if (ch === '<') {
      const m = /^<(https?:\/\/[^>\s]+)>/.exec(text.slice(i));
      if (m) {
        out += store.add({ type: 'link', label: m[1], href: m[1] });
        i += m[0].length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }
  return out;
}

function preprocess(source) {
  const store = createStore(source);
  let text = store.source.replace(/<!--[\s\S]*?-->/g, '');
  text = extractFencedCode(text, store);
  text = extractInlineSvg(text, store);
  text = tokenizeInline(text, store);
  return { text, tokens: store.tokens };
}

/* ------------------------------ math + SVG ------------------------------- */

function renderMath(latex, display) {
  const katex = globalThis.katex;
  if (katex && typeof katex.renderToString === 'function') {
    try {
      return katex.renderToString(latex, {
        displayMode: !!display,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        output: 'htmlAndMathml',
        errorColor: '#c62f4a',
      });
    } catch (err) {
      // fall through to a readable fallback
    }
  }
  return `<code class="math-fallback">${escapeHtml(latex)}</code>`;
}

const SVG_TAGS = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect',
  'text', 'tspan', 'defs', 'marker', 'lineargradient', 'radialgradient', 'stop',
  'clippath', 'title', 'desc',
]);
const SVG_ATTRS = new Set([
  'xmlns', 'viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy',
  'r', 'rx', 'ry', 'd', 'points', 'dx', 'dy', 'fill', 'fill-opacity', 'fill-rule',
  'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'opacity', 'transform',
  'font-family', 'font-size', 'font-style', 'font-weight', 'text-anchor',
  'dominant-baseline', 'alignment-baseline', 'letter-spacing', 'marker-start',
  'marker-mid', 'marker-end', 'markerwidth', 'markerheight', 'markerunits', 'refx',
  'refy', 'orient', 'gradientunits', 'gradienttransform', 'offset', 'stop-color',
  'stop-opacity', 'preserveaspectratio', 'xml:space', 'role', 'aria-hidden',
  'focusable', 'class',
]);

function sanitizeSvg(raw) {
  if (typeof DOMParser === 'undefined') return '';
  let doc;
  try {
    doc = new DOMParser().parseFromString(raw, 'image/svg+xml');
    if (doc.querySelector('parsererror')) {
      doc = new DOMParser().parseFromString(raw, 'text/html');
    }
  } catch (err) {
    return '';
  }
  const svg = doc.documentElement && doc.documentElement.localName === 'svg'
    ? doc.documentElement
    : doc.querySelector('svg');
  if (!svg) return '';

  const walk = (node) => {
    if (node.nodeType === 1) {
      const tag = node.localName.toLowerCase();
      if (!SVG_TAGS.has(tag)) {
        node.remove();
        return;
      }
      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        const value = attr.value;
        if (!SVG_ATTRS.has(name)) {
          node.removeAttribute(attr.name);
          continue;
        }
        if (name === 'href' || name === 'xlink:href') {
          node.removeAttribute(attr.name);
          continue;
        }
        if (name === 'fill' || name === 'stroke' || name === 'marker-start' || name === 'marker-mid' || name === 'marker-end' || name === 'clippath') {
          // Only local url(#id) references are allowed; never external/data URLs.
          if (/url\s*\(/i.test(value) && !/^url\(\s*["']?#[^)]+\)$/i.test(value.trim())) {
            node.removeAttribute(attr.name);
          }
        }
      }
      for (const child of [...node.childNodes]) walk(child);
    } else if (node.nodeType !== 3) {
      // Comments, processing instructions, CDATA: drop.
      node.remove();
    }
  };
  walk(svg);
  svg.setAttribute('class', 'md-svg');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-hidden', 'true');
  try {
    return new XMLSerializer().serializeToString(svg);
  } catch (err) {
    return '';
  }
}

/* ------------------------------ inline layer ----------------------------- */

function safeUrl(value) {
  const href = String(value || '').trim();
  if (!href || /[\u0000-\u001F\u007F]/.test(href)) return null;
  return /^(https?:\/\/|mailto:)/i.test(href) ? href : null;
}

/** Inline formatting for a plain (already escaped) text run. */
function formatRun(run) {
  if (!run) return '';
  let out = escapeHtml(run);
  out = out.replace(/==([^=\n]+?)==/g, '<mark>$1</mark>');
  out = out.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  out = out.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^\w])_([^\s_](?:[^_\n]*[^\s_])?)_(?![\w])/g, '$1<em>$2</em>');
  out = out.replace(/\n/g, '<br>');
  return out;
}

function formatLabel(raw) {
  return formatRun(String(raw || ''));
}

function renderInlineToken(token, tokens) {
  switch (token.type) {
    case 'math': {
      const html = renderMath(token.latex, token.display);
      return token.display
        ? `<span class="math-block">${html}</span>`
        : `<span class="math-inline">${html}</span>`;
    }
    case 'code':
      return `<code class="md-code-inline">${escapeHtml(token.code)}</code>`;
    case 'literal':
      return escapeHtml(token.value);
    case 'embed': {
      const url = resolveAsset(token.target);
      if (url) {
        const kind = assetKind(token.target);
        if (kind === 'image') {
          return `<img class="md-image" src="${escapeHtml(url)}" alt="${escapeHtml(token.target)}" loading="lazy" decoding="async">`;
        }
        if (kind === 'audio') {
          return `<audio class="md-audio" controls preload="metadata" src="${escapeHtml(url)}"></audio>`;
        }
      }
      return `<span class="md-attachment" title="Obsidian attachment (not imported)">${icon('image', 'md-attachment__icon', 14)}<span>${escapeHtml(token.target)}</span></span>`;
    }
    case 'wikilink': {
      const label = token.alias || token.target.replace(/#/g, ' › ');
      return `<span class="md-wikilink" title="${escapeHtml(token.target)}">${escapeHtml(label)}</span>`;
    }
    case 'link': {
      const href = safeUrl(token.href);
      const label = formatLabel(token.label);
      if (!href) return `<span class="md-wikilink">${label}</span>`;
      return `<a class="md-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
    case 'image': {
      const src = safeUrl(token.src);
      if (src && /^https?:\/\//i.test(src)) {
        return `<img class="md-image" src="${escapeHtml(src)}" alt="${escapeHtml(token.alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
      }
      const localUrl = resolveAsset(token.src);
      if (localUrl) {
        return `<img class="md-image" src="${escapeHtml(localUrl)}" alt="${escapeHtml(token.alt)}" loading="lazy" decoding="async">`;
      }
      return `<span class="md-attachment" title="Image not imported">${icon('image', 'md-attachment__icon', 14)}<span>${escapeHtml(token.alt || token.src)}</span></span>`;
    }
    case 'codeblock':
      return renderBlockToken(token, tokens);
    case 'svg': {
      const svg = sanitizeSvg(token.raw);
      return svg ? `<span class="md-svg-wrap">${svg}</span>` : '';
    }
    default:
      return '';
  }
}

function renderInline(text, tokens) {
  let out = '';
  let last = 0;
  PH_RE.lastIndex = 0;
  let m;
  while ((m = PH_RE.exec(text))) {
    out += formatRun(text.slice(last, m.index));
    const token = tokens[Number(m[1])];
    if (token) out += renderInlineToken(token, tokens);
    last = m.index + m[0].length;
  }
  out += formatRun(text.slice(last));
  return out;
}

/* ------------------------------ block layer ------------------------------ */

function isBlockToken(token) {
  return token && (token.type === 'codeblock' || token.type === 'svg' || (token.type === 'math' && token.display));
}

function renderBlockToken(token, tokens) {
  if (!token) return '';
  if (token.type === 'codeblock') {
    const cls = token.lang ? ` class="language-${escapeHtml(token.lang)}"` : '';
    return `<pre class="md-code"><code${cls}>${escapeHtml(token.code)}</code></pre>`;
  }
  if (token.type === 'math') {
    return `<div class="math-block">${renderMath(token.latex, true)}</div>`;
  }
  if (token.type === 'svg') {
    const svg = sanitizeSvg(token.raw);
    return svg ? `<div class="md-svg-wrap">${svg}</div>` : '';
  }
  return '';
}

function isTokenOnly(line) {
  const m = PH_ONLY_RE.exec(line);
  return m ? Number(m[1]) : null;
}

function isHr(line) {
  return /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);
}

function matchHeading(line) {
  return /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
}

function matchList(line) {
  const m = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/.exec(line);
  if (!m) return null;
  const indent = m[1].replace(/\t/g, '    ').length;
  const ordered = /\d/.test(m[2]);
  return {
    indent,
    ordered,
    number: ordered ? parseInt(m[2], 10) : 1,
    text: m[3],
  };
}

function matchBlockquote(line) {
  return /^ {0,3}>[ \t]?(.*)$/.exec(line);
}

function isTableDelimiter(line) {
  // GFM allows one or more dashes per cell; at least one pipe separates cells.
  return /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/.test(line);
}

function isTableStart(lines, i) {
  return i + 1 < lines.length && lines[i].includes('|') && isTableDelimiter(lines[i + 1]);
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) {
    let backslashes = 0;
    for (let k = s.length - 2; k >= 0 && s[k] === '\\'; k--) backslashes += 1;
    if (backslashes % 2 === 0) s = s.slice(0, -1);
  }
  const cells = [];
  let cur = '';
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\' && s[k + 1] === '|') { cur += '|'; k += 1; continue; }
    if (s[k] === '|') { cells.push(cur); cur = ''; continue; }
    cur += s[k];
  }
  cells.push(cur);
  return cells;
}

function tableAlignments(line) {
  return splitTableRow(line).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return null;
  });
}

function consumeList(lines, start, tokens) {
  const first = matchList(lines[start]);
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const tag = ordered ? 'ol' : 'ul';
  let html = `<${tag}${ordered && first.number !== 1 ? ` start="${first.number}"` : ''}>`;
  let i = start;

  while (i < lines.length) {
    const item = matchList(lines[i]);
    if (!item || item.indent !== baseIndent || item.ordered !== ordered) break;

    let text = item.text;
    let extra = '';
    i += 1;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) break;
      const nextItem = matchList(line);
      if (nextItem) {
        if (nextItem.indent > baseIndent) {
          const sub = consumeList(lines, i, tokens);
          extra += sub.html;
          i = sub.next;
          continue;
        }
        break; // sibling item or a different list at this level
      }
      const tokIndex = isTokenOnly(line);
      if (tokIndex !== null) {
        const tok = tokens[tokIndex];
        if (isBlockToken(tok)) {
          const indent = (/^[ \t]*/.exec(line)?.[0] || '').replace(/\t/g, '    ').length;
          if (indent > baseIndent) {
            extra += renderBlockToken(tok, tokens);
            i += 1;
            continue;
          }
          break; // top-level display math/code ends the list
        }
      }
      const indent = (/^[ \t]*/.exec(line)?.[0] || '').replace(/\t/g, '    ').length;
      if (indent > baseIndent) {
        text += `\n${line.trim()}`;
        i += 1;
        continue;
      }
      break;
    }
    html += `<li>${renderInline(text, tokens)}${extra}</li>`;
  }
  html += `</${tag}>`;
  return { html, next: i };
}

function startsBlock(lines, i, tokens) {
  const line = lines[i];
  if (!line.trim()) return true;
  const tokIndex = isTokenOnly(line);
  if (tokIndex !== null && isBlockToken(tokens[tokIndex])) return true;
  if (matchHeading(line) || isHr(line) || matchBlockquote(line) || matchList(line)) return true;
  if (isTableStart(lines, i)) return true;
  return false;
}

function renderBlocks(text, tokens) {
  const lines = text.split('\n');
  let html = '';
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    // Fenced code, display math, raw SVG blocks.
    const tokIndex = isTokenOnly(line);
    if (tokIndex !== null && isBlockToken(tokens[tokIndex])) {
      html += renderBlockToken(tokens[tokIndex], tokens);
      i += 1;
      continue;
    }

    // Headings
    const heading = matchHeading(line);
    if (heading) {
      const level = Math.min(6, heading[1].length + 1); // h2..h6 inside a card
      html += `<h${level}>${renderInline(heading[2], tokens)}</h${level}>`;
      i += 1;
      continue;
    }

    // Horizontal rule
    if (isHr(line)) {
      html += '<hr>';
      i += 1;
      continue;
    }

    // Blockquote (recursive blocks)
    if (matchBlockquote(line)) {
      const inner = [];
      while (i < lines.length) {
        const q = matchBlockquote(lines[i]);
        if (!q) break;
        inner.push(q[1]);
        i += 1;
      }
      html += `<blockquote>${renderBlocks(inner.join('\n'), tokens)}</blockquote>`;
      continue;
    }

    // GFM-style table
    if (isTableStart(lines, i)) {
      const header = splitTableRow(lines[i]);
      const aligns = tableAlignments(lines[i + 1]);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !matchBlockquote(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const colCount = Math.max(header.length, aligns.length, ...rows.map((r) => r.length));
      const cell = (tag, content, col) => {
        const align = aligns[col] ? ` style="text-align:${aligns[col]}"` : '';
        return `<${tag}${align}>${renderInline(String(content ?? '').trim(), tokens)}</${tag}>`;
      };
      const headHtml = Array.from({ length: colCount }, (_, c) => cell('th', header[c] || '', c)).join('');
      const bodyHtml = rows.map((row) => `<tr>${Array.from({ length: colCount }, (_, c) => cell('td', row[c] || '', c)).join('')}</tr>`).join('');
      html += `<div class="md-table-wrap"><table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`;
      continue;
    }

    // Lists (with recursive nested lists and indented continuations)
    if (matchList(line)) {
      const list = consumeList(lines, i, tokens);
      html += list.html;
      i = list.next;
      continue;
    }

    // Paragraph: collect until a blank line or another block starts.
    const para = [line];
    i += 1;
    while (i < lines.length && !startsBlock(lines, i, tokens)) {
      para.push(lines[i]);
      i += 1;
    }
    html += `<p>${renderInline(para.join('\n'), tokens)}</p>`;
  }

  return html;
}

/* -------------------------------- public API ----------------------------- */

/**
 * Render Markdown + LaTeX safely to HTML.
 * @param {string} source
 * @returns {string} sanitized HTML
 */
export function renderMarkdown(source) {
  const env = preprocess(source);
  return renderBlocks(env.text, env.tokens);
}

/**
 * Flatten Markdown to a single plain-text line for card lists, search and
 * accessible labels. Math becomes "[math]", attachments become "[attachment]".
 */
export function plainText(source, maxLength = 160) {
  let t = String(source ?? '').replace(/\r\n?/g, '\n');
  t = t.replace(/<!--[\s\S]*?-->/g, ' ');
  t = t.replace(/^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]{0,3}\1[ \t]*$/gm, ' [code] ');
  t = t.replace(/<svg\b[\s\S]*?<\/svg\s*>/gi, ' [diagram] ');
  t = t.replace(/!\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g, ' [attachment] ');
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, ' [image] ');
  t = t.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (m, target, alias) => alias || target);
  t = t.replace(/\$\$[\s\S]*?\$\$/g, ' [math] ');
  t = t.replace(/\\\[[\s\S]*?\\\]/g, ' [math] ');
  t = t.replace(/\\\([\s\S]*?\\\)/g, ' [math] ');
  t = t.replace(/\$[^$\n]+\$/g, ' [math] ');
  t = t.replace(/`([^`\n]+)`/g, '$1');
  t = t.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
  t = t.replace(/^[ \t]*>[ \t]?/gm, '');
  t = t.replace(/^[ \t]*([-*+]|\d+[.)])[ \t]+/gm, '');
  t = t.replace(/^[ \t]*\|?[ \t:|-]+\|[ \t:|-]*$/gm, ' ');
  t = t.replace(/\[([^\]\n]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/[*_~=`#>|]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if (t.length > maxLength) t = `${t.slice(0, maxLength - 1).trimEnd()}…`;
  return t;
}

/** Escape helper re-exported for callers building small HTML snippets. */
export { escapeHtml };
