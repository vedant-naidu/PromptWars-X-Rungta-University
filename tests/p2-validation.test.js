import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_TOOLS,
  addUtcDays,
  validatePlanRequest,
  validateToolCall,
} from '../src/validation.js';
import { addStep, createSession } from '../src/session.js';

const TODAY = '2026-12-09';

test('T01: accepts valid requests including boundaries, whitespace normalization, and Hindi text', () => {
  const minThreeChars = validatePlanRequest(
    {
      topic: 'SQL',
      examDate: addUtcDays(TODAY, 1),
      hoursPerDay: 0.5,
    },
    TODAY
  );
  assert.equal(minThreeChars.ok, true);
  assert.equal(minThreeChars.data.topic, 'SQL');

  const minBoundary = validatePlanRequest(
    {
      topic: '  OS   &   Paging: (Part 1), #2/3 - C++  ',
      examDate: addUtcDays(TODAY, 1),
      hoursPerDay: 0.5,
    },
    TODAY
  );
  assert.equal(minBoundary.ok, true);
  assert.equal(minBoundary.data.topic, 'OS & Paging: (Part 1), #2/3 - C++');
  assert.equal(minBoundary.daysAvailable, 1);

  const maxBoundary = validatePlanRequest(
    {
      topic: 'A'.repeat(100),
      examDate: addUtcDays(TODAY, 60),
      hoursPerDay: 12,
    },
    TODAY
  );
  assert.equal(maxBoundary.ok, true);
  assert.equal(maxBoundary.daysAvailable, 60);

  const nonAscii = validatePlanRequest(
    {
      topic: 'ऑपरेटिंग सिस्टम और मेमोरी प्रबंधन',
      examDate: addUtcDays(TODAY, 10),
      hoursPerDay: 2.5,
    },
    TODAY
  );
  assert.equal(nonAscii.ok, true);
});

test('T01: rejects invalid topic lengths, disallowed characters, date bounds, hours, and unknown keys', () => {
  // Multi-field failure returns all field errors together.
  const allBad = validatePlanRequest(
    {
      topic: 'ab',
      examDate: TODAY,
      hoursPerDay: 13,
    },
    TODAY
  );
  assert.equal(allBad.ok, false);
  assert.equal(allBad.error.code, 'VALIDATION_ERROR');
  assert.ok(allBad.error.fields.topic);
  assert.ok(allBad.error.fields.examDate);
  assert.ok(allBad.error.fields.hoursPerDay);

  // Topic boundaries and bad characters
  assert.equal(
    validatePlanRequest({ topic: '  ab  ', examDate: '2026-12-15', hoursPerDay: 2 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'A'.repeat(101), examDate: '2026-12-15', hoursPerDay: 2 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'OS <script>', examDate: '2026-12-15', hoursPerDay: 2 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'OS\nPaging', examDate: '2026-12-15', hoursPerDay: 2 }, TODAY).ok,
    false
  );

  // Date bounds and invalid calendar dates
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-08', hoursPerDay: 2 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: addUtcDays(TODAY, 61), hoursPerDay: 2 }, TODAY)
      .ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-02-30', hoursPerDay: 2 }, TODAY).ok,
    false
  );

  // Hours: non-number string, step, range, non-finite
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: '3' }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: 0.3 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: 1.25 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: 0 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: -1 }, TODAY).ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: 12.5 }, TODAY)
      .ok,
    false
  );
  assert.equal(
    validatePlanRequest({ topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: Infinity }, TODAY)
      .ok,
    false
  );

  // Unknown top-level properties
  const extraProp = validatePlanRequest(
    { topic: 'Algorithms', examDate: '2026-12-15', hoursPerDay: 2, admin: true },
    TODAY
  );
  assert.equal(extraProp.ok, false);
});

test('T01: tool allowlist and strict argument validation reject bad names, extra props, and bounds', () => {
  assert.deepEqual(ALLOWED_TOOLS, [
    'search_topic',
    'save_notes',
    'generate_schedule',
    'export_ics',
  ]);

  assert.equal(validateToolCall('read_env', {}).ok, false);
  assert.equal(validateToolCall('search_topic', { subTopic: 'A' }).ok, false);
  assert.equal(validateToolCall('search_topic', { subTopic: 'A'.repeat(81) }).ok, false);
  assert.equal(validateToolCall('search_topic', { subTopic: 'Paging', extra: 1 }).ok, false);
  assert.equal(validateToolCall('search_topic', { subTopic: 'Virtual memory' }).ok, true);

  assert.equal(
    validateToolCall('generate_schedule', {
      subTopics: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'],
    }).ok,
    false
  );
  assert.equal(
    validateToolCall('generate_schedule', {
      subTopics: ['Paging', 'Segmentation'],
      examDate: '2099-01-01',
    }).ok,
    false
  );

  assert.equal(validateToolCall('export_ics', { foo: 'bar' }).ok, false);
  assert.equal(validateToolCall('export_ics', {}).ok, true);
  assert.equal(validateToolCall('export_ics', undefined).ok, true);
});

test('Session creates isolated per-request state and truncates step messages to 200 chars', () => {
  const s1 = createSession(
    { topic: 'Algorithms', examDate: addUtcDays(TODAY, 6), hoursPerDay: 2 },
    TODAY
  );
  const s2 = createSession(
    { topic: 'Databases', examDate: addUtcDays(TODAY, 3), hoursPerDay: 1.5 },
    TODAY
  );

  assert.notEqual(s1.id, s2.id);
  assert.equal(s1.daysAvailable, 6);
  assert.equal(s1.adapted, false);
  assert.equal(s2.daysAvailable, 3);
  assert.equal(s2.adapted, true);

  const step = addStep(s1, {
    step: 'PLANNING',
    status: 'info',
    message: 'x'.repeat(250),
  });
  assert.equal(step.id, 1);
  assert.equal(step.message.length, 200);
  assert.equal(s2.steps.length, 0);
});
