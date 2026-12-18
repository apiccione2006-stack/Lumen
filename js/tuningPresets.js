/**
 * tuningPresets.js — friendly difficulty presets per subject/deck.
 *
 * Presets map onto the existing scheduler tuning fields:
 *   easeMultiplier → interval growth after the first successful review
 *   maxInterval    → cap on how long a card can wait
 * "standard" clears both overrides so the deck uses built-in defaults or
 * inherits its nearest tuned parent.
 */

export const DIFFICULTY_ORDER = ['veryEasy', 'easy', 'standard', 'hard', 'veryHard'];

export const DIFFICULTY_PRESETS = Object.freeze({
  veryEasy: {
    id: 'veryEasy', label: 'Very easy', easeMultiplier: 1.5, maxInterval: 540,
    desc: 'Faster growth · up to 18 months between reviews',
  },
  easy: {
    id: 'easy', label: 'Easy', easeMultiplier: 1.25, maxInterval: 365,
    desc: 'Slightly faster growth · up to 1 year',
  },
  standard: {
    id: 'standard', label: 'Standard', easeMultiplier: null, maxInterval: null,
    desc: 'Built-in default, or inherit from the parent folder',
  },
  hard: {
    id: 'hard', label: 'Hard', easeMultiplier: 0.75, maxInterval: 90,
    desc: 'Gentler growth · reviewed at least every 3 months',
  },
  veryHard: {
    id: 'veryHard', label: 'Very hard', easeMultiplier: 0.5, maxInterval: 60,
    desc: 'Slowest growth · reviewed at least every 2 months',
  },
});

export function difficultyPreset(id) {
  return DIFFICULTY_PRESETS[id] || DIFFICULTY_PRESETS.standard;
}

/** Which preset matches the deck's OWN tuning, or 'custom' for mixed values. */
export function matchDifficulty(own = {}) {
  const hasEase = own.easeMultiplier !== undefined && own.easeMultiplier !== null && own.easeMultiplier !== '';
  const hasMax = own.maxInterval !== undefined && own.maxInterval !== null && own.maxInterval !== '';
  if (!hasEase && !hasMax) return 'standard';
  if (hasEase && hasMax) {
    for (const id of DIFFICULTY_ORDER) {
      const p = DIFFICULTY_PRESETS[id];
      if (p.easeMultiplier !== null && Math.abs(Number(own.easeMultiplier) - p.easeMultiplier) < 0.001 && Number(own.maxInterval) === p.maxInterval) return id;
    }
  }
  return 'custom';
}
