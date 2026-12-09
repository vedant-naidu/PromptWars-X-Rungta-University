import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, normalizeSubTopicKey } from '../src/session.js';
import { addUtcDays } from '../src/validation.js';
import { buildSchedule, generateSchedule } from '../src/tools/generateSchedule.js';

const TODAY = '2026-12-09';

test('T02: N = 10 schedule distributes 5 topics across 8 study days plus revision and mock test', () => {
  const examDate = addUtcDays(TODAY, 10);
  const session = createSession({ topic: 'Operating Systems', examDate, hoursPerDay: 2 }, TODAY);

  session.research.set(normalizeSubTopicKey('Process Scheduling'), {
    subTopic: 'Process Scheduling',
    summary: 'CPU scheduling concepts.',
    keyPoints: ['FCFS and SJF', 'Round Robin time quantum', 'Preemptive vs non-preemptive'],
    sources: [{ title: 'OS Notes', url: 'https://example.com/os' }],
  });

  const result = generateSchedule(session, [
    'Process Scheduling',
    'Deadlocks',
    'Paging',
    'Segmentation',
    'File Systems',
  ]);

  assert.equal(result.adapted, false);
  assert.equal(result.daysAvailable, 10);
  assert.equal(result.days.length, 10);

  const studyDays = result.days.filter((d) => d.dayType === 'study');
  assert.equal(studyDays.length, 8);

  // Contiguous blocks [2, 2, 2, 1, 1]
  const countsByTopic = studyDays.reduce((acc, day) => {
    acc.set(day.subTopic, (acc.get(day.subTopic) || 0) + 1);
    return acc;
  }, new Map());
  assert.deepEqual(Array.from(countsByTopic.values()), [2, 2, 2, 1, 1]);

  // Research key points used on Process Scheduling; fallback tasks used on Deadlocks (no research)
  assert.deepEqual(studyDays[0].tasks, ['FCFS and SJF', 'Round Robin time quantum']);
  assert.deepEqual(studyDays[1].tasks, ['Preemptive vs non-preemptive']);
  assert.deepEqual(studyDays[0].sources, [{ title: 'OS Notes', url: 'https://example.com/os' }]);
  assert.deepEqual(studyDays[2].tasks, [
    'Read an overview of Deadlocks',
    'Practice questions on Deadlocks',
  ]);
  assert.deepEqual(studyDays[2].sources, []);

  // Day 9 = revision listing all 5 sub-topics
  const revisionDay = result.days[8];
  assert.equal(revisionDay.dayType, 'revision');
  assert.equal(revisionDay.tasks.length, 5);
  for (const name of result.selectedSubTopics) {
    assert.ok(revisionDay.tasks.some((t) => t.includes(name)));
  }

  // Day 10 = mock test with exact required tasks
  const mockDay = result.days[9];
  assert.equal(mockDay.dayType, 'mock_test');
  assert.deepEqual(mockDay.tasks, [
    'Timed mock test covering all sub-topics',
    'Review mistakes',
  ]);

  // Dates unique, sequential, strictly before examDate, duration = 120 min, start = 09:00
  const dateSet = new Set(result.days.map((d) => d.date));
  assert.equal(dateSet.size, 10);
  for (const day of result.days) {
    assert.equal(day.durationMinutes, 120);
    assert.equal(day.startTime, '09:00');
    assert.ok(day.date >= TODAY && day.date < examDate);
  }
});

test('T03: N = 1, 2, and 3 schedule special window behavior', () => {
  // N = 1: single combined day
  const s1 = createSession(
    { topic: 'Graphs', examDate: addUtcDays(TODAY, 1), hoursPerDay: 3 },
    TODAY
  );
  s1.research.set(normalizeSubTopicKey('BFS'), {
    subTopic: 'BFS',
    summary: 'Breadth first search',
    keyPoints: ['Queue traversal'],
    sources: [{ title: 'BFS Guide', url: 'https://example.com/bfs' }],
  });
  const r1 = generateSchedule(s1, ['BFS', 'DFS', 'Dijkstra', 'Kruskal']);
  assert.equal(r1.adapted, true);
  assert.equal(r1.days.length, 1);
  assert.equal(r1.days[0].dayType, 'combined');
  assert.equal(r1.days[0].title, 'Quick revision and mock test');
  assert.equal(r1.selectedSubTopics.length, 3);
  assert.deepEqual(r1.droppedSubTopics, ['Kruskal']);
  for (const name of r1.selectedSubTopics) {
    assert.ok(r1.days[0].tasks.some((t) => t.includes(name)));
  }
  assert.equal(r1.days[0].sources.length, 1);

  // N = 2: 1 study day + 1 mock test day, no separate revision day
  const s2 = createSession(
    { topic: 'Graphs', examDate: addUtcDays(TODAY, 2), hoursPerDay: 1.5 },
    TODAY
  );
  const r2 = generateSchedule(s2, ['BFS', 'DFS']);
  assert.equal(r2.days.length, 2);
  assert.deepEqual(
    r2.days.map((d) => d.dayType),
    ['study', 'mock_test']
  );
  assert.equal(r2.days[0].durationMinutes, 90);
  assert.deepEqual(r2.droppedSubTopics, ['DFS']);

  // N = 3: 1 study day, 1 revision day, 1 mock test day
  const s3 = createSession(
    { topic: 'Graphs', examDate: addUtcDays(TODAY, 3), hoursPerDay: 2 },
    TODAY
  );
  const r3 = generateSchedule(s3, ['BFS', 'DFS']);
  assert.equal(r3.days.length, 3);
  assert.deepEqual(
    r3.days.map((d) => d.dayType),
    ['study', 'revision', 'mock_test']
  );
  assert.deepEqual(r3.selectedSubTopics, ['BFS']);
  assert.ok(r3.days[1].tasks.some((t) => t.includes('BFS')));
});

test('T04: N = 4 with 5 proposed topics logs adaptation rule (cap 3) and dropped topics', () => {
  const examDate = addUtcDays(TODAY, 4);
  const session = createSession({ topic: 'Databases', examDate, hoursPerDay: 2 }, TODAY);
  const result = generateSchedule(session, [
    'ER Model',
    'Normalization',
    'Indexing',
    'Transactions',
    'SQL Joins',
  ]);

  assert.equal(result.adapted, true);
  assert.equal(result.days.length, 4);
  assert.deepEqual(
    result.days.map((d) => d.dayType),
    ['study', 'study', 'revision', 'mock_test']
  );
  // S = 2 study days -> min(3, 2) = 2 selected topics; 3 dropped topics logged
  assert.deepEqual(result.selectedSubTopics, ['ER Model', 'Normalization']);
  assert.deepEqual(result.droppedSubTopics, ['Indexing', 'Transactions', 'SQL Joins']);

  const adaptingStep = session.steps.find((st) => st.step === 'ADAPTING');
  assert.ok(adaptingStep, 'Expected ADAPTING step in session log');
  assert.match(adaptingStep.message, /4 day/i);
  assert.match(adaptingStep.message, /3/);

  const exclusionStep = session.steps.find(
    (st) => st.step === 'SCHEDULING' && st.message.includes('Excluded')
  );
  assert.ok(exclusionStep, 'Expected dropped-topic exclusion step in session log');
  assert.match(exclusionStep.message, /Indexing/);
  assert.match(exclusionStep.message, /SQL Joins/);

  // Revision day lists all selected sub-topics
  assert.deepEqual(result.days[2].tasks, ['Revise ER Model', 'Revise Normalization']);
});

test('EC-5: N = 5 with 5 proposed topics sets adapted=false, schedules 3 study days, and logs 2 dropped topics', () => {
  const examDate = addUtcDays(TODAY, 5);
  const session = createSession({ topic: 'Networks', examDate, hoursPerDay: 2 }, TODAY);
  const result = generateSchedule(session, ['TCP', 'UDP', 'HTTP', 'DNS', 'TLS']);

  assert.equal(result.adapted, false);
  assert.equal(result.days.length, 5);
  assert.deepEqual(
    result.days.map((d) => d.dayType),
    ['study', 'study', 'study', 'revision', 'mock_test']
  );
  assert.deepEqual(result.selectedSubTopics, ['TCP', 'UDP', 'HTTP']);
  assert.deepEqual(result.droppedSubTopics, ['DNS', 'TLS']);
  const exclusionStep = session.steps.find(
    (st) => st.step === 'SCHEDULING' && st.message.includes('Excluded 2 sub-topic(s)')
  );
  assert.ok(exclusionStep);
  assert.equal(session.steps.some((st) => st.step === 'ADAPTING'), false);
});

test('Schedule deduplicates case variants, is deterministic, and completes N=60 within 50ms', () => {
  const params = {
    today: TODAY,
    examDate: addUtcDays(TODAY, 60),
    hoursPerDay: 4,
    subTopics: ['Paging', 'paging', 'Deadlocks', 'File Systems'],
    researchBySubTopic: new Map(),
  };

  const startMs = performance.now();
  const a = buildSchedule(params);
  const elapsedMs = performance.now() - startMs;
  const b = buildSchedule(params);

  assert.deepEqual(a.selectedSubTopics, ['Paging', 'Deadlocks', 'File Systems']);
  assert.deepEqual(a.days, b.days);
  assert.equal(a.days.length, 60);
  assert.ok(elapsedMs <= 50, `Expected <= 50 ms for N=60, got ${elapsedMs.toFixed(2)} ms`);
});
