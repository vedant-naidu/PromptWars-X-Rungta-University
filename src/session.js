import { randomUUID } from 'node:crypto';
import { diffUtcDays, getTodayUtcDate, normalizeTopic } from './validation.js';

export const STEP_NAMES = Object.freeze([
  'PLANNING',
  'SEARCHING',
  'SAVING_NOTES',
  'SCHEDULING',
  'EXPORTING',
  'ADAPTING',
  'DONE',
  'ERROR',
]);

export const STEP_STATUSES = Object.freeze(['success', 'error', 'info']);
const MAX_STEP_MESSAGE_LENGTH = 200;

/**
 * Normalize a sub-topic name into a canonical case-insensitive map key.
 * @param {string} name
 * @returns {string}
 */
export function normalizeSubTopicKey(name) {
  return normalizeTopic(String(name)).toLowerCase();
}

/**
 * Create a fresh, request-scoped in-memory Session (never persisted to disk or database).
 * @param {{ topic: string, examDate: string, hoursPerDay: number }} validatedInput
 * @param {string} [todayUtc]
 * @returns {{
 *   id: string,
 *   createdAt: string,
 *   input: { topic: string, examDate: string, hoursPerDay: number },
 *   today: string,
 *   daysAvailable: number,
 *   adapted: boolean,
 *   notes: Map<string, { subTopic: string, note: string }>,
 *   research: Map<string, { subTopic: string, summary: string, keyPoints: string[], sources: Array<{ title: string, url: string }> }>,
 *   subTopics: string[],
 *   schedule: Array<any> | null,
 *   ics: string | null,
 *   steps: Array<{ id: number, step: string, tool: string | null, status: string, message: string }>,
 *   iterations: number,
 *   searchCount: number,
 *   toolErrors: number
 * }}
 */
export function createSession(validatedInput, todayUtc = getTodayUtcDate()) {
  const daysAvailable = diffUtcDays(todayUtc, validatedInput.examDate);

  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    input: Object.freeze({
      topic: validatedInput.topic,
      examDate: validatedInput.examDate,
      hoursPerDay: validatedInput.hoursPerDay,
    }),
    today: todayUtc,
    daysAvailable,
    adapted: daysAvailable < 5,
    notes: new Map(),
    research: new Map(),
    subTopics: [],
    schedule: null,
    ics: null,
    steps: [],
    iterations: 0,
    searchCount: 0,
    toolErrors: 0,
  };
}

/**
 * Append an ordered, validated step record to the Session step log.
 * @param {ReturnType<typeof createSession>} session
 * @param {{
 *   step: string,
 *   tool?: string | null,
 *   status: 'success' | 'error' | 'info',
 *   message: string
 * }} entry
 * @returns {{ id: number, step: string, tool: string | null, status: string, message: string }}
 */
export function addStep(session, { step, tool = null, status, message }) {
  if (!STEP_NAMES.includes(step)) {
    throw new Error(`Invalid step name: ${step}`);
  }
  if (!STEP_STATUSES.includes(status)) {
    throw new Error(`Invalid step status: ${status}`);
  }

  const rawMessage = typeof message === 'string' ? message.trim() : '';
  const safeMessage =
    rawMessage.length > MAX_STEP_MESSAGE_LENGTH
      ? `${rawMessage.slice(0, MAX_STEP_MESSAGE_LENGTH - 3)}...`
      : rawMessage;

  const record = {
    id: session.steps.length + 1,
    step,
    tool,
    status,
    message: safeMessage,
  };
  session.steps.push(record);
  return record;
}
