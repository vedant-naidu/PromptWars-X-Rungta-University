import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { AgentIncompleteError, runAgent } from './agent.js';
import { loadConfig } from './config.js';
import {
  GeminiUpstreamError,
  createGeminiClient,
  sanitizeUpstreamErrorMessage,
} from './geminiClient.js';
import { logError, logRequest } from './logger.js';
import { createSession } from './session.js';
import { getTodayUtcDate, validatePlanRequest } from './validation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MAX_REQUEST_BODY_BYTES = '10kb';
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const MAX_ICS_BYTES = 100 * 1024;
const MAX_RESPONSE_BYTES = 500 * 1024;
const AI_DISCLAIMER = 'Plans are AI-generated guidance. Verify sources before relying on them.';

/**
 * Verify that the generated schedule and ICS strictly satisfy response invariants before sending.
 * @param {ReturnType<typeof createSession>} session
 */
function assertCompletePlanOutputs(session) {
  if (!Array.isArray(session.schedule) || session.schedule.length === 0) {
    throw new AgentIncompleteError();
  }
  if (typeof session.ics !== 'string' || session.ics.length === 0) {
    throw new Error('Missing ICS output on completed session.');
  }
  if (Buffer.byteLength(session.ics, 'utf8') > MAX_ICS_BYTES) {
    throw new Error('ICS output exceeds 100 KB limit.');
  }
  const seenDates = new Set();
  for (const day of session.schedule) {
    if (
      !day ||
      typeof day.date !== 'string' ||
      day.date >= session.input.examDate ||
      seenDates.has(day.date) ||
      typeof day.dayType !== 'string' ||
      typeof day.title !== 'string' ||
      !Array.isArray(day.tasks) ||
      typeof day.durationMinutes !== 'number' ||
      typeof day.startTime !== 'string' ||
      !Array.isArray(day.sources)
    ) {
      throw new Error('Invalid day entry in generated schedule.');
    }
    seenDates.add(day.date);
  }
}

/**
 * Create and configure the Express application.
 * @param {ReturnType<typeof loadConfig>} [config]
 * @param {{
 *   geminiClient?: {
 *     generateAgentTurn: (params: any) => Promise<any>,
 *     generateGroundedSearch: (params: any) => Promise<any>
 *   },
 *   requestTimeoutMs?: number,
 *   getTodayUtc?: () => string,
 *   onRequestLog?: (entry: any) => void,
 *   onErrorLog?: (event: string, meta?: Record<string, unknown>) => void
 * }} [deps]
 * @returns {import('express').Express}
 */
export function createApp(config = loadConfig(), deps = {}) {
  const app = express();
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const getTodayUtc = deps.getTodayUtc ?? getTodayUtcDate;
  const writeRequestLog = deps.onRequestLog ?? logRequest;
  const writeErrorLog = deps.onErrorLog ?? logError;

  const geminiClient =
    deps.geminiClient ?? (config.hasApiKey ? createGeminiClient(config) : null);

  // Vercel sits behind a reverse proxy; trust the first hop for client IP rate limiting.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
      frameguard: { action: 'deny' },
      xContentTypeOptions: true,
      crossOriginResourcePolicy: { policy: 'same-origin' },
    })
  );

  // Serve static files locally; on Vercel, public/ is served directly by the CDN.
  if (!config.isVercel) {
    app.use(express.static(PUBLIC_DIR));
  }

  // Ensure GET / always serves index.html even when routed directly to Express on Vercel.
  app.get('/', (_req, res, next) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'), (err) => {
      if (!err) {
        return;
      }
      if (/** @type {any} */ (err).code === 'ENOENT') {
        next();
        return;
      }
      next(err);
    });
  });

  app
    .route('/healthz')
    .get((_req, res) => {
      if (!config.hasApiKey) {
        return res.status(503).json({ status: 'unhealthy' });
      }
      return res.status(200).json({ status: 'ok' });
    })
    .all((_req, res) => {
      res.set('Allow', 'GET');
      return res.status(405).json({
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Method not allowed.',
        },
      });
    });

  /**
   * Initialize per-request logging metadata for POST /api/plan so every exit logs once.
   */
  function initPlanContext(req, res, next) {
    const startTime = process.hrtime.bigint();
    const requestId = randomUUID();
    let logged = false;

    const meta = {
      requestId,
      iterations: 0,
      searchCount: 0,
      toolErrors: 0,
      adapted: false,
      topicLength: 0,
    };

    res.locals.planMeta = meta;
    res.locals.emitPlanLog = (statusCode) => {
      if (logged) {
        return;
      }
      logged = true;
      const durationMs = Math.round(Number(process.hrtime.bigint() - startTime) / 1e6);
      writeRequestLog({
        requestId: meta.requestId,
        statusCode,
        durationMs,
        iterations: meta.iterations,
        searchCount: meta.searchCount,
        toolErrors: meta.toolErrors,
        adapted: meta.adapted,
        topicLength: meta.topicLength,
      });
    };

    next();
  }

  function sendPlanError(res, statusCode, code, message, fields) {
    const errorPayload = fields ? { code, message, fields } : { code, message };
    res.locals.emitPlanLog?.(statusCode);
    return res.status(statusCode).json({ error: errorPayload });
  }

  const planRateLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.rateLimitPerMin,
    standardHeaders: true,
    legacyHeaders: true,
    handler: (_req, res) => {
      const resetTime = res.locals?.rateLimit?.resetTime;
      const retryAfterSeconds =
        resetTime instanceof Date
          ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
          : 60;
      res.set('Retry-After', String(retryAfterSeconds));
      return sendPlanError(
        res,
        429,
        'RATE_LIMITED',
        'Too many requests. Please wait a minute and try again.'
      );
    },
  });

  function requireJsonContentType(req, res, next) {
    const contentType = req.get('content-type') || '';
    if (!/^application\/json\b/i.test(contentType)) {
      return sendPlanError(
        res,
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Content-Type must be application/json.'
      );
    }
    return next();
  }

  const parsePlanJson = express.json({ limit: MAX_REQUEST_BODY_BYTES });

  function handleJsonParseErrors(err, _req, res, next) {
    if (!err) {
      return next();
    }
    if (err.type === 'entity.too.large' || err.status === 413) {
      return sendPlanError(
        res,
        413,
        'PAYLOAD_TOO_LARGE',
        'Request body must be 10 KB or smaller.'
      );
    }
    if (err instanceof SyntaxError || err.type === 'entity.parse.failed' || err.status === 400) {
      return sendPlanError(
        res,
        400,
        'VALIDATION_ERROR',
        'Request body must be valid JSON.',
        {}
      );
    }
    return next(err);
  }

  app
    .route('/api/plan')
    .post(
      initPlanContext,
      (req, res, next) => {
        if (!config.hasApiKey || !geminiClient) {
          return sendPlanError(
            res,
            500,
            'INTERNAL_ERROR',
            'Something went wrong on our side. Please try again.'
          );
        }
        return next();
      },
      planRateLimiter,
      requireJsonContentType,
      parsePlanJson,
      handleJsonParseErrors,
      async (req, res, next) => {
        const meta = res.locals.planMeta;
        if (typeof req.body?.topic === 'string') {
          meta.topicLength = req.body.topic.trim().length;
        }

        const todayUtc = getTodayUtc();
        const validation = validatePlanRequest(req.body, todayUtc);
        if (!validation.ok) {
          return sendPlanError(
            res,
            400,
            'VALIDATION_ERROR',
            validation.error.message,
            validation.error.fields
          );
        }

        const session = createSession(validation.data, validation.todayUtc);
        meta.adapted = session.adapted;
        meta.topicLength = session.input.topic.length;

        const abortController = new AbortController();
        let timedOut = false;
        const timeoutId = setTimeout(() => {
          timedOut = true;
          abortController.abort(new Error('Request exceeded 60 second limit'));
        }, requestTimeoutMs);

        const onClientClose = () => {
          if (!res.writableEnded) {
            abortController.abort(new Error('Client closed connection'));
          }
        };
        res.on('close', onClientClose);

        try {
          await runAgent(session, {
            geminiClient,
            abortSignal: abortController.signal,
          });

          meta.iterations = session.iterations;
          meta.searchCount = session.searchCount;
          meta.toolErrors = session.toolErrors;
          meta.adapted = session.adapted;

          if (timedOut) {
            return sendPlanError(
              res,
              504,
              'REQUEST_TIMEOUT',
              'This took too long. Try a shorter topic, or try again.'
            );
          }

          assertCompletePlanOutputs(session);

          const responseBody = {
            status: 'complete',
            topic: session.input.topic,
            examDate: session.input.examDate,
            daysAvailable: session.daysAvailable,
            adapted: session.adapted,
            steps: session.steps,
            days: session.schedule,
            ics: session.ics,
            disclaimer: AI_DISCLAIMER,
          };

          if (Buffer.byteLength(JSON.stringify(responseBody), 'utf8') > MAX_RESPONSE_BYTES) {
            writeErrorLog('response_size_exceeded', {
              requestId: meta.requestId,
              requestPath: req.path,
              requestMethod: req.method,
              operation: 'serializeResponse',
            });
            return sendPlanError(
              res,
              500,
              'INTERNAL_ERROR',
              'Something went wrong on our side. Please try again.'
            );
          }

          res.locals.emitPlanLog(200);
          return res.status(200).json(responseBody);
        } catch (err) {
          meta.iterations = session.iterations;
          meta.searchCount = session.searchCount;
          meta.toolErrors = session.toolErrors;
          meta.adapted = session.adapted;

          if (timedOut || err?.code === 'REQUEST_TIMEOUT') {
            writeErrorLog('plan_request_timeout', {
              requestId: meta.requestId,
              requestPath: req.path,
              requestMethod: req.method,
              operation: err?.operation || 'runAgent',
              upstreamStatus: err?.status ?? null,
              model: err?.model || config.geminiModel,
              message: sanitizeUpstreamErrorMessage(
                err?.upstreamMessage || err?.message || 'Request timed out.',
                config.geminiApiKey
              ),
            });
            return sendPlanError(
              res,
              504,
              'REQUEST_TIMEOUT',
              'This took too long. Try a shorter topic, or try again.'
            );
          }

          if (err instanceof AgentIncompleteError || err?.code === 'AGENT_INCOMPLETE') {
            writeErrorLog('agent_incomplete', {
              requestId: meta.requestId,
              requestPath: req.path,
              requestMethod: req.method,
              operation: 'runAgent',
              model: config.geminiModel,
              message: sanitizeUpstreamErrorMessage(
                err?.message || 'Agent incomplete.',
                config.geminiApiKey
              ),
            });
            return sendPlanError(
              res,
              502,
              'AGENT_INCOMPLETE',
              'The agent could not finish a plan, please try again'
            );
          }

          if (err instanceof GeminiUpstreamError || err?.code === 'UPSTREAM_ERROR') {
            writeErrorLog('gemini_upstream_error', {
              requestId: meta.requestId,
              requestPath: req.path,
              requestMethod: req.method,
              operation: err?.operation || 'geminiRequest',
              upstreamStatus: err?.status ?? null,
              isTimeout: Boolean(err?.isTimeout),
              model: err?.model || config.geminiModel,
              message: sanitizeUpstreamErrorMessage(
                err?.upstreamMessage || err?.message || 'Upstream AI request failed.',
                config.geminiApiKey
              ),
            });
            return sendPlanError(
              res,
              502,
              'UPSTREAM_ERROR',
              'The AI service is unavailable, please try again'
            );
          }

          return next(err);
        } finally {
          clearTimeout(timeoutId);
          res.removeListener('close', onClientClose);
        }
      }
    )
    .all((_req, res) => {
      res.set('Allow', 'POST');
      return res.status(405).json({
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Method not allowed.',
        },
      });
    });

  app.use((_req, res) => {
    return res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'The requested resource was not found.',
      },
    });
  });

  // Central error handler: never expose stack traces, API keys, or upstream errors.
  app.use((err, req, res, _next) => {
    const redactedMsg = sanitizeUpstreamErrorMessage(err, config.geminiApiKey);

    writeErrorLog('unhandled_error', {
      requestId: res.locals.planMeta?.requestId,
      requestPath: req.path,
      requestMethod: req.method,
      operation: 'unhandled',
      upstreamStatus: err?.status ?? null,
      model: config.geminiModel,
      name: err?.name || 'Error',
      message: redactedMsg,
    });
    if (res.headersSent) {
      return;
    }
    res.locals.emitPlanLog?.(500);
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong on our side. Please try again.',
      },
    });
  });

  return app;
}

const runtimeConfig = loadConfig();

if (runtimeConfig.isVercel && !runtimeConfig.hasApiKey) {
  logError('missing_gemini_api_key', {
    message: 'GEMINI_API_KEY is not configured in the server environment.',
  });
}

const app = createApp(runtimeConfig);

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;

if (isMainModule && !runtimeConfig.isVercel) {
  if (!runtimeConfig.hasApiKey) {
    logError('startup_failed_missing_api_key', {
      message: 'GEMINI_API_KEY environment variable is required to start locally.',
    });
    process.exit(1);
  }

  app.listen(runtimeConfig.port, () => {
    process.stdout.write(
      `${JSON.stringify({
        level: 'info',
        timestamp: new Date().toISOString(),
        event: 'server_started',
        port: runtimeConfig.port,
      })}\n`
    );
  });
}

export default app;
