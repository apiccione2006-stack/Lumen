/**
 * reminders.js — optional local study reminders (device-local, no server).
 *
 * Uses the Web Notifications API with timers while Lumen is open (including
 * installed PWAs left in the background). There is no push server, so a
 * reminder cannot wake the app if the OS fully closed it; permission/timers
 * are best-effort and settings explain this.
 */

import * as store from './store.js';
import { loadSessionPrefs } from './sessionPrefs.js';
import { getMorningAllowance } from './studyLimits.js';

const KEY = 'lumen-reminder-prefs-v1';

export const DEFAULT_REMINDER_PREFS = Object.freeze({
  enabled: false,
  morning: '08:00',
  evening: '20:00',
  extras: '10:00',
});

function cleanTime(value, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return fallback;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return fallback;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function loadReminderPrefs() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_REMINDER_PREFS };
    const p = JSON.parse(raw);
    return {
      enabled: p?.enabled === true,
      morning: cleanTime(p?.morning, DEFAULT_REMINDER_PREFS.morning),
      evening: cleanTime(p?.evening, DEFAULT_REMINDER_PREFS.evening),
      extras: cleanTime(p?.extras, DEFAULT_REMINDER_PREFS.extras),
    };
  } catch (err) {
    return { ...DEFAULT_REMINDER_PREFS };
  }
}

export function saveReminderPrefs(patch = {}) {
  const next = { ...loadReminderPrefs(), ...patch };
  const prefs = {
    enabled: next.enabled === true,
    morning: cleanTime(next.morning, DEFAULT_REMINDER_PREFS.morning),
    evening: cleanTime(next.evening, DEFAULT_REMINDER_PREFS.evening),
    extras: cleanTime(next.extras, DEFAULT_REMINDER_PREFS.extras),
  };
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (err) { /* private mode */ }
  return prefs;
}

/** Next local Date at HH:MM strictly after `now`. */
export function nextOccurrence(now, time = '08:00') {
  const clean = cleanTime(time, '08:00');
  const [hh, mm] = clean.split(':').map(Number);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

function notificationSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function reminderPermission() {
  if (!notificationSupported()) return 'unsupported';
  return Notification.permission || 'default';
}

function buildMessage(kind) {
  const today = store.getDerived().today;
  if (kind === 'morning') {
    const prefs = loadSessionPrefs();
    const allowance = getMorningAllowance(today);
    const q = allowance.remaining === null
      ? store.getQueueSummary('morning')
      : store.getQueueSummary('morning', { newCardLimit: allowance.remaining });
    if (q.toReview <= 0) return null;
    const bits = [];
    if (q.due > 0) bits.push(`${q.due} Red ${q.due === 1 ? 'retry' : 'retries'}`);
    if (prefs.pauseNew) bits.push('new cards paused');
    else if (q.new > 0) bits.push(`${q.new} new ${q.new === 1 ? 'card' : 'cards'} to choose`);
    return {
      title: 'Lumen · Morning Session',
      body: bits.length ? `${bits.join(' · ')}. Open Lumen to choose your subjects.` : 'Your Morning Session is ready.',
      tag: 'lumen-morning',
    };
  }
  if (kind === 'evening') {
    const q = store.getQueueSummary('evening');
    if (q.toReview <= 0) return null;
    return {
      title: 'Lumen · Evening Session',
      body: `${q.toReview} known ${q.toReview === 1 ? 'card is' : 'cards are'} due for review tonight.`,
      tag: 'lumen-evening',
    };
  }
  if (kind === 'extras') {
    const plans = store.getExtraPlansOn(today).filter((plan) => !plan.doneAt);
    if (!plans.length) return null;
    return {
      title: 'Lumen · Extra reviews planned today',
      body: `${plans.length} planned extra ${plans.length === 1 ? 'review is' : 'reviews are'} waiting. Open Calendar or Home to start.`,
      tag: 'lumen-extras',
    };
  }
  return null;
}

export class ReminderManager {
  constructor(app) {
    this.app = app;
    this.timers = new Map();
    this.started = false;
    this._onVisible = () => { if (document.visibilityState === 'visible') this.schedule(); };
  }

  start() {
    if (!this.started) {
      this.started = true;
      document.addEventListener('visibilitychange', this._onVisible);
    }
    this.schedule();
  }

  clear() {
    for (const id of this.timers.values()) clearTimeout(id);
    this.timers.clear();
  }

  /** (Re)schedule today's remaining reminder timers. */
  schedule(now = new Date()) {
    this.clear();
    const prefs = loadReminderPrefs();
    if (!prefs.enabled || !notificationSupported() || Notification.permission !== 'granted') return false;
    for (const kind of ['morning', 'evening', 'extras']) {
      const next = nextOccurrence(now, prefs[kind]);
      const delay = Math.min(2147480000, Math.max(50, next.getTime() - now.getTime()));
      const id = setTimeout(() => {
        this.timers.delete(kind);
        try { this.fire(kind); } catch (err) { /* noop */ }
        this.schedule();
      }, delay);
      this.timers.set(kind, id);
    }
    return true;
  }

  fire(kind) {
    if (!notificationSupported() || Notification.permission !== 'granted') return false;
    const msg = buildMessage(kind);
    if (!msg) return false;
    try {
      const n = new Notification(msg.title, {
        body: msg.body,
        tag: msg.tag,
        icon: './icons/icon-192.png',
        badge: './icons/favicon-32.png',
      });
      n.onclick = () => {
        try { window.focus(); } catch (err) { /* noop */ }
        try { n.close(); } catch (err) { /* noop */ }
      };
      return true;
    } catch (err) {
      return false;
    }
  }

  async enable() {
    if (!notificationSupported()) return { ok: false, permission: 'unsupported' };
    let permission = Notification.permission;
    if (permission !== 'granted') {
      try { permission = await Notification.requestPermission(); } catch (err) { permission = Notification.permission; }
    }
    if (permission === 'granted') {
      saveReminderPrefs({ enabled: true });
      this.schedule();
      return { ok: true, permission };
    }
    saveReminderPrefs({ enabled: false });
    this.clear();
    return { ok: false, permission };
  }

  disable() {
    saveReminderPrefs({ enabled: false });
    this.clear();
  }

  reschedule() {
    return this.schedule();
  }

  async sendTest() {
    if (!notificationSupported()) return { ok: false, permission: 'unsupported' };
    let permission = Notification.permission;
    if (permission !== 'granted') {
      try { permission = await Notification.requestPermission(); } catch (err) { permission = Notification.permission; }
    }
    if (permission !== 'granted') return { ok: false, permission };
    try {
      const n = new Notification('Lumen · Test reminder', {
        body: 'Study reminders are working on this device.',
        tag: 'lumen-test',
        icon: './icons/icon-192.png',
      });
      n.onclick = () => { try { window.focus(); n.close(); } catch (err) { /* noop */ } };
      return { ok: true, permission };
    } catch (err) {
      return { ok: false, permission };
    }
  }
}
