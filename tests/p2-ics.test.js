import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, normalizeSubTopicKey } from '../src/session.js';
import { addUtcDays } from '../src/validation.js';
import { generateSchedule } from '../src/tools/generateSchedule.js';
import { buildIcs, escapeIcsText, exportIcs, foldIcsLine } from '../src/tools/exportIcs.js';

const TODAY = '2026-12-09';

test('T05: ICS structure, CRLF line endings, required VCALENDAR/VEVENT properties, and unique UIDs', () => {
  const session = createSession(
    { topic: 'Computer Networks', examDate: addUtcDays(TODAY, 5), hoursPerDay: 1.5 },
    TODAY
  );
  session.research.set(normalizeSubTopicKey('TCP'), {
    subTopic: 'TCP',
    summary: 'Reliable transport protocol.',
    keyPoints: ['Three-way handshake', 'Flow and congestion control'],
    sources: [{ title: 'RFC 9293', url: 'https://www.rfc-editor.org/rfc/rfc9293' }],
  });
  generateSchedule(session, ['TCP', 'UDP', 'DNS']);

  const ics = exportIcs(session);
  assert.equal(session.ics, ics);
  assert.ok(Buffer.byteLength(ics, 'utf8') <= 100 * 1024);

  // Strict CRLF only (no standalone LF or CR)
  assert.ok(ics.endsWith('\r\n'));
  assert.equal(ics.replace(/\r\n/g, '').includes('\n'), false);
  assert.equal(ics.replace(/\r\n/g, '').includes('\r'), false);

  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.includes('VERSION:2.0\r\n'));
  assert.ok(ics.includes('PRODID:'));
  assert.ok(ics.includes('CALSCALE:GREGORIAN\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));

  const unfolded = ics.replace(/\r\n /g, '');
  const veventStarts = unfolded.match(/^BEGIN:VEVENT$/gm) || [];
  const veventEnds = unfolded.match(/^END:VEVENT$/gm) || [];
  assert.equal(veventStarts.length, 5);
  assert.equal(veventEnds.length, 5);

  const uids = [...unfolded.matchAll(/^UID:(.+)$/gm)].map((m) => m[1]);
  assert.equal(uids.length, 5);
  assert.equal(new Set(uids).size, 5);

  const dtstamps = [...unfolded.matchAll(/^DTSTAMP:(\d{8}T\d{6}Z)$/gm)];
  assert.equal(dtstamps.length, 5);

  // Floating DTSTART / DTEND without trailing Z (1.5 h from 09:00 -> 10:30)
  const dtstarts = [...unfolded.matchAll(/^DTSTART:(\d{8}T090000)$/gm)];
  const dtends = [...unfolded.matchAll(/^DTEND:(\d{8}T103000)$/gm)];
  assert.equal(dtstarts.length, 5);
  assert.equal(dtends.length, 5);

  assert.match(unfolded, /^SUMMARY:TCP - Computer Networks$/m);
  assert.match(unfolded, /Three-way handshake/);
  assert.match(unfolded, /https:\/\/www\.rfc-editor\.org\/rfc\/rfc9293/);
});

test('T06: ICS escaping, injection prevention, and 75-octet UTF-8 folding with non-ASCII text', () => {
  assert.equal(escapeIcsText('a\\b;c,d\ne\r\nf'), 'a\\\\b\\;c\\,d\\ne\\nf');

  // Attempt property / VEVENT injection via topic and task text
  const maliciousTopic = 'Math, Algebra; Calc\\1\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Injected';
  const session = createSession(
    {
      topic: 'ऑपरेटिंग सिस्टम, मेमोरी; पेजिंग\\टेस्ट',
      examDate: addUtcDays(TODAY, 2),
      hoursPerDay: 2,
    },
    TODAY
  );
  session.research.set(normalizeSubTopicKey('प्रक्रिया प्रबंधन'), {
    subTopic: 'प्रक्रिया प्रबंधन',
    summary: 'Hindi research',
    keyPoints: [
      'बहुत लंबा हिंदी विवरण जो पचहत्तर बाइट्स से अधिक है और इसमें कॉमा, अर्धविराम; तथा बैकस्लैश\\ शामिल हैं',
    ],
    sources: [{ title: 'हिंदी स्रोत', url: 'https://example.com/hindi-guide' }],
  });
  generateSchedule(session, ['प्रक्रिया प्रबंधन']);

  const hindiIcs = exportIcs(session);
  const physicalLines = hindiIcs.split('\r\n').filter((l) => l.length > 0);
  for (const line of physicalLines) {
    assert.ok(
      Buffer.byteLength(line, 'utf8') <= 75,
      `Line exceeded 75 octets (${Buffer.byteLength(line, 'utf8')}): ${line}`
    );
  }

  // Unfolding restores valid UTF-8 with no replacement characters (\uFFFD)
  const unfoldedHindi = hindiIcs.replace(/\r\n /g, '');
  assert.equal(unfoldedHindi.includes('\uFFFD'), false);
  assert.ok(unfoldedHindi.includes('ऑपरेटिंग सिस्टम\\, मेमोरी\\; पेजिंग\\\\टेस्ट'));
  assert.ok(unfoldedHindi.includes('प्रक्रिया प्रबंधन'));

  // Verify foldIcsLine directly on a long multi-byte string including 4-byte emoji/math symbol
  const longMultiByte = 'SUMMARY:' + 'क'.repeat(30) + '📘'.repeat(10);
  const folded = foldIcsLine(longMultiByte);
  for (const part of folded.split('\r\n')) {
    assert.ok(Buffer.byteLength(part, 'utf8') <= 75);
  }
  assert.equal(folded.replace(/\r\n /g, ''), longMultiByte);

  // Direct buildIcs injection check
  const injectedIcs = buildIcs({
    topic: maliciousTopic,
    days: [
      {
        date: TODAY,
        dayType: 'combined',
        title: 'Quick revision and mock test',
        subTopic: null,
        tasks: ['Task 1\nSTATUS:CANCELLED'],
        durationMinutes: 60,
        startTime: '09:00',
        sources: [],
      },
    ],
  });
  const unfoldedInjected = injectedIcs.replace(/\r\n /g, '');
  assert.equal((unfoldedInjected.match(/^BEGIN:VEVENT$/gm) || []).length, 1);
  assert.equal((unfoldedInjected.match(/^STATUS:CANCELLED$/gm) || []).length, 0);
  assert.ok(unfoldedInjected.includes('\\nEND:VEVENT\\nBEGIN:VEVENT\\nSUMMARY:Injected'));
});

test('PERF-2: exportIcs for 60 days completes in <= 50 ms and stays under 100 KB', () => {
  const session = createSession(
    { topic: 'Algorithms', examDate: addUtcDays(TODAY, 60), hoursPerDay: 2 },
    TODAY
  );
  generateSchedule(session, ['DP', 'Graphs', 'Trees', 'Greedy', 'Strings']);

  const startMs = performance.now();
  const ics = exportIcs(session);
  const elapsedMs = performance.now() - startMs;

  assert.ok(elapsedMs <= 50, `Expected <= 50 ms for 60-day ICS, got ${elapsedMs.toFixed(2)} ms`);
  assert.ok(Buffer.byteLength(ics, 'utf8') <= 100 * 1024);
});

test('ICS rejects oversized output exceeding 100 KB', () => {
  const oversizedDays = Array.from({ length: 60 }, (_, idx) => ({
    date: addUtcDays(TODAY, idx),
    dayType: 'study',
    title: 'Very Long Topic',
    subTopic: 'Very Long Topic',
    tasks: Array.from({ length: 4 }, (__, t) => `Task ${t}: ${'X'.repeat(450)}`),
    durationMinutes: 120,
    startTime: '09:00',
    sources: [],
  }));

  assert.throws(
    () => buildIcs({ topic: 'Oversized', days: oversizedDays }),
    /exceeds the 100 KB size limit/
  );
});
