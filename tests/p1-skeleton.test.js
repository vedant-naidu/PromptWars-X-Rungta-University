import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Start an ephemeral HTTP server for an Express app and return baseUrl + close helper.
 * @param {import('express').Express} app
 * @returns {Promise<{ baseUrl: string, close: () => Promise<void> }>}
 */
async function startEphemeralServer(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'Expected server address');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

test('P1: loadConfig applies defaults and overrides cleanly', () => {
  const defaults = loadConfig({});
  assert.equal(defaults.hasApiKey, false);
  assert.equal(defaults.geminiApiKey, '');
  assert.equal(defaults.geminiModel, 'gemini-3.6-flash');
  assert.equal(defaults.port, 3000);
  assert.equal(defaults.rateLimitPerMin, 10);
  assert.equal(defaults.isVercel, false);

  const custom = loadConfig({
    GEMINI_API_KEY: '  test-key-value  ',
    GEMINI_MODEL: 'gemini-2.5-pro',
    PORT: '8080',
    RATE_LIMIT_PER_MIN: '20',
    VERCEL: '1',
  });
  assert.equal(custom.hasApiKey, true);
  assert.equal(custom.geminiApiKey, 'test-key-value');
  assert.equal(custom.geminiModel, 'gemini-2.5-pro');
  assert.equal(custom.port, 8080);
  assert.equal(custom.rateLimitPerMin, 20);
  assert.equal(custom.isVercel, true);

  assert.throws(() => loadConfig({ PORT: 'abc' }), /Invalid configuration for PORT/);
  assert.throws(() => loadConfig({ PORT: '70000' }), /Invalid configuration for PORT/);
  assert.throws(() => loadConfig({ RATE_LIMIT_PER_MIN: '0' }), /Invalid configuration for RATE_LIMIT_PER_MIN/);
});

test('P1: /healthz returns 200 ok with security headers and no CORS header', async () => {
  const app = createApp(loadConfig({ GEMINI_API_KEY: 'dummy-key' }));
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const res = await fetch(`${baseUrl}/healthz`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { status: 'ok' });

    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  } finally {
    await close();
  }
});

test('P1: Vercel missing GEMINI_API_KEY reports unhealthy on /healthz and 500 on /api/plan', async () => {
  const app = createApp(loadConfig({ VERCEL: '1' }));
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 503);
    assert.deepEqual(await healthRes.json(), { status: 'unhealthy' });

    const planRes = await fetch(`${baseUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(planRes.status, 500);
    const planBody = await planRes.json();
    assert.equal(planBody.error?.code, 'INTERNAL_ERROR');
  } finally {
    await close();
  }
});

test('P1: local static page, 404 NOT_FOUND, and 405 METHOD_NOT_ALLOWED behave as specified', async () => {
  const app = createApp(loadConfig({ GEMINI_API_KEY: 'dummy-key' }));
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const indexRes = await fetch(`${baseUrl}/`);
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<h1>Study Sprint Agent<\/h1>/);
    assert.match(html, /<noscript>/);
    assert.doesNotMatch(html, /<style[\s>]/i);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);

    const notFoundRes = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    assert.equal((await notFoundRes.json()).error?.code, 'NOT_FOUND');

    const methodRes = await fetch(`${baseUrl}/healthz`, { method: 'POST' });
    assert.equal(methodRes.status, 405);
    assert.equal((await methodRes.json()).error?.code, 'METHOD_NOT_ALLOWED');
  } finally {
    await close();
  }
});

test('P1: local startup exits non-zero when GEMINI_API_KEY is missing', () => {
  const env = { ...process.env };
  delete env.GEMINI_API_KEY;
  delete env.VERCEL;

  const result = spawnSync(process.execPath, [path.join(ROOT_DIR, 'src', 'server.js')], {
    env,
    encoding: 'utf8',
    timeout: 5000,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /startup_failed_missing_api_key/);
});

test('P1: vercel.json and package.json match Phase 1 constraints', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies).length, 5);
  assert.deepEqual(
    Object.keys(pkg.dependencies).sort(),
    ['@google/genai', 'express', 'express-rate-limit', 'helmet', 'zod']
  );

  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
  assert.deepEqual(vercel.rewrites, [{ source: '/', destination: '/index.html' }]);
  const headerMap = new Map(vercel.headers[0].headers.map((h) => [h.key, h.value]));
  assert.match(headerMap.get('Content-Security-Policy') || '', /default-src 'self'/);
  assert.match(headerMap.get('Content-Security-Policy') || '', /frame-ancestors 'none'/);
  assert.equal(headerMap.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(headerMap.get('Referrer-Policy'), 'no-referrer');
});

test('P1: Vercel mode serves GET / frontend while keeping 404 NOT_FOUND for unknown routes', async () => {
  const app = createApp(loadConfig({ VERCEL: '1', GEMINI_API_KEY: 'dummy-key' }));
  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    const html = await rootRes.text();
    assert.match(html, /<h1>Study Sprint Agent<\/h1>/);

    const notFoundRes = await fetch(`${baseUrl}/unknown-route`);
    assert.equal(notFoundRes.status, 404);
    assert.equal((await notFoundRes.json()).error?.code, 'NOT_FOUND');
  } finally {
    await close();
  }
});
