import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { GeminiUpstreamError } from '../src/geminiClient.js';
import { createApp } from '../src/server.js';
import { addUtcDays } from '../src/validation.js';

const TODAY = '2026-12-09';
const SECRET_KEY = 'AIzaSyTestSecretKeyNeverLeak999';

async function startEphemeralServer(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function createHappyMockGeminiClient() {
  let turn = 0;
  return {
    async generateAgentTurn() {
      const current = turn;
      turn += 1;
      if (current === 0) {
        return {
          functionCalls: [{ id: 's1', name: 'search_topic', args: { subTopic: 'Paging' } }],
        };
      }
      if (current === 1) {
        return {
          functionCalls: [
            {
              id: 'n1',
              name: 'save_notes',
              args: { notes: [{ subTopic: 'Paging', note: 'Study page tables.' }] },
            },
            { id: 'g1', name: 'generate_schedule', args: { subTopics: ['Paging'] } },
          ],
        };
      }
      if (current === 2) {
        return { functionCalls: [{ id: 'e1', name: 'export_ics', args: {} }] };
      }
      return { text: 'Plan complete.' };
    },
    async generateGroundedSearch() {
      return {
        text: 'SUMMARY: Virtual memory paging overview.\nKEY_POINTS:\n- Page tables and TLB\n- Page faults',
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [
                { web: { title: 'Paging Notes', uri: 'https://example.com/paging' } },
              ],
            },
          },
        ],
      };
    },
  };
}

test('T10: POST /api/plan happy path returns PlanResponse contract and logs single safe JSON record', async () => {
  const logs = [];
  const app = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY, RATE_LIMIT_PER_MIN: '10' }),
    {
      geminiClient: createHappyMockGeminiClient(),
      getTodayUtc: () => TODAY,
      onRequestLog: (entry) => logs.push(entry),
    }
  );
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const examDate = addUtcDays(TODAY, 6);
    const res = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'Operating systems', examDate, hoursPerDay: 2 }),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    assert.equal(res.headers.get('access-control-allow-origin'), null);

    const body = await res.json();
    assert.equal(body.status, 'complete');
    assert.equal(body.topic, 'Operating systems');
    assert.equal(body.examDate, examDate);
    assert.equal(body.daysAvailable, 6);
    assert.equal(body.adapted, false);
    assert.ok(Array.isArray(body.steps) && body.steps.length >= 4);
    assert.equal(body.days.length, 6);
    assert.ok(body.ics.startsWith('BEGIN:VCALENDAR\r\n'));
    assert.ok(typeof body.disclaimer === 'string' && body.disclaimer.length > 0);

    // Every day conforms to Day contract
    for (const day of body.days) {
      assert.ok(day.date && day.dayType && day.title);
      assert.ok(Array.isArray(day.tasks));
      assert.equal(day.durationMinutes, 120);
      assert.equal(day.startTime, '09:00');
      assert.ok(Array.isArray(day.sources));
    }

    // Exactly one structured JSON log entry, with topicLength and no topic text or secret
    assert.equal(logs.length, 1);
    const log = logs[0];
    assert.ok(typeof log.requestId === 'string' && log.requestId.length > 0);
    assert.equal(log.statusCode, 200);
    assert.equal(typeof log.durationMs, 'number');
    assert.equal(log.iterations, 4);
    assert.equal(log.searchCount, 1);
    assert.equal(log.toolErrors, 0);
    assert.equal(log.adapted, false);
    assert.equal(log.topicLength, 'Operating systems'.length);

    const serializedLog = JSON.stringify(log);
    assert.equal(serializedLog.includes('Operating systems'), false);
    assert.equal(serializedLog.includes(SECRET_KEY), false);
  } finally {
    await close();
  }
});

test('T10: POST /api/plan returns 400 (invalid fields/JSON), 413 (oversized), 415 (wrong content type), 404, and 405', async () => {
  const logs = [];
  const app = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY, RATE_LIMIT_PER_MIN: '50' }),
    {
      geminiClient: createHappyMockGeminiClient(),
      getTodayUtc: () => TODAY,
      onRequestLog: (entry) => logs.push(entry),
    }
  );
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    // 400 VALIDATION_ERROR with all invalid fields
    const badFieldsRes = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'a', examDate: TODAY, hoursPerDay: 99 }),
    });
    assert.equal(badFieldsRes.status, 400);
    const badFieldsBody = await badFieldsRes.json();
    assert.equal(badFieldsBody.error.code, 'VALIDATION_ERROR');
    assert.ok(badFieldsBody.error.fields.topic);
    assert.ok(badFieldsBody.error.fields.examDate);
    assert.ok(badFieldsBody.error.fields.hoursPerDay);

    // 400 malformed JSON
    const badJsonRes = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"topic": "Algorithms",',
    });
    assert.equal(badJsonRes.status, 400);
    assert.equal((await badJsonRes.json()).error.code, 'VALIDATION_ERROR');

    // 415 UNSUPPORTED_MEDIA_TYPE
    const wrongTypeRes = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ topic: 'Algorithms', examDate: addUtcDays(TODAY, 5), hoursPerDay: 2 }),
    });
    assert.equal(wrongTypeRes.status, 415);
    assert.equal((await wrongTypeRes.json()).error.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 413 PAYLOAD_TOO_LARGE (> 10 KB)
    const hugeBody = JSON.stringify({
      topic: 'A'.repeat(12 * 1024),
      examDate: addUtcDays(TODAY, 5),
      hoursPerDay: 2,
    });
    const tooLargeRes = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeBody,
    });
    assert.equal(tooLargeRes.status, 413);
    assert.equal((await tooLargeRes.json()).error.code, 'PAYLOAD_TOO_LARGE');

    // 404 NOT_FOUND
    const notFoundRes = await fetch(`${baseUrl}/api/unknown`);
    assert.equal(notFoundRes.status, 404);
    assert.equal((await notFoundRes.json()).error.code, 'NOT_FOUND');

    // 405 METHOD_NOT_ALLOWED
    const methodRes = await fetch(`${baseUrl}/api/plan`, { method: 'GET' });
    assert.equal(methodRes.status, 405);
    assert.equal((await methodRes.json()).error.code, 'METHOD_NOT_ALLOWED');

    assert.equal(logs.length, 4);
  } finally {
    await close();
  }
});

test('T10: Rate limiter returns 429 with Retry-After and honors trust proxy X-Forwarded-For', async () => {
  const logs = [];
  const app = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY, RATE_LIMIT_PER_MIN: '10' }),
    {
      geminiClient: createHappyMockGeminiClient(),
      getTodayUtc: () => TODAY,
      onRequestLog: (entry) => logs.push(entry),
    }
  );
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    // 10 requests from IP 1.2.3.4 succeed (400 validation is fast and counts against limit)
    for (let i = 0; i < 10; i += 1) {
      const r = await fetch(`${baseUrl}/api/plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '1.2.3.4',
        },
        body: JSON.stringify({ topic: 'x' }),
      });
      assert.equal(r.status, 400);
    }

    // 11th request from same IP -> 429 RATE_LIMITED with Retry-After header
    const limitedRes = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '1.2.3.4',
      },
      body: JSON.stringify({ topic: 'x' }),
    });
    assert.equal(limitedRes.status, 429);
    const retryAfter = limitedRes.headers.get('retry-after');
    assert.ok(retryAfter && Number(retryAfter) >= 1, `Expected Retry-After header, got ${retryAfter}`);
    const limitedBody = await limitedRes.json();
    assert.equal(limitedBody.error.code, 'RATE_LIMITED');

    // Different proxied client IP is not rate-limited (verifies trust proxy = 1)
    const otherIpRes = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '5.6.7.8',
      },
      body: JSON.stringify({ topic: 'x' }),
    });
    assert.equal(otherIpRes.status, 400);
  } finally {
    await close();
  }
});

test('T10: maps UPSTREAM_ERROR (502), AGENT_INCOMPLETE (502), REQUEST_TIMEOUT (504), and INTERNAL_ERROR (500) without leaking secrets or stacks', async () => {
  // 1. UPSTREAM_ERROR (502)
  const upstreamApp = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY }),
    {
      getTodayUtc: () => TODAY,
      onRequestLog: () => {},
      geminiClient: {
        async generateAgentTurn() {
          throw new GeminiUpstreamError(`Raw error containing ${SECRET_KEY}`, {
            code: 'UPSTREAM_ERROR',
            status: 503,
          });
        },
        async generateGroundedSearch() {
          throw new Error('unused');
        },
      },
    }
  );
  {
    const { baseUrl, close } = await startEphemeralServer(upstreamApp);
    try {
      const res = await fetch(`${baseUrl}/api/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: 'Algorithms',
          examDate: addUtcDays(TODAY, 5),
          hoursPerDay: 2,
        }),
      });
      assert.equal(res.status, 502);
      const text = await res.text();
      assert.equal(text.includes(SECRET_KEY), false);
      assert.equal(text.includes('at '), false);
      const body = JSON.parse(text);
      assert.equal(body.error.code, 'UPSTREAM_ERROR');
      assert.equal(body.error.message, 'The AI service is unavailable, please try again');
    } finally {
      await close();
    }
  }

  // 2. AGENT_INCOMPLETE (502)
  const incompleteApp = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY }),
    {
      getTodayUtc: () => TODAY,
      onRequestLog: () => {},
      geminiClient: {
        async generateAgentTurn() {
          return { text: 'I decided not to generate any schedule.' };
        },
        async generateGroundedSearch() {
          return { text: '' };
        },
      },
    }
  );
  {
    const { baseUrl, close } = await startEphemeralServer(incompleteApp);
    try {
      const res = await fetch(`${baseUrl}/api/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: 'Algorithms',
          examDate: addUtcDays(TODAY, 5),
          hoursPerDay: 2,
        }),
      });
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.error.code, 'AGENT_INCOMPLETE');
      assert.equal(body.error.message, 'The agent could not finish a plan, please try again');
    } finally {
      await close();
    }
  }

  // 3. REQUEST_TIMEOUT (504)
  const timeoutApp = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY }),
    {
      requestTimeoutMs: 30,
      getTodayUtc: () => TODAY,
      onRequestLog: () => {},
      geminiClient: {
        generateAgentTurn({ abortSignal }) {
          return new Promise((_resolve, reject) => {
            abortSignal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.code = 'REQUEST_TIMEOUT';
              reject(err);
            });
          });
        },
        async generateGroundedSearch() {
          return { text: '' };
        },
      },
    }
  );
  {
    const { baseUrl, close } = await startEphemeralServer(timeoutApp);
    try {
      const res = await fetch(`${baseUrl}/api/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: 'Algorithms',
          examDate: addUtcDays(TODAY, 5),
          hoursPerDay: 2,
        }),
      });
      assert.equal(res.status, 504);
      const body = await res.json();
      assert.equal(body.error.code, 'REQUEST_TIMEOUT');
    } finally {
      await close();
    }
  }

  // 4. Unexpected exception -> 500 INTERNAL_ERROR without leaking stack trace or secret
  const crashApp = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY }),
    {
      getTodayUtc: () => TODAY,
      onRequestLog: () => {},
      geminiClient: {
        async generateAgentTurn() {
          throw new Error(`Unexpected crash with ${SECRET_KEY}`);
        },
        async generateGroundedSearch() {
          return { text: '' };
        },
      },
    }
  );
  {
    const { baseUrl, close } = await startEphemeralServer(crashApp);
    try {
      const res = await fetch(`${baseUrl}/api/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: 'Algorithms',
          examDate: addUtcDays(TODAY, 5),
          hoursPerDay: 2,
        }),
      });
      assert.equal(res.status, 500);
      const raw = await res.text();
      assert.equal(raw.includes(SECRET_KEY), false);
      assert.equal(raw.includes('Unexpected crash'), false);
      assert.equal(raw.includes('at '), false);
      const body = JSON.parse(raw);
      assert.equal(body.error.code, 'INTERNAL_ERROR');
    } finally {
      await close();
    }
  }
});

test('PERF-5: 10 concurrent POST /api/plan requests do not mix Session state', async () => {
  const concurrentClient = {
    async generateAgentTurn({ contents }) {
      const last = contents.at(-1);
      const userText = last?.parts?.[0]?.text || '';
      const match = userText.match(/<USER_TOPIC_DATA>\n([^\n]+)\n<\/USER_TOPIC_DATA>/);
      if (match) {
        const topicName = match[1];
        // Stagger response delays inversely to topic index to force interleaving
        const idx = Number(topicName.split('-')[1] || 0);
        await new Promise((r) => setTimeout(r, (10 - idx) * 3));
        return {
          functionCalls: [
            { id: `g-${idx}`, name: 'generate_schedule', args: { subTopics: [`Sub-${idx}`] } },
          ],
        };
      }
      return { text: 'Completed.' };
    },
    async generateGroundedSearch() {
      return { text: 'SUMMARY: ok', candidates: [] };
    },
  };

  const app = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY, RATE_LIMIT_PER_MIN: '100' }),
    {
      geminiClient: concurrentClient,
      getTodayUtc: () => TODAY,
      onRequestLog: () => {},
    }
  );
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const requests = Array.from({ length: 10 }, (_, idx) => {
      const days = 3 + (idx % 5);
      const hours = 1 + (idx % 3) * 0.5;
      const topic = `Topic-${idx}`;
      const examDate = addUtcDays(TODAY, days);
      return fetch(`${baseUrl}/api/plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `10.0.0.${idx + 1}`,
        },
        body: JSON.stringify({ topic, examDate, hoursPerDay: hours }),
      }).then(async (res) => ({
        idx,
        topic,
        days,
        hours,
        status: res.status,
        body: await res.json(),
      }));
    });

    const responses = await Promise.all(requests);
    for (const item of responses) {
      assert.equal(item.status, 200);
      assert.equal(item.body.topic, item.topic);
      assert.equal(item.body.daysAvailable, item.days);
      assert.equal(item.body.days.length, item.days);
      assert.equal(item.body.days[0].subTopic, `Sub-${item.idx}`);
      assert.equal(item.body.days[0].durationMinutes, item.hours * 60);
      assert.ok(item.body.ics.includes(item.topic));
    }
  } finally {
    await close();
  }
});

test('POST /api/plan emits sanitized upstream error diagnostics without leaking secrets', async () => {
  const errorLogs = [];
  const app = createApp(
    loadConfig({ GEMINI_API_KEY: SECRET_KEY, GEMINI_MODEL: 'gemini-3.8-flash' }),
    {
      getTodayUtc: () => TODAY,
      onRequestLog: () => {},
      onErrorLog: (event, meta) => errorLogs.push({ event, meta }),
      geminiClient: {
        async generateAgentTurn() {
          throw new GeminiUpstreamError('Upstream AI request failed.', {
            code: 'UPSTREAM_ERROR',
            status: 404,
            isTimeout: false,
            operation: 'generateAgentTurn',
            model: 'gemini-3.8-flash',
            upstreamMessage: `models/gemini-3.8-flash not found for ${SECRET_KEY}`,
          });
        },
        async generateGroundedSearch() {
          throw new Error('unused');
        },
      },
    }
  );
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: 'Algorithms',
        examDate: addUtcDays(TODAY, 5),
        hoursPerDay: 2,
      }),
    });
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.error.code, 'UPSTREAM_ERROR');

    assert.equal(errorLogs.length, 1);
    const log = errorLogs[0];
    assert.equal(log.event, 'gemini_upstream_error');
    assert.ok(typeof log.meta.requestId === 'string' && log.meta.requestId.length > 0);
    assert.equal(log.meta.requestPath, '/api/plan');
    assert.equal(log.meta.requestMethod, 'POST');
    assert.equal(log.meta.operation, 'generateAgentTurn');
    assert.equal(log.meta.upstreamStatus, 404);
    assert.equal(log.meta.model, 'gemini-3.8-flash');
    assert.equal(String(log.meta.message).includes(SECRET_KEY), false);
    assert.match(String(log.meta.message), /\[REDACTED\]/);
  } finally {
    await close();
  }
});
