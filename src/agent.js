import { GeminiUpstreamError } from './geminiClient.js';
import { AGENT_TOOL_DECLARATIONS, buildSystemPrompt, buildUserTaskPrompt } from './prompts.js';
import { addStep, normalizeSubTopicKey } from './session.js';
import { exportIcs } from './tools/exportIcs.js';
import { generateSchedule } from './tools/generateSchedule.js';
import { saveNotes } from './tools/saveNotes.js';
import { searchTopic } from './tools/searchTopic.js';
import { validateToolCall } from './validation.js';

export const MAX_AGENT_ITERATIONS = 8;
export const MAX_SEARCH_CALLS = 5;
export const MAX_ADAPTED_SEARCH_CALLS = 3;

const SERVER_CONTROLLED_SCHEDULE_KEYS = ['examDate', 'hoursPerDay', 'today'];

/**
 * Error thrown when the agent stops without producing a schedule (HTTP 502 AGENT_INCOMPLETE).
 */
export class AgentIncompleteError extends Error {
  constructor(message = 'The agent could not finish a plan, please try again.') {
    super(message);
    this.name = 'AgentIncompleteError';
    this.code = 'AGENT_INCOMPLETE';
  }
}

/**
 * Extract function calls from either SDK response getter or candidate parts.
 * @param {any} response
 * @returns {Array<{ id?: string, name: unknown, args: unknown }>}
 */
function extractFunctionCalls(response) {
  if (Array.isArray(response?.functionCalls)) {
    return response.functionCalls;
  }
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return [];
  }
  return parts.filter((part) => part?.functionCall).map((part) => part.functionCall);
}

/**
 * Extract model Content object to append to conversation history.
 * @param {any} response
 * @param {Array<any>} functionCalls
 * @returns {{ role: string, parts: Array<any> }}
 */
function extractModelContent(response, functionCalls) {
  const candidateContent = response?.candidates?.[0]?.content;
  if (candidateContent && Array.isArray(candidateContent.parts)) {
    return candidateContent;
  }
  if (functionCalls.length > 0) {
    return {
      role: 'model',
      parts: functionCalls.map((fc) => ({ functionCall: fc })),
    };
  }
  return {
    role: 'model',
    parts: [{ text: typeof response?.text === 'string' ? response.text : '' }],
  };
}

/**
 * Extract final plain text from a Gemini response without tool calls.
 * @param {any} response
 * @returns {string}
 */
function extractText(response) {
  if (typeof response?.text === 'string') {
    return response.text.trim();
  }
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts
    .filter((p) => typeof p?.text === 'string' && !p?.thought)
    .map((p) => p.text)
    .join('\n')
    .trim();
}

/**
 * Strip server-controlled date/hours fields if the model tried to pass them to generate_schedule.
 * @param {string} toolName
 * @param {unknown} rawArgs
 * @returns {{ sanitizedArgs: unknown, ignoredKeys: string[] }}
 */
function sanitizeServerControlledArgs(toolName, rawArgs) {
  if (
    toolName !== 'generate_schedule' ||
    rawArgs === null ||
    typeof rawArgs !== 'object' ||
    Array.isArray(rawArgs)
  ) {
    return { sanitizedArgs: rawArgs, ignoredKeys: [] };
  }

  const ignoredKeys = [];
  const copy = /** @type {Record<string, unknown>} */ ({ ...rawArgs });
  for (const key of SERVER_CONTROLLED_SCHEDULE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(copy, key)) {
      ignoredKeys.push(key);
      delete copy[key];
    }
  }
  return { sanitizedArgs: copy, ignoredKeys };
}

/**
 * Run the bounded autonomous Gemini function-calling loop for a validated Session.
 * @param {import('./session.js').createSession extends (...args: any[]) => infer S ? S : any} session
 * @param {{
 *   geminiClient: {
 *     generateAgentTurn: (params: any) => Promise<any>,
 *     generateGroundedSearch: (params: any) => Promise<any>
 *   },
 *   abortSignal?: AbortSignal
 * }} deps
 * @returns {Promise<{ summaryText: string, session: any }>}
 */
export async function runAgent(session, { geminiClient, abortSignal }) {
  const maxSearchCalls = session.adapted ? MAX_ADAPTED_SEARCH_CALLS : MAX_SEARCH_CALLS;

  addStep(session, {
    step: 'PLANNING',
    tool: null,
    status: 'info',
    message: `Planning study sprint for ${session.daysAvailable} day${session.daysAvailable === 1 ? '' : 's'}.`,
  });

  if (session.adapted) {
    addStep(session, {
      step: 'ADAPTING',
      tool: null,
      status: 'info',
      message: `Short deadline (${session.daysAvailable} days < 5): capped at 3 sub-topics and ${maxSearchCalls} searches.`,
    });
  }

  const systemInstruction = buildSystemPrompt({
    daysAvailable: session.daysAvailable,
    adapted: session.adapted,
  });

  /** @type {Array<{ role: string, parts: Array<any> }>} */
  const contents = [
    {
      role: 'user',
      parts: [
        {
          text: buildUserTaskPrompt({
            topic: session.input.topic,
            daysAvailable: session.daysAvailable,
            adapted: session.adapted,
          }),
        },
      ],
    },
  ];

  let summaryText = '';

  for (let iteration = 1; iteration <= MAX_AGENT_ITERATIONS; iteration += 1) {
    if (abortSignal?.aborted) {
      throw new GeminiUpstreamError('Request timed out.', {
        code: 'REQUEST_TIMEOUT',
        isTimeout: true,
      });
    }

    session.iterations = iteration;

    const response = await geminiClient.generateAgentTurn({
      systemInstruction,
      contents,
      functionDeclarations: AGENT_TOOL_DECLARATIONS,
      abortSignal,
    });

    const functionCalls = extractFunctionCalls(response);
    contents.push(extractModelContent(response, functionCalls));

    if (functionCalls.length === 0) {
      summaryText = extractText(response);
      break;
    }

    // Track keys queued within this turn so duplicate parallel search_topic calls don't burn quota.
    const plannedSearchKeysInTurn = new Set();
    /** @type {Array<{ index: number, call: any, action: () => Promise<Record<string, unknown>> }>} */
    const tasks = [];

    for (let i = 0; i < functionCalls.length; i += 1) {
      const call = functionCalls[i];
      const rawName = call?.name;
      const { sanitizedArgs, ignoredKeys } = sanitizeServerControlledArgs(
        String(rawName),
        call?.args
      );

      if (ignoredKeys.length > 0) {
        addStep(session, {
          step: 'SCHEDULING',
          tool: 'generate_schedule',
          status: 'info',
          message: `Ignored model-supplied ${ignoredKeys.join(', ')}; using server values.`,
        });
      }

      const validation = validateToolCall(rawName, sanitizedArgs);
      if (!validation.ok) {
        session.toolErrors += 1;
        addStep(session, {
          step: 'ERROR',
          tool: typeof rawName === 'string' ? rawName : null,
          status: 'error',
          message: validation.error,
        });
        tasks.push({
          index: i,
          call,
          action: async () => ({ error: validation.error }),
        });
        continue;
      }

      const { toolName, args } = validation;

      if (toolName === 'search_topic') {
        const subTopic = /** @type {string} */ (args.subTopic);
        const key = normalizeSubTopicKey(subTopic);

        if (session.research.has(key) || plannedSearchKeysInTurn.has(key)) {
          tasks.push({
            index: i,
            call,
            action: async () => {
              const cached = session.research.get(key);
              const stepEntry = {
                step: 'SEARCHING',
                tool: 'search_topic',
                status: 'info',
                message: `Reused research for duplicate sub-topic "${subTopic}".`,
              };
              if (cached) {
                return { status: 'success', ...cached, _stepLog: stepEntry };
              }
              return {
                status: 'info',
                subTopic,
                message: 'Duplicate sub-topic in same turn.',
                _stepLog: stepEntry,
              };
            },
          });
          continue;
        }

        if (session.searchCount >= maxSearchCalls) {
          session.toolErrors += 1;
          const stepEntry = {
            step: 'SEARCHING',
            tool: 'search_topic',
            status: 'error',
            message: `Search limit reached (${maxSearchCalls} max); skipped "${subTopic}".`,
          };
          tasks.push({
            index: i,
            call,
            action: async () => ({ error: 'search limit reached', _stepLog: stepEntry }),
          });
          continue;
        }

        session.searchCount += 1;
        plannedSearchKeysInTurn.add(key);
        tasks.push({
          index: i,
          call,
          action: () =>
            searchTopic(session, subTopic, { geminiClient, abortSignal, deferStepLog: true }),
        });
        continue;
      }

      if (toolName === 'save_notes') {
        tasks.push({
          index: i,
          call,
          action: async () =>
            saveNotes(session, /** @type {Array<{ subTopic: string, note: string }>} */ (args.notes)),
        });
        continue;
      }

      if (toolName === 'generate_schedule') {
        tasks.push({
          index: i,
          call,
          action: async () => {
            const result = generateSchedule(session, /** @type {string[]} */ (args.subTopics));
            addStep(session, {
              step: 'SCHEDULING',
              tool: 'generate_schedule',
              status: 'success',
              message: `Scheduled ${result.days.length} day${result.days.length === 1 ? '' : 's'} across ${result.selectedSubTopics.length} sub-topic${result.selectedSubTopics.length === 1 ? '' : 's'}.`,
            });
            return {
              status: 'success',
              daysAvailable: result.daysAvailable,
              adapted: result.adapted,
              selectedSubTopics: result.selectedSubTopics,
              droppedSubTopics: result.droppedSubTopics,
              dayCount: result.days.length,
            };
          },
        });
        continue;
      }

      if (toolName === 'export_ics') {
        tasks.push({
          index: i,
          call,
          action: async () => {
            if (!session.schedule || session.schedule.length === 0) {
              session.toolErrors += 1;
              const message = 'Schedule must be generated before exporting calendar.';
              addStep(session, {
                step: 'EXPORTING',
                tool: 'export_ics',
                status: 'error',
                message,
              });
              return { error: message };
            }
            const ics = exportIcs(session);
            addStep(session, {
              step: 'EXPORTING',
              tool: 'export_ics',
              status: 'success',
              message: `Exported .ics calendar (${session.schedule.length} event${session.schedule.length === 1 ? '' : 's'}).`,
            });
            return {
              status: 'success',
              eventCount: session.schedule.length,
              bytes: Buffer.byteLength(ics, 'utf8'),
            };
          },
        });
      }
    }

    // Run search_topic calls concurrently when issued in parallel in one turn; keep deterministic step & response order.
    const allSearches =
      tasks.length > 1 && tasks.every((t) => t.call?.name === 'search_topic');

    /** @type {Array<Record<string, unknown>>} */
    const rawResults = allSearches
      ? await Promise.all(tasks.map((t) => t.action()))
      : await (async () => {
          const seq = [];
          for (const task of tasks) {
            seq.push(await task.action());
          }
          return seq;
        })();

    const results = rawResults.map((res) => {
      if (res && typeof res === 'object' && '_stepLog' in res) {
        const { _stepLog, ...cleanPayload } = res;
        if (_stepLog) {
          addStep(session, /** @type {any} */ (_stepLog));
        }
        return cleanPayload;
      }
      return res;
    });

    const functionResponseParts = tasks.map((task, idx) => ({
      functionResponse: {
        name: typeof task.call?.name === 'string' ? task.call.name : 'unknown',
        ...(task.call?.id ? { id: task.call.id } : {}),
        response: results[idx],
      },
    }));

    contents.push({
      role: 'user',
      parts: functionResponseParts,
    });
  }

  if (!session.schedule || session.schedule.length === 0) {
    addStep(session, {
      step: 'ERROR',
      tool: null,
      status: 'error',
      message: 'Agent ended without producing a schedule.',
    });
    throw new AgentIncompleteError();
  }

  if (!session.ics) {
    exportIcs(session);
    addStep(session, {
      step: 'EXPORTING',
      tool: 'export_ics',
      status: 'info',
      message: 'Built fallback .ics calendar from schedule.',
    });
  }

  addStep(session, {
    step: 'DONE',
    tool: null,
    status: 'success',
    message: 'Study sprint plan and calendar ready.',
  });

  return {
    summaryText,
    session,
  };
}
