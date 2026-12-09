import { addStep, normalizeSubTopicKey } from '../session.js';
import { addUtcDays, diffUtcDays, normalizeTopic } from '../validation.js';

const MAX_TASKS_PER_STUDY_DAY = 4;

/**
 * @typedef {Object} SourceItem
 * @property {string} title
 * @property {string} url
 */

/**
 * @typedef {Object} Day
 * @property {string} date - YYYY-MM-DD UTC calendar date.
 * @property {'study' | 'revision' | 'mock_test' | 'combined'} dayType
 * @property {string} title
 * @property {string | null} subTopic
 * @property {string[]} tasks
 * @property {number} durationMinutes
 * @property {string} startTime - Floating local start time ('09:00').
 * @property {SourceItem[]} sources
 */

/**
 * Build deterministic study-day tasks (1 to 4) for dayIndex within a block of blockLength days.
 * @param {string} subTopic
 * @param {string[]} keyPoints
 * @param {number} dayIndex
 * @param {number} blockLength
 * @returns {string[]}
 */
function buildStudyDayTasks(subTopic, keyPoints, dayIndex, blockLength) {
  const cleanPoints = Array.isArray(keyPoints)
    ? keyPoints.map((kp) => String(kp).trim()).filter(Boolean)
    : [];

  if (cleanPoints.length === 0) {
    return [`Read an overview of ${subTopic}`, `Practice questions on ${subTopic}`];
  }

  if (blockLength === 1) {
    return cleanPoints.slice(0, MAX_TASKS_PER_STUDY_DAY);
  }

  // Distribute available key points across the contiguous block; supplement if fewer points than days.
  if (cleanPoints.length >= blockLength) {
    const base = Math.floor(cleanPoints.length / blockLength);
    const rem = cleanPoints.length % blockLength;
    let start = 0;
    for (let i = 0; i < dayIndex; i += 1) {
      start += base + (i < rem ? 1 : 0);
    }
    const count = Math.min(MAX_TASKS_PER_STUDY_DAY, base + (dayIndex < rem ? 1 : 0));
    return cleanPoints.slice(start, start + count);
  }

  if (dayIndex < cleanPoints.length) {
    return [cleanPoints[dayIndex], `Practice questions on ${subTopic}`];
  }

  return [`Review key points of ${subTopic}`, `Practice questions on ${subTopic}`];
}

/**
 * Deduplicate sub-topics case-insensitively while preserving first-seen display order.
 * @param {string[]} subTopics
 * @returns {string[]}
 */
function deduplicateSubTopics(subTopics) {
  const seen = new Set();
  const unique = [];
  for (const raw of subTopics) {
    const normalized = normalizeTopic(String(raw));
    if (!normalized) {
      continue;
    }
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(normalized);
    }
  }
  return unique;
}

/**
 * Collect unique validated sources across multiple sub-topics.
 * @param {string[]} subTopics
 * @param {Map<string, { sources?: SourceItem[] }> | undefined} researchBySubTopic
 * @returns {SourceItem[]}
 */
function collectUniqueSources(subTopics, researchBySubTopic) {
  if (!researchBySubTopic) {
    return [];
  }
  const seenUrls = new Set();
  const collected = [];
  for (const subTopic of subTopics) {
    const entry = researchBySubTopic.get(normalizeSubTopicKey(subTopic));
    if (!entry || !Array.isArray(entry.sources)) {
      continue;
    }
    for (const src of entry.sources) {
      if (src && typeof src.url === 'string' && !seenUrls.has(src.url)) {
        seenUrls.add(src.url);
        collected.push({ title: src.title, url: src.url });
      }
    }
  }
  return collected;
}

/**
 * Pure, deterministic schedule builder (no Gemini SDK or I/O).
 * @param {{
 *   today: string,
 *   examDate: string,
 *   hoursPerDay: number,
 *   subTopics: string[],
 *   researchBySubTopic?: Map<string, { keyPoints?: string[], sources?: SourceItem[] }>
 * }} params
 * @returns {{
 *   daysAvailable: number,
 *   studyDaysCount: number,
 *   adapted: boolean,
 *   selectedSubTopics: string[],
 *   droppedSubTopics: string[],
 *   logs: Array<{ step: 'ADAPTING' | 'SCHEDULING', status: 'info', message: string }>,
 *   days: Day[]
 * }}
 */
export function buildSchedule({
  today,
  examDate,
  hoursPerDay,
  subTopics,
  researchBySubTopic,
}) {
  const daysAvailable = diffUtcDays(today, examDate);
  if (daysAvailable < 1 || daysAvailable > 60) {
    throw new Error(`Exam window N=${daysAvailable} is outside the allowed 1..60 day range.`);
  }
  if (!Array.isArray(subTopics) || subTopics.length === 0) {
    throw new Error('At least one sub-topic is required to build a schedule.');
  }

  const uniqueSubTopics = deduplicateSubTopics(subTopics);
  if (uniqueSubTopics.length === 0) {
    throw new Error('At least one valid sub-topic is required to build a schedule.');
  }

  const durationMinutes = Math.round(hoursPerDay * 60);
  const adapted = daysAvailable < 5;
  const maxSubTopics = adapted ? 3 : 5;
  const logs = [];

  if (adapted) {
    logs.push({
      step: 'ADAPTING',
      status: 'info',
      message: `Exam is ${daysAvailable} day${daysAvailable === 1 ? '' : 's'} away (N < 5), so sub-topics are capped at 3.`,
    });
  }

  const cappedByWindow = uniqueSubTopics.slice(0, maxSubTopics);
  const droppedByAdaptation = uniqueSubTopics.slice(maxSubTopics);

  /** @type {Day[]} */
  const days = [];
  let studyDaysCount = 0;
  let selectedSubTopics = [];
  let droppedByStudyDays = [];

  if (daysAvailable === 1) {
    selectedSubTopics = cappedByWindow;
    const tasks = [
      ...selectedSubTopics.map((name) => `Quick revision: ${name}`),
      'Timed mock test covering all sub-topics',
      'Review mistakes',
    ];
    days.push({
      date: today,
      dayType: 'combined',
      title: 'Quick revision and mock test',
      subTopic: null,
      tasks,
      durationMinutes,
      startTime: '09:00',
      sources: collectUniqueSources(selectedSubTopics, researchBySubTopic),
    });
  } else {
    studyDaysCount = daysAvailable === 2 ? 1 : daysAvailable - 2;
    const keepCount = Math.min(cappedByWindow.length, studyDaysCount);
    selectedSubTopics = cappedByWindow.slice(0, keepCount);
    droppedByStudyDays = cappedByWindow.slice(keepCount);

    const m = selectedSubTopics.length;
    const baseBlock = Math.floor(studyDaysCount / m);
    const extraDays = studyDaysCount % m;
    let dayOffset = 0;

    for (let i = 0; i < m; i += 1) {
      const subTopic = selectedSubTopics[i];
      const blockLen = baseBlock + (i < extraDays ? 1 : 0);
      const research = researchBySubTopic?.get(normalizeSubTopicKey(subTopic));
      const keyPoints = research?.keyPoints ?? [];
      const sources = Array.isArray(research?.sources)
        ? research.sources.map((s) => ({ title: s.title, url: s.url }))
        : [];

      for (let d = 0; d < blockLen; d += 1) {
        days.push({
          date: addUtcDays(today, dayOffset),
          dayType: 'study',
          title: subTopic,
          subTopic,
          tasks: buildStudyDayTasks(subTopic, keyPoints, d, blockLen),
          durationMinutes,
          startTime: '09:00',
          sources,
        });
        dayOffset += 1;
      }
    }

    if (daysAvailable >= 3) {
      days.push({
        date: addUtcDays(today, daysAvailable - 2),
        dayType: 'revision',
        title: 'Revision',
        subTopic: null,
        tasks: selectedSubTopics.map((name) => `Revise ${name}`),
        durationMinutes,
        startTime: '09:00',
        sources: [],
      });
    }

    days.push({
      date: addUtcDays(today, daysAvailable - 1),
      dayType: 'mock_test',
      title: 'Mock test',
      subTopic: null,
      tasks: ['Timed mock test covering all sub-topics', 'Review mistakes'],
      durationMinutes,
      startTime: '09:00',
      sources: [],
    });
  }

  const droppedSubTopics = [...droppedByStudyDays, ...droppedByAdaptation];
  if (droppedSubTopics.length > 0) {
    logs.push({
      step: 'SCHEDULING',
      status: 'info',
      message: `Excluded ${droppedSubTopics.length} sub-topic(s) due to available days: ${droppedSubTopics.join(', ')}.`,
    });
  }

  return {
    daysAvailable,
    studyDaysCount,
    adapted,
    selectedSubTopics,
    droppedSubTopics,
    logs,
    days,
  };
}

/**
 * Execute generate_schedule against the active Session, using server-authoritative dates and hours.
 * @param {import('../session.js').createSession extends (...args: any[]) => infer S ? S : any} session
 * @param {string[]} subTopics
 * @returns {{
 *   daysAvailable: number,
 *   studyDaysCount: number,
 *   adapted: boolean,
 *   selectedSubTopics: string[],
 *   droppedSubTopics: string[],
 *   days: Day[]
 * }}
 */
export function generateSchedule(session, subTopics) {
  const result = buildSchedule({
    today: session.today,
    examDate: session.input.examDate,
    hoursPerDay: session.input.hoursPerDay,
    subTopics,
    researchBySubTopic: session.research,
  });

  session.adapted = result.adapted;
  session.subTopics = result.selectedSubTopics;
  session.schedule = result.days;

  const alreadyLoggedAdapting = session.steps.some((entry) => entry.step === 'ADAPTING');
  for (const log of result.logs) {
    if (log.step === 'ADAPTING' && alreadyLoggedAdapting) {
      continue;
    }
    addStep(session, {
      step: log.step,
      tool: log.step === 'SCHEDULING' ? 'generate_schedule' : null,
      status: log.status,
      message: log.message,
    });
  }

  return {
    daysAvailable: result.daysAvailable,
    studyDaysCount: result.studyDaysCount,
    adapted: result.adapted,
    selectedSubTopics: result.selectedSubTopics,
    droppedSubTopics: result.droppedSubTopics,
    days: result.days,
  };
}
