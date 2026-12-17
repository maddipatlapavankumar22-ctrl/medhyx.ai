import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import { goalAssignments, learningGoals } from '../../../src/db/schema.ts';
import { requireAuth, type AuthRequest } from '../../../src/middleware/auth.ts';
import {
  applyAdaptiveReplanning,
  buildFinalReadinessReport,
  buildPlanFromTopics,
  calculateDaysFromExamDate,
  compressBehindSchedulePlan,
  computeCurrentDayNumber,
  computeFinalLevelQuestionCounts,
  DEFAULT_PASS_MARK_PERCENT,
  evaluateAssignmentResult,
  normalizeTopicKey,
  QUESTIONS_PER_LEVEL_TOPIC,
  type AssignmentQuestionItem,
  type GoalPlannerState,
  type PlannerLevel,
} from '../services/goalPlannerEngine.ts';
import {
  generateQuestionsForTopics,
  researchGoalSyllabus,
} from '../services/goalResearchAndQuiz.ts';

export const goalPlannerRouter = Router();

const generatePlanSchema = z.object({
  goalCategory: z.string().trim().min(1).max(60).optional().default('Custom'),
  goalName: z.string().trim().min(2).max(120),
  variant: z.string().trim().max(120).optional().default(''),
  days: z.number().int().min(3).max(365).optional(),
  examDate: z.string().trim().max(32).optional(),
  studyHoursPerDay: z.number().min(0.5).max(16).optional().default(3),
  knowledgeLevel: z.enum(['beginner', 'intermediate', 'advanced']).optional().default('intermediate'),
  confirmSwitch: z.boolean().optional().default(false),
});

const startAssignmentSchema = z.object({
  forceRetake: z.boolean().optional().default(false),
});

const progressSchema = z.object({
  answers: z.record(z.string(), z.number().int().min(0).max(3)).optional().default({}),
  currentSitting: z.number().int().min(0).max(100).optional(),
});

const submitSchema = z.object({
  answers: z.record(z.string(), z.number().int().min(0).max(3)).optional().default({}),
});

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function sanitizeQuestionsForClient(questions: AssignmentQuestionItem[]) {
  return questions.map((q) => ({
    id: q.id,
    topicName: q.topicName,
    difficulty: q.difficulty,
    questionText: q.questionText,
    options: q.options,
    sittingIndex: q.sittingIndex ?? 0,
  }));
}

function ensurePlannerLevels(goal: typeof learningGoals.$inferSelect): PlannerLevel[] {
  return (goal.milestones || []).map((m, idx) => ({
    num: m.num || String(idx + 1).padStart(2, '0'),
    levelIndex: m.levelIndex ?? idx,
    topic: m.topic,
    objectives: m.objectives,
    concepts: m.concepts || [],
    estTime: m.estTime || `Level ${idx + 1}`,
    dayStart: m.dayStart ?? idx * 3 + 1,
    dayEnd: m.dayEnd ?? (idx + 1) * 3,
    topics:
      Array.isArray(m.topics) && m.topics.length > 0
        ? m.topics
        : [
            {
              topicName: m.topic,
              importanceWeightage: 7,
              importanceLabel: 'medium',
              estimatedHours: 4,
              prerequisites: [],
            },
          ],
    revisionSlots: m.revisionSlots ?? [],
    dailySchedule: m.dailySchedule ?? [],
    plannedHours: m.plannedHours ?? 4,
    capacityHours: m.capacityHours ?? 6,
    isFinalLevel: Boolean(m.isFinalLevel),
    completed: Boolean(m.completed),
    lastScorePercent: m.lastScorePercent ?? null,
  }));
}

// GET /api/planner/active
goalPlannerRouter.get('/active', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const roadmapRows = await db
      .select()
      .from(learningGoals)
      .where(and(eq(learningGoals.userId, userId), eq(learningGoals.goalType, 'roadmap')))
      .orderBy(desc(learningGoals.updatedAt));

    const activeGoal =
      roadmapRows.find((g) => g.status === 'in_progress') ?? roadmapRows[0] ?? null;

    const savedPlans = roadmapRows
      .filter((g) => !activeGoal || g.id !== activeGoal.id)
      .map((g) => ({
        id: g.id,
        title: g.title,
        targetDays: g.targetDays,
        status: g.status,
        currentLevelIdx: g.currentLevelIdx,
        totalLevels: g.milestones?.length ?? 0,
        updatedAt: g.updatedAt,
      }));

    if (!activeGoal) {
      res.json({ activeGoal: null, savedPlans, activeAssignment: null, lastEvaluation: null });
      return;
    }

    const [inProgressRows, latestCompletedRows] = await Promise.all([
      db
        .select()
        .from(goalAssignments)
        .where(
          and(
            eq(goalAssignments.userId, userId),
            eq(goalAssignments.goalId, activeGoal.id),
            eq(goalAssignments.status, 'in_progress'),
          ),
        )
        .orderBy(desc(goalAssignments.updatedAt))
        .limit(1),
      db
        .select()
        .from(goalAssignments)
        .where(
          and(
            eq(goalAssignments.userId, userId),
            eq(goalAssignments.goalId, activeGoal.id),
            eq(goalAssignments.levelIdx, activeGoal.currentLevelIdx),
            eq(goalAssignments.status, 'completed'),
          ),
        )
        .orderBy(desc(goalAssignments.updatedAt))
        .limit(1),
    ]);

    const inProgress = inProgressRows[0] ?? null;
    const levels = ensurePlannerLevels(activeGoal);
    const startDate = activeGoal.startDate || activeGoal.createdAt.toISOString().slice(0, 10);
    const currentDayNumber = computeCurrentDayNumber(startDate, activeGoal.targetDays);
    const currentLvl = levels[activeGoal.currentLevelIdx];
    const isBehindSchedule = Boolean(
      currentLvl && activeGoal.status === 'in_progress' && currentDayNumber > currentLvl.dayStart,
    );

    res.json({
      activeGoal,
      savedPlans,
      currentDayNumber,
      isBehindSchedule,
      activeAssignment: inProgress
        ? {
            id: inProgress.id,
            levelIdx: inProgress.levelIdx,
            isRetake: inProgress.isRetake,
            isFinalLevel: inProgress.isFinalLevel,
            currentSitting: inProgress.currentSitting,
            totalQuestions: inProgress.questions.length,
            attemptedCount: Object.keys(inProgress.answers || {}).length,
            answers: inProgress.answers,
            questions: sanitizeQuestionsForClient(inProgress.questions),
            priorPassedTopicScores: inProgress.priorPassedTopicScores,
          }
        : null,
      lastEvaluation: latestCompletedRows[0]?.evaluation ?? null,
    });
  } catch (error) {
    console.error('Get active planner failed:', error);
    res.status(500).json({ error: 'Failed to load goal planner.' });
  }
});

// POST /api/planner/generate
goalPlannerRouter.post('/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = generatePlanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid goal parameters.' });
      return;
    }

    const userId = req.profile!.id;
    const data = parsed.data;
    let totalDays = data.days ?? 30;

    if (data.examDate && data.examDate.trim()) {
      try {
        totalDays = calculateDaysFromExamDate(data.examDate.trim());
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid exam date.' });
        return;
      }
    }

    const displayTitle = data.variant
      ? `${data.goalName} — ${data.variant}`
      : data.goalName;

    // Check existing active roadmap for Goal Switch confirmation & preservation
    const existingRoadmaps = await db
      .select()
      .from(learningGoals)
      .where(and(eq(learningGoals.userId, userId), eq(learningGoals.goalType, 'roadmap')))
      .orderBy(desc(learningGoals.updatedAt));

    const activeExisting = existingRoadmaps.find((g) => g.status === 'in_progress');
    if (
      activeExisting &&
      !data.confirmSwitch &&
      activeExisting.title.toLowerCase() !== displayTitle.toLowerCase()
    ) {
      res.status(200).json({
        requiresSwitchConfirmation: true,
        existingGoal: {
          id: activeExisting.id,
          title: activeExisting.title,
          currentLevelIdx: activeExisting.currentLevelIdx,
          totalLevels: activeExisting.milestones?.length ?? 0,
        },
        message: `You already have an active roadmap for "${activeExisting.title}". Confirm to save it and create a new plan for "${displayTitle}".`,
      });
      return;
    }

    // Archive/pause old active plans instead of deleting them!
    if (activeExisting) {
      await db
        .update(learningGoals)
        .set({ status: 'paused', updatedAt: new Date() })
        .where(and(eq(learningGoals.userId, userId), eq(learningGoals.goalType, 'roadmap'), eq(learningGoals.status, 'in_progress')));
    }

    // Step 1: Research syllabus / curriculum online BEFORE planning levels
    const research = await researchGoalSyllabus({
      goalName: data.goalName,
      variant: data.variant,
      knowledgeLevel: data.knowledgeLevel,
      totalDays,
    });

    const todayIso = new Date().toISOString().slice(0, 10);
    const built = buildPlanFromTopics({
      goalName: data.goalName,
      variant: data.variant,
      totalDays,
      studyHoursPerDay: data.studyHoursPerDay,
      knowledgeLevel: data.knowledgeLevel,
      topics: research.topics,
      startDate: todayIso,
    });

    const plannerData: GoalPlannerState = {
      goalCategory: data.goalCategory,
      goalName: data.goalName,
      variant: data.variant,
      totalDays,
      examDate: data.examDate || null,
      startDate: todayIso,
      studyHoursPerDay: data.studyHoursPerDay,
      knowledgeLevel: data.knowledgeLevel,
      passMarkPercent: DEFAULT_PASS_MARK_PERCENT,
      searchVerified: research.searchVerified,
      searchNotice: research.searchNotice,
      searchCitations: research.citations,
      topicList: built.orderedTopics,
      perTopicScores: {},
      askedQuestionHashes: [],
      replanLogs: [],
      finalReadinessReport: null,
    };

    const [created] = await db
      .insert(learningGoals)
      .values({
        userId,
        title: displayTitle,
        goalType: 'roadmap',
        currentValue: 0,
        targetValue: built.levels.length,
        unit: 'levels',
        targetDays: totalDays,
        learningTarget: `${data.knowledgeLevel} · ${data.studyHoursPerDay}h/day`,
        status: 'in_progress',
        currentLevelIdx: 0,
        startDate: todayIso,
        milestones: built.levels,
        plannerData,
      })
      .returning();

    res.status(201).json({
      goal: created,
      learningDays: built.learningDays,
      revisionFinalDays: built.revisionFinalDays,
    });
  } catch (error) {
    console.error('Generate planner failed:', error);
    res.status(500).json({ error: 'Failed to generate goal plan.' });
  }
});

// POST /api/planner/restore/:goalId
goalPlannerRouter.post('/restore/:goalId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const goalId = parseId(req.params['goalId'] ?? '');
    if (!goalId) {
      res.status(400).json({ error: 'Invalid goal ID.' });
      return;
    }
    const userId = req.profile!.id;
    const rows = await db
      .select()
      .from(learningGoals)
      .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)))
      .limit(1);

    if (rows.length === 0) {
      res.status(404).json({ error: 'Saved goal plan not found.' });
      return;
    }

    await db
      .update(learningGoals)
      .set({ status: 'paused', updatedAt: new Date() })
      .where(and(eq(learningGoals.userId, userId), eq(learningGoals.goalType, 'roadmap'), eq(learningGoals.status, 'in_progress')));

    const target = rows[0];
    const nextStatus =
      target.currentLevelIdx >= (target.milestones?.length ?? 1) ? 'completed' : 'in_progress';

    const [restored] = await db
      .update(learningGoals)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)))
      .returning();

    res.json({ goal: restored });
  } catch (error) {
    console.error('Restore saved goal failed:', error);
    res.status(500).json({ error: 'Failed to restore saved goal.' });
  }
});

// POST /api/planner/:goalId/levels/:levelIdx/assignment/start
goalPlannerRouter.post(
  '/:goalId/levels/:levelIdx/assignment/start',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const goalId = parseId(req.params['goalId'] ?? '');
      const levelIdx = Number(req.params['levelIdx']);
      if (!goalId || !Number.isInteger(levelIdx) || levelIdx < 0) {
        res.status(400).json({ error: 'Invalid goal or level index.' });
        return;
      }

      const parsed = startAssignmentSchema.safeParse(req.body ?? {});
      const forceRetake = parsed.success ? parsed.data.forceRetake : false;
      const userId = req.profile!.id;

      const goalRows = await db
        .select()
        .from(learningGoals)
        .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)))
        .limit(1);
      if (goalRows.length === 0) {
        res.status(404).json({ error: 'Goal not found.' });
        return;
      }

      const goal = goalRows[0];
      const levels = ensurePlannerLevels(goal);
      if (levelIdx >= levels.length) {
        res.status(404).json({ error: 'Level not found.' });
        return;
      }
      if (levelIdx > goal.currentLevelIdx) {
        res.status(403).json({ error: 'Complete and pass previous levels before unlocking this level.' });
        return;
      }

      const level = levels[levelIdx];
      const plannerData: GoalPlannerState = goal.plannerData ?? {
        goalCategory: 'Custom',
        goalName: goal.title,
        variant: '',
        totalDays: goal.targetDays,
        startDate: goal.startDate || goal.createdAt.toISOString().slice(0, 10),
        studyHoursPerDay: 3,
        knowledgeLevel: 'intermediate',
        passMarkPercent: DEFAULT_PASS_MARK_PERCENT,
        searchVerified: false,
        searchNotice: 'Unverified syllabus.',
        searchCitations: [],
        topicList: level.topics,
        perTopicScores: {},
        askedQuestionHashes: [],
        replanLogs: [],
        finalReadinessReport: null,
      };

      // Resume existing in_progress assignment unless forceRetake requested
      if (!forceRetake) {
        const existingInProgress = await db
          .select()
          .from(goalAssignments)
          .where(
            and(
              eq(goalAssignments.userId, userId),
              eq(goalAssignments.goalId, goalId),
              eq(goalAssignments.levelIdx, levelIdx),
              eq(goalAssignments.status, 'in_progress'),
            ),
          )
          .orderBy(desc(goalAssignments.updatedAt))
          .limit(1);

        if (existingInProgress.length > 0) {
          const a = existingInProgress[0];
          res.json({
            resumed: true,
            assignment: {
              id: a.id,
              levelIdx: a.levelIdx,
              isRetake: a.isRetake,
              isFinalLevel: a.isFinalLevel,
              currentSitting: a.currentSitting,
              totalQuestions: a.questions.length,
              answers: a.answers,
              questions: sanitizeQuestionsForClient(a.questions),
              priorPassedTopicScores: a.priorPassedTopicScores,
              passMarkPercent: plannerData.passMarkPercent || DEFAULT_PASS_MARK_PERCENT,
            },
          });
          return;
        }
      }

      // Check prior completed failed attempt for selective retake (only failed topics!)
      const priorCompleted = await db
        .select()
        .from(goalAssignments)
        .where(
          and(
            eq(goalAssignments.userId, userId),
            eq(goalAssignments.goalId, goalId),
            eq(goalAssignments.levelIdx, levelIdx),
            eq(goalAssignments.status, 'completed'),
          ),
        )
        .orderBy(desc(goalAssignments.createdAt))
        .limit(5);

      const latestAttempt = priorCompleted[0];
      const priorPassedTopicScores: Record<
        string,
        { correctCount: number; totalCount: number; scorePercent: number }
      > = {};
      let isRetake = false;
      let topicsToGenerate = level.topics;

      if (latestAttempt?.evaluation && !latestAttempt.evaluation.ready && !level.isFinalLevel) {
        isRetake = true;
        for (const tr of latestAttempt.evaluation.topicResults) {
          if (tr.passed) {
            priorPassedTopicScores[normalizeTopicKey(tr.topicName)] = {
              correctCount: tr.correctCount,
              totalCount: tr.requiredCount,
              scorePercent: tr.scorePercent,
            };
          }
        }
        const failedSet = new Set(
          latestAttempt.evaluation.failedTopics.map((f) => normalizeTopicKey(f.topicName)),
        );
        const filtered = level.topics.filter((t) => failedSet.has(normalizeTopicKey(t.topicName)));
        if (filtered.length > 0) {
          topicsToGenerate = filtered;
        }
      }

      const topicCounts = level.isFinalLevel
        ? computeFinalLevelQuestionCounts(level.topics)
        : topicsToGenerate.map((topic) => ({ topic, count: QUESTIONS_PER_LEVEL_TOPIC }));

      const generated = await generateQuestionsForTopics({
        goalName: plannerData.goalName || goal.title,
        variant: plannerData.variant,
        knowledgeLevel: plannerData.knowledgeLevel,
        topicCounts,
        existingHashes: plannerData.askedQuestionHashes || [],
        seedOffset: priorCompleted.length,
      });

      const sittingSize = 15;
      const questionsWithSittings = generated.questions.map((q, idx) => ({
        ...q,
        sittingIndex: level.isFinalLevel ? Math.floor(idx / sittingSize) : 0,
      }));

      const nextHashes = Array.from(
        new Set([...(plannerData.askedQuestionHashes || []), ...generated.newHashes]),
      );
      await db
        .update(learningGoals)
        .set({
          plannerData: { ...plannerData, askedQuestionHashes: nextHashes },
          updatedAt: new Date(),
        })
        .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)));

      const [createdAssignment] = await db
        .insert(goalAssignments)
        .values({
          userId,
          goalId,
          levelIdx,
          isRetake,
          isFinalLevel: level.isFinalLevel,
          status: 'in_progress',
          questions: questionsWithSittings,
          answers: {},
          priorPassedTopicScores,
          currentSitting: 0,
        })
        .returning();

      res.status(201).json({
        resumed: false,
        assignment: {
          id: createdAssignment.id,
          levelIdx: createdAssignment.levelIdx,
          isRetake: createdAssignment.isRetake,
          isFinalLevel: createdAssignment.isFinalLevel,
          currentSitting: createdAssignment.currentSitting,
          totalQuestions: createdAssignment.questions.length,
          answers: createdAssignment.answers,
          questions: sanitizeQuestionsForClient(createdAssignment.questions),
          priorPassedTopicScores: createdAssignment.priorPassedTopicScores,
          passMarkPercent: plannerData.passMarkPercent || DEFAULT_PASS_MARK_PERCENT,
        },
      });
    } catch (error) {
      console.error('Start level assignment failed:', error);
      res.status(500).json({ error: 'Failed to prepare level assignment.' });
    }
  },
);

// PUT /api/planner/:goalId/levels/:levelIdx/assignment/:assignmentId/progress
goalPlannerRouter.put(
  '/:goalId/levels/:levelIdx/assignment/:assignmentId/progress',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const goalId = parseId(req.params['goalId'] ?? '');
      const assignmentId = parseId(req.params['assignmentId'] ?? '');
      if (!goalId || !assignmentId) {
        res.status(400).json({ error: 'Invalid IDs.' });
        return;
      }
      const parsed = progressSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid progress payload.' });
        return;
      }

      const userId = req.profile!.id;
      const rows = await db
        .select()
        .from(goalAssignments)
        .where(
          and(
            eq(goalAssignments.id, assignmentId),
            eq(goalAssignments.goalId, goalId),
            eq(goalAssignments.userId, userId),
          ),
        )
        .limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }

      const prev = rows[0];
      if (prev.status === 'completed') {
        res.json({ assignmentId: prev.id, savedCount: Object.keys(prev.answers).length });
        return;
      }

      const mergedAnswers = { ...(prev.answers || {}), ...(parsed.data.answers || {}) };
      const nextSitting = parsed.data.currentSitting ?? prev.currentSitting;

      await db
        .update(goalAssignments)
        .set({
          answers: mergedAnswers,
          currentSitting: nextSitting,
          updatedAt: new Date(),
        })
        .where(eq(goalAssignments.id, prev.id));

      res.json({
        assignmentId: prev.id,
        savedCount: Object.keys(mergedAnswers).length,
        currentSitting: nextSitting,
      });
    } catch (error) {
      console.error('Save assignment progress failed:', error);
      res.status(500).json({ error: 'Failed to save assignment progress.' });
    }
  },
);

// POST /api/planner/:goalId/levels/:levelIdx/assignment/:assignmentId/submit
goalPlannerRouter.post(
  '/:goalId/levels/:levelIdx/assignment/:assignmentId/submit',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const goalId = parseId(req.params['goalId'] ?? '');
      const levelIdx = Number(req.params['levelIdx']);
      const assignmentId = parseId(req.params['assignmentId'] ?? '');
      if (!goalId || !assignmentId || !Number.isInteger(levelIdx) || levelIdx < 0) {
        res.status(400).json({ error: 'Invalid submission parameters.' });
        return;
      }

      const parsed = submitSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid answers format.' });
        return;
      }

      const userId = req.profile!.id;
      const [goalRows, assignmentRows] = await Promise.all([
        db
          .select()
          .from(learningGoals)
          .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)))
          .limit(1),
        db
          .select()
          .from(goalAssignments)
          .where(
            and(
              eq(goalAssignments.id, assignmentId),
              eq(goalAssignments.goalId, goalId),
              eq(goalAssignments.levelIdx, levelIdx),
              eq(goalAssignments.userId, userId),
            ),
          )
          .limit(1),
      ]);

      if (goalRows.length === 0 || assignmentRows.length === 0) {
        res.status(404).json({ error: 'Goal or assignment not found.' });
        return;
      }

      const goal = goalRows[0];
      const assignment = assignmentRows[0];
      let levels = ensurePlannerLevels(goal);
      const level = levels[levelIdx];
      if (!level) {
        res.status(404).json({ error: 'Level not found.' });
        return;
      }

      const plannerData: GoalPlannerState = goal.plannerData ?? {
        goalCategory: 'Custom',
        goalName: goal.title,
        variant: '',
        totalDays: goal.targetDays,
        startDate: goal.startDate || goal.createdAt.toISOString().slice(0, 10),
        studyHoursPerDay: 3,
        knowledgeLevel: 'intermediate',
        passMarkPercent: DEFAULT_PASS_MARK_PERCENT,
        searchVerified: false,
        searchNotice: 'Unverified syllabus.',
        searchCitations: [],
        topicList: level.topics,
        perTopicScores: {},
        askedQuestionHashes: [],
        replanLogs: [],
        finalReadinessReport: null,
      };

      const mergedAnswers = { ...(assignment.answers || {}), ...(parsed.data.answers || {}) };
      const evaluation = evaluateAssignmentResult({
        level,
        questions: assignment.questions,
        answersByQuestionId: mergedAnswers,
        priorPassedTopicScores: assignment.priorPassedTopicScores,
        passMarkPercent: plannerData.passMarkPercent || DEFAULT_PASS_MARK_PERCENT,
      });

      if (!evaluation.allAttempted) {
        await db
          .update(goalAssignments)
          .set({ answers: mergedAnswers, updatedAt: new Date() })
          .where(eq(goalAssignments.id, assignment.id));
        res.status(400).json({
          error: evaluation.assistantSummary,
          evaluation,
        });
        return;
      }

      // Mark assignment completed with full evaluation
      await db
        .update(goalAssignments)
        .set({
          answers: mergedAnswers,
          status: 'completed',
          evaluation,
          updatedAt: new Date(),
        })
        .where(eq(goalAssignments.id, assignment.id));

      // Update perTopicScores in plannerData
      const updatedScores = { ...(plannerData.perTopicScores || {}) };
      const nowIso = new Date().toISOString();
      for (const tr of evaluation.topicResults) {
        const key = normalizeTopicKey(tr.topicName);
        const prev = updatedScores[key];
        updatedScores[key] = {
          scorePercent: tr.scorePercent,
          correctCount: tr.correctCount,
          totalCount: tr.requiredCount,
          passed: tr.passed,
          isWeak: tr.isWeak,
          attempts: (prev?.attempts ?? 0) + (tr.preservedFromPrior ? 0 : 1),
          updatedAt: nowIso,
        };
      }

      levels[levelIdx].lastScorePercent = evaluation.overallPercent;

      // Adaptive Replanning for weak topics (< 60%) on non-final levels
      let newReplanMessages: GoalPlannerState['replanLogs'] = [];
      if (!level.isFinalLevel && evaluation.weakTopics.length > 0 && evaluation.ready) {
        // Avoid duplicating slots for the exact same (sourceLevelIdx, topicName)
        const existingTopicsLogged = new Set(
          (plannerData.replanLogs || []).map((log) => normalizeTopicKey(log.topicName)),
        );
        const freshWeakTopics = evaluation.weakTopics.filter(
          (w) => !existingTopicsLogged.has(normalizeTopicKey(w.topicName)),
        );
        if (freshWeakTopics.length > 0) {
          const replanned = applyAdaptiveReplanning({
            levels,
            completedLevelIdx: levelIdx,
            weakTopicResults: freshWeakTopics,
            allTopics: plannerData.topicList,
            totalDays: plannerData.totalDays,
            studyHoursPerDay: plannerData.studyHoursPerDay,
          });
          levels = replanned.levels;
          newReplanMessages = replanned.messages;
        }
      }

      let nextLevelIdx = goal.currentLevelIdx;
      let nextStatus = goal.status;
      let finalReadinessReport = plannerData.finalReadinessReport;

      if (evaluation.ready) {
        levels[levelIdx].completed = true;
        if (levelIdx === goal.currentLevelIdx) {
          nextLevelIdx = Math.min(levels.length, goal.currentLevelIdx + 1);
        }
        if (nextLevelIdx >= levels.length) {
          nextStatus = 'completed';
        }
      }

      if (level.isFinalLevel) {
        const currentDay = computeCurrentDayNumber(
          plannerData.startDate,
          plannerData.totalDays,
        );
        finalReadinessReport = buildFinalReadinessReport({
          evaluation,
          allTopics: plannerData.topicList,
          currentDayNumber: currentDay,
          totalDays: plannerData.totalDays,
          studyHoursPerDay: plannerData.studyHoursPerDay,
        });
        if (evaluation.ready) {
          nextLevelIdx = levels.length;
          nextStatus = 'completed';
        }
      }

      const nextPlannerData: GoalPlannerState = {
        ...plannerData,
        perTopicScores: updatedScores,
        replanLogs: [...(plannerData.replanLogs || []), ...newReplanMessages],
        finalReadinessReport,
      };

      const [updatedGoal] = await db
        .update(learningGoals)
        .set({
          currentLevelIdx: nextLevelIdx,
          currentValue: nextLevelIdx,
          status: nextStatus,
          milestones: levels,
          plannerData: nextPlannerData,
          updatedAt: new Date(),
        })
        .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)))
        .returning();

      const reviewQuestions = assignment.questions.map((q) => ({
        id: q.id,
        topicName: q.topicName,
        difficulty: q.difficulty,
        questionText: q.questionText,
        options: q.options,
        selectedIndex: mergedAnswers[q.id] ?? -1,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
      }));

      res.json({
        evaluation,
        goal: updatedGoal,
        replanMessages: newReplanMessages,
        finalReadinessReport,
        reviewQuestions,
      });
    } catch (error) {
      console.error('Submit assignment failed:', error);
      res.status(500).json({ error: 'Failed to submit level assignment.' });
    }
  },
);

// POST /api/planner/:goalId/compress
goalPlannerRouter.post('/:goalId/compress', requireAuth, async (req: AuthRequest, res) => {
  try {
    const goalId = parseId(req.params['goalId'] ?? '');
    if (!goalId) {
      res.status(400).json({ error: 'Invalid goal ID.' });
      return;
    }
    const userId = req.profile!.id;
    const rows = await db
      .select()
      .from(learningGoals)
      .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)))
      .limit(1);
    if (rows.length === 0) {
      res.status(404).json({ error: 'Goal not found.' });
      return;
    }

    const goal = rows[0];
    const levels = ensurePlannerLevels(goal);
    const plannerData = goal.plannerData;
    const startDate = plannerData?.startDate || goal.startDate || goal.createdAt.toISOString().slice(0, 10);
    const currentDayNumber = computeCurrentDayNumber(startDate, goal.targetDays);

    const result = compressBehindSchedulePlan({
      levels,
      currentLevelIdx: goal.currentLevelIdx,
      currentDayNumber,
      totalDays: goal.targetDays,
      studyHoursPerDay: plannerData?.studyHoursPerDay ?? 3,
      allTopics: plannerData?.topicList ?? [],
    });

    if (!result.compressed) {
      res.json({ compressed: false, summary: result.summary, goal });
      return;
    }

    const [updated] = await db
      .update(learningGoals)
      .set({
        milestones: result.levels,
        updatedAt: new Date(),
      })
      .where(and(eq(learningGoals.id, goalId), eq(learningGoals.userId, userId)))
      .returning();

    res.json({ compressed: true, summary: result.summary, goal: updated });
  } catch (error) {
    console.error('Compress planner failed:', error);
    res.status(500).json({ error: 'Failed to compress remaining schedule.' });
  }
});
