import { randomUUID } from 'node:crypto';

const PRODID = '-//Study Sprint Agent//PromptWars//EN';
const MAX_ICS_BYTES = 100 * 1024;
const MAX_LINE_OCTETS = 75;
const START_MINUTES = 9 * 60; // 09:00 local floating time

/**
 * Format a Date instance into UTC ICS DTSTAMP format (YYYYMMDDTHHMMSSZ).
 * @param {Date} [date]
 * @returns {string}
 */
export function formatUtcDtstamp(date = new Date()) {
  const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}T${hh}${min}${ss}Z`;
}

/**
 * Format YYYY-MM-DD and minutes-from-midnight as floating ICS local datetime (YYYYMMDDTHHMMSS).
 * @param {string} dateStr
 * @param {number} minutesFromMidnight
 * @returns {string}
 */
function formatFloatingLocalDateTime(dateStr, minutesFromMidnight) {
  const compactDate = dateStr.replace(/-/g, '');
  const hours = Math.floor(minutesFromMidnight / 60);
  const mins = minutesFromMidnight % 60;
  return `${compactDate}T${String(hours).padStart(2, '0')}${String(mins).padStart(2, '0')}00`;
}

/**
 * Sanitize and escape text per RFC 5545 Section 3.3.11 so user/model input cannot inject properties.
 * @param {string} value
 * @returns {string}
 */
export function escapeIcsText(value) {
  const normalized = String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip ASCII control characters except \n (which becomes escaped \n).
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '');

  return normalized
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/**
 * Fold a single logical ICS line to at most 75 UTF-8 octets using CRLF + single space,
 * never splitting multi-byte UTF-8 characters or surrogate pairs.
 * @param {string} line
 * @returns {string}
 */
export function foldIcsLine(line) {
  if (Buffer.byteLength(line, 'utf8') <= MAX_LINE_OCTETS) {
    return line;
  }

  const folded = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes + chBytes > MAX_LINE_OCTETS && current.length > 0) {
      folded.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }

  if (current.length > 0) {
    folded.push(current);
  }

  return folded.join('\r\n');
}

/**
 * Build the DESCRIPTION text for one scheduled day, including tasks and source URLs.
 * @param {import('./generateSchedule.js').Day} day
 * @returns {string}
 */
function buildDayDescription(day) {
  const lines = ['Tasks:'];
  for (const task of day.tasks) {
    lines.push(`- ${task}`);
  }
  if (Array.isArray(day.sources) && day.sources.length > 0) {
    lines.push('', 'Sources:');
    for (const source of day.sources) {
      lines.push(`- ${source.title}: ${source.url}`);
    }
  }
  return lines.join('\n');
}

/**
 * Pure RFC 5545 ICS generator (no Gemini SDK, no I/O).
 * @param {{
 *   topic: string,
 *   days: import('./generateSchedule.js').Day[],
 *   dtstamp?: string,
 *   uidFactory?: () => string
 * }} params
 * @returns {string}
 */
export function buildIcs({
  topic,
  days,
  dtstamp = formatUtcDtstamp(),
  uidFactory = () => `${randomUUID()}@studysprint.local`,
}) {
  if (!Array.isArray(days) || days.length === 0) {
    throw new Error('Cannot export ICS without at least one scheduled day.');
  }

  const rawLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'CALSCALE:GREGORIAN',
  ];

  for (const day of days) {
    const dtStart = formatFloatingLocalDateTime(day.date, START_MINUTES);
    const dtEnd = formatFloatingLocalDateTime(day.date, START_MINUTES + day.durationMinutes);
    const summary = escapeIcsText(`${day.title} - ${topic}`);
    const description = escapeIcsText(buildDayDescription(day));

    rawLines.push(
      'BEGIN:VEVENT',
      `UID:${escapeIcsText(uidFactory())}`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${description}`,
      'END:VEVENT'
    );
  }

  rawLines.push('END:VCALENDAR');

  const foldedLines = rawLines.map(foldIcsLine);
  const ics = `${foldedLines.join('\r\n')}\r\n`;

  if (Buffer.byteLength(ics, 'utf8') > MAX_ICS_BYTES) {
    throw new Error('Generated ICS exceeds the 100 KB size limit.');
  }

  return ics;
}

/**
 * Export RFC 5545 ICS calendar text from the active Session schedule.
 * Accepts no model-supplied arguments.
 * @param {import('../session.js').createSession extends (...args: any[]) => infer S ? S : any} session
 * @returns {string}
 */
export function exportIcs(session) {
  if (!session?.schedule || !Array.isArray(session.schedule) || session.schedule.length === 0) {
    throw new Error('Cannot export ICS before a schedule has been generated.');
  }
  const ics = buildIcs({
    topic: session.input.topic,
    days: session.schedule,
  });
  session.ics = ics;
  return ics;
}
