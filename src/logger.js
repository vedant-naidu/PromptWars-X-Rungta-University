/**
 * @fileoverview Structured single-line JSON logger.
 * Never logs topic text, user PII, or secret environment variables.
 */

/**
 * Write a structured JSON log line to stdout for a completed request.
 * @param {{
 *   requestId: string,
 *   statusCode: number,
 *   durationMs: number,
 *   iterations?: number,
 *   searchCount?: number,
 *   toolErrors?: number,
 *   adapted?: boolean,
 *   topicLength?: number
 * }} entry
 */
export function logRequest(entry) {
  const payload = {
    level: 'info',
    timestamp: new Date().toISOString(),
    requestId: entry.requestId,
    statusCode: entry.statusCode,
    durationMs: entry.durationMs,
    iterations: entry.iterations ?? 0,
    searchCount: entry.searchCount ?? 0,
    toolErrors: entry.toolErrors ?? 0,
    adapted: Boolean(entry.adapted),
    topicLength: entry.topicLength ?? 0,
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

/**
 * Write a structured JSON error log line to stderr without exposing secrets.
 * @param {string} event
 * @param {Record<string, unknown>} [meta]
 */
export function logError(event, meta = {}) {
  const payload = {
    level: 'error',
    timestamp: new Date().toISOString(),
    event,
    ...meta,
  };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}
