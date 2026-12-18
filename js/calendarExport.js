/**
 * calendarExport.js — export planned extra reviews as an .ics calendar file.
 */

import { addDays } from './scheduler.js';
import { extraPlanModeMeta } from './extraPlans.js';

function icsDate(dayKey) {
  return String(dayKey || '').replace(/-/g, '');
}

function icsEscape(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function foldLine(line) {
  if (line.length <= 73) return line;
  const parts = [];
  let rest = line;
  while (rest.length > 73) {
    parts.push(rest.slice(0, 73));
    rest = ` ${rest.slice(73)}`;
  }
  parts.push(rest);
  return parts.join('\r\n');
}

/**
 * @param {object[]} plans active extra plans
 * @param {{today?: string, scopeLabel?: (plan)=>string}} opts
 * @returns {string} valid iCalendar text (CRLF line endings)
 */
export function buildExtrasIcs(plans = [], { today = '', scopeLabel = null } = {}) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Lumen//Flashcards//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Lumen extra reviews',
  ];
  const active = (plans || [])
    .filter((p) => p && !p.deletedAt && !p.doneAt && typeof p.date === 'string' && (!today || p.date >= today))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
  for (const plan of active) {
    const meta = extraPlanModeMeta(plan.mode);
    const scope = scopeLabel ? scopeLabel(plan) : (plan.deckId || 'All subjects');
    const summary = `Lumen extra review: ${meta.label} — ${scope}`;
    const desc = `Type: ${meta.label}\nFolder: ${scope}\nOpen Lumen → Calendar or Home → Start to review this planned extra session.\nPlan ID: ${plan.id}`;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${icsEscape(plan.id)}@lumen.local`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`LAST-MODIFIED:${stamp}`);
    lines.push(`SEQUENCE:${Math.max(0, Math.floor((Number(plan.updatedAt) || 0) / 1000))}`);
    lines.push(`DTSTART;VALUE=DATE:${icsDate(plan.date)}`);
    lines.push(`DTEND;VALUE=DATE:${icsDate(addDays(plan.date, 1))}`);
    lines.push(foldLine(`SUMMARY:${icsEscape(summary)}`));
    lines.push(foldLine(`DESCRIPTION:${icsEscape(desc)}`));
    lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
