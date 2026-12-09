import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DAY_TYPE_LABELS,
  STATUS_WORDS,
  STEP_LABELS,
  VALIDATION_MESSAGES,
  addUtcDays,
  formatDisplayDate,
  getTodayUtcDate,
  initApp,
  mapBannerErrorMessage,
  safeHttpUrl,
  slugifyTopic,
  validateClientForm,
} from '../public/app.js';
import { createSession, normalizeSubTopicKey } from '../src/session.js';
import { exportIcs } from '../src/tools/exportIcs.js';
import { generateSchedule } from '../src/tools/generateSchedule.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

/**
 * Minimal DOM implementation to exercise initApp(doc) without external packages.
 */
function createMinimalDom() {
  const byId = new Map();
  let focusedEl = null;

  class FakeElement {
    constructor(tagName, id = '') {
      this.tagName = tagName.toUpperCase();
      this.id = id;
      this.className = '';
      this.hidden = false;
      this.open = false;
      this.value = '';
      this.min = '';
      this.max = '';
      this.href = '';
      this.target = '';
      this.rel = '';
      this.download = '';
      this.validity = { badInput: false };
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
      this._textContent = '';
      this.clicked = false;
      if (id) {
        byId.set(id, this);
      }
    }

    get textContent() {
      if (this.children.length === 0) {
        return this._textContent;
      }
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
    }

    appendChild(child) {
      this.children.push(child);
      return child;
    }

    remove() {}

    focus() {
      focusedEl = this;
    }

    click() {
      this.clicked = true;
      const list = this.listeners.get('click') || [];
      for (const fn of list) {
        fn({ preventDefault() {} });
      }
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) {
        this.listeners.set(type, []);
      }
      this.listeners.get(type).push(fn);
    }

    async dispatch(type, event = { preventDefault() {} }) {
      const list = this.listeners.get(type) || [];
      for (const fn of list) {
        await fn(event);
      }
    }
  }

  const body = new FakeElement('body');
  const ids = [
    ['plan-form', 'form'],
    ['topic', 'input'],
    ['exam-date', 'input'],
    ['hours-per-day', 'input'],
    ['submit', 'button'],
    ['topic-error', 'p'],
    ['exam-date-error', 'p'],
    ['hours-per-day-error', 'p'],
    ['status', 'p'],
    ['progress', 'progress'],
    ['error-banner', 'div'],
    ['error-banner-message', 'p'],
    ['empty-state', 'section'],
    ['results', 'section'],
    ['steplog', 'details'],
    ['step-count', 'span'],
    ['steps', 'ol'],
    ['plan-heading', 'h2'],
    ['plan-summary', 'p'],
    ['plan-disclaimer', 'p'],
    ['adaptation-notice', 'div'],
    ['adaptation-notice-text', 'span'],
    ['download-section', 'div'],
    ['download-ics', 'button'],
    ['plan-days', 'ol'],
  ];

  for (const [id, tag] of ids) {
    new FakeElement(tag, id);
  }
  byId.get('progress').hidden = true;
  byId.get('error-banner').hidden = true;
  byId.get('results').hidden = true;
  byId.get('adaptation-notice').hidden = true;
  byId.get('download-section').hidden = true;

  return {
    body,
    getFocusedElement: () => focusedEl,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new FakeElement(tag),
  };
}

test('P5: public files obey CSP, size budget (<= 150 KB), and safe rendering rules', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');

  const totalBytes = Buffer.byteLength(html + css + js, 'utf8');
  assert.ok(totalBytes <= 150 * 1024, `Static assets exceeded 150 KB (${totalBytes} bytes)`);

  // HTML structure, landmarks, noscript, external assets only
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<h1>Study Sprint Agent<\/h1>/);
  assert.match(html, /<header>/);
  assert.match(html, /<main id="main">/);
  assert.match(html, /<footer>/);
  assert.match(html, /This tool needs JavaScript to run\./);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /role="status"/);
  assert.match(html, /role="alert"/);
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);

  // Security: no innerHTML or eval in app.js
  assert.doesNotMatch(js, /\.innerHTML\b/);
  assert.doesNotMatch(js, /\beval\s*\(/);

  // Required CSS tokens and responsive/reduced-motion rules
  for (const token of [
    '#F7F7F4',
    '#FFFFFF',
    '#1A1A1A',
    '#4D4D48',
    '#D6D6D0',
    '#8A8A84',
    '#0B5D4B',
    '#084638',
    '#A31621',
    '#FDF0F0',
    '#FFF5D6',
    '#8A6A00',
    '48rem',
    'prefers-reduced-motion',
    'min-width: 40em',
  ]) {
    assert.ok(css.includes(token), `Missing expected CSS rule/token: ${token}`);
  }
});

test('P5: client validation messages, date formatting, error mapping, URL filter, and slug match SRS & UI/UX', () => {
  const today = '2026-12-09';

  assert.equal(
    validateClientForm({ topic: '', examDate: '', hoursRaw: '' }, today).errors.topic,
    'Enter a topic (3 to 100 characters).'
  );
  assert.equal(
    validateClientForm({ topic: 'ab', examDate: '2026-12-10', hoursRaw: '2' }, today).errors.topic,
    'The topic must be at least 3 characters.'
  );
  assert.equal(
    validateClientForm({ topic: 'a'.repeat(101), examDate: '2026-12-10', hoursRaw: '2' }, today).errors
      .topic,
    'The topic must be 100 characters or fewer.'
  );
  assert.equal(
    validateClientForm({ topic: 'OS <tag>', examDate: '2026-12-10', hoursRaw: '2' }, today).errors
      .topic,
    "Use letters, numbers, spaces and . , : ; & ( ) ' + # / - only."
  );

  assert.equal(
    validateClientForm({ topic: 'Algorithms', examDate: '2026-02-30', hoursRaw: '2' }, today).errors
      .examDate,
    'Choose a valid exam date.'
  );
  assert.equal(
    validateClientForm({ topic: 'Algorithms', examDate: today, hoursRaw: '2' }, today).errors.examDate,
    'The exam date must be after today.'
  );
  assert.equal(
    validateClientForm(
      { topic: 'Algorithms', examDate: addUtcDays(today, 61), hoursRaw: '2' },
      today
    ).errors.examDate,
    'The exam date must be within 60 days.'
  );

  assert.equal(
    validateClientForm({ topic: 'Algorithms', examDate: '2026-12-10', hoursRaw: '' }, today).errors
      .hoursPerDay,
    'Enter the hours you can study each day.'
  );
  assert.equal(
    validateClientForm({ topic: 'Algorithms', examDate: '2026-12-10', hoursRaw: '13' }, today).errors
      .hoursPerDay,
    'Enter a number from 0.5 to 12.'
  );
  assert.equal(
    validateClientForm({ topic: 'Algorithms', examDate: '2026-12-10', hoursRaw: '1.3' }, today)
      .errors.hoursPerDay,
    'Use steps of 0.5 hours, for example 1.5.'
  );

  assert.equal(Object.keys(VALIDATION_MESSAGES).length, 10);
  assert.equal(STEP_LABELS.ADAPTING, 'Adjusting plan');
  assert.equal(STATUS_WORDS.success, 'Done');
  assert.equal(DAY_TYPE_LABELS.combined, 'Quick revision and mock test');

  // Date formatting preserves exact YYYY-MM-DD day without UTC shift
  assert.equal(formatDisplayDate('2026-12-17'), 'Thu 17 Dec 2026');

  // Plain-language banner mapping never exposes raw error codes
  assert.equal(
    mapBannerErrorMessage('UPSTREAM_ERROR'),
    'The AI service is unavailable. Please try again in a moment.'
  );
  assert.equal(
    mapBannerErrorMessage('AGENT_INCOMPLETE'),
    'The agent could not finish a plan. Please try again.'
  );
  assert.equal(
    mapBannerErrorMessage('RATE_LIMITED', '45'),
    'Too many requests. Please wait 45 seconds and try again.'
  );
  assert.equal(
    mapBannerErrorMessage('NETWORK_ERROR'),
    'Could not reach the server. Check your connection and try again.'
  );

  assert.equal(slugifyTopic('Operating Systems: Part #1!'), 'operating-systems-part-1');
  assert.equal(slugifyTopic('गणित'), 'plan');
  assert.equal(safeHttpUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpUrl('https://example.com/os'), 'https://example.com/os');
});

test('P5: full UI flow renders steps, adapted plan, sources, ICS download, validation errors, and error banner', async () => {
  const todayUtc = getTodayUtcDate();
  const examDate = addUtcDays(todayUtc, 4);

  // Build a genuine PlanResponse matching the Phase 2-4 contract
  const session = createSession(
    { topic: 'Operating Systems', examDate, hoursPerDay: 2 },
    todayUtc
  );
  session.research.set(normalizeSubTopicKey('Paging'), {
    subTopic: 'Paging',
    summary: 'Paging overview',
    keyPoints: ['Page tables', 'TLB hits'],
    sources: [{ title: 'OSDev Paging', url: 'https://wiki.osdev.org/Paging' }],
  });
  generateSchedule(session, ['Paging', 'Deadlocks']);
  const ics = exportIcs(session);

  const samplePlanResponse = {
    status: 'complete',
    topic: session.input.topic,
    examDate: session.input.examDate,
    daysAvailable: session.daysAvailable,
    adapted: session.adapted,
    steps: [
      { id: 1, step: 'PLANNING', tool: null, status: 'info', message: 'Planning 4 days.' },
      { id: 2, step: 'ADAPTING', tool: null, status: 'info', message: 'Capped at 3 sub-topics.' },
      { id: 3, step: 'SEARCHING', tool: 'search_topic', status: 'success', message: 'Researched Paging.' },
      { id: 4, step: 'SEARCHING', tool: 'search_topic', status: 'error', message: 'Deadlocks search failed.' },
      { id: 5, step: 'DONE', tool: null, status: 'success', message: 'Ready.' },
    ],
    days: session.schedule,
    ics,
    disclaimer: 'Plans are AI-generated guidance. Verify sources before relying on them.',
  };

  const doc = createMinimalDom();
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  let fetchCount = 0;
  let nextMockMode = 'success';
  const revokedUrls = [];

  globalThis.fetch = async () => {
    fetchCount += 1;
    if (nextMockMode === 'upstream_error') {
      return new Response(
        JSON.stringify({
          error: { code: 'UPSTREAM_ERROR', message: 'The AI service is unavailable, please try again' },
        }),
        { status: 502, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify(samplePlanResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  URL.createObjectURL = () => 'blob:mock-ics-url';
  URL.revokeObjectURL = (u) => revokedUrls.push(u);

  try {
    initApp(doc);

    // 1. S2 Invalid submit: no network call, focuses first invalid field
    const form = doc.getElementById('plan-form');
    await form.dispatch('submit');
    assert.equal(fetchCount, 0);
    assert.equal(doc.getFocusedElement().id, 'topic');
    assert.equal(doc.getElementById('topic').getAttribute('aria-invalid'), 'true');
    assert.equal(doc.getElementById('topic-error').hidden, false);

    // Typing valid topic clears its error
    doc.getElementById('topic').value = 'Operating Systems';
    await doc.getElementById('topic').dispatch('input');
    assert.equal(doc.getElementById('topic').getAttribute('aria-invalid'), null);
    assert.equal(doc.getElementById('topic-error').hidden, true);

    // 2. S4/S5 Valid submit -> renders adapted plan, step log, sources, No sources found, focus on Your plan
    doc.getElementById('exam-date').value = examDate;
    doc.getElementById('hours-per-day').value = '2';
    await form.dispatch('submit');

    assert.equal(fetchCount, 1);
    assert.equal(doc.getElementById('results').hidden, false);
    assert.equal(doc.getElementById('empty-state').hidden, true);
    assert.equal(doc.getElementById('adaptation-notice').hidden, false);
    assert.equal(doc.getElementById('download-section').hidden, false);
    assert.equal(doc.getFocusedElement().id, 'plan-heading');
    assert.match(doc.getElementById('status').textContent, /Plan ready: 4 days, 5 agent steps\./);
    assert.equal(doc.getElementById('step-count').textContent, '5');
    assert.match(doc.getElementById('steps').textContent, /Adjusting plan/);
    assert.match(doc.getElementById('plan-days').textContent, /OSDev Paging/);
    assert.match(doc.getElementById('plan-days').textContent, /No sources found\./);

    // Download ICS triggers Blob download and schedules revokeObjectURL
    doc.getElementById('download-ics').click();
    await new Promise((r) => setTimeout(r, 1050));
    assert.deepEqual(revokedUrls, ['blob:mock-ics-url']);

    // 3. S6 Error response hides results, shows plain-language banner, and focuses banner
    nextMockMode = 'upstream_error';
    await form.dispatch('submit');
    assert.equal(doc.getElementById('results').hidden, true);
    assert.equal(doc.getElementById('error-banner').hidden, false);
    assert.equal(doc.getFocusedElement().id, 'error-banner');
    assert.equal(
      doc.getElementById('error-banner-message').textContent,
      'The AI service is unavailable. Please try again in a moment.'
    );
    assert.equal(doc.getElementById('submit').getAttribute('aria-disabled'), null);
  } finally {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  }
});
