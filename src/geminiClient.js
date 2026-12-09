import { FunctionCallingConfigMode, GoogleGenAI, ThinkingLevel } from '@google/genai';

export const GEMINI_CALL_TIMEOUT_MS = 20_000;
export const GEMINI_RETRY_DELAY_MS = 1_000;
export const GEMINI_MAX_RETRIES = 1;

const UNSUPPORTED_MODEL_PATTERNS = [/embedding/i, /imagen/i, /veo/i, /\baqa\b/i, /^gemma-/i];
const MAX_DIAGNOSTIC_MESSAGE_LENGTH = 240;

/**
 * Redact API keys, bearer tokens, and query-string keys from diagnostic error text.
 * @param {unknown} raw
 * @param {string} [apiKey]
 * @returns {string}
 */
export function sanitizeUpstreamErrorMessage(raw, apiKey = '') {
  let msg = '';
  if (typeof raw === 'string') {
    msg = raw;
  } else if (raw && typeof raw === 'object' && typeof /** @type {any} */ (raw).message === 'string') {
    msg = /** @type {any} */ (raw).message;
  } else {
    msg = 'Upstream AI request failed.';
  }

  if (apiKey) {
    msg = msg.split(apiKey).join('[REDACTED]');
  }

  msg = msg
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/AQ\.[0-9A-Za-z._-]{10,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!msg) {
    return 'Upstream AI request failed.';
  }
  if (msg.length > MAX_DIAGNOSTIC_MESSAGE_LENGTH) {
    return `${msg.slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH - 3).trimEnd()}...`;
  }
  return msg;
}

/**
 * Sanitized upstream error that never leaks API keys, headers, or raw response bodies.
 */
export class GeminiUpstreamError extends Error {
  /**
   * @param {string} message
   * @param {{
   *   code?: string,
   *   status?: number | null,
   *   isTimeout?: boolean,
   *   operation?: string,
   *   model?: string,
   *   upstreamMessage?: string
   * }} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'GeminiUpstreamError';
    this.code = options.code || 'UPSTREAM_ERROR';
    this.status = options.status ?? null;
    this.isTimeout = Boolean(options.isTimeout);
    this.operation = options.operation || 'geminiRequest';
    this.model = options.model || '';
    this.upstreamMessage = options.upstreamMessage || '';
  }
}

/**
 * Validate that the configured model name is a generative Gemini model supporting tool calling and search grounding.
 * @param {string} model
 * @returns {string}
 */
export function assertSupportedGeminiModel(model) {
  if (typeof model !== 'string' || !model.trim()) {
    throw new Error('GEMINI_MODEL must be a non-empty model identifier.');
  }
  const normalized = model.trim();
  if (!/^gemini-[\w.-]+$/i.test(normalized)) {
    throw new Error(`Unsupported GEMINI_MODEL "${normalized}": expected a Gemini model name.`);
  }
  if (UNSUPPORTED_MODEL_PATTERNS.some((pattern) => pattern.test(normalized))) {
    throw new Error(
      `Model "${normalized}" does not support both function calling and Google Search grounding.`
    );
  }
  return normalized;
}

/**
 * Extract an HTTP status code from a Gemini SDK or network error if present.
 * @param {unknown} err
 * @returns {number | null}
 */
function getErrorHttpStatus(err) {
  if (!err || typeof err !== 'object') {
    return null;
  }
  const record = /** @type {Record<string, unknown>} */ (err);
  for (const key of ['status', 'statusCode']) {
    if (typeof record[key] === 'number' && Number.isFinite(record[key])) {
      return record[key];
    }
  }
  return null;
}

/**
 * Determine whether a Gemini failure qualifies for the single retry (timeout, 429, or 5xx).
 * External request-level aborts are never retried.
 * @param {unknown} err
 * @param {boolean} timedOut
 * @param {boolean} externallyAborted
 * @returns {boolean}
 */
export function isRetryableGeminiError(err, timedOut, externallyAborted) {
  if (externallyAborted) {
    return false;
  }
  if (timedOut) {
    return true;
  }
  const status = getErrorHttpStatus(err);
  if (status === 429 || (status !== null && status >= 500 && status < 600)) {
    return true;
  }
  const errName = err && typeof err === 'object' ? String(/** @type {any} */ (err).name || '') : '';
  const errCode = err && typeof err === 'object' ? String(/** @type {any} */ (err).code || '') : '';
  if (
    errName === 'APIConnectionTimeoutError' ||
    errCode === 'ETIMEDOUT' ||
    errCode === 'ECONNRESET' ||
    errCode === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return true;
  }
  return false;
}

/**
 * Sleep for ms milliseconds (or abort early if external signal fires).
 * @param {number} ms
 * @param {AbortSignal} [abortSignal]
 * @returns {Promise<void>}
 */
function defaultSleep(ms, abortSignal) {
  return new Promise((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(new GeminiUpstreamError('Request aborted.', { code: 'REQUEST_TIMEOUT', isTimeout: true }));
      return;
    }
    const timer = setTimeout(() => {
      if (abortSignal) {
        abortSignal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new GeminiUpstreamError('Request aborted.', { code: 'REQUEST_TIMEOUT', isTimeout: true }));
    };
    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Create a Gemini client wrapper enforcing model capability checks, 20 s timeout, and 1 retry after 1 s.
 * @param {{ geminiApiKey: string, geminiModel: string }} config
 * @param {{
 *   sdkClient?: { models: { generateContent: (params: any) => Promise<any>, get?: (params: any) => Promise<any> } },
 *   timeoutMs?: number,
 *   retryDelayMs?: number,
 *   sleep?: (ms: number, abortSignal?: AbortSignal) => Promise<void>
 * }} [deps]
 */
export function createGeminiClient(config, deps = {}) {
  if (!config?.geminiApiKey && !deps.sdkClient) {
    throw new Error('GEMINI_API_KEY is required to create the Gemini client.');
  }

  const model = assertSupportedGeminiModel(config.geminiModel);
  const apiKey = typeof config.geminiApiKey === 'string' ? config.geminiApiKey : '';
  const timeoutMs = deps.timeoutMs ?? GEMINI_CALL_TIMEOUT_MS;
  const retryDelayMs = deps.retryDelayMs ?? GEMINI_RETRY_DELAY_MS;
  const sleep = deps.sleep ?? defaultSleep;
  const thinkingConfig = /^gemini-3/i.test(model)
    ? { thinkingLevel: ThinkingLevel.LOW }
    : undefined;

  const sdkClient =
    deps.sdkClient ??
    new GoogleGenAI({
      apiKey: config.geminiApiKey,
    });

  /**
   * Execute one SDK generateContent call with a strict per-call timeout and single retry.
   * @param {(signal: AbortSignal) => Promise<any>} invokeFn
   * @param {AbortSignal | undefined} externalSignal
   * @param {string} operation
   * @returns {Promise<any>}
   */
  async function callWithTimeoutAndRetry(invokeFn, externalSignal, operation = 'geminiRequest') {
    let lastTimedOut = false;

    for (let attempt = 0; attempt <= GEMINI_MAX_RETRIES; attempt += 1) {
      if (externalSignal?.aborted) {
        throw new GeminiUpstreamError('Request timed out.', {
          code: 'REQUEST_TIMEOUT',
          isTimeout: true,
          operation,
          model,
          upstreamMessage: 'Request aborted before upstream call.',
        });
      }

      const controller = new AbortController();
      let timedOut = false;
      let timerId = null;

      const onExternalAbort = () => {
        controller.abort(externalSignal?.reason);
      };
      if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => {
          timedOut = true;
          controller.abort(new Error('Gemini call timed out'));
          reject(
            new GeminiUpstreamError('Gemini request timed out.', {
              code: 'UPSTREAM_ERROR',
              isTimeout: true,
              operation,
              model,
              upstreamMessage: `Upstream call exceeded ${timeoutMs} ms timeout.`,
            })
          );
        }, timeoutMs);
      });

      try {
        const response = await Promise.race([invokeFn(controller.signal), timeoutPromise]);
        return response;
      } catch (err) {
        lastTimedOut = timedOut;
        const externallyAborted = Boolean(externalSignal?.aborted) && !timedOut;
        if (externallyAborted) {
          throw new GeminiUpstreamError('Request timed out.', {
            code: 'REQUEST_TIMEOUT',
            isTimeout: true,
            operation,
            model,
            upstreamMessage: 'Parent request aborted or timed out.',
          });
        }

        const canRetry =
          attempt < GEMINI_MAX_RETRIES && isRetryableGeminiError(err, timedOut, externallyAborted);
        if (canRetry) {
          await sleep(retryDelayMs, externalSignal);
          continue;
        }

        const status = getErrorHttpStatus(err);
        const upstreamMessage =
          err instanceof GeminiUpstreamError && err.upstreamMessage
            ? err.upstreamMessage
            : sanitizeUpstreamErrorMessage(err, apiKey);
        throw new GeminiUpstreamError('Upstream AI request failed.', {
          code: 'UPSTREAM_ERROR',
          status,
          isTimeout: timedOut || lastTimedOut,
          operation,
          model,
          upstreamMessage,
        });
      } finally {
        if (timerId !== null) {
          clearTimeout(timerId);
        }
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    }
  }

  return {
    model,

    /**
     * Verify model metadata via SDK when live model inspection is explicitly requested.
     * @param {AbortSignal} [abortSignal]
     * @returns {Promise<{ model: string, verified: boolean }>}
     */
    async verifyModelSupport(abortSignal) {
      assertSupportedGeminiModel(model);
      if (typeof sdkClient.models.get === 'function') {
        const info = await callWithTimeoutAndRetry(
          (signal) => sdkClient.models.get({ model, config: { abortSignal: signal } }),
          abortSignal,
          'verifyModelSupport'
        );
        const actions = Array.isArray(info?.supportedActions) ? info.supportedActions : null;
        if (actions && !actions.includes('generateContent')) {
          throw new Error(`Model "${model}" does not support generateContent.`);
        }
      }
      return { model, verified: true };
    },

    /**
     * Execute one function-calling agent turn (never includes googleSearch grounding).
     * @param {{
     *   systemInstruction: string,
     *   contents: Array<any>,
     *   functionDeclarations: Array<any>,
     *   abortSignal?: AbortSignal
     * }} params
     * @returns {Promise<any>}
     */
    async generateAgentTurn({ systemInstruction, contents, functionDeclarations, abortSignal }) {
      return callWithTimeoutAndRetry(
        (signal) =>
          sdkClient.models.generateContent({
            model,
            contents,
            config: {
              systemInstruction,
              tools: [{ functionDeclarations }],
              toolConfig: {
                functionCallingConfig: {
                  mode: FunctionCallingConfigMode.AUTO,
                },
              },
              ...(thinkingConfig ? { thinkingConfig } : {}),
              temperature: 0.2,
              maxOutputTokens: 2048,
              abortSignal: signal,
            },
          }),
        abortSignal,
        'generateAgentTurn'
      );
    },

    /**
     * Execute a standalone Google Search grounded call (never includes functionDeclarations).
     * @param {{ prompt: string, abortSignal?: AbortSignal }} params
     * @returns {Promise<any>}
     */
    async generateGroundedSearch({ prompt, abortSignal }) {
      return callWithTimeoutAndRetry(
        (signal) =>
          sdkClient.models.generateContent({
            model,
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
              ...(thinkingConfig ? { thinkingConfig } : {}),
              temperature: 0.2,
              maxOutputTokens: 700,
              abortSignal: signal,
            },
          }),
        abortSignal,
        'generateGroundedSearch'
      );
    },
  };
}
