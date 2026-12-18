/**
 * statsModel.js — pure statistics & workload forecast helpers.
 *
 * Card-level helpers mirror the store/scheduler rules without importing the
 * store: a card is "new" when reviews === 0 and "known" once it has a
 * non-Red rating with interval > 0 and no pending morning retry.
 */

import { addDays, daysBetween, isValidDayKey } from './scheduler.js';

export function cardIsNew(card) {
  return !card?.srs?.reviews;
}

export function cardIsKnown(card) {
  const s = card?.srs;
  if (!s || !s.reviews) return false;
  if (s.lastRating === 'red' || s.pendingQueue === 'morning') return false;
  if (s.suspended === true) return false;
  return (Number(s.interval) || 0) > 0;
}

export function cardIsSuspended(card) {
  return card?.srs?.suspended === true;
}

/** Due reviews per day for the next `days` days (today includes overdue cards). */
export function buildForecast(cards = [], today = '', days = 7) {
  const count = Math.max(1, Math.floor(Number(days) || 7));
  const buckets = Array.from({ length: count }, (_, i) => ({ date: addDays(today, i), count: 0 }));
  let overdue = 0;
  let scheduledTotal = 0;
  for (const card of cards) {
    const s = card?.srs;
    if (!s || !s.reviews || s.suspended === true) continue;
    if (!isValidDayKey(s.due)) continue;
    const diff = daysBetween(today, s.due);
    if (s.due <= today) {
      buckets[0].count += 1;
      scheduledTotal += 1;
      if (s.due < today) overdue += 1;
    } else if (diff < count) {
      buckets[diff].count += 1;
      scheduledTotal += 1;
    }
  }
  return { days: buckets, overdue, scheduledTotal };
}

/** Peak load and total scheduled reviews in a rolling window starting today. */
export function forecastWindow(cards = [], today = '', days = 30) {
  const f = buildForecast(cards, today, days);
  let peak = { date: f.days[0]?.date || today, count: 0 };
  for (const bucket of f.days) if (bucket.count > peak.count) peak = bucket;
  return { ...f, peak, averagePerDay: f.scheduledTotal / Math.max(1, days) };
}

/** Aggregate ratings from a review log (all entries or those on/after since). */
export function summarizeLog(log = [], { since = null } = {}) {
  const ratings = { red: 0, orange: 0, yellow: 0, green: 0 };
  const activeDays = new Set();
  let total = 0;
  let minDate = null;
  let maxDate = null;
  for (const e of log || []) {
    if (!e || typeof e.d !== 'string' || !isValidDayKey(e.d)) continue;
    if (since && e.d < since) continue;
    if (Object.prototype.hasOwnProperty.call(ratings, e.r)) ratings[e.r] += 1;
    total += 1;
    activeDays.add(e.d);
    if (!minDate || e.d < minDate) minDate = e.d;
    if (!maxDate || e.d > maxDate) maxDate = e.d;
  }
  const success = ratings.orange + ratings.yellow + ratings.green;
  return {
    total,
    ratings,
    activeDays: activeDays.size,
    retention: total ? success / total : 0,
    redRate: total ? ratings.red / total : 0,
    from: minDate,
    to: maxDate,
  };
}

/** Card-state counts for mastery bars. */
export function masteryCounts(cards = [], today = '') {
  const out = { total: 0, new: 0, learning: 0, known: 0, suspended: 0, due: 0 };
  for (const card of cards) {
    out.total += 1;
    if (card?.srs?.suspended === true) { out.suspended += 1; continue; }
    if (cardIsNew(card)) { out.new += 1; continue; }
    if (cardIsKnown(card)) {
      out.known += 1;
      if (card.srs.due <= today) out.due += 1;
    } else {
      out.learning += 1;
      if (card.srs.due <= today) out.due += 1;
    }
  }
  return out;
}

/** Count first-time new-card introductions from the review log on one day. */
export function countNewIntroduced(log = [], date = '') {
  let n = 0;
  for (const e of log || []) {
    if (e && e.d === date && e.n) n += 1;
  }
  return n;
}
