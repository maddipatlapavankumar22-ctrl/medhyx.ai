import { evaluateRetentionRecord } from './retention.ts';

export interface PredictionSessionInput {
  subjectName: string;
  topic: string;
  durationMinutes: number;
  focusScore: number;
  sessionDate: string;
}

export interface PredictionQuizInput {
  subjectName: string;
  topic: string;
  scorePercent: number;
  completedAt: Date | string | null;
}

export interface PredictionRetentionInput {
  subjectName: string;
  topic: string;
  initialRetention: number;
  stabilityDays: number;
  lastReviewedAt: Date | string;
  reviewCount: number;
}

export interface PredictionGoalInput {
  title: string;
  currentValue: number;
  targetValue: number;
  status: string;
}

export interface LearningPredictionResult {
  hasSufficientData: boolean;
  dataSummary: {
    sessionsLogged: number;
    quizzesCompleted: number;
    topicsTracked: number;
    totalStudyMinutes: number;
    studyStreak: number;
  };
  insufficientDataMessage: string | null;
  overallReadinessPercent: number | null;
  predictedQuizScorePercent: number | null;
  consistencyScorePercent: number | null;
  recommendedDailyMinutes: number;
  weakTopics: Array<{
    topic: string;
    subjectName: string;
    currentRetention: number;
    averageQuizScore: number | null;
    reason: string;
  }>;
  strongTopics: Array<{
    topic: string;
    subjectName: string;
    currentRetention: number;
    averageQuizScore: number | null;
  }>;
  masteryForecasts: Array<{
    topic: string;
    subjectName: string;
    currentMastery: number;
    estimatedDaysToMastery: number;
    nextRevisionDue: string;
  }>;
  recommendations: Array<{
    category: string;
    title: string;
    summary: string;
    priority: 'high' | 'medium' | 'low';
    basis: string;
  }>;
  methodologyNote: string;
}

export function buildLearningPredictions(input: {
  sessions: PredictionSessionInput[];
  quizzes: PredictionQuizInput[];
  retentions: PredictionRetentionInput[];
  goals: PredictionGoalInput[];
  studyStreak: number;
  now?: Date;
}): LearningPredictionResult {
  const now = input.now ?? new Date();
  const totalStudyMinutes = input.sessions.reduce((acc, s) => acc + Math.max(0, s.durationMinutes), 0);
  const completedQuizzes = input.quizzes.filter((q) => q.completedAt !== null);

  const dataSummary = {
    sessionsLogged: input.sessions.length,
    quizzesCompleted: completedQuizzes.length,
    topicsTracked: input.retentions.length,
    totalStudyMinutes,
    studyStreak: input.studyStreak,
  };

  const hasSufficientData =
    input.sessions.length >= 2 || completedQuizzes.length >= 1 || input.retentions.length >= 1;

  if (!hasSufficientData) {
    return {
      hasSufficientData: false,
      dataSummary,
      insufficientDataMessage:
        'Insufficient learning data to generate personalized predictions. Complete at least 1 adaptive quiz or log 2 study sessions to unlock real-time retention forecasts and exam readiness scoring.',
      overallReadinessPercent: null,
      predictedQuizScorePercent: null,
      consistencyScorePercent: null,
      recommendedDailyMinutes: 30,
      weakTopics: [],
      strongTopics: [],
      masteryForecasts: [],
      recommendations: [
        {
          category: 'onboarding',
          title: 'Record Your First Study Baseline',
          summary:
            'Log a study session in My Learning or take a 5-question Adaptive Quiz to establish your initial retention curve R(t) = R₀ × e^(-t/S).',
          priority: 'high',
          basis: '0 completed quizzes and fewer than 2 logged study sessions.',
        },
      ],
      methodologyNote:
        'Predictions combine your live topic retention scores, adaptive quiz accuracy, and 14-day study consistency. No placeholder or synthetic performance values are used.',
    };
  }

  // Group quiz averages by topic
  const quizByTopic = new Map<string, number[]>();
  for (const q of completedQuizzes) {
    const key = q.topic.trim().toLowerCase();
    const list = quizByTopic.get(key) ?? [];
    list.push(q.scorePercent);
    quizByTopic.set(key, list);
  }

  // Evaluate live retention per topic
  const evaluatedTopics = input.retentions.map((rec) => {
    const evalRes = evaluateRetentionRecord(rec, now);
    const quizScores = quizByTopic.get(rec.topic.trim().toLowerCase()) ?? [];
    const avgQuiz =
      quizScores.length > 0
        ? Math.round((quizScores.reduce((a, b) => a + b, 0) / quizScores.length) * 10) / 10
        : null;
    return {
      topic: rec.topic,
      subjectName: rec.subjectName,
      currentRetention: evalRes.currentRetention,
      stabilityDays: evalRes.stabilityDays,
      nextReviewAt: evalRes.nextReviewAt,
      averageQuizScore: avgQuiz,
    };
  });

  // Also include topics that have quizzes but no retention record yet
  for (const [key, scores] of quizByTopic.entries()) {
    const already = evaluatedTopics.some((t) => t.topic.trim().toLowerCase() === key);
    if (!already) {
      const match = completedQuizzes.find((q) => q.topic.trim().toLowerCase() === key);
      const avgQuiz = Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10;
      evaluatedTopics.push({
        topic: match?.topic ?? key,
        subjectName: match?.subjectName ?? 'General',
        currentRetention: avgQuiz,
        stabilityDays: 2.0,
        nextReviewAt: new Date(now.getTime() + 2 * 86400000).toISOString(),
        averageQuizScore: avgQuiz,
      });
    }
  }

  const avgRetention =
    evaluatedTopics.length > 0
      ? evaluatedTopics.reduce((sum, t) => sum + t.currentRetention, 0) / evaluatedTopics.length
      : null;

  const avgQuizOverall =
    completedQuizzes.length > 0
      ? completedQuizzes.reduce((sum, q) => sum + q.scorePercent, 0) / completedQuizzes.length
      : null;

  // Consistency over last 14 days
  const recentCutoff = now.getTime() - 14 * 86400000;
  const uniqueRecentDays = new Set(
    input.sessions
      .filter((s) => new Date(s.sessionDate).getTime() >= recentCutoff)
      .map((s) => s.sessionDate.slice(0, 10)),
  ).size;
  const consistencyScorePercent = Math.min(100, Math.round((uniqueRecentDays / 10) * 100));

  const components: Array<{ val: number; weight: number }> = [];
  if (avgRetention !== null) components.push({ val: avgRetention, weight: 0.45 });
  if (avgQuizOverall !== null) components.push({ val: avgQuizOverall, weight: 0.35 });
  components.push({ val: consistencyScorePercent, weight: 0.2 });

  const totalWeight = components.reduce((sum, c) => sum + c.weight, 0);
  const overallReadinessPercent = Math.round(
    components.reduce((sum, c) => sum + c.val * c.weight, 0) / Math.max(0.01, totalWeight),
  );

  const predictedQuizScorePercent = Math.round(
    avgQuizOverall !== null && avgRetention !== null
      ? avgQuizOverall * 0.6 + avgRetention * 0.4
      : avgQuizOverall ?? avgRetention ?? overallReadinessPercent,
  );

  const weakTopics = evaluatedTopics
    .filter((t) => t.currentRetention < 72 || (t.averageQuizScore !== null && t.averageQuizScore < 72))
    .sort((a, b) => a.currentRetention - b.currentRetention)
    .slice(0, 6)
    .map((t) => ({
      topic: t.topic,
      subjectName: t.subjectName,
      currentRetention: t.currentRetention,
      averageQuizScore: t.averageQuizScore,
      reason:
        t.averageQuizScore !== null && t.averageQuizScore < 72
          ? `Quiz accuracy (${t.averageQuizScore}%) and recall (${t.currentRetention}%) indicate a knowledge gap.`
          : `Estimated memory retention has decayed to ${t.currentRetention}% — schedule active recall.`,
    }));

  const strongTopics = evaluatedTopics
    .filter((t) => t.currentRetention >= 78 && (t.averageQuizScore === null || t.averageQuizScore >= 80))
    .sort((a, b) => b.currentRetention - a.currentRetention)
    .slice(0, 6)
    .map((t) => ({
      topic: t.topic,
      subjectName: t.subjectName,
      currentRetention: t.currentRetention,
      averageQuizScore: t.averageQuizScore,
    }));

  const masteryForecasts = evaluatedTopics.slice(0, 8).map((t) => {
    const mastery = Math.round(
      t.averageQuizScore !== null
        ? t.currentRetention * 0.55 + t.averageQuizScore * 0.45
        : t.currentRetention,
    );
    const gap = Math.max(0, 85 - mastery);
    const estimatedDaysToMastery = gap === 0 ? 0 : Math.max(1, Math.ceil(gap / 8));
    return {
      topic: t.topic,
      subjectName: t.subjectName,
      currentMastery: mastery,
      estimatedDaysToMastery,
      nextRevisionDue: t.nextReviewAt,
    };
  });

  const activeGoals = input.goals.filter((g) => g.status !== 'completed').length;
  const recommendedDailyMinutes = Math.min(
    180,
    Math.max(25, 25 + weakTopics.length * 12 + activeGoals * 5),
  );

  const recommendations: LearningPredictionResult['recommendations'] = [];
  if (weakTopics.length > 0) {
    const topWeak = weakTopics[0];
    recommendations.push({
      category: 'revision',
      title: `Prioritize Active Recall: ${topWeak.topic}`,
      summary: `Your estimated retention for ${topWeak.topic} (${topWeak.subjectName}) is ${topWeak.currentRetention}%. Run a short quiz or flashcard drill to strengthen memory stability.`,
      priority: 'high',
      basis: topWeak.reason,
    });
  }
  if (consistencyScorePercent < 60) {
    recommendations.push({
      category: 'consistency',
      title: `Stabilize Daily Cadence (${recommendedDailyMinutes} min/day)`,
      summary: `You studied on ${uniqueRecentDays} distinct day(s) in the last 14 days. Aim for brief, consistent sessions to flatten your forgetting curve.`,
      priority: 'medium',
      basis: `14-day study consistency is ${consistencyScorePercent}%.`,
    });
  }
  if (strongTopics.length > 0) {
    recommendations.push({
      category: 'advancement',
      title: `Ready to Advance Beyond ${strongTopics[0].topic}`,
      summary: `Strong retention (${strongTopics[0].currentRetention}%) shows you can shift study time toward harder applications or upcoming roadmap levels.`,
      priority: 'low',
      basis: `Sustained mastery on ${strongTopics[0].topic}.`,
    });
  }

  return {
    hasSufficientData: true,
    dataSummary,
    insufficientDataMessage: null,
    overallReadinessPercent,
    predictedQuizScorePercent,
    consistencyScorePercent,
    recommendedDailyMinutes,
    weakTopics,
    strongTopics,
    masteryForecasts,
    recommendations,
    methodologyNote:
      'Predictions combine your live topic retention scores, adaptive quiz accuracy, and 14-day study consistency. No synthetic scores are generated.',
  };
}
