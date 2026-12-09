import { buildSearchPrompt } from '../prompts.js';
import { addStep, normalizeSubTopicKey } from '../session.js';
import { normalizeTopic } from '../validation.js';

const MAX_SUMMARY_LENGTH = 600;
const MAX_KEY_POINTS = 5;
const MAX_KEY_POINT_LENGTH = 150;
const MAX_SOURCES = 3;

/**
 * Truncate text cleanly to a maximum character length.
 * @param {string} text
 * @param {number} maxLength
 * @returns {string}
 */
function clampText(text, maxLength) {
  const cleaned = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 3).trimEnd()}...`;
}

/**
 * Extract plain text from either a Gemini SDK response getter or raw candidate parts.
 * @param {any} response
 * @returns {string}
 */
function extractResponseText(response) {
  if (typeof response?.text === 'string') {
    return response.text;
  }
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts
    .filter((p) => typeof p?.text === 'string' && !p?.thought)
    .map((p) => p.text)
    .join('\n');
}

/**
 * Validate that a URL uses http or https only, returning a normalized URL string or null.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function filterHttpSourceUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Extract up to 3 deduplicated http/https sources solely from Gemini groundingMetadata.
 * Never parses URLs from model-written prose.
 * @param {any} response
 * @returns {Array<{ title: string, url: string }>}
 */
export function extractGroundedSources(response) {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) {
    return [];
  }

  const seenUrls = new Set();
  const sources = [];

  for (const chunk of chunks) {
    const web = chunk?.web;
    if (!web) {
      continue;
    }
    const safeUrl = filterHttpSourceUrl(web.uri);
    if (!safeUrl || seenUrls.has(safeUrl)) {
      continue;
    }
    seenUrls.add(safeUrl);

    let title = typeof web.title === 'string' ? web.title.trim() : '';
    if (!title) {
      title = new URL(safeUrl).hostname;
    }

    sources.push({
      title: clampText(title, 120),
      url: safeUrl,
    });

    if (sources.length >= MAX_SOURCES) {
      break;
    }
  }

  return sources;
}

/**
 * Parse summary and up to 5 key points from grounded search response text.
 * Supports labeled plain-text format (SUMMARY / KEY_POINTS) and JSON fallback.
 * @param {string} rawText
 * @param {string} subTopic
 * @returns {{ summary: string, keyPoints: string[] }}
 */
export function parseSearchSummaryAndKeyPoints(rawText, subTopic) {
  const text = String(rawText ?? '').trim();
  if (!text) {
    return { summary: `Study overview for ${subTopic}.`, keyPoints: [] };
  }

  // Try JSON object parsing if the model emitted JSON (raw or fenced).
  const jsonCandidate = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (jsonCandidate.startsWith('{') && jsonCandidate.endsWith('}')) {
    try {
      const parsed = JSON.parse(jsonCandidate);
      if (parsed && typeof parsed === 'object') {
        const summary = clampText(parsed.summary || '', MAX_SUMMARY_LENGTH);
        const keyPoints = Array.isArray(parsed.keyPoints)
          ? parsed.keyPoints
              .map((item) => clampText(String(item ?? ''), MAX_KEY_POINT_LENGTH))
              .filter(Boolean)
              .slice(0, MAX_KEY_POINTS)
          : [];
        return {
          summary: summary || `Study overview for ${subTopic}.`,
          keyPoints,
        };
      }
    } catch {
      // Fall through to plain-text labeled parser.
    }
  }

  const lines = text.split(/\r?\n/);
  const summaryLines = [];
  const keyPoints = [];
  let section = 'summary';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    if (/^KEY_POINTS\s*:/i.test(line)) {
      section = 'keyPoints';
      const inline = line.replace(/^KEY_POINTS\s*:/i, '').trim();
      if (inline) {
        keyPoints.push(clampText(inline.replace(/^[-*•\d.)]+\s*/, ''), MAX_KEY_POINT_LENGTH));
      }
      continue;
    }
    if (/^SUMMARY\s*:/i.test(line)) {
      section = 'summary';
      const inline = line.replace(/^SUMMARY\s*:/i, '').trim();
      if (inline) {
        summaryLines.push(inline);
      }
      continue;
    }

    if (section === 'keyPoints' || /^[-*•]\s+/.test(line)) {
      section = 'keyPoints';
      const cleaned = clampText(line.replace(/^[-*•\d.)]+\s*/, ''), MAX_KEY_POINT_LENGTH);
      if (cleaned) {
        keyPoints.push(cleaned);
      }
    } else {
      summaryLines.push(line);
    }
  }

  const summary = clampText(summaryLines.join(' '), MAX_SUMMARY_LENGTH);
  return {
    summary: summary || `Study overview for ${subTopic}.`,
    keyPoints: keyPoints.filter(Boolean).slice(0, MAX_KEY_POINTS),
  };
}

/**
 * Execute search_topic(subTopic) via a separate Google Search grounded Gemini call.
 * Does not abort the request on search failure; logs error step and returns error status.
 * @param {import('../session.js').createSession extends (...args: any[]) => infer S ? S : any} session
 * @param {string} rawSubTopic
 * @param {{ geminiClient: { generateGroundedSearch: (params: any) => Promise<any> }, abortSignal?: AbortSignal, deferStepLog?: boolean }} deps
 * @returns {Promise<{
 *   status: 'success' | 'error',
 *   subTopic: string,
 *   summary: string,
 *   keyPoints: string[],
 *   sources: Array<{ title: string, url: string }>,
 *   message?: string,
 *   _stepLog?: { step: 'SEARCHING', tool: 'search_topic', status: 'success' | 'error', message: string }
 * }>}
 */
export async function searchTopic(
  session,
  rawSubTopic,
  { geminiClient, abortSignal, deferStepLog = false }
) {
  const subTopic = normalizeTopic(rawSubTopic);
  const key = normalizeSubTopicKey(subTopic);

  try {
    const prompt = buildSearchPrompt(subTopic, session.input.topic);
    const response = await geminiClient.generateGroundedSearch({ prompt, abortSignal });
    const rawText = extractResponseText(response);
    const { summary, keyPoints } = parseSearchSummaryAndKeyPoints(rawText, subTopic);
    const sources = extractGroundedSources(response);

    const record = {
      subTopic,
      summary,
      keyPoints,
      sources,
    };
    session.research.set(key, record);

    const stepEntry = {
      step: /** @type {const} */ ('SEARCHING'),
      tool: 'search_topic',
      status: /** @type {const} */ ('success'),
      message: `Researched "${subTopic}" (${sources.length} source${sources.length === 1 ? '' : 's'}).`,
    };
    if (!deferStepLog) {
      addStep(session, stepEntry);
    }

    return {
      status: 'success',
      ...record,
      ...(deferStepLog ? { _stepLog: stepEntry } : {}),
    };
  } catch (err) {
    // Re-throw request-level timeouts so the API can return REQUEST_TIMEOUT (504).
    if (err?.code === 'REQUEST_TIMEOUT' || abortSignal?.aborted) {
      throw err;
    }

    session.toolErrors += 1;
    const stepEntry = {
      step: /** @type {const} */ ('SEARCHING'),
      tool: 'search_topic',
      status: /** @type {const} */ ('error'),
      message: `Search failed for "${subTopic}"; continuing without sources.`,
    };
    if (!deferStepLog) {
      addStep(session, stepEntry);
    }

    return {
      status: 'error',
      subTopic,
      summary: '',
      keyPoints: [],
      sources: [],
      message: 'Search failed; sub-topic will be planned without sources.',
      ...(deferStepLog ? { _stepLog: stepEntry } : {}),
    };
  }
}
