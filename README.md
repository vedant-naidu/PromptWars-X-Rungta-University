# Study Sprint Agent

**Study Sprint Agent** is a single-page web application that turns an exam goal—a topic, an exam date, and daily available study hours—into a researched, day-by-day study plan and a downloadable `.ics` calendar file.

Built with **Google Antigravity** for **PromptWars × Rungta University — Challenge 1: Autonomous Systems ("Build an AI Agent That Gets Things Done")**.

---

## Problem Statement & Target Users

Students and self-learners preparing for an upcoming exam typically know their deadline but struggle to break a broad subject into sub-topics, gather reliable study references, balance sessions across remaining days, and transfer the schedule into a calendar. Generic chatbots produce static text that does not check real dates, adapt to tight deadlines, ground links in live search, or export calendar files.

**Target Users**
- **University and school students** preparing for upcoming exams under fixed daily time constraints.
- **Self-learners** preparing for technical certifications or interviews within a fixed window.
- **Hackathon evaluators** verifying autonomous multi-step tool execution, determinism, security, testing, and WCAG 2.1 AA accessibility.

---

## Alignment with Challenge 1: Autonomous Systems

Study Sprint Agent demonstrates genuine autonomous agent execution rather than a single prompt-response wrapper:
1. **Model-driven decision loop:** A Gemini model receives the user's goal, decides which tools to invoke and in what order, inspects tool outputs, and iterates (up to `8` iterations) until the plan and calendar are complete.
2. **Tool orchestration:** The server exposes an explicit allowlist of four tools—two AI/search-backed (`search_topic`, `save_notes`) and two deterministic (`generate_schedule`, `export_ics`).
3. **Adaptation under constraints:** When fewer than 5 days remain until the exam ($N < 5$), the agent adapts its strategy to prioritize at most 3 sub-topics and 3 searches, recording an explicit `Adjusting plan` (`ADAPTING`) step and surfacing an adaptation notice in the UI.
4. **Visible execution:** Every tool call, adaptation decision, error, and fallback is recorded in an ordered step log displayed to the user.

---

## Main Features

- **Validated Study-Planning Form:** Client- and server-side validation for `topic` (normalized plain text, 3–100 characters, multi-language letters + allowed punctuation), `examDate` (`YYYY-MM-DD`, 1–60 UTC days ahead), and `hoursPerDay` (finite number, `0.5`–`12` in `0.5` steps).
- **Gemini Function-Calling Agent:** Bounded server-controlled loop (`MAX_AGENT_ITERATIONS = 8`) using `@google/genai` with `FunctionCallingConfigMode.AUTO`, 20-second per-call timeout, and a single retry after 1 second on timeout, `429`, or `5xx`.
- **Four Allowlisted Tools:**
  - `search_topic(subTopic)` — Runs a separate Gemini request with Google Search grounding (no function declarations), returning a clamped summary ($\le 600$ chars), up to 5 key points ($\le 150$ chars each), and up to 3 deduplicated `http:`/`https:` source links extracted solely from `groundingMetadata`. Failed searches log an error step and continue without aborting the plan.
  - `save_notes(notes)` — Stores up to 5 sub-topic notes ($\le 500$ chars each) in the per-request in-memory `Session`, keyed by lower-cased trimmed sub-topic.
  - `generate_schedule(subTopics)` — Runs deterministic scheduling code using server-authoritative `today` (UTC), `examDate`, `hoursPerDay`, and session research key points.
  - `export_ics()` — Takes no model arguments and runs deterministic RFC 5545 calendar generation from the session schedule.
- **Deterministic Schedule Generation:**
  - $N \ge 3$: $N - 2$ study days distributed in balanced contiguous blocks, followed by 1 revision day (listing all selected sub-topics) and 1 mock-test day (`Timed mock test covering all sub-topics`, `Review mistakes`).
  - $N = 2$: 1 study day and 1 mock-test day.
  - $N = 1$: 1 combined day titled `Quick revision and mock test` covering up to 3 sub-topics.
  - Sessions start at `09:00` local floating time with duration `hoursPerDay * 60` minutes; no session ever falls on or after `examDate`.
- **Short-Deadline Adaptation:** When $N < 5$, sub-topics and grounded searches are capped at `3`, dropped topics are logged, and an adaptation banner explains the adjustment.
- **Visible Step Log:** Ordered `<details open>` list with `aria-live="polite"`, mapping internal step names (`PLANNING`, `SEARCHING`, `SAVING_NOTES`, `SCHEDULING`, `EXPORTING`, `ADAPTING`, `DONE`, `ERROR`) and status words (`Done`, `Failed`, `Note`).
- **ICS Calendar Download:** Client-side `Blob` download (`text/calendar`) named `study-sprint-<topic-slug>.ics` with RFC 5545 `CRLF` line endings, character escaping, and UTF-8 75-octet line folding.
- **Security & Error Handling:** Standard JSON errors (`400`, `404`, `405`, `413`, `415`, `429` with `Retry-After`, `502`, `504`, `500`), plain-language error banner (`role="alert"`), rate limiting, strict CSP, and prompt-injection delimiters.

---

## Technology Stack

- **Runtime:** Node.js LTS (`>=18.0.0` in `package.json`; Node 20+ LTS recommended by `@google/genai`), ES modules (`"type": "module"`).
- **Backend & Direct Production Dependencies (5):**
  1. `express` — HTTP server and `/api/plan`, `/healthz`, local static serving.
  2. `@google/genai` — Official Google Gen AI SDK for Gemini function calling and Search grounding.
  3. `zod` — Strict tool-argument schemas.
  4. `helmet` — API security headers.
  5. `express-rate-limit` — Per-IP rate limiting on `POST /api/plan`.
- **Frontend:** Plain semantic HTML5, CSS3, and ES module JavaScript (`public/`), zero frameworks or bundlers.
- **Testing:** Built-in `node:test` runner (`npm test`), fully offline with mocked Gemini responses.
- **Hosting:** Vercel (Express function + CDN static assets), with Cloud Run as a configuration-only fallback.

---

## Architecture & Repository Structure

```text
├── README.md
├── package.json
├── package-lock.json
├── vercel.json                 # Static CDN security headers
├── .env.example                # Environment variable placeholders
├── .gitignore
├── src/
│   ├── server.js               # Express app factory, middleware, /healthz, POST /api/plan
│   ├── config.js               # Environment loading and validation
│   ├── logger.js               # Structured single-line JSON logging
│   ├── validation.js           # Request & strict tool-argument validators
│   ├── session.js              # Per-request in-memory Session state & step log
│   ├── geminiClient.js         # @google/genai wrapper (20s timeout, 1 retry, model check)
│   ├── prompts.js              # System prompt, delimited user task, search prompt
│   ├── agent.js                # Bounded 8-turn function-calling loop & fallbacks
│   └── tools/
│       ├── searchTopic.js      # Grounded Google Search call & http/https source filtering
│       ├── saveNotes.js        # Session note storage
│       ├── generateSchedule.js # Pure deterministic scheduler
│       └── exportIcs.js        # Pure RFC 5545 ICS builder & UTF-8 octet folder
├── public/
│   ├── index.html              # Semantic single-page HTML
│   ├── styles.css              # Accessible responsive CSS (light theme, 48rem column)
│   └── app.js                  # Client validation, API calls, safe DOM rendering, ICS Blob
└── tests/
    ├── p1-skeleton.test.js     # Config, /healthz, headers, missing-key startup
    ├── p2-validation.test.js   # T01 + Session tests
    ├── p2-schedule.test.js     # T02, T03, T04, EC-5, PERF-2 schedule tests
    ├── p2-ics.test.js          # T05, T06, PERF-2, >100KB ICS tests
    ├── p3-agent.test.js        # T07, T08, T09, T11, caps, retries, injection tests
    ├── p4-api.test.js          # T10 HTTP integration & PERF-5 concurrency tests
    └── p5-frontend.test.js     # Static asset CSP/size, client validation & UI flow tests
```

**Data Flow:** Browser (`public/app.js`) sends `POST /api/plan` → Express validates input and creates an ephemeral `Session` → `agent.js` executes up to 8 Gemini turns using the 4 allowlisted tools → `searchTopic.js` runs isolated grounded searches → `generateSchedule.js` & `exportIcs.js` build deterministic schedule & ICS → server returns `PlanResponse` JSON and discards `Session`.

---

## Prerequisites

- Node.js LTS (`>=18.0.0`; Node 20+ recommended) and `npm`
- A Gemini API key from Google AI Studio (for running live plan generation locally or in production; not required for `npm test`)

---

## Local Setup & Commands

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Create a local `.env` file** from `.env.example` (do not commit `.env`) and set your `GEMINI_API_KEY`:
   ```bash
   cp .env.example .env
   ```

3. **Environment variables:**
   | Variable | Required | Default | Purpose |
   | --- | --- | --- | --- |
   | `GEMINI_API_KEY` | Yes | None | Server-side Google AI Studio API key |
   | `GEMINI_MODEL` | No | `gemini-3.8-flash` | Gemini model supporting function calling and Search grounding |
   | `PORT` | No | `3000` | Local HTTP listening port (unused on Vercel) |
   | `RATE_LIMIT_PER_MIN` | No | `10` | Requests per minute per IP on `POST /api/plan` |

4. **Run syntax checks:**
   ```bash
   npm run check
   ```

5. **Run the automated test suite (offline, mocked Gemini):**
   ```bash
   npm test
   ```
   All 38 automated tests (`T01`–`T11` plus concurrency, edge-case, and frontend verification tests) run offline without a `GEMINI_API_KEY` or external network access.

6. **Run the local server:**
   `src/server.js` reads environment variables from `process.env` directly (without a `dotenv` dependency), so either load `.env` with Node (`>=20.6`):
   ```bash
   node --env-file=.env src/server.js
   ```
   or export `GEMINI_API_KEY` in your shell and run:
   ```bash
   npm start
   ```
   Local startup exits with a non-zero status code if `GEMINI_API_KEY` is missing. Once started, open `http://localhost:3000` and verify `GET /healthz` returns `{"status":"ok"}`.

---

## Deploying to Vercel

1. Push the repository to a public GitHub repository with a single `main` branch (`node_modules/`, `.env`, and `.vercel/` excluded by `.gitignore`).
2. Import the repository at `https://vercel.com/new` (Vercel auto-detects Express via the default export in `src/server.js` and serves `public/` from the CDN).
3. In **Project Settings → Environment Variables** (Production), add:
   - `GEMINI_API_KEY` (marked sensitive)
   - `GEMINI_MODEL` (for example `gemini-3.8-flash`)
   - Optionally `RATE_LIMIT_PER_MIN` (`10`)
4. **Redeploy** whenever environment variables are added or changed so the deployment picks up the updated configuration.
5. Ensure **Deployment Protection** does not require a Vercel login on the Production URL so evaluators can access the app publicly.
6. Verify `GET https://<your-domain>/healthz` returns `200 {"status":"ok"}` and security headers (`Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`) are present on both `/` and `/api/plan`.

---

## Security & Privacy Decisions

- **Server-side secrets only:** `GEMINI_API_KEY` is read exclusively in `src/config.js`, never sent to the browser, never committed, and redacted from central error logs. On Vercel, a missing key causes `/healthz` to return `503 unhealthy` and `/api/plan` to return `500 INTERNAL_ERROR`.
- **Prompt-injection defense:** User topics are placed inside `<USER_TOPIC_DATA>` delimiters labelled as untrusted data; system instructions direct the model to ignore instructions inside data blocks; only the 4 allowlisted tools can run; all tool arguments are `zod`-validated; and `today`, `examDate`, and `hoursPerDay` are injected by the server.
- **No arbitrary URL fetching or XSS:** Only `http:`/`https:` URLs from `groundingMetadata` are retained; all dynamic UI text is rendered via `textContent` / `createElement` (never `innerHTML` or `eval`); static pages and API responses enforce `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer` with no CORS headers.
- **Payload, rate, and ICS safety:** `10 KB` JSON request limit, 60-second request timeout, `100 KB` ICS limit, `500 KB` response limit, per-IP rate limiting (`trust proxy = 1`), and RFC 5545 text escaping + control-character stripping to prevent ICS property/event injection.
- **Privacy & logging:** No cookies, no database, no disk persistence. Request logs record `requestId`, `statusCode`, `durationMs`, `iterations`, `searchCount`, `toolErrors`, `adapted`, and `topicLength`—never topic text or personal data.

---

## MVP Scope Limitations & Guidance Notice

- **AI-Generated Guidance:** Study plans and summaries are AI-generated guidance. Users should verify research sources independently before relying on them.
- **Intentional MVP Non-Goals:**
  - No user accounts, login, cookies, or saved plan history (refreshing the page clears the current plan).
  - No database or persistent server storage.
  - No syllabus file or PDF uploads.
  - No voice input or audio output.
  - No direct Google Calendar API integration (`.ics` file export supports Google Calendar, Apple Calendar, and Outlook).
  - Synchronous step log returned upon completion (no live SSE step streaming).
  - Server UTC date is authoritative for day counts near midnight UTC.
