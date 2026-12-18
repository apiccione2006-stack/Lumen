/**
 * calendarModel.js — pure helpers for the Calendar tab (history + month grid).
 */

const pad2 = (n) => String(n).padStart(2, '0');

export function monthKeyFromDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

export function isValidMonthKey(key = '') {
  const m = /^(\d{4})-(\d{2})$/.exec(String(key));
  if (!m) return false;
  const month = Number(m[2]);
  return month >= 1 && month <= 12;
}

export function shiftMonthKey(monthKey, delta = 0) {
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1, 12);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`;
}

export function monthTitle(monthKey, locale = undefined) {
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(y, m - 1, 1, 12);
  try {
    return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(dt);
  } catch (err) {
    return dt.toLocaleString();
  }
}

/**
 * Build Monday-first week rows for a month. Each cell is either null (padding)
 * or { dayKey, day, isToday, isFuture }.
 */
export function buildMonthCells(monthKey, today = '') {
  if (!isValidMonthKey(monthKey)) return [];
  const [y, m] = monthKey.split('-').map(Number);
  const firstDow = (new Date(y, m - 1, 1, 12).getDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(y, m, 0, 12).getDate();
  const total = firstDow + daysInMonth;
  const rows = Math.ceil(total / 7);
  const cells = [];
  for (let i = 0; i < rows * 7; i++) {
    const day = i - firstDow + 1;
    if (day < 1 || day > daysInMonth) { cells.push(null); continue; }
    const dayKey = `${y}-${pad2(m)}-${pad2(day)}`;
    cells.push({
      dayKey,
      day,
      isToday: dayKey === today,
      isFuture: !!today && dayKey > today,
    });
  }
  return cells;
}

/** Plain-object daily summary: { 'YYYY-MM-DD': { total, unique, ratings } }. */
export function summarizeHistory(log = []) {
  const raw = {};
  for (const entry of log || []) {
    if (!entry || typeof entry.d !== 'string' || typeof entry.c !== 'string') continue;
    if (!raw[entry.d]) raw[entry.d] = { total: 0, cardCounts: {}, ratings: { red: 0, orange: 0, yellow: 0, green: 0 } };
    const day = raw[entry.d];
    day.total += 1;
    day.cardCounts[entry.c] = (day.cardCounts[entry.c] || 0) + 1;
    if (Object.prototype.hasOwnProperty.call(day.ratings, entry.r)) day.ratings[entry.r] += 1;
  }
  const out = {};
  for (const [date, day] of Object.entries(raw)) {
    out[date] = { total: day.total, unique: Object.keys(day.cardCounts).length, ratings: day.ratings };
  }
  return out;
}

/** Cards reviewed on one day, most recent review first. */
export function getDayCards(log = [], date = '') {
  const byCard = new Map();
  for (const entry of log || []) {
    if (!entry || entry.d !== date || typeof entry.c !== 'string') continue;
    const t = Number(entry.t) || 0;
    let rec = byCard.get(entry.c);
    if (!rec) {
      rec = { id: entry.c, count: 0, lastRating: entry.r, lastTime: t, firstTime: t };
      byCard.set(entry.c, rec);
    }
    rec.count += 1;
    if (t < rec.firstTime) rec.firstTime = t;
    if (t >= rec.lastTime) { rec.lastTime = t; rec.lastRating = entry.r; }
  }
  return [...byCard.values()].sort((a, b) => b.lastTime - a.lastTime || a.id.localeCompare(b.id));
}
