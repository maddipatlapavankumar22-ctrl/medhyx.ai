import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeDaysUntilThreshold,
  computeRetentionPercent,
  evaluateRetentionRecord,
  updateRetentionAfterReview,
} from '../src/services/retention.ts';
import { buildLearningPredictions } from '../src/services/prediction.ts';
import { buildVerifiedLearningResources, isSafeHttpUrl } from '../src/services/resources.ts';

test('Ebbinghaus retention decay R(t) = R0 * e^(-t/S) computes exact mathematical values', () => {
  assert.equal(computeRetentionPercent(100, 5, 0), 100);
  // At t = S, R(S) = R0 / e ≈ 36.8%
  const atOneStability = computeRetentionPercent(100, 5, 5);
  assert.ok(Math.abs(atOneStability - 36.8) < 0.2, `Expected ~36.8, got ${atOneStability}`);

  // Days until 70% threshold from 100% with S = 10 => -10 * ln(0.7) ≈ 3.57 days
  const days = computeDaysUntilThreshold(100, 10, 70);
  assert.ok(Math.abs(days - 3.57) < 0.05, `Expected ~3.57, got ${days}`);

  // Already below threshold returns 0
  assert.equal(computeDaysUntilThreshold(60, 10, 70), 0);
});

test('Retention stability S increases after strong recall and decreases after weak recall', () => {
  const prev = { initialRetention: 80, stabilityDays: 4, reviewCount: 2 };
  const strong = updateRetentionAfterReview(prev, 92, 30);
  const weak = updateRetentionAfterReview(prev, 35, 20);

  assert.ok(strong.stabilityDays > prev.stabilityDays, 'Strong recall should increase stability S');
  assert.ok(weak.stabilityDays < prev.stabilityDays, 'Weak recall should shorten stability S');
  assert.equal(strong.reviewCount, 3);
  assert.equal(weak.priority, 'high');

  const evaluated = evaluateRetentionRecord({
    initialRetention: 90,
    stabilityDays: 6,
    lastReviewedAt: new Date(Date.now() - 2 * 86400000),
    reviewCount: 2,
  });
  assert.equal(evaluated.forecast.length, 7);
  assert.ok(evaluated.currentRetention > 60 && evaluated.currentRetention < 75);
});

test('Learning prediction engine flags insufficient data rather than fabricating results', () => {
  const emptyResult = buildLearningPredictions({
    sessions: [],
    quizzes: [],
    retentions: [],
    goals: [],
    studyStreak: 0,
  });
  assert.equal(emptyResult.hasSufficientData, false);
  assert.equal(emptyResult.overallReadinessPercent, null);
  assert.ok(emptyResult.insufficientDataMessage?.includes('Insufficient learning data'));

  const now = new Date();
  const realResult = buildLearningPredictions({
    sessions: [
      { subjectName: 'Physics', topic: 'Quantum Mechanics', durationMinutes: 45, focusScore: 85, sessionDate: now.toISOString().slice(0, 10) },
      { subjectName: 'CS', topic: 'Pointers in C', durationMinutes: 30, focusScore: 60, sessionDate: now.toISOString().slice(0, 10) },
    ],
    quizzes: [
      { subjectName: 'CS', topic: 'Pointers in C', scorePercent: 55, completedAt: now },
      { subjectName: 'Physics', topic: 'Quantum Mechanics', scorePercent: 90, completedAt: now },
    ],
    retentions: [
      { subjectName: 'CS', topic: 'Pointers in C', initialRetention: 68, stabilityDays: 1.5, lastReviewedAt: now, reviewCount: 1 },
      { subjectName: 'Physics', topic: 'Quantum Mechanics', initialRetention: 94, stabilityDays: 8, lastReviewedAt: now, reviewCount: 3 },
    ],
    goals: [{ title: 'Learn C Programming', currentValue: 2, targetValue: 12, status: 'in_progress' }],
    studyStreak: 3,
    now,
  });

  assert.equal(realResult.hasSufficientData, true);
  assert.ok(typeof realResult.overallReadinessPercent === 'number');
  assert.equal(realResult.weakTopics[0]?.topic, 'Pointers in C');
  assert.equal(realResult.strongTopics[0]?.topic, 'Quantum Mechanics');
});

test('Resource extractor validates URLs, rejects unsafe schemes, and never fabricates fake video IDs', () => {
  assert.equal(isSafeHttpUrl('https://ocw.mit.edu/courses/'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<h1>x</h1>'), false);

  const res = buildVerifiedLearningResources('Explain Backpropagation in Neural Networks', [
    { url: 'javascript:alert(1)', title: 'Bad link' },
    { url: 'https://www.youtube.com/watch?v=Ilg3gGewQ5U', title: 'What is backpropagation really doing? - YouTube' },
    { url: 'https://cs231n.github.io/optimization-2/', title: 'CS231n Backpropagation' },
  ]);

  assert.ok(res.youtubeVideos.length >= 3 && res.youtubeVideos.length <= 5);
  assert.equal(res.youtubeVideos[0].url, 'https://www.youtube.com/watch?v=Ilg3gGewQ5U');
  assert.equal(res.youtubeVideos[0].isSearchFallback, false);
  assert.ok(res.webResources.length >= 3 && res.webResources.length <= 5);
  assert.equal(res.webResources[0].url, 'https://cs231n.github.io/optimization-2/');
  assert.ok(res.webResources.every((w) => isSafeHttpUrl(w.url)));
  assert.ok(res.youtubeVideos.every((v) => isSafeHttpUrl(v.url)));
});
