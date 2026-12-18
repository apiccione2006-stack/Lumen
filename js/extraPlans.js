/**
 * extraPlans.js — shared metadata for extra reviews planned from the Calendar.
 *
 * A plan is stored in state.extraPlans as:
 *   { id, date: 'YYYY-MM-DD', mode, deckId: string|null,
 *     createdAt, updatedAt, doneAt: number|null, deletedAt: number }
 *
 * Modes:
 *   all      → every card in the chosen folder, due or not (new, Red/learning, known)
 *   known    → only known cards (Orange/Yellow/Green history), even when not due
 *   learning → only new + Red/learning cards, regardless of due date
 *
 * Plans are extra sessions added alongside the algorithmic Morning/Evening
 * sessions for that date. They never change due dates until the cards are
 * actually reviewed in the extra session.
 */

export const EXTRA_PLAN_MODES = ['all', 'known', 'learning'];

export const EXTRA_PLAN_MODE_META = Object.freeze({
  all: {
    label: 'Full folder',
    short: 'All cards',
    desc: 'Every card in the folder: new, Red/learning and known — even cards not due yet.',
    icon: 'layers',
  },
  known: {
    label: 'Known cards only',
    short: 'Known only',
    desc: 'Only cards you already know (Orange, Yellow or Green), even if not due yet. Evening-style extra.',
    icon: 'moon',
  },
  learning: {
    label: 'New & Red only',
    short: 'New & Red',
    desc: 'Only new cards and Red/learning cards, even if their retry is scheduled later. Morning-style extra.',
    icon: 'sun',
  },
});

export const EXTRA_PLAN_ID_PREFIX = 'p_';

export function extraPlanModeMeta(mode) {
  return EXTRA_PLAN_MODE_META[mode] || EXTRA_PLAN_MODE_META.all;
}
