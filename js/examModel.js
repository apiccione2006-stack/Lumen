/**
 * examModel.js — pure exam-plan scheduling and workload heuristics.
 *
 * An exam plan repeats a full-folder extra review on the days suggested by the
 * chosen intensity, always including the day before the exam, then stops on
 * exam day. Generated days are materialized as ordinary extra plans (linked by
 * examId), so they show up in Calendar/Home/Plan and behave like any extra.
 */

import { addDays, daysBetween, isValidDayKey } from './scheduler.js';

export const EXAM_INTENSITIES = ['light', 'medium', 'intense'];

export const EXAM_INTENSITY_META = Object.freeze({
  light: { label: 'Light', everyDays: 3, desc: 'A full review about every 3 days, plus the day before the exam.' },
  medium: { label: 'Medium', everyDays: 2, desc: 'A full review about every 2 days, plus the day before the exam.' },
  intense: { label: 'Intense', everyDays: 1, desc: 'A full review every day until the day before the exam.' },
});

export function examIntensityMeta(intensity) {
  return EXAM_INTENSITY_META[intensity] || EXAM_INTENSITY_META.medium;
}

/** Day keys (today..day before exam) on which the exam plan schedules an extra review. */
export function computeExamDates(today, examDate, intensity = 'medium') {
  if (!isValidDayKey(today) || !isValidDayKey(examDate) || examDate <= today) return [];
  if (!EXAM_INTENSITIES.includes(intensity)) return [];
  const every = examIntensityMeta(intensity).everyDays;
  const totalDays = daysBetween(today, examDate); // examDate - today
  const dates = [];
  for (let offset = 0; offset < totalDays; offset += every) {
    dates.push(addDays(today, offset));
  }
  const dayBefore = addDays(examDate, -1);
  if (dayBefore >= today && !dates.includes(dayBefore)) dates.push(dayBefore);
  return dates.sort();
}

export function examDaysRemaining(today, examDate) {
  if (!isValidDayKey(today) || !isValidDayKey(examDate)) return 0;
  return Math.max(0, daysBetween(today, examDate));
}

/** Simple, transparent workload assessment shown in the exam planner. */
export function assessExamLoad({ totalCards = 0, sessions = 0, examDate = '', today = '' } = {}) {
  const days = examDaysRemaining(today, examDate);
  if (sessions === 0) {
    return {
      level: 'empty',
      label: days === 0 ? 'Exam is today' : 'No study days available',
      hint: days === 0 ? 'Choose a future exam date to generate review days.' : 'No review day fits before the exam date.',
      days,
    };
  }
  if (totalCards === 0) {
    return {
      level: 'empty',
      label: 'No cards in this folder',
      hint: 'Pick another subject or sub-folder to generate the exam reviews.',
      days,
    };
  }
  const totalReviews = totalCards * sessions;
  if (totalCards > 180 || (sessions >= 6 && totalCards > 100)) {
    return {
      level: 'heavy',
      label: 'Heavy load',
      hint: 'Each extra session is large. Consider a narrower subject/folder or Light/Medium intensity.',
      days,
      totalReviews,
    };
  }
  if (totalCards > 80 || sessions > 8) {
    return {
      level: 'moderate',
      label: 'Moderate load',
      hint: 'Doable if you keep the scheduled days; shorten the folder if sessions start to pile up.',
      days,
      totalReviews,
    };
  }
  return {
    level: 'sustainable',
    label: 'Sustainable load',
    hint: 'Comfortable workload across the days before the exam.',
    days,
    totalReviews,
  };
}
