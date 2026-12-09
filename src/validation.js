import { z } from 'zod';

export const ALLOWED_TOOLS = Object.freeze([
  'search_topic',
  'save_notes',
  'generate_schedule',
  'export_ics',
]);

export const VALIDATION_RULES = Object.freeze({
  TOPIC_MIN_LENGTH: 3,
  TOPIC_MAX_LENGTH: 100,
  MIN_DAYS_AHEAD: 1,
  MAX_DAYS_AHEAD: 60,
  MIN_HOURS_PER_DAY: 0.5,
  MAX_HOURS_PER_DAY: 12,
  HOURS_STEP: 0.5,
  SUBTOPIC_MIN_LENGTH: 2,
  SUBTOPIC_MAX_LENGTH: 80,
  MAX_SUBTOPICS: 5,
  MAX_NOTE_LENGTH: 500,
  MAX_REQUEST_BODY_BYTES: 10 * 1024,
});

// Letters (any language), combining marks (e.g. Hindi vowel signs), digits, spaces, and allowed punctuation.
const TOPIC_ALLOWED_CHAR_REGEX = /^[\p{L}\p{M}\p{N} .,:;&()'+#/-]+$/u;
const SUBTOPIC_ALLOWED_CHAR_REGEX = /^[\p{L}\p{M}\p{N} .,:;&()'+#/-]+$/u;
const CONTROL_OR_ANGLE_REGEX = /[\u0000-\u001F\u007F<>]/;
const DATE_FORMAT_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const VALIDATION_MESSAGES = Object.freeze({
  TOPIC_EMPTY: 'Enter a topic (3 to 100 characters).',
  TOPIC_MIN: 'The topic must be at least 3 characters.',
  TOPIC_MAX: 'The topic must be 100 characters or fewer.',
  TOPIC_CHARS: "Use letters, numbers, spaces and . , : ; & ( ) ' + # / - only.",
  DATE_INVALID: 'Choose a valid exam date.',
  DATE_NOT_FUTURE: 'The exam date must be after today.',
  DATE_TOO_FAR: 'The exam date must be within 60 days.',
  HOURS_EMPTY: 'Enter the hours you can study each day.',
  HOURS_RANGE: 'Enter a number from 0.5 to 12.',
  HOURS_STEP: 'Use steps of 0.5 hours, for example 1.5.',
});

/**
 * Return today's UTC calendar date formatted as YYYY-MM-DD.
 * @param {Date} [now]
 * @returns {string}
 */
export function getTodayUtcDate(now = new Date()) {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parse a YYYY-MM-DD string into a UTC midnight epoch timestamp, or null if invalid calendar date.
 * @param {string} dateStr
 * @returns {number | null}
 */
export function parseStrictUtcDateMs(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_FORMAT_REGEX.test(dateStr)) {
    return null;
  }
  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

/**
 * Compute whole UTC calendar days between two YYYY-MM-DD dates (toDate - fromDate).
 * @param {string} fromDate
 * @param {string} toDate
 * @returns {number}
 */
export function diffUtcDays(fromDate, toDate) {
  const fromMs = parseStrictUtcDateMs(fromDate);
  const toMs = parseStrictUtcDateMs(toDate);
  if (fromMs === null || toMs === null) {
    throw new Error('Invalid YYYY-MM-DD date passed to diffUtcDays.');
  }
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

/**
 * Add an integer number of days to a YYYY-MM-DD UTC date.
 * @param {string} dateStr
 * @param {number} offsetDays
 * @returns {string}
 */
export function addUtcDays(dateStr, offsetDays) {
  const baseMs = parseStrictUtcDateMs(dateStr);
  if (baseMs === null) {
    throw new Error('Invalid YYYY-MM-DD date passed to addUtcDays.');
  }
  return getTodayUtcDate(new Date(baseMs + offsetDays * MS_PER_DAY));
}

/**
 * Normalize whitespace in a topic string (trim ends and collapse internal spaces).
 * @param {string} raw
 * @returns {string}
 */
export function normalizeTopic(raw) {
  return raw.trim().replace(/ +/g, ' ');
}

/**
 * Validate a topic field and return an error message or null if valid.
 * @param {unknown} raw
 * @returns {{ value: string | null, error: string | null }}
 */
function validateTopicField(raw) {
  if (typeof raw !== 'string') {
    return { value: null, error: VALIDATION_MESSAGES.TOPIC_EMPTY };
  }
  if (CONTROL_OR_ANGLE_REGEX.test(raw)) {
    return { value: null, error: VALIDATION_MESSAGES.TOPIC_CHARS };
  }
  const normalized = normalizeTopic(raw);
  if (normalized.length === 0) {
    return { value: null, error: VALIDATION_MESSAGES.TOPIC_EMPTY };
  }
  if (normalized.length < VALIDATION_RULES.TOPIC_MIN_LENGTH) {
    return { value: null, error: VALIDATION_MESSAGES.TOPIC_MIN };
  }
  if (normalized.length > VALIDATION_RULES.TOPIC_MAX_LENGTH) {
    return { value: null, error: VALIDATION_MESSAGES.TOPIC_MAX };
  }
  if (!TOPIC_ALLOWED_CHAR_REGEX.test(normalized)) {
    return { value: null, error: VALIDATION_MESSAGES.TOPIC_CHARS };
  }
  return { value: normalized, error: null };
}

/**
 * Validate an examDate field against today's UTC date.
 * @param {unknown} raw
 * @param {string} todayUtc
 * @returns {{ value: string | null, daysAvailable: number | null, error: string | null }}
 */
function validateExamDateField(raw, todayUtc) {
  if (typeof raw !== 'string') {
    return { value: null, daysAvailable: null, error: VALIDATION_MESSAGES.DATE_INVALID };
  }
  const trimmed = raw.trim();
  const parsedMs = parseStrictUtcDateMs(trimmed);
  if (parsedMs === null) {
    return { value: null, daysAvailable: null, error: VALIDATION_MESSAGES.DATE_INVALID };
  }
  const daysAvailable = diffUtcDays(todayUtc, trimmed);
  if (daysAvailable < VALIDATION_RULES.MIN_DAYS_AHEAD) {
    return { value: null, daysAvailable: null, error: VALIDATION_MESSAGES.DATE_NOT_FUTURE };
  }
  if (daysAvailable > VALIDATION_RULES.MAX_DAYS_AHEAD) {
    return { value: null, daysAvailable: null, error: VALIDATION_MESSAGES.DATE_TOO_FAR };
  }
  return { value: trimmed, daysAvailable, error: null };
}

/**
 * Validate hoursPerDay as a strict finite JSON number in [0.5, 12] in steps of 0.5.
 * @param {unknown} raw
 * @returns {{ value: number | null, error: string | null }}
 */
function validateHoursField(raw) {
  if (raw === undefined || raw === null) {
    return { value: null, error: VALIDATION_MESSAGES.HOURS_EMPTY };
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return { value: null, error: VALIDATION_MESSAGES.HOURS_RANGE };
  }
  if (raw < VALIDATION_RULES.MIN_HOURS_PER_DAY || raw > VALIDATION_RULES.MAX_HOURS_PER_DAY) {
    return { value: null, error: VALIDATION_MESSAGES.HOURS_RANGE };
  }
  if (!Number.isInteger(raw * 2)) {
    return { value: null, error: VALIDATION_MESSAGES.HOURS_STEP };
  }
  return { value: raw, error: null };
}

/**
 * Validate the POST /api/plan request body using strict field rules and return all field errors at once.
 * @param {unknown} body
 * @param {string} [todayUtc]
 * @returns {{
 *   ok: true,
 *   data: { topic: string, examDate: string, hoursPerDay: number },
 *   daysAvailable: number,
 *   todayUtc: string
 * } | {
 *   ok: false,
 *   error: { code: 'VALIDATION_ERROR', message: string, fields: Record<string, string> }
 * }}
 */
export function validatePlanRequest(body, todayUtc = getTodayUtcDate()) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return {
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request body must be a JSON object.',
        fields: {},
      },
    };
  }

  const record = /** @type {Record<string, unknown>} */ (body);
  const allowedKeys = new Set(['topic', 'examDate', 'hoursPerDay']);
  const unknownKeys = Object.keys(record).filter((key) => !allowedKeys.has(key));

  const fields = /** @type {Record<string, string>} */ ({});
  const topicCheck = validateTopicField(record.topic);
  if (topicCheck.error) {
    fields.topic = topicCheck.error;
  }

  const dateCheck = validateExamDateField(record.examDate, todayUtc);
  if (dateCheck.error) {
    fields.examDate = dateCheck.error;
  }

  const hoursCheck = validateHoursField(record.hoursPerDay);
  if (hoursCheck.error) {
    fields.hoursPerDay = hoursCheck.error;
  }

  if (unknownKeys.length > 0 || Object.keys(fields).length > 0) {
    const message =
      unknownKeys.length > 0
        ? `Unexpected request property: ${unknownKeys.join(', ')}.`
        : 'Please fix the highlighted fields and try again.';
    return {
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message,
        fields,
      },
    };
  }

  return {
    ok: true,
    data: {
      topic: /** @type {string} */ (topicCheck.value),
      examDate: /** @type {string} */ (dateCheck.value),
      hoursPerDay: /** @type {number} */ (hoursCheck.value),
    },
    daysAvailable: /** @type {number} */ (dateCheck.daysAvailable),
    todayUtc,
  };
}

const subTopicSchema = z
  .string()
  .refine((val) => !CONTROL_OR_ANGLE_REGEX.test(val), {
    message: 'Sub-topic contains disallowed control or angle-bracket characters.',
  })
  .transform((val) => normalizeTopic(val))
  .refine(
    (val) =>
      val.length >= VALIDATION_RULES.SUBTOPIC_MIN_LENGTH &&
      val.length <= VALIDATION_RULES.SUBTOPIC_MAX_LENGTH,
    {
      message: 'Sub-topic must be between 2 and 80 characters.',
    }
  )
  .refine((val) => SUBTOPIC_ALLOWED_CHAR_REGEX.test(val), {
    message: 'Sub-topic contains disallowed characters.',
  });

const noteTextSchema = z
  .string()
  .refine((val) => !CONTROL_OR_ANGLE_REGEX.test(val.replace(/[\r\n]/g, ' ')), {
    message: 'Note contains disallowed control or angle-bracket characters.',
  })
  .transform((val) => val.trim())
  .refine((val) => val.length >= 1 && val.length <= VALIDATION_RULES.MAX_NOTE_LENGTH, {
    message: 'Note must be between 1 and 500 characters.',
  });

const toolSchemas = {
  search_topic: z
    .object({
      subTopic: subTopicSchema,
    })
    .strict(),
  save_notes: z
    .object({
      notes: z
        .array(
          z
            .object({
              subTopic: subTopicSchema,
              note: noteTextSchema,
            })
            .strict()
        )
        .min(1)
        .max(VALIDATION_RULES.MAX_SUBTOPICS),
    })
    .strict(),
  generate_schedule: z
    .object({
      subTopics: z.array(subTopicSchema).min(1).max(VALIDATION_RULES.MAX_SUBTOPICS),
    })
    .strict(),
  export_ics: z.object({}).strict(),
};

/**
 * Validate a model-requested tool call against the allowlist and strict zod argument schemas.
 * @param {unknown} toolName
 * @param {unknown} rawArgs
 * @returns {{ ok: true, toolName: string, args: Record<string, unknown> } | { ok: false, error: string }}
 */
export function validateToolCall(toolName, rawArgs) {
  if (typeof toolName !== 'string' || !ALLOWED_TOOLS.includes(toolName)) {
    return {
      ok: false,
      error: `Tool "${String(toolName)}" is not allowlisted.`,
    };
  }

  const normalizedArgs =
    toolName === 'export_ics' && (rawArgs === undefined || rawArgs === null) ? {} : rawArgs;

  if (normalizedArgs === null || typeof normalizedArgs !== 'object' || Array.isArray(normalizedArgs)) {
    return {
      ok: false,
      error: `Arguments for tool "${toolName}" must be a JSON object.`,
    };
  }

  const schema = toolSchemas[/** @type {keyof typeof toolSchemas} */ (toolName)];
  const parsed = schema.safeParse(normalizedArgs);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => issue.message).join('; ');
    return {
      ok: false,
      error: `Invalid arguments for "${toolName}": ${detail}`,
    };
  }

  return {
    ok: true,
    toolName,
    args: parsed.data,
  };
}
