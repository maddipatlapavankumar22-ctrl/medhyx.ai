import crypto from 'node:crypto';

// Single configurable pass mark & weak-topic threshold
export const DEFAULT_PASS_MARK_PERCENT = 70;
export const WEAK_TOPIC_THRESHOLD_PERCENT = 60;
export const QUESTIONS_PER_LEVEL_TOPIC = 10;
export const FINAL_BLOCK_RATIO = 0.15;

export type KnowledgeLevel = 'beginner' | 'intermediate' | 'advanced';

export interface GoalTopicItem {
  topicName: string;
  importanceWeightage: number; // 1..10
  importanceLabel: 'high' | 'medium' | 'low';
  estimatedHours: number;
  prerequisites: string[];
  subtopics?: string[];
}

export interface RevisionSlot {
  topicName: string;
  dayNumber: number;
  estimatedHours: number;
  sourceLevelIdx: number;
  sourceScorePercent: number;
  reason: string;
  kind: 'primary_revision' | 'spaced_reinforcement' | 'final_weak_focus';
}

export interface DailyScheduleItem {
  day: number;
  topics: string[];
  revisionTopics: string[];
  tasks: string[];
  plannedHours: number;
  capacityHours: number;
}

export interface PlannerLevel {
  num: string;
  levelIndex: number;
  topic: string; // Milestone display title (kept compatible with renderRoadmap)
  objectives: string;
  concepts: string[];
  estTime: string;
  dayStart: number;
  dayEnd: number;
  topics: GoalTopicItem[];
  revisionSlots: RevisionSlot[];
  dailySchedule: DailyScheduleItem[];
  plannedHours: number;
  capacityHours: number;
  isFinalLevel: boolean;
  completed?: boolean;
  lastScorePercent?: number | null;
}

export interface TopicEvaluationResult {
  topicName: string;
  attemptedCount: number;
  requiredCount: number;
  correctCount: number;
  scorePercent: number;
  passed: boolean;
  isWeak: boolean;
  preservedFromPrior?: boolean;
}

export interface AssignmentEvaluationResult {
  allAttempted: boolean;
  missingTopics: Array<{ topicName: string; attempted: number; required: number }>;
  totalCorrect: number;
  totalQuestions: number;
  overallPercent: number;
  passMarkPercent: number;
  ready: boolean;
  topicResults: TopicEvaluationResult[];
  weakTopics: TopicEvaluationResult[];
  failedTopics: TopicEvaluationResult[];
  assistantSummary: string;
}

export interface ReplanMessage {
  id: string;
  createdAt: string;
  topicName: string;
  scorePercent: number;
  message: string;
  placements: Array<{ levelNum: string; levelIndex: number; dayNumber: number; kind: string }>;
  unfittedReason?: string;
}

export interface FinalReadinessReport {
  completedAt: string;
  overallPercent: number;
  totalCorrect: number;
  totalQuestions: number;
  readinessVerdict: 'Exam / Goal Ready' | 'Nearly Ready — Targeted Revision Recommended' | 'Needs Focused Revision';
  topicBreakdown: TopicEvaluationResult[];
  remainingWeakTopics: Array<{ topicName: string; scorePercent: number; importanceWeightage: number }>;
  focusedRevisionPlan: Array<{ day: number; topics: string[]; hours: number }>;
  remainingDaysAvailable: number;
  summaryText: string;
}

export interface GoalPlannerState {
  goalCategory: string;
  goalName: string;
  variant: string;
  totalDays: number;
  examDate?: string | null;
  startDate: string; // YYYY-MM-DD
  studyHoursPerDay: number;
  knowledgeLevel: KnowledgeLevel;
  passMarkPercent: number;
  searchVerified: boolean;
  searchNotice: string;
  searchCitations: Array<{ url: string; title?: string }>;
  topicList: GoalTopicItem[];
  perTopicScores: Record<
    string,
    {
      scorePercent: number;
      correctCount: number;
      totalCount: number;
      passed: boolean;
      isWeak: boolean;
      attempts: number;
      updatedAt: string;
    }
  >;
  askedQuestionHashes: string[];
  replanLogs: ReplanMessage[];
  finalReadinessReport: FinalReadinessReport | null;
}

export function normalizeTopicKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function hashQuestionPrompt(topicName: string, questionText: string): string {
  const normalized = `${normalizeTopicKey(topicName)}::${questionText.trim().toLowerCase().replace(/\s+/g, ' ')}`;
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export function calculateDaysFromExamDate(examDateIso: string, todayIso?: string): number {
  const todayStr = (todayIso || new Date().toISOString()).slice(0, 10);
  const examStr = examDateIso.slice(0, 10);
  const todayMs = new Date(`${todayStr}T00:00:00Z`).getTime();
  const examMs = new Date(`${examStr}T00:00:00Z`).getTime();
  if (!Number.isFinite(todayMs) || !Number.isFinite(examMs)) {
    throw new Error('Invalid exam date format.');
  }
  const diffDays = Math.ceil((examMs - todayMs) / 86400000);
  if (diffDays < 3) {
    throw new Error('Exam date must be at least 3 days from today.');
  }
  return Math.min(365, diffDays);
}

export function computeCurrentDayNumber(startDateIso: string, totalDays: number, nowDate = new Date()): number {
  const startStr = startDateIso.slice(0, 10);
  const nowStr = nowDate.toISOString().slice(0, 10);
  const startMs = new Date(`${startStr}T00:00:00Z`).getTime();
  const nowMs = new Date(`${nowStr}T00:00:00Z`).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(nowMs)) return 1;
  const elapsed = Math.floor((nowMs - startMs) / 86400000) + 1;
  return Math.max(1, Math.min(totalDays, elapsed));
}

/**
 * Orders topics so prerequisites ALWAYS come before dependent topics,
 * breaking ties by descending importance/weightage.
 */
export function orderTopicsByPrerequisitesAndWeight(topics: GoalTopicItem[]): GoalTopicItem[] {
  const normalizedMap = new Map<string, GoalTopicItem>();
  for (const t of topics) {
    const key = normalizeTopicKey(t.topicName);
    if (!normalizedMap.has(key)) {
      normalizedMap.set(key, {
        ...t,
        importanceWeightage: Math.max(1, Math.min(10, Math.round(t.importanceWeightage || 5))),
        estimatedHours: Math.max(1, Number(t.estimatedHours) || 3),
        prerequisites: Array.isArray(t.prerequisites) ? t.prerequisites : [],
      });
    }
  }

  const keys = Array.from(normalizedMap.keys());
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const key of keys) {
    inDegree.set(key, 0);
    dependents.set(key, []);
  }

  for (const key of keys) {
    const item = normalizedMap.get(key)!;
    const validPrereqs = new Set<string>();
    for (const p of item.prerequisites) {
      const pKey = normalizeTopicKey(p);
      if (pKey !== key && normalizedMap.has(pKey)) {
        validPrereqs.add(pKey);
      }
    }
    inDegree.set(key, validPrereqs.size);
    for (const pKey of validPrereqs) {
      dependents.get(pKey)!.push(key);
    }
  }

  const ordered: GoalTopicItem[] = [];
  const visited = new Set<string>();

  while (ordered.length < keys.length) {
    const ready = keys
      .filter((k) => !visited.has(k) && (inDegree.get(k) ?? 0) === 0)
      .sort((a, b) => {
        const wa = normalizedMap.get(a)!.importanceWeightage;
        const wb = normalizedMap.get(b)!.importanceWeightage;
        if (wb !== wa) return wb - wa;
        return keys.indexOf(a) - keys.indexOf(b);
      });

    let picked: string;
    if (ready.length > 0) {
      picked = ready[0];
    } else {
      // Break any cycle deterministically by highest weightage remaining
      const remaining = keys
        .filter((k) => !visited.has(k))
        .sort(
          (a, b) =>
            normalizedMap.get(b)!.importanceWeightage - normalizedMap.get(a)!.importanceWeightage,
        );
      picked = remaining[0];
    }

    visited.add(picked);
    ordered.push(normalizedMap.get(picked)!);
    for (const dep of dependents.get(picked) ?? []) {
      inDegree.set(dep, Math.max(0, (inDegree.get(dep) ?? 0) - 1));
    }
  }

  return ordered;
}

function buildDailyScheduleForLevel(params: {
  dayStart: number;
  dayEnd: number;
  topics: GoalTopicItem[];
  revisionSlots: RevisionSlot[];
  studyHoursPerDay: number;
  isFinalLevel: boolean;
  allPreFinalTopics: GoalTopicItem[];
}): DailyScheduleItem[] {
  const {
    dayStart,
    dayEnd,
    topics,
    revisionSlots,
    studyHoursPerDay,
    isFinalLevel,
    allPreFinalTopics,
  } = params;
  const span = Math.max(1, dayEnd - dayStart + 1);
  const schedule: DailyScheduleItem[] = [];

  if (isFinalLevel) {
    const sortedAll = [...allPreFinalTopics].sort(
      (a, b) => b.importanceWeightage - a.importanceWeightage,
    );
    const assessmentDays = span >= 4 ? 2 : 1;
    const revisionDays = Math.max(0, span - assessmentDays);

    for (let offset = 0; offset < span; offset++) {
      const day = dayStart + offset;
      if (offset < revisionDays) {
        const sliceSize = Math.max(1, Math.ceil(sortedAll.length / Math.max(1, revisionDays)));
        const startIdx = (offset * sliceSize) % Math.max(1, sortedAll.length);
        const dayTopics: string[] = [];
        for (let k = 0; k < Math.min(3, sortedAll.length); k++) {
          dayTopics.push(sortedAll[(startIdx + k) % sortedAll.length].topicName);
        }
        const dayRevs = revisionSlots
          .filter((r) => r.dayNumber === day)
          .map((r) => r.topicName);
        const allNames = Array.from(new Set([...dayRevs, ...dayTopics]));
        schedule.push({
          day,
          topics: dayTopics,
          revisionTopics: dayRevs,
          tasks: [
            `Full-syllabus revision: ${allNames.join(', ')}`,
            'Active recall drills & formula/concept sheet review',
          ],
          plannedHours: Math.round(studyHoursPerDay * 0.9 * 10) / 10,
          capacityHours: studyHoursPerDay,
        });
      } else {
        schedule.push({
          day,
          topics: ['Comprehensive Final Assessment (All Topics)'],
          revisionTopics: revisionSlots.filter((r) => r.dayNumber === day).map((r) => r.topicName),
          tasks: [
            'Complete Final Level Comprehensive Assignment across all topics (pause & resume by sitting supported)',
            'Review Readiness Report & weak-topic remediation',
          ],
          plannedHours: Math.round(studyHoursPerDay * 0.85 * 10) / 10,
          capacityHours: studyHoursPerDay,
        });
      }
    }
    return schedule;
  }

  // Distribute topics evenly across the days of this study level
  for (let offset = 0; offset < span; offset++) {
    const day = dayStart + offset;
    const assignedTopics: string[] = [];
    if (topics.length > 0) {
      if (span >= topics.length) {
        const daysPerTopic = span / topics.length;
        const tIdx = Math.min(topics.length - 1, Math.floor(offset / daysPerTopic));
        assignedTopics.push(topics[tIdx].topicName);
        // Day 1 or transition days also introduce next topic if short
        if (offset === 0 && topics.length > 1 && daysPerTopic < 1.5) {
          assignedTopics.push(topics[1].topicName);
        }
      } else {
        const perDay = Math.ceil(topics.length / span);
        const start = offset * perDay;
        for (const t of topics.slice(start, start + perDay)) {
          assignedTopics.push(t.topicName);
        }
      }
    }

    const dayRevs = revisionSlots.filter((r) => r.dayNumber === day);
    const topicHours = Math.min(studyHoursPerDay * 0.85, Math.max(1, studyHoursPerDay * 0.75));
    const revHours = dayRevs.reduce((s, r) => s + r.estimatedHours, 0);

    const tasks = [
      ...assignedTopics.map((t) =>
        day === 1
          ? `Day 1 Priority: Study "${t}" core concepts & solved examples`
          : `Study "${t}" + practice core problems`,
      ),
      ...dayRevs.map((r) => `Adaptive Revision Slot: Review "${r.topicName}" (${r.reason})`),
    ];

    schedule.push({
      day,
      topics: assignedTopics,
      revisionTopics: dayRevs.map((r) => r.topicName),
      tasks: tasks.length > 0 ? tasks : ['Practice & consolidation for current level topics'],
      plannedHours: Math.round((topicHours + revHours) * 10) / 10,
      capacityHours: studyHoursPerDay,
    });
  }

  return schedule;
}

export function buildPlanFromTopics(params: {
  goalName: string;
  variant?: string;
  totalDays: number;
  studyHoursPerDay?: number;
  knowledgeLevel?: KnowledgeLevel;
  topics: GoalTopicItem[];
  startDate?: string;
}): {
  levels: PlannerLevel[];
  orderedTopics: GoalTopicItem[];
  learningDays: number;
  revisionFinalDays: number;
} {
  const totalDays = Math.max(3, Math.min(365, Math.round(params.totalDays)));
  const studyHoursPerDay = Math.max(0.5, Math.min(16, Number(params.studyHoursPerDay) || 3));
  const knowledgeLevel: KnowledgeLevel = params.knowledgeLevel || 'intermediate';
  const mult = knowledgeLevel === 'beginner' ? 1.15 : knowledgeLevel === 'advanced' ? 0.85 : 1.0;

  const adjustedTopics = params.topics.map((t) => ({
    ...t,
    estimatedHours: Math.max(1, Math.round(t.estimatedHours * mult * 10) / 10),
    importanceLabel:
      t.importanceLabel ||
      (t.importanceWeightage >= 8 ? 'high' : t.importanceWeightage >= 5 ? 'medium' : 'low'),
  }));

  const orderedTopics = orderTopicsByPrerequisitesAndWeight(adjustedTopics);

  // Reserve last ~15% of days for revision + Final Level
  const revisionFinalDays =
    totalDays <= 5 ? 1 : Math.max(2, Math.round(totalDays * FINAL_BLOCK_RATIO));
  const learningDays = Math.max(2, totalDays - revisionFinalDays);

  // Target 2-4 topics per study level (or fewer if topic count is tiny), capped cleanly
  const desiredStudyLevelCount = (() => {
    if (orderedTopics.length <= 2) return 1;
    if (orderedTopics.length <= 4) return Math.min(2, learningDays);
    const byTopics = Math.round(orderedTopics.length / 2.6);
    const byDays = Math.max(2, Math.round(learningDays / 5));
    return Math.max(2, Math.min(orderedTopics.length, Math.min(10, Math.round((byTopics + byDays) / 2))));
  })();

  const levelBuckets: GoalTopicItem[][] = Array.from({ length: desiredStudyLevelCount }, () => []);
  // Distribute ordered topics sequentially so prerequisites stay in earlier levels
  const basePerBucket = Math.floor(orderedTopics.length / desiredStudyLevelCount);
  let remainder = orderedTopics.length % desiredStudyLevelCount;
  let cursor = 0;
  for (let i = 0; i < desiredStudyLevelCount; i++) {
    const take = basePerBucket + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    levelBuckets[i] = orderedTopics.slice(cursor, cursor + take);
    cursor += take;
  }

  const nonEmptyBuckets = levelBuckets.filter((b) => b.length > 0);
  const totalTopicHours = nonEmptyBuckets.reduce(
    (sum, b) => sum + b.reduce((s, t) => s + t.estimatedHours, 0),
    0,
  );

  // Allocate learningDays proportionally to estimatedHours (at least 1 day per level)
  const dayCounts = nonEmptyBuckets.map((b) => {
    const hrs = b.reduce((s, t) => s + t.estimatedHours, 0);
    return Math.max(1, Math.round((hrs / Math.max(1, totalTopicHours)) * learningDays));
  });

  // Normalize sum(dayCounts) === learningDays
  let diff = learningDays - dayCounts.reduce((a, b) => a + b, 0);
  while (diff !== 0) {
    if (diff > 0) {
      // Add day to highest-weightage or longest-hours level
      let bestIdx = 0;
      let bestRatio = -1;
      for (let i = 0; i < nonEmptyBuckets.length; i++) {
        const hrs = nonEmptyBuckets[i].reduce((s, t) => s + t.estimatedHours, 0);
        const ratio = hrs / dayCounts[i];
        if (ratio > bestRatio) {
          bestRatio = ratio;
          bestIdx = i;
        }
      }
      dayCounts[bestIdx]++;
      diff--;
    } else {
      // Remove day from level with > 1 day and lowest hours/day
      let dropIdx = -1;
      let lowestRatio = Infinity;
      for (let i = 0; i < nonEmptyBuckets.length; i++) {
        if (dayCounts[i] <= 1) continue;
        const hrs = nonEmptyBuckets[i].reduce((s, t) => s + t.estimatedHours, 0);
        const ratio = hrs / dayCounts[i];
        if (ratio < lowestRatio) {
          lowestRatio = ratio;
          dropIdx = i;
        }
      }
      if (dropIdx === -1) break;
      dayCounts[dropIdx]--;
      diff++;
    }
  }

  const levels: PlannerLevel[] = [];
  let currentDay = 1;

  for (let i = 0; i < nonEmptyBuckets.length; i++) {
    const bucket = nonEmptyBuckets[i];
    const span = dayCounts[i];
    const dayStart = currentDay;
    const dayEnd = Math.min(learningDays, dayStart + span - 1);
    currentDay = dayEnd + 1;

    const firstTopic = bucket[0]?.topicName || `Stage ${i + 1}`;
    const title =
      bucket.length === 1
        ? `${firstTopic} (Days ${dayStart}–${dayEnd})`
        : bucket.length === 2
          ? `${bucket[0].topicName} & ${bucket[1].topicName} (Days ${dayStart}–${dayEnd})`
          : `${bucket[0].topicName} + ${bucket.length - 1} More (Days ${dayStart}–${dayEnd})`;

    const rawPlanned = bucket.reduce((s, t) => s + t.estimatedHours, 0);
    const capacityHours = Math.round(span * studyHoursPerDay * 10) / 10;

    const dailySchedule = buildDailyScheduleForLevel({
      dayStart,
      dayEnd,
      topics: bucket,
      revisionSlots: [],
      studyHoursPerDay,
      isFinalLevel: false,
      allPreFinalTopics: orderedTopics,
    });

    levels.push({
      num: String(i + 1).padStart(2, '0'),
      levelIndex: i,
      topic: title,
      objectives:
        i === 0
          ? `Day 1 Start: Begin with ${bucket[0].topicName}. Complete all ${bucket.length} foundational topic${bucket.length > 1 ? 's' : ''} and pass the ${bucket.length * QUESTIONS_PER_LEVEL_TOPIC}-question Level 01 assignment (${DEFAULT_PASS_MARK_PERCENT}%+ required).`
          : `Master ${bucket.map((b) => b.topicName).join(', ')} and score ${DEFAULT_PASS_MARK_PERCENT}%+ across all ${bucket.length * QUESTIONS_PER_LEVEL_TOPIC} topic-grouped questions to unlock Level ${String(i + 2).padStart(2, '0')}.`,
      concepts: bucket.map((b) => b.topicName),
      estTime: `Day ${dayStart}–${dayEnd} (~${Math.round(rawPlanned)}h / ${capacityHours}h cap)`,
      dayStart,
      dayEnd,
      topics: bucket,
      revisionSlots: [],
      dailySchedule,
      plannedHours: Math.round(rawPlanned * 10) / 10,
      capacityHours,
      isFinalLevel: false,
      completed: false,
      lastScorePercent: null,
    });
  }

  // Final Level (last ~15% of days: full syllabus revision + comprehensive assessment)
  const finalIdx = levels.length;
  const finalDayStart = Math.min(totalDays, currentDay);
  const finalDayEnd = totalDays;
  const finalSpan = Math.max(1, finalDayEnd - finalDayStart + 1);
  const finalCap = Math.round(finalSpan * studyHoursPerDay * 10) / 10;
  const finalDaily = buildDailyScheduleForLevel({
    dayStart: finalDayStart,
    dayEnd: finalDayEnd,
    topics: [],
    revisionSlots: [],
    studyHoursPerDay,
    isFinalLevel: true,
    allPreFinalTopics: orderedTopics,
  });

  levels.push({
    num: String(finalIdx + 1).padStart(2, '0'),
    levelIndex: finalIdx,
    topic: `Final Revision & Comprehensive Mastery Test (Days ${finalDayStart}–${finalDayEnd})`,
    objectives: `Reserved final ${finalSpan} days (~${Math.round((finalSpan / totalDays) * 100)}%) for full-syllabus revision across all ${orderedTopics.length} topics from Level 01–${String(finalIdx).padStart(2, '0')} and the Final Readiness Assessment.`,
    concepts: ['Full-Syllabus Revision', ...orderedTopics.slice(0, 5).map((t) => t.topicName)],
    estTime: `Day ${finalDayStart}–${finalDayEnd} (${finalSpan}d revision & final test)`,
    dayStart: finalDayStart,
    dayEnd: finalDayEnd,
    topics: orderedTopics,
    revisionSlots: [],
    dailySchedule: finalDaily,
    plannedHours: Math.round(finalCap * 0.9 * 10) / 10,
    capacityHours: finalCap,
    isFinalLevel: true,
    completed: false,
    lastScorePercent: null,
  });

  return {
    levels,
    orderedTopics,
    learningDays,
    revisionFinalDays: finalSpan,
  };
}

export function computeFinalLevelQuestionCounts(
  topics: GoalTopicItem[],
): Array<{ topic: GoalTopicItem; count: number }> {
  return topics.map((topic) => {
    const w = topic.importanceWeightage;
    const count = w >= 8 ? 5 : w >= 6 ? 4 : 3;
    return { topic, count };
  });
}

export interface AssignmentQuestionItem {
  id: string;
  topicName: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionText: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
  questionHash: string;
  sittingIndex?: number;
}

export function evaluateAssignmentResult(params: {
  level: PlannerLevel;
  questions: AssignmentQuestionItem[];
  answersByQuestionId: Record<string, number>;
  priorPassedTopicScores?: Record<string, { correctCount: number; totalCount: number; scorePercent: number }>;
  passMarkPercent?: number;
  weakThresholdPercent?: number;
}): AssignmentEvaluationResult {
  const passMark = params.passMarkPercent ?? DEFAULT_PASS_MARK_PERCENT;
  const weakThreshold = params.weakThresholdPercent ?? WEAK_TOPIC_THRESHOLD_PERCENT;

  const grouped = new Map<string, AssignmentQuestionItem[]>();
  for (const q of params.questions) {
    const k = normalizeTopicKey(q.topicName);
    const list = grouped.get(k) ?? [];
    list.push(q);
    grouped.set(k, list);
  }

  const levelTopics = params.level.topics;
  const missingTopics: Array<{ topicName: string; attempted: number; required: number }> = [];
  const topicResults: TopicEvaluationResult[] = [];

  let totalCorrect = 0;
  let totalQuestions = 0;

  for (const t of levelTopics) {
    const key = normalizeTopicKey(t.topicName);
    const qs = grouped.get(key) ?? [];
    if (qs.length === 0 && params.priorPassedTopicScores?.[key]) {
      // Topic passed during a prior attempt and was preserved during retake
      const prior = params.priorPassedTopicScores[key];
      totalCorrect += prior.correctCount;
      totalQuestions += prior.totalCount;
      topicResults.push({
        topicName: t.topicName,
        attemptedCount: prior.totalCount,
        requiredCount: prior.totalCount,
        correctCount: prior.correctCount,
        scorePercent: prior.scorePercent,
        passed: prior.scorePercent >= passMark,
        isWeak: prior.scorePercent < weakThreshold,
        preservedFromPrior: true,
      });
      continue;
    }

    const requiredCount = qs.length;
    let attemptedCount = 0;
    let correctCount = 0;

    for (const q of qs) {
      const ans = params.answersByQuestionId[q.id];
      if (typeof ans === 'number' && Number.isInteger(ans) && ans >= 0 && ans <= 3) {
        attemptedCount++;
        if (ans === q.correctIndex) {
          correctCount++;
        }
      }
    }

    if (requiredCount === 0 || attemptedCount < requiredCount) {
      missingTopics.push({
        topicName: t.topicName,
        attempted: attemptedCount,
        required: requiredCount || QUESTIONS_PER_LEVEL_TOPIC,
      });
    }

    const scorePercent =
      requiredCount > 0 ? Math.round((correctCount / requiredCount) * 100) : 0;

    totalCorrect += correctCount;
    totalQuestions += requiredCount;

    topicResults.push({
      topicName: t.topicName,
      attemptedCount,
      requiredCount,
      correctCount,
      scorePercent,
      passed: scorePercent >= passMark,
      isWeak: scorePercent < weakThreshold,
    });
  }

  const allAttempted = missingTopics.length === 0 && totalQuestions > 0;
  const overallPercent = totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : 0;
  const ready = allAttempted && overallPercent >= passMark;
  const weakTopics = topicResults.filter((r) => r.isWeak);
  const failedTopics = topicResults.filter((r) => !r.passed);

  let assistantSummary: string;
  if (!allAttempted) {
    assistantSummary = `Complete all remaining questions first (${missingTopics
      .map((m) => `${m.topicName}: ${m.attempted}/${m.required}`)
      .join(', ')}). Every topic must be fully attempted before unlocking the next level.`;
  } else if (ready) {
    assistantSummary =
      weakTopics.length > 0
        ? `Ready (${overallPercent}% overall)! You unlocked the next level. Note: ${weakTopics
            .map((w) => `${w.topicName} (${w.scorePercent}%)`)
            .join(', ')} scored below ${weakThreshold}%, so adaptive revision slots have been added to upcoming levels.`
        : `Ready (${overallPercent}% overall)! Great command of all ${topicResults.length} topics — the next level is now unlocked.`;
  } else {
    assistantSummary = `Not Ready yet (${overallPercent}% overall; ${passMark}% required). Revise ${failedTopics
      .map((f) => `${f.topicName} (${f.scorePercent}%)`)
      .join(', ')} and retake only those below-${passMark}% topics with fresh questions.`;
  }

  return {
    allAttempted,
    missingTopics,
    totalCorrect,
    totalQuestions,
    overallPercent,
    passMarkPercent: passMark,
    ready,
    topicResults,
    weakTopics,
    failedTopics,
    assistantSummary,
  };
}

/**
 * Adaptive Replanning:
 * - Never resets/changes completed levels (<= completedLevelIdx).
 * - Never removes existing future topics.
 * - Stays strictly within totalDays.
 * - Adds each weak topic (< 60%) to an upcoming level with free capacity AND once more in a later level.
 * - Spreads across days/levels without overloading any single day.
 * - If capacity is tight, prioritizes weak topics by importanceWeightage and warns clearly.
 */
export function applyAdaptiveReplanning(params: {
  levels: PlannerLevel[];
  completedLevelIdx: number;
  weakTopicResults: TopicEvaluationResult[];
  allTopics: GoalTopicItem[];
  totalDays: number;
  studyHoursPerDay: number;
}): {
  levels: PlannerLevel[];
  messages: ReplanMessage[];
} {
  const levels: PlannerLevel[] = structuredClone(params.levels);
  const messages: ReplanMessage[] = [];
  if (params.weakTopicResults.length === 0) {
    return { levels, messages };
  }

  const weightMap = new Map<string, number>();
  for (const t of params.allTopics) {
    weightMap.set(normalizeTopicKey(t.topicName), t.importanceWeightage);
  }

  // Sort weak topics by descending importanceWeightage so critical syllabus topics get priority capacity
  const prioritizedWeak = [...params.weakTopicResults].sort((a, b) => {
    const wa = weightMap.get(normalizeTopicKey(a.topicName)) ?? 5;
    const wb = weightMap.get(normalizeTopicKey(b.topicName)) ?? 5;
    return wb - wa;
  });

  const futureIndices = levels
    .map((l, idx) => ({ l, idx }))
    .filter(({ idx }) => idx > params.completedLevelIdx)
    .map(({ idx }) => idx);

  if (futureIndices.length === 0) {
    return { levels, messages };
  }

  const slotHours = 0.75; // 45-min short focused revision slot

  const findBestDayInLevel = (lvl: PlannerLevel, topicName: string): DailyScheduleItem | null => {
    // Avoid duplicating the same weak topic twice in the same level or overloading one day
    const alreadyInLevel = lvl.revisionSlots.some(
      (s) => normalizeTopicKey(s.topicName) === normalizeTopicKey(topicName),
    );
    if (alreadyInLevel) return null;

    // Respect capacity without overloading a single day (max 2 revision slots per day, plannedHours <= capacity * 1.2)
    const candidates = lvl.dailySchedule
      .filter(
        (d) =>
          d.day <= params.totalDays &&
          d.revisionTopics.length < 2 &&
          d.plannedHours + slotHours <= d.capacityHours + Math.max(0.75, params.studyHoursPerDay * 0.25),
      )
      .sort((a, b) => a.plannedHours - b.plannedHours || a.day - b.day);

    return candidates[0] ?? null;
  };

  for (const weak of prioritizedWeak) {
    const placements: ReplanMessage['placements'] = [];

    // 1. Primary revision slot in earliest future level with free capacity
    let firstPlacedLevelListPos = -1;
    for (let p = 0; p < futureIndices.length; p++) {
      const idx = futureIndices[p];
      const lvl = levels[idx];
      const bestDay = findBestDayInLevel(lvl, weak.topicName);
      if (bestDay) {
        const slot: RevisionSlot = {
          topicName: weak.topicName,
          dayNumber: bestDay.day,
          estimatedHours: slotHours,
          sourceLevelIdx: params.completedLevelIdx,
          sourceScorePercent: weak.scorePercent,
          reason: `Scored ${weak.scorePercent}% in Level ${levels[params.completedLevelIdx].num}`,
          kind: 'primary_revision',
        };
        lvl.revisionSlots.push(slot);
        lvl.plannedHours = Math.round((lvl.plannedHours + slotHours) * 10) / 10;
        bestDay.revisionTopics.push(weak.topicName);
        bestDay.tasks.push(
          `Adaptive Revision: Review "${weak.topicName}" (scored ${weak.scorePercent}% earlier)`,
        );
        bestDay.plannedHours = Math.round((bestDay.plannedHours + slotHours) * 10) / 10;
        if (!lvl.concepts.includes(`Revise: ${weak.topicName}`)) {
          lvl.concepts.push(`Revise: ${weak.topicName}`);
        }
        placements.push({
          levelNum: lvl.num,
          levelIndex: idx,
          dayNumber: bestDay.day,
          kind: 'primary_revision',
        });
        firstPlacedLevelListPos = p;
        break;
      }
    }

    // 2. Spaced reinforcement slot in a later level (>= firstPlaced + 2, or >= firstPlaced + 1)
    if (firstPlacedLevelListPos >= 0) {
      const laterOrder = [
        ...futureIndices.slice(firstPlacedLevelListPos + 2),
        ...futureIndices.slice(firstPlacedLevelListPos + 1, firstPlacedLevelListPos + 2),
      ];
      for (const idx of laterOrder) {
        const lvl = levels[idx];
        const bestDay = findBestDayInLevel(lvl, weak.topicName);
        if (bestDay) {
          const slot: RevisionSlot = {
            topicName: weak.topicName,
            dayNumber: bestDay.day,
            estimatedHours: slotHours,
            sourceLevelIdx: params.completedLevelIdx,
            sourceScorePercent: weak.scorePercent,
            reason: `Spaced reinforcement (${weak.scorePercent}% in Level ${levels[params.completedLevelIdx].num})`,
            kind: 'spaced_reinforcement',
          };
          lvl.revisionSlots.push(slot);
          lvl.plannedHours = Math.round((lvl.plannedHours + slotHours) * 10) / 10;
          bestDay.revisionTopics.push(weak.topicName);
          bestDay.tasks.push(
            `Spaced Reinforcement: Quick drill on "${weak.topicName}"`,
          );
          bestDay.plannedHours = Math.round((bestDay.plannedHours + slotHours) * 10) / 10;
          if (!lvl.concepts.includes(`Reinforce: ${weak.topicName}`)) {
            lvl.concepts.push(`Reinforce: ${weak.topicName}`);
          }
          placements.push({
            levelNum: lvl.num,
            levelIndex: idx,
            dayNumber: bestDay.day,
            kind: 'spaced_reinforcement',
          });
          break;
        }
      }
    }

    let messageText: string;
    let unfittedReason: string | undefined;
    if (placements.length === 2) {
      messageText = `Topic "${weak.topicName}" scored ${weak.scorePercent}%, so I added a revision slot to Level ${placements[0].levelNum}, Day ${placements[0].dayNumber} and spaced reinforcement in Level ${placements[1].levelNum}, Day ${placements[1].dayNumber}.`;
    } else if (placements.length === 1) {
      messageText = `Topic "${weak.topicName}" scored ${weak.scorePercent}%, so I added a revision slot to Level ${placements[0].levelNum}, Day ${placements[0].dayNumber}. Remaining future days are tight, so extra reinforcement is prioritized by weightage.`;
      unfittedReason = 'Limited free capacity for a second reinforcement slot within total days.';
    } else {
      unfittedReason = `Remaining days (up to Day ${params.totalDays}) are at full capacity; prioritized higher-weightage weak topics first.`;
      messageText = `Topic "${weak.topicName}" scored ${weak.scorePercent}%, but remaining days up to Day ${params.totalDays} have no free capacity without overloading other topics. Higher-weightage weak topics were prioritized.`;
    }

    messages.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      topicName: weak.topicName,
      scorePercent: weak.scorePercent,
      message: messageText,
      placements,
      unfittedReason,
    });
  }

  return { levels, messages };
}

/**
 * Compresses remaining uncompleted levels smoothly into [currentDay .. totalDays]
 * without altering any completed levels or resetting progress to Level 1.
 */
export function compressBehindSchedulePlan(params: {
  levels: PlannerLevel[];
  currentLevelIdx: number;
  currentDayNumber: number;
  totalDays: number;
  studyHoursPerDay: number;
  allTopics: GoalTopicItem[];
}): {
  levels: PlannerLevel[];
  compressed: boolean;
  summary: string;
} {
  const levels: PlannerLevel[] = structuredClone(params.levels);
  const startDay = Math.max(1, Math.min(params.totalDays, params.currentDayNumber));
  const currentLvl = levels[params.currentLevelIdx];
  if (!currentLvl || params.currentLevelIdx >= levels.length) {
    return { levels, compressed: false, summary: 'All levels are already completed.' };
  }

  if (startDay <= currentLvl.dayStart) {
    return {
      levels,
      compressed: false,
      summary: `You are on schedule (Day ${startDay} vs Level ${currentLvl.num} start Day ${currentLvl.dayStart}).`,
    };
  }

  const remainingLevels = levels.slice(params.currentLevelIdx);
  const remainingDays = Math.max(1, params.totalDays - startDay + 1);

  // Allocate remainingDays proportionally across remaining levels (minimum 1 day each when possible)
  const weights = remainingLevels.map((l) =>
    l.isFinalLevel
      ? Math.max(1, Math.round(remainingDays * FINAL_BLOCK_RATIO))
      : Math.max(1, l.dayEnd - l.dayStart + 1),
  );
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  const newSpans = weights.map((w) => Math.max(1, Math.round((w / Math.max(1, totalWeight)) * remainingDays)));
  let diff = remainingDays - newSpans.reduce((a, b) => a + b, 0);
  while (diff !== 0) {
    if (diff > 0) {
      newSpans[0]++;
      diff--;
    } else {
      const shrinkIdx = newSpans.findIndex((s) => s > 1);
      if (shrinkIdx === -1) break;
      newSpans[shrinkIdx]--;
      diff++;
    }
  }

  let cursorDay = startDay;
  for (let i = 0; i < remainingLevels.length; i++) {
    const lvl = remainingLevels[i];
    const span = newSpans[i];
    const dayStart = Math.min(params.totalDays, cursorDay);
    const dayEnd =
      i === remainingLevels.length - 1
        ? params.totalDays
        : Math.min(params.totalDays, dayStart + span - 1);
    cursorDay = dayEnd + 1;

    // Remap any existing revision slots inside this level into the compressed day range
    const remappedRevs = lvl.revisionSlots.map((slot, sIdx) => ({
      ...slot,
      dayNumber: Math.min(dayEnd, dayStart + (sIdx % Math.max(1, dayEnd - dayStart + 1))),
    }));

    lvl.dayStart = dayStart;
    lvl.dayEnd = dayEnd;
    lvl.revisionSlots = remappedRevs;
    lvl.capacityHours = Math.round(Math.max(1, dayEnd - dayStart + 1) * params.studyHoursPerDay * 10) / 10;
    lvl.dailySchedule = buildDailyScheduleForLevel({
      dayStart,
      dayEnd,
      topics: lvl.isFinalLevel ? [] : lvl.topics,
      revisionSlots: remappedRevs,
      studyHoursPerDay: params.studyHoursPerDay,
      isFinalLevel: lvl.isFinalLevel,
      allPreFinalTopics: params.allTopics,
    });

    const baseTitle = lvl.topic.replace(/\s*\(Days?\s+\d+[–-]\d+\)$/i, '').trim();
    lvl.topic = `${baseTitle} (Days ${dayStart}–${dayEnd})`;
    lvl.estTime = `Day ${dayStart}–${dayEnd} (compressed to ${Math.max(1, dayEnd - dayStart + 1)}d)`;
  }

  return {
    levels,
    compressed: true,
    summary: `Behind schedule on Day ${startDay}: compressed Level ${remainingLevels[0].num}–${remainingLevels[remainingLevels.length - 1].num} into Days ${startDay}–${params.totalDays} without touching completed levels.`,
  };
}

export function buildFinalReadinessReport(params: {
  evaluation: AssignmentEvaluationResult;
  allTopics: GoalTopicItem[];
  currentDayNumber: number;
  totalDays: number;
  studyHoursPerDay: number;
}): FinalReadinessReport {
  const weightMap = new Map<string, number>();
  for (const t of params.allTopics) {
    weightMap.set(normalizeTopicKey(t.topicName), t.importanceWeightage);
  }

  const remainingWeakTopics = params.evaluation.topicResults
    .filter((r) => r.scorePercent < WEAK_TOPIC_THRESHOLD_PERCENT)
    .map((r) => ({
      topicName: r.topicName,
      scorePercent: r.scorePercent,
      importanceWeightage: weightMap.get(normalizeTopicKey(r.topicName)) ?? 5,
    }))
    .sort((a, b) => b.importanceWeightage - a.importanceWeightage || a.scorePercent - b.scorePercent);

  const remainingDaysAvailable = Math.max(0, params.totalDays - params.currentDayNumber);
  const focusedRevisionPlan: Array<{ day: number; topics: string[]; hours: number }> = [];

  if (remainingDaysAvailable > 0 && remainingWeakTopics.length > 0) {
    const daysToUse = Math.min(remainingDaysAvailable, Math.max(1, remainingWeakTopics.length));
    for (let d = 0; d < daysToUse; d++) {
      const day = params.currentDayNumber + d + 1;
      const slice = remainingWeakTopics.filter((_, idx) => idx % daysToUse === d);
      if (slice.length > 0) {
        focusedRevisionPlan.push({
          day,
          topics: slice.map((s) => `${s.topicName} (${s.scorePercent}%)`),
          hours: Math.min(params.studyHoursPerDay, slice.length * 1.25),
        });
      }
    }
  }

  const verdict: FinalReadinessReport['readinessVerdict'] =
    params.evaluation.overallPercent >= DEFAULT_PASS_MARK_PERCENT && remainingWeakTopics.length === 0
      ? 'Exam / Goal Ready'
      : params.evaluation.overallPercent >= DEFAULT_PASS_MARK_PERCENT
        ? 'Nearly Ready — Targeted Revision Recommended'
        : 'Needs Focused Revision';

  const summaryText =
    remainingWeakTopics.length === 0
      ? `Overall Final Score: ${params.evaluation.overallPercent}% (${params.evaluation.totalCorrect}/${params.evaluation.totalQuestions}). Every topic is at or above threshold — you are ready for your goal!`
      : remainingDaysAvailable > 0
        ? `Overall Final Score: ${params.evaluation.overallPercent}%. ${remainingWeakTopics.length} weak topic(s) need focused revision (${remainingWeakTopics.map((w) => w.topicName).join(', ')}). Added a ${focusedRevisionPlan.length}-day focused revision plan across your remaining ${remainingDaysAvailable} days.`
        : `Overall Final Score: ${params.evaluation.overallPercent}%. ${remainingWeakTopics.length} topic(s) remain below ${WEAK_TOPIC_THRESHOLD_PERCENT}% (${remainingWeakTopics.map((w) => w.topicName).join(', ')}). Prioritize reviewing these before your exam/deadline.`;

  return {
    completedAt: new Date().toISOString(),
    overallPercent: params.evaluation.overallPercent,
    totalCorrect: params.evaluation.totalCorrect,
    totalQuestions: params.evaluation.totalQuestions,
    readinessVerdict: verdict,
    topicBreakdown: params.evaluation.topicResults,
    remainingWeakTopics,
    focusedRevisionPlan,
    remainingDaysAvailable,
    summaryText,
  };
}
