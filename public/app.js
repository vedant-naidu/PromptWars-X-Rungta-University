/**
 * @fileoverview Study Sprint Agent frontend controller.
 * Uses safe textContent/DOM creation only (no innerHTML, eval, or inline handlers).
 */

const TOPIC_MIN_LENGTH = 3;
const TOPIC_MAX_LENGTH = 100;
const MIN_DAYS_AHEAD = 1;
const MAX_DAYS_AHEAD = 60;
const MIN_HOURS_PER_DAY = 0.5;
const MAX_HOURS_PER_DAY = 12;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const TOPIC_ALLOWED_CHAR_REGEX = /^[\p{L}\p{M}\p{N} .,:;&()'+#/-]+$/u;
const CONTROL_OR_ANGLE_REGEX = /[\u0000-\u001F\u007F<>]/;
const DATE_FORMAT_REGEX = /^\d{4}-\d{2}-\d{2}$/;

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

export const STEP_LABELS = Object.freeze({
  PLANNING: 'Planning',
  SEARCHING: 'Researching',
  SAVING_NOTES: 'Saving notes',
  SCHEDULING: 'Scheduling',
  EXPORTING: 'Exporting calendar',
  ADAPTING: 'Adjusting plan',
  DONE: 'Finished',
  ERROR: 'Problem',
});

export const STATUS_WORDS = Object.freeze({
  success: 'Done',
  error: 'Failed',
  info: 'Note',
});

export const DAY_TYPE_LABELS = Object.freeze({
  study: 'Study',
  revision: 'Revision',
  mock_test: 'Mock test',
  combined: 'Quick revision and mock test',
});

/**
 * Return today's UTC date formatted as YYYY-MM-DD (matching server UTC validation).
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
 * Parse a YYYY-MM-DD string strictly into UTC midnight epoch ms, or null if invalid.
 * @param {string} dateStr
 * @returns {number | null}
 */
export function parseStrictUtcDateMs(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_FORMAT_REGEX.test(dateStr)) {
    return null;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return null;
  }
  const utcMs = Date.UTC(y, m - 1, d);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() + 1 !== m ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return utcMs;
}

/**
 * Add days to a YYYY-MM-DD UTC date string.
 * @param {string} dateStr
 * @param {number} offsetDays
 * @returns {string}
 */
export function addUtcDays(dateStr, offsetDays) {
  const baseMs = parseStrictUtcDateMs(dateStr);
  if (baseMs === null) {
    return dateStr;
  }
  return getTodayUtcDate(new Date(baseMs + offsetDays * MS_PER_DAY));
}

/**
 * Format a YYYY-MM-DD string for display using local date parts (never new Date(isoString)).
 * @param {string} dateStr
 * @returns {string}
 */
export function formatDisplayDate(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_FORMAT_REGEX.test(dateStr)) {
    return String(dateStr || '');
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const localDate = new Date(year, month - 1, day);
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).formatToParts(localDate);

  const map = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  return `${map.weekday} ${map.day} ${map.month} ${map.year}`;
}

/**
 * Normalize topic whitespace consistently with server validation.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeTopic(raw) {
  return String(raw ?? '').trim().replace(/ +/g, ' ');
}

/**
 * Validate topic string client-side.
 * @param {string} raw
 * @returns {string | null} Error message or null if valid.
 */
export function validateTopicValue(raw) {
  if (typeof raw !== 'string') {
    return VALIDATION_MESSAGES.TOPIC_EMPTY;
  }
  if (CONTROL_OR_ANGLE_REGEX.test(raw)) {
    return VALIDATION_MESSAGES.TOPIC_CHARS;
  }
  const normalized = normalizeTopic(raw);
  if (normalized.length === 0) {
    return VALIDATION_MESSAGES.TOPIC_EMPTY;
  }
  if (normalized.length < TOPIC_MIN_LENGTH) {
    return VALIDATION_MESSAGES.TOPIC_MIN;
  }
  if (normalized.length > TOPIC_MAX_LENGTH) {
    return VALIDATION_MESSAGES.TOPIC_MAX;
  }
  if (!TOPIC_ALLOWED_CHAR_REGEX.test(normalized)) {
    return VALIDATION_MESSAGES.TOPIC_CHARS;
  }
  return null;
}

/**
 * Validate examDate string client-side against today's UTC date.
 * @param {string} raw
 * @param {string} [todayUtc]
 * @returns {string | null}
 */
export function validateExamDateValue(raw, todayUtc = getTodayUtcDate()) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const targetMs = parseStrictUtcDateMs(trimmed);
  const todayMs = parseStrictUtcDateMs(todayUtc);
  if (targetMs === null || todayMs === null) {
    return VALIDATION_MESSAGES.DATE_INVALID;
  }
  const days = Math.round((targetMs - todayMs) / MS_PER_DAY);
  if (days < MIN_DAYS_AHEAD) {
    return VALIDATION_MESSAGES.DATE_NOT_FUTURE;
  }
  if (days > MAX_DAYS_AHEAD) {
    return VALIDATION_MESSAGES.DATE_TOO_FAR;
  }
  return null;
}

/**
 * Validate study hours per day client-side.
 * @param {string} raw
 * @param {boolean} [badInput]
 * @returns {string | null}
 */
export function validateHoursValue(raw, badInput = false) {
  if (badInput) {
    return VALIDATION_MESSAGES.HOURS_RANGE;
  }
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed === '') {
    return VALIDATION_MESSAGES.HOURS_EMPTY;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < MIN_HOURS_PER_DAY || num > MAX_HOURS_PER_DAY) {
    return VALIDATION_MESSAGES.HOURS_RANGE;
  }
  if (!Number.isInteger(num * 2)) {
    return VALIDATION_MESSAGES.HOURS_STEP;
  }
  return null;
}

/**
 * Validate all form fields and return parsed payload + field errors.
 * @param {{ topic: string, examDate: string, hoursRaw: string, hoursBadInput?: boolean }} input
 * @param {string} [todayUtc]
 */
export function validateClientForm(input, todayUtc = getTodayUtcDate()) {
  const errors = {};
  const topicError = validateTopicValue(input.topic);
  if (topicError) {
    errors.topic = topicError;
  }
  const dateError = validateExamDateValue(input.examDate, todayUtc);
  if (dateError) {
    errors.examDate = dateError;
  }
  const hoursError = validateHoursValue(input.hoursRaw, Boolean(input.hoursBadInput));
  if (hoursError) {
    errors.hoursPerDay = hoursError;
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    payload: {
      topic: normalizeTopic(input.topic),
      examDate: String(input.examDate || '').trim(),
      hoursPerDay: Number(String(input.hoursRaw || '').trim()),
    },
  };
}

/**
 * Map server error codes to calm, plain-language banner messages (never displaying codes or stacks).
 * @param {string | undefined} code
 * @param {string | null} [retryAfterHeader]
 * @returns {string}
 */
export function mapBannerErrorMessage(code, retryAfterHeader = null) {
  if (code === 'RATE_LIMITED') {
    const seconds = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;
    if (Number.isFinite(seconds) && seconds > 0) {
      if (seconds <= 90) {
        return `Too many requests. Please wait ${seconds} second${seconds === 1 ? '' : 's'} and try again.`;
      }
      const mins = Math.ceil(seconds / 60);
      return `Too many requests. Please wait ${mins} minute${mins === 1 ? '' : 's'} and try again.`;
    }
    return 'Too many requests. Please wait a minute and try again.';
  }
  if (code === 'UPSTREAM_ERROR') {
    return 'The AI service is unavailable. Please try again in a moment.';
  }
  if (code === 'AGENT_INCOMPLETE') {
    return 'The agent could not finish a plan. Please try again.';
  }
  if (code === 'REQUEST_TIMEOUT') {
    return 'This took too long. Try a shorter topic, or try again.';
  }
  if (code === 'NETWORK_ERROR') {
    return 'Could not reach the server. Check your connection and try again.';
  }
  return 'Something went wrong on our side. Please try again.';
}

/**
 * Convert a topic into a safe lowercase filename slug for study-sprint-<slug>.ics.
 * @param {string} topic
 * @returns {string}
 */
export function slugifyTopic(topic) {
  const slug = String(topic || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'plan';
}

/**
 * Validate and return an http/https URL string, or null if unsafe/invalid.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function safeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Format hours cleanly without trailing .0 (e.g. 2 or 1.5).
 * @param {number} hours
 * @returns {string}
 */
function formatHoursLabel(hours) {
  return Number.isInteger(hours) ? String(hours) : String(Number(hours.toFixed(1)));
}

/**
 * Initialize DOM controller when running in a browser environment.
 */
export function initApp(doc = document) {
  const form = doc.getElementById('plan-form');
  const topicInput = doc.getElementById('topic');
  const examDateInput = doc.getElementById('exam-date');
  const hoursInput = doc.getElementById('hours-per-day');
  const submitButton = doc.getElementById('submit');

  const topicErrorEl = doc.getElementById('topic-error');
  const examDateErrorEl = doc.getElementById('exam-date-error');
  const hoursErrorEl = doc.getElementById('hours-per-day-error');

  const statusEl = doc.getElementById('status');
  const progressEl = doc.getElementById('progress');
  const errorBanner = doc.getElementById('error-banner');
  const errorBannerMessage = doc.getElementById('error-banner-message');
  const emptyState = doc.getElementById('empty-state');
  const resultsSection = doc.getElementById('results');

  const stepLogDetails = doc.getElementById('steplog');
  const stepCountEl = doc.getElementById('step-count');
  const stepsListEl = doc.getElementById('steps');

  const planHeadingEl = doc.getElementById('plan-heading');
  const planSummaryEl = doc.getElementById('plan-summary');
  const planDisclaimerEl = doc.getElementById('plan-disclaimer');
  const adaptationNoticeEl = doc.getElementById('adaptation-notice');
  const adaptationNoticeTextEl = doc.getElementById('adaptation-notice-text');
  const downloadSectionEl = doc.getElementById('download-section');
  const downloadButtonEl = doc.getElementById('download-ics');
  const planDaysEl = doc.getElementById('plan-days');

  if (!form || !topicInput || !examDateInput || !hoursInput || !submitButton) {
    return;
  }

  let isWorking = false;
  let currentIcs = '';
  let currentTopic = '';

  function syncDateBounds() {
    const todayUtc = getTodayUtcDate();
    examDateInput.min = addUtcDays(todayUtc, MIN_DAYS_AHEAD);
    examDateInput.max = addUtcDays(todayUtc, MAX_DAYS_AHEAD);
  }

  syncDateBounds();

  const fieldConfigs = {
    topic: {
      input: topicInput,
      helpId: 'topic-help',
      errorEl: topicErrorEl,
      errorId: 'topic-error',
    },
    examDate: {
      input: examDateInput,
      helpId: 'exam-date-help',
      errorEl: examDateErrorEl,
      errorId: 'exam-date-error',
    },
    hoursPerDay: {
      input: hoursInput,
      helpId: 'hours-per-day-help',
      errorEl: hoursErrorEl,
      errorId: 'hours-per-day-error',
    },
  };

  function setFieldError(fieldKey, message) {
    const cfg = fieldConfigs[fieldKey];
    if (!cfg || !cfg.errorEl) {
      return;
    }
    if (message) {
      cfg.errorEl.textContent = message;
      cfg.errorEl.hidden = false;
      cfg.input.setAttribute('aria-invalid', 'true');
      cfg.input.setAttribute('aria-describedby', `${cfg.helpId} ${cfg.errorId}`);
    } else {
      cfg.errorEl.textContent = '';
      cfg.errorEl.hidden = true;
      cfg.input.removeAttribute('aria-invalid');
      cfg.input.setAttribute('aria-describedby', cfg.helpId);
    }
  }

  function clearAllFieldErrors() {
    setFieldError('topic', null);
    setFieldError('examDate', null);
    setFieldError('hoursPerDay', null);
  }

  function applyFieldErrors(errors) {
    setFieldError('topic', errors.topic || null);
    setFieldError('examDate', errors.examDate || null);
    setFieldError('hoursPerDay', errors.hoursPerDay || null);

    const orderedKeys = ['topic', 'examDate', 'hoursPerDay'];
    for (const key of orderedKeys) {
      if (errors[key]) {
        fieldConfigs[key].input.focus();
        break;
      }
    }
  }

  // Re-check a flagged field as the user corrects it and clear error once valid.
  topicInput.addEventListener('input', () => {
    if (topicInput.getAttribute('aria-invalid') === 'true') {
      const err = validateTopicValue(topicInput.value);
      if (!err) {
        setFieldError('topic', null);
      }
    }
  });

  examDateInput.addEventListener('change', () => {
    if (examDateInput.getAttribute('aria-invalid') === 'true') {
      const err = validateExamDateValue(examDateInput.value, getTodayUtcDate());
      if (!err) {
        setFieldError('examDate', null);
      }
    }
  });

  hoursInput.addEventListener('input', () => {
    if (hoursInput.getAttribute('aria-invalid') === 'true') {
      const err = validateHoursValue(hoursInput.value, Boolean(hoursInput.validity?.badInput));
      if (!err) {
        setFieldError('hoursPerDay', null);
      }
    }
  });

  function setWorkingState(working) {
    isWorking = working;
    if (working) {
      submitButton.setAttribute('aria-disabled', 'true');
      statusEl.textContent =
        'Working... Researching your topic and building the schedule. This usually takes under a minute.';
      progressEl.hidden = false;
      emptyState.hidden = true;
      resultsSection.hidden = true;
      errorBanner.hidden = true;
      errorBannerMessage.textContent = '';
    } else {
      submitButton.removeAttribute('aria-disabled');
      progressEl.hidden = true;
    }
  }

  function showErrorBanner(message) {
    resultsSection.hidden = true;
    statusEl.textContent = '';
    errorBannerMessage.textContent = message;
    errorBanner.hidden = false;
    errorBanner.focus();
  }

  function renderSteps(steps) {
    stepsListEl.textContent = '';
    const safeSteps = Array.isArray(steps) ? steps : [];
    stepCountEl.textContent = String(safeSteps.length);
    if (stepLogDetails) {
      stepLogDetails.open = true;
    }

    for (const item of safeSteps) {
      const li = doc.createElement('li');
      li.className = 'step-item';

      const header = doc.createElement('div');
      header.className = 'step-header';

      const stepLabelEl = doc.createElement('span');
      stepLabelEl.className = 'step-name';
      stepLabelEl.textContent = STEP_LABELS[item.step] || String(item.step || '');
      header.appendChild(stepLabelEl);

      const statusBadge = doc.createElement('span');
      const statusKey = item.status === 'success' || item.status === 'error' ? item.status : 'info';
      statusBadge.className = `badge badge-${statusKey}`;
      statusBadge.textContent = STATUS_WORDS[statusKey] || 'Note';
      header.appendChild(statusBadge);

      if (item.tool) {
        const toolEl = doc.createElement('code');
        toolEl.className = 'tool-name';
        toolEl.textContent = String(item.tool);
        header.appendChild(toolEl);
      }

      li.appendChild(header);

      const messageEl = doc.createElement('p');
      messageEl.className = 'step-message';
      messageEl.textContent = String(item.message || '');
      li.appendChild(messageEl);

      stepsListEl.appendChild(li);
    }
  }

  function renderDays(days) {
    planDaysEl.textContent = '';
    const safeDays = Array.isArray(days) ? days : [];

    safeDays.forEach((day, index) => {
      const li = doc.createElement('li');
      li.className = 'day-block';

      const metaDiv = doc.createElement('div');
      metaDiv.className = 'day-meta';

      const heading = doc.createElement('h3');
      heading.textContent = `Day ${index + 1} - ${formatDisplayDate(day.date)}`;
      metaDiv.appendChild(heading);

      const typeBadge = doc.createElement('span');
      typeBadge.className = 'badge day-type-label';
      typeBadge.textContent = DAY_TYPE_LABELS[day.dayType] || 'Study';
      metaDiv.appendChild(typeBadge);

      li.appendChild(metaDiv);

      const contentDiv = doc.createElement('div');
      contentDiv.className = 'day-content';

      const titleEl = doc.createElement('p');
      titleEl.className = 'day-title';
      titleEl.textContent = String(day.title || '');
      contentDiv.appendChild(titleEl);

      const durationHours = Number(day.durationMinutes || 0) / 60;
      const durationEl = doc.createElement('p');
      durationEl.className = 'day-duration';
      durationEl.textContent = `${formatHoursLabel(durationHours)} h, from ${day.startTime || '09:00'}`;
      contentDiv.appendChild(durationEl);

      const taskList = doc.createElement('ul');
      taskList.className = 'task-list';
      const tasks = Array.isArray(day.tasks) ? day.tasks : [];
      for (const task of tasks) {
        const taskLi = doc.createElement('li');
        taskLi.textContent = String(task);
        taskList.appendChild(taskLi);
      }
      contentDiv.appendChild(taskList);

      const validSources = Array.isArray(day.sources)
        ? day.sources
            .map((src) => ({
              title: typeof src?.title === 'string' ? src.title.trim() : '',
              url: safeHttpUrl(src?.url),
            }))
            .filter((src) => src.url !== null)
        : [];

      if (validSources.length > 0) {
        const sourcesHeading = doc.createElement('p');
        sourcesHeading.className = 'sources-heading';
        sourcesHeading.textContent = 'Sources';
        contentDiv.appendChild(sourcesHeading);

        const sourceList = doc.createElement('ul');
        sourceList.className = 'source-list';
        for (const src of validSources) {
          const srcLi = doc.createElement('li');
          const link = doc.createElement('a');
          link.className = 'source-link';
          link.href = src.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          const parsedUrl = new URL(src.url);
          link.textContent = src.title || parsedUrl.hostname;
          srcLi.appendChild(link);

          const hostSpan = doc.createElement('span');
          hostSpan.className = 'source-host';
          hostSpan.textContent = parsedUrl.hostname;
          srcLi.appendChild(hostSpan);

          sourceList.appendChild(srcLi);
        }
        contentDiv.appendChild(sourceList);
      } else if (day.dayType === 'study' || day.dayType === 'combined') {
        const noSourcesEl = doc.createElement('p');
        noSourcesEl.className = 'no-sources';
        noSourcesEl.textContent = 'No sources found.';
        contentDiv.appendChild(noSourcesEl);
      }

      li.appendChild(contentDiv);
      planDaysEl.appendChild(li);
    });
  }

  function renderPlanResult(data, submittedHoursPerDay) {
    const daysCount = Number(data.daysAvailable || (Array.isArray(data.days) ? data.days.length : 0));
    const stepsCount = Array.isArray(data.steps) ? data.steps.length : 0;

    statusEl.textContent = `Plan ready: ${daysCount} day${daysCount === 1 ? '' : 's'}, ${stepsCount} agent step${stepsCount === 1 ? '' : 's'}.`;

    renderSteps(data.steps);

    const hoursFromDays =
      Array.isArray(data.days) && data.days[0]?.durationMinutes
        ? data.days[0].durationMinutes / 60
        : submittedHoursPerDay;
    planSummaryEl.textContent = `${data.topic}: ${daysCount} day${daysCount === 1 ? '' : 's'}, ${formatHoursLabel(hoursFromDays)} h per day, exam on ${formatDisplayDate(data.examDate)}`;

    if (data.disclaimer) {
      planDisclaimerEl.textContent = String(data.disclaimer);
    }

    if (data.adapted) {
      adaptationNoticeTextEl.textContent = `Your exam is ${daysCount} day${daysCount === 1 ? '' : 's'} away, so the plan covers the 3 most important topics.`;
      adaptationNoticeEl.hidden = false;
    } else {
      adaptationNoticeEl.hidden = true;
      adaptationNoticeTextEl.textContent = '';
    }

    if (typeof data.ics === 'string' && data.ics.trim().length > 0) {
      currentIcs = data.ics;
      currentTopic = String(data.topic || 'plan');
      downloadSectionEl.hidden = false;
    } else {
      currentIcs = '';
      currentTopic = '';
      downloadSectionEl.hidden = true;
    }

    renderDays(data.days);

    emptyState.hidden = true;
    errorBanner.hidden = true;
    resultsSection.hidden = false;
    planHeadingEl.focus();
  }

  if (downloadButtonEl) {
    downloadButtonEl.addEventListener('click', () => {
      if (!currentIcs) {
        return;
      }
      const blob = new Blob([currentIcs], { type: 'text/calendar;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = doc.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `study-sprint-${slugifyTopic(currentTopic)}.ics`;
      doc.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, 1000);
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isWorking) {
      return;
    }

    syncDateBounds();
    clearAllFieldErrors();

    const validation = validateClientForm({
      topic: topicInput.value,
      examDate: examDateInput.value,
      hoursRaw: hoursInput.value,
      hoursBadInput: Boolean(hoursInput.validity?.badInput),
    });

    if (!validation.ok) {
      applyFieldErrors(validation.errors);
      return;
    }

    currentIcs = '';
    currentTopic = '';
    setWorkingState(true);

    try {
      const response = await fetch('/api/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validation.payload),
      });

      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await response.json() : null;

      if (!response.ok) {
        const errCode = data?.error?.code;
        if (response.status === 400 && errCode === 'VALIDATION_ERROR' && data?.error?.fields) {
          const fields = data.error.fields;
          if (Object.keys(fields).length > 0) {
            statusEl.textContent = '';
            applyFieldErrors(fields);
            return;
          }
        }
        const retryAfter = response.headers.get('Retry-After');
        showErrorBanner(mapBannerErrorMessage(errCode, retryAfter));
        return;
      }

      if (!data || data.status !== 'complete' || !Array.isArray(data.days)) {
        showErrorBanner(mapBannerErrorMessage('INTERNAL_ERROR'));
        return;
      }

      renderPlanResult(data, validation.payload.hoursPerDay);
    } catch {
      showErrorBanner(mapBannerErrorMessage('NETWORK_ERROR'));
    } finally {
      setWorkingState(false);
    }
  });
}

if (typeof document !== 'undefined') {
  initApp(document);
}
