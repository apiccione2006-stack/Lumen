/**
 * studyLimits.js — daily new-card allowance + pause-new helpers.
 */

import * as store from './store.js';
import { loadSessionPrefs } from './sessionPrefs.js';

/**
 * @returns {{paused:boolean, limit:number, used:number, remaining:number|null, exhausted:boolean}}
 * remaining === null means "no daily limit configured".
 */
export function getMorningAllowance(today = store.getDerived().today) {
  const prefs = loadSessionPrefs();
  const limit = Math.max(0, Math.floor(Number(prefs.dailyNewLimit) || 0));
  const used = store.getNewIntroducedOn(today);
  const paused = prefs.pauseNew === true;
  const remaining = paused ? 0 : (limit > 0 ? Math.max(0, limit - used) : null);
  return {
    paused,
    limit,
    used,
    remaining,
    exhausted: paused || (remaining !== null && remaining === 0),
  };
}

/** Options to pass to store.getQueueSession/getQueueSummary for Morning. */
export function morningQueryOptions(today = store.getDerived().today) {
  const a = getMorningAllowance(today);
  return a.remaining === null ? {} : { newCardLimit: a.remaining };
}

export function sessionTimeLimitMs() {
  const minutes = Number(loadSessionPrefs().sessionTimeLimit) || 0;
  return minutes > 0 ? Math.round(minutes * 60 * 1000) : 0;
}
