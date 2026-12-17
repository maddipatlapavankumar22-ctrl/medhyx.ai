import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyAdaptiveReplanning,
  buildFinalReadinessReport,
  buildPlanFromTopics,
  calculateDaysFromExamDate,
  compressBehindSchedulePlan,
  computeFinalLevelQuestionCounts,
  DEFAULT_PASS_MARK_PERCENT,
  evaluateAssignmentResult,
  hashQuestionPrompt,
  orderTopicsByPrerequisitesAndWeight,
  QUESTIONS_PER_LEVEL_TOPIC,
  type AssignmentQuestionItem,
  type GoalTopicItem,
} from '../src/services/goalPlannerEngine.ts';

function makeSampleGateTopics(): GoalTopicItem[] {
  return [
    { topicName: 'Engineering Mathematics', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 16, prerequisites: [] },
    { topicName: 'Signals and Systems', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Engineering Mathematics'] },
    { topicName: 'Control Systems', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 12, prerequisites: ['Signals and Systems'] },
    { topicName: 'Network Theory', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Engineering Mathematics'] },
    { topicName: 'Electronic Devices', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 12, prerequisites: ['Network Theory'] },
    { topicName: 'Analog Circuits', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Electronic Devices'] },
    { topicName: 'Digital Circuits', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 10, prerequisites: [] },
    { topicName: 'Communications', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Signals and Systems'] },
  ];
}

function makeFakeQuestionsForTopics(topics: GoalTopicItem[], perTopicCounts?: number[]): AssignmentQuestionItem[] {
  const out: AssignmentQuestionItem[] = [];
  topics.forEach((t, tIdx) => {
    const count = perTopicCounts ? perTopicCounts[tIdx] : QUESTIONS_PER_LEVEL_TOPIC;
    for (let i = 0; i < count; i++) {
      const qText = `Question ${i + 1} on ${t.topicName}`;
      out.push({
        id: `q-${tIdx}-${i}`,
        topicName: t.topicName,
        difficulty: i < 3 ? 'easy' : i < 7 ? 'medium' : 'hard',
        questionText: qText,
        options: ['Opt A', 'Opt B', 'Opt C', 'Opt D'],
        correctIndex: 0,
        explanation: 'Explanation',
        questionHash: hashQuestionPrompt(t.topicName, qText),
      });
    }
  });
  return out;
}

test('Prerequisite ordering places prerequisites before dependent topics and higher weightage first', () => {
  const ordered = orderTopicsByPrerequisitesAndWeight(makeSampleGateTopics());
  const pos = new Map(ordered.map((t, i) => [t.topicName, i]));
  assert.ok(pos.get('Engineering Mathematics')! < pos.get('Signals and Systems')!);
  assert.ok(pos.get('Signals and Systems')! < pos.get('Control Systems')!);
  assert.ok(pos.get('Network Theory')! < pos.get('Electronic Devices')!);
  assert.ok(pos.get('Electronic Devices')! < pos.get('Analog Circuits')!);
});

test('GATE 90 days builds multi-level plan with ~15% final revision block and explicit Day 1 tasks', () => {
  const built = buildPlanFromTopics({
    goalName: 'GATE',
    variant: 'GATE ECE',
    totalDays: 90,
    studyHoursPerDay: 3,
    knowledgeLevel: 'intermediate',
    topics: makeSampleGateTopics(),
  });

  assert.ok(built.levels.length >= 3);
  const firstLvl = built.levels[0];
  const finalLvl = built.levels[built.levels.length - 1];

  assert.equal(firstLvl.dayStart, 1);
  assert.equal(firstLvl.isFinalLevel, false);
  assert.ok(firstLvl.dailySchedule[0].day === 1);
  assert.ok(firstLvl.dailySchedule[0].tasks[0].includes('Day 1'));

  assert.equal(finalLvl.isFinalLevel, true);
  assert.equal(finalLvl.dayEnd, 90);
  const reservedDays = finalLvl.dayEnd - finalLvl.dayStart + 1;
  assert.ok(reservedDays >= 12 && reservedDays <= 16, `Expected ~15% of 90 (~14d), got ${reservedDays}`);
  assert.equal(finalLvl.topics.length, built.orderedTopics.length);
});

test('Exam date calculates accurate remaining days from today', () => {
  const days = calculateDaysFromExamDate('2027-03-16', '2026-12-16');
  assert.equal(days, 90);
  assert.throws(() => calculateDaysFromExamDate('2026-12-17', '2026-12-16'));
});

test('3-topic level enforces 30 questions and blocks unlocking until all 30 attempted & >= 70%', () => {
  const topics = makeSampleGateTopics().slice(0, 3);
  const built = buildPlanFromTopics({
    goalName: 'GATE',
    totalDays: 30,
    topics,
  });
  const level = { ...built.levels[0], topics };
  const qs = makeFakeQuestionsForTopics(topics);
  assert.equal(qs.length, 30);

  // Incomplete submission (only 29 of 30 answered)
  const partialAnswers: Record<string, number> = {};
  qs.slice(0, 29).forEach((q) => {
    partialAnswers[q.id] = 0;
  });
  const partialEval = evaluateAssignmentResult({
    level,
    questions: qs,
    answersByQuestionId: partialAnswers,
  });
  assert.equal(partialEval.allAttempted, false);
  assert.equal(partialEval.ready, false);

  // Complete submission with 20/30 correct (67% < 70%) -> Not Ready
  const failAnswers: Record<string, number> = {};
  qs.forEach((q, idx) => {
    // Topic 0: 9/10, Topic 1: 8/10, Topic 2: 3/10 => total 20/30 = 67%
    const topicPos = Math.floor(idx / 10);
    const inTopicIdx = idx % 10;
    const passCount = topicPos === 0 ? 9 : topicPos === 1 ? 8 : 3;
    failAnswers[q.id] = inTopicIdx < passCount ? 0 : 1;
  });

  const failEval = evaluateAssignmentResult({
    level,
    questions: qs,
    answersByQuestionId: failAnswers,
  });
  assert.equal(failEval.allAttempted, true);
  assert.equal(failEval.overallPercent, 67);
  assert.equal(failEval.ready, false);
  assert.equal(failEval.failedTopics.length, 1);
  assert.equal(failEval.weakTopics.length, 1);

  // Selective retake ONLY on failed topic while preserving passed topics' scores!
  const failedTopic = topics[2];
  const retakeQs = makeFakeQuestionsForTopics([failedTopic], [10]);
  const retakeAnswers: Record<string, number> = {};
  retakeQs.forEach((q, idx) => {
    retakeAnswers[q.id] = idx < 8 ? 0 : 1; // 8/10 = 80%
  });

  const retakeEval = evaluateAssignmentResult({
    level,
    questions: retakeQs,
    answersByQuestionId: retakeAnswers,
    priorPassedTopicScores: {
      [topics[0].topicName.toLowerCase()]: { correctCount: 9, totalCount: 10, scorePercent: 90 },
      [topics[1].topicName.toLowerCase()]: { correctCount: 8, totalCount: 10, scorePercent: 80 },
    },
  });
  assert.equal(retakeEval.allAttempted, true);
  assert.equal(retakeEval.totalCorrect, 25); // 9 + 8 + 8
  assert.equal(retakeEval.overallPercent, 83);
  assert.equal(retakeEval.ready, true);
  assert.equal(retakeEval.topicResults[0].preservedFromPrior, true);
});

test('Adaptive replanning adds weak topic (<60%) to future levels + spaced reinforcement without altering completed levels or exceeding totalDays', () => {
  const built = buildPlanFromTopics({
    goalName: 'GATE',
    totalDays: 60,
    studyHoursPerDay: 3,
    topics: makeSampleGateTopics(),
  });
  const initialLevelCount = built.levels.length;
  const completedTopicName = built.levels[0].topics[0].topicName;
  const originalCompletedSnapshot = JSON.stringify(built.levels[0]);

  const replanned = applyAdaptiveReplanning({
    levels: built.levels,
    completedLevelIdx: 0,
    weakTopicResults: [
      {
        topicName: completedTopicName,
        attemptedCount: 10,
        requiredCount: 10,
        correctCount: 4,
        scorePercent: 40,
        passed: false,
        isWeak: true,
      },
    ],
    allTopics: built.orderedTopics,
    totalDays: 60,
    studyHoursPerDay: 3,
  });

  // Level 0 completed remains untouched & plan did not reset
  assert.equal(replanned.levels.length, initialLevelCount);
  assert.equal(JSON.stringify(replanned.levels[0]), originalCompletedSnapshot);
  assert.equal(replanned.messages.length, 1);
  assert.ok(replanned.messages[0].placements.length >= 1);
  for (const p of replanned.messages[0].placements) {
    assert.ok(p.levelIndex > 0);
    assert.ok(p.dayNumber <= 60);
  }
});

test('Behind-schedule compression fits remaining levels into remaining days without changing completed levels', () => {
  const built = buildPlanFromTopics({
    goalName: 'Python',
    totalDays: 30,
    studyHoursPerDay: 2,
    topics: makeSampleGateTopics().slice(0, 6),
  });
  const lvl0Before = JSON.stringify(built.levels[0]);

  const res = compressBehindSchedulePlan({
    levels: built.levels,
    currentLevelIdx: 1,
    currentDayNumber: 20,
    totalDays: 30,
    studyHoursPerDay: 2,
    allTopics: built.orderedTopics,
  });

  assert.equal(res.compressed, true);
  assert.equal(JSON.stringify(res.levels[0]), lvl0Before);
  assert.equal(res.levels[1].dayStart, 20);
  assert.equal(res.levels[res.levels.length - 1].dayEnd, 30);
});

test('Final Level assigns >=3 questions per topic (more for high weightage) and generates Readiness Report', () => {
  const topics = makeSampleGateTopics();
  const counts = computeFinalLevelQuestionCounts(topics);
  for (const item of counts) {
    assert.ok(item.count >= 3);
    if (item.topic.importanceWeightage >= 8) {
      assert.ok(item.count >= 4);
    }
  }

  const built = buildPlanFromTopics({
    goalName: 'GATE',
    totalDays: 60,
    topics,
  });
  const finalLvl = built.levels[built.levels.length - 1];
  const qs = makeFakeQuestionsForTopics(
    counts.map((c) => c.topic),
    counts.map((c) => c.count),
  );
  const answers: Record<string, number> = {};
  qs.forEach((q) => {
    // Score 40% on Signals and Systems, 100% on everything else
    answers[q.id] = q.topicName === 'Signals and Systems' ? 1 : 0;
  });

  const evalRes = evaluateAssignmentResult({
    level: finalLvl,
    questions: qs,
    answersByQuestionId: answers,
    passMarkPercent: DEFAULT_PASS_MARK_PERCENT,
  });

  const report = buildFinalReadinessReport({
    evaluation: evalRes,
    allTopics: built.orderedTopics,
    currentDayNumber: 55,
    totalDays: 60,
    studyHoursPerDay: 3,
  });

  assert.equal(report.remainingWeakTopics.length, 1);
  assert.equal(report.remainingWeakTopics[0].topicName, 'Signals and Systems');
  assert.ok(report.focusedRevisionPlan.length >= 1);
});
