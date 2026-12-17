import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import {
  chatConversations,
  flashcards,
  learningGoals,
  learningProgress,
  notifications,
  profiles,
  quizAttempts,
  retentionRecords,
  revisionSchedule,
  studentNotes,
  studySessions,
  subjects,
} from '../../../src/db/schema.ts';
import { requireAuth, type AuthRequest } from '../../../src/middleware/auth.ts';
import {
  evaluateRetentionRecord,
  RETENTION_MODEL_DISCLAIMER,
  updateRetentionAfterReview,
} from '../services/retention.ts';
import { buildLearningPredictions } from '../services/prediction.ts';
import { generateRoadmapMilestones } from '../services/gemini.ts';

export const learningRouter = Router();

const subjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().max(32).optional().default(''),
  description: z.string().trim().max(400).optional().default(''),
  difficulty: z.enum(['beginner', 'intermediate', 'advanced']).optional().default('intermediate'),
  targetHours: z.number().min(1).max(500).optional().default(10),
});

const goalSchema = z.object({
  title: z.string().trim().min(1).max(120),
  goalType: z.enum(['metric', 'roadmap']).optional().default('metric'),
  subjectId: z.number().int().positive().nullable().optional(),
  currentValue: z.number().int().min(0).max(10000).optional().default(0),
  targetValue: z.number().int().min(1).max(10000).optional().default(5),
  unit: z.string().trim().max(24).optional().default('concepts'),
  targetDays: z.number().int().min(3).max(365).optional().default(30),
  learningTarget: z.string().trim().max(180).optional().default('Core Mastery & Practice'),
  status: z.enum(['in_progress', 'completed', 'paused']).optional().default('in_progress'),
  currentLevelIdx: z.number().int().min(0).max(50).optional().default(0),
  generateMilestones: z.boolean().optional().default(false),
  milestones: z
    .array(
      z.object({
        num: z.string(),
        topic: z.string(),
        objectives: z.string(),
        concepts: z.array(z.string()),
        estTime: z.string(),
        completed: z.boolean().optional(),
      }),
    )
    .optional(),
});

const goalUpdateSchema = goalSchema.partial();

const sessionSchema = z.object({
  subjectId: z.number().int().positive().nullable().optional(),
  subjectName: z.string().trim().min(1).max(120).optional().default('General'),
  topic: z.string().trim().min(1).max(160),
  durationMinutes: z.number().int().min(1).max(600),
  focusScore: z.number().int().min(10).max(100).optional().default(80),
  notes: z.string().trim().max(1000).optional().default(''),
  sessionDate: z.string().trim().max(32).optional(),
});

const reviewSchema = z.object({
  scorePercent: z.number().min(0).max(100).optional().default(85),
  durationMinutes: z.number().int().min(1).max(240).optional().default(20),
});

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function computeUpdatedStreak(userId: number, sessionDateStr: string): Promise<number> {
  const rows = await db
    .select({ studyStreak: profiles.studyStreak, lastActiveDate: profiles.lastActiveDate })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);
  if (rows.length === 0) return 1;
  const { studyStreak, lastActiveDate } = rows[0];
  const today = sessionDateStr.slice(0, 10);
  if (!lastActiveDate) {
    await db
      .update(profiles)
      .set({ studyStreak: 1, lastActiveDate: today, updatedAt: new Date() })
      .where(eq(profiles.id, userId));
    return 1;
  }
  if (lastActiveDate === today) return Math.max(1, studyStreak);

  const prevMs = new Date(lastActiveDate + 'T00:00:00Z').getTime();
  const curMs = new Date(today + 'T00:00:00Z').getTime();
  const diffDays = Math.round((curMs - prevMs) / 86400000);
  const nextStreak = diffDays === 1 ? studyStreak + 1 : diffDays > 1 ? 1 : studyStreak;
  await db
    .update(profiles)
    .set({ studyStreak: nextStreak, lastActiveDate: today, updatedAt: new Date() })
    .where(eq(profiles.id, userId));
  return nextStreak;
}

// GET /api/student/dashboard
learningRouter.get('/student/dashboard', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const [
      profileRows,
      subjectRows,
      goalRows,
      sessionRows,
      quizRows,
      retentionRows,
      revisionRows,
      flashcardRows,
      noteRows,
      notificationRows,
    ] = await Promise.all([
      db.select().from(profiles).where(eq(profiles.id, userId)).limit(1),
      db.select().from(subjects).where(eq(subjects.userId, userId)).orderBy(desc(subjects.createdAt)),
      db.select().from(learningGoals).where(eq(learningGoals.userId, userId)).orderBy(desc(learningGoals.updatedAt)),
      db.select().from(studySessions).where(eq(studySessions.userId, userId)).orderBy(desc(studySessions.createdAt)).limit(50),
      db.select().from(quizAttempts).where(eq(quizAttempts.userId, userId)).orderBy(desc(quizAttempts.createdAt)).limit(30),
      db.select().from(retentionRecords).where(eq(retentionRecords.userId, userId)).orderBy(desc(retentionRecords.updatedAt)),
      db.select().from(revisionSchedule).where(eq(revisionSchedule.userId, userId)).orderBy(revisionSchedule.scheduledFor),
      db.select({ id: flashcards.id }).from(flashcards).where(eq(flashcards.userId, userId)),
      db.select({ id: studentNotes.id }).from(studentNotes).where(eq(studentNotes.userId, userId)),
      db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt)).limit(10),
    ]);

    const now = new Date();
    const evaluatedRetention = retentionRows.map((r) => ({
      ...r,
      evaluation: evaluateRetentionRecord(r, now),
    }));

    const avgRetention =
      evaluatedRetention.length > 0
        ? Math.round(
            (evaluatedRetention.reduce((sum, r) => sum + r.evaluation.currentRetention, 0) /
              evaluatedRetention.length) *
              10,
          ) / 10
        : null;

    const completedQuizzes = quizRows.filter((q) => q.status === 'completed');
    const avgQuizScore =
      completedQuizzes.length > 0
        ? Math.round(
            (completedQuizzes.reduce((sum, q) => sum + q.scorePercent, 0) / completedQuizzes.length) * 10,
          ) / 10
        : null;

    const totalStudyMinutes = sessionRows.reduce((sum, s) => sum + s.durationMinutes, 0);
    const pendingRevisions = revisionRows.filter((r) => r.status === 'pending');

    const predictions = buildLearningPredictions({
      sessions: sessionRows,
      quizzes: quizRows,
      retentions: retentionRows,
      goals: goalRows,
      studyStreak: profileRows[0]?.studyStreak ?? 0,
      now,
    });

    res.json({
      profile: profileRows[0]
        ? {
            id: profileRows[0].id,
            fullName: profileRows[0].fullName,
            email: profileRows[0].email,
            college: profileRows[0].college,
            course: profileRows[0].course,
            yearOfStudy: profileRows[0].yearOfStudy,
            studyStreak: profileRows[0].studyStreak,
            settings: profileRows[0].settings,
          }
        : null,
      metrics: {
        totalStudyMinutes,
        sessionsCount: sessionRows.length,
        subjectsCount: subjectRows.length,
        activeGoalsCount: goalRows.filter((g) => g.status !== 'completed').length,
        completedQuizzesCount: completedQuizzes.length,
        averageQuizScore: avgQuizScore,
        averageRetentionPercent: avgRetention,
        pendingRevisionsCount: pendingRevisions.length,
        flashcardsCount: flashcardRows.length,
        notesCount: noteRows.length,
        studyStreak: profileRows[0]?.studyStreak ?? 0,
      },
      upcomingRevisions: pendingRevisions.slice(0, 6),
      recentSessions: sessionRows.slice(0, 8),
      recentQuizzes: completedQuizzes.slice(0, 6),
      retentionSummary: evaluatedRetention.slice(0, 6),
      predictions,
      notifications: notificationRows,
      retentionDisclaimer: RETENTION_MODEL_DISCLAIMER,
    });
  } catch (error) {
    console.error('Dashboard fetch failed:', error);
    res.status(500).json({ error: 'Failed to load student dashboard.' });
  }
});

// GET /api/student/progress
learningRouter.get('/student/progress', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const [progressRows, sessionRows, quizRows] = await Promise.all([
      db.select().from(learningProgress).where(eq(learningProgress.userId, userId)).orderBy(desc(learningProgress.updatedAt)),
      db.select().from(studySessions).where(eq(studySessions.userId, userId)).orderBy(desc(studySessions.createdAt)).limit(60),
      db.select().from(quizAttempts).where(eq(quizAttempts.userId, userId)).orderBy(desc(quizAttempts.createdAt)).limit(30),
    ]);

    // Build 7-day weekly study report from real sessions
    const weeklyDays: Array<{ date: string; minutes: number; sessions: number }> = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400000);
      const iso = d.toISOString().slice(0, 10);
      const matching = sessionRows.filter((s) => s.sessionDate.slice(0, 10) === iso);
      weeklyDays.push({
        date: iso,
        minutes: matching.reduce((sum, s) => sum + s.durationMinutes, 0),
        sessions: matching.length,
      });
    }

    res.json({
      progress: progressRows,
      weeklyReport: weeklyDays,
      recentQuizzes: quizRows.filter((q) => q.status === 'completed').slice(0, 10),
    });
  } catch (error) {
    console.error('Progress fetch failed:', error);
    res.status(500).json({ error: 'Failed to load learning progress.' });
  }
});

// GET /api/student/history
learningRouter.get('/student/history', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const [sessions, quizzes, conversations] = await Promise.all([
      db.select().from(studySessions).where(eq(studySessions.userId, userId)).orderBy(desc(studySessions.createdAt)).limit(25),
      db.select().from(quizAttempts).where(eq(quizAttempts.userId, userId)).orderBy(desc(quizAttempts.createdAt)).limit(25),
      db.select().from(chatConversations).where(eq(chatConversations.userId, userId)).orderBy(desc(chatConversations.updatedAt)).limit(25),
    ]);
    res.json({ sessions, quizzes, conversations });
  } catch (error) {
    console.error('History fetch failed:', error);
    res.status(500).json({ error: 'Failed to load activity history.' });
  }
});

// SUBJECTS CRUD
learningRouter.get('/subjects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(subjects)
      .where(eq(subjects.userId, req.profile!.id))
      .orderBy(desc(subjects.createdAt));
    res.json({ subjects: rows });
  } catch (error) {
    console.error('Get subjects failed:', error);
    res.status(500).json({ error: 'Failed to load subjects.' });
  }
});

learningRouter.post('/subjects', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = subjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid subject payload' });
      return;
    }
    const [created] = await db
      .insert(subjects)
      .values({ ...parsed.data, userId: req.profile!.id })
      .returning();
    res.status(201).json({ subject: created });
  } catch (error) {
    console.error('Create subject failed:', error);
    res.status(500).json({ error: 'Failed to create subject.' });
  }
});

learningRouter.put('/subjects/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid subject ID' });
      return;
    }
    const parsed = subjectSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid subject update' });
      return;
    }
    const updated = await db
      .update(subjects)
      .set(parsed.data)
      .where(and(eq(subjects.id, id), eq(subjects.userId, req.profile!.id)))
      .returning();
    if (updated.length === 0) {
      res.status(404).json({ error: 'Subject not found.' });
      return;
    }
    res.json({ subject: updated[0] });
  } catch (error) {
    console.error('Update subject failed:', error);
    res.status(500).json({ error: 'Failed to update subject.' });
  }
});

learningRouter.delete('/subjects/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid subject ID' });
      return;
    }
    const deleted = await db
      .delete(subjects)
      .where(and(eq(subjects.id, id), eq(subjects.userId, req.profile!.id)))
      .returning({ id: subjects.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Subject not found.' });
      return;
    }
    res.json({ deletedId: id });
  } catch (error) {
    console.error('Delete subject failed:', error);
    res.status(500).json({ error: 'Failed to delete subject.' });
  }
});

// GOALS CRUD (both Metric Goals Overlay + Cosmic Roadmap)
learningRouter.get('/goals', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(learningGoals)
      .where(eq(learningGoals.userId, req.profile!.id))
      .orderBy(desc(learningGoals.updatedAt));
    res.json({ goals: rows });
  } catch (error) {
    console.error('Get goals failed:', error);
    res.status(500).json({ error: 'Failed to load goals.' });
  }
});

learningRouter.post('/goals', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = goalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid goal payload' });
      return;
    }
    const data = parsed.data;
    let milestones = data.milestones ?? [];
    if (data.goalType === 'roadmap' && (data.generateMilestones || milestones.length === 0)) {
      milestones = await generateRoadmapMilestones({
        goal: data.title,
        days: data.targetDays,
        learningTarget: data.learningTarget,
      });
    }

    const computedTarget =
      data.goalType === 'roadmap' && milestones.length > 0 ? milestones.length : data.targetValue;
    const status =
      data.currentValue >= computedTarget ||
      (data.goalType === 'roadmap' && milestones.length > 0 && data.currentLevelIdx >= milestones.length)
        ? 'completed'
        : data.status;

    const [created] = await db
      .insert(learningGoals)
      .values({
        userId: req.profile!.id,
        subjectId: data.subjectId ?? null,
        title: data.title,
        goalType: data.goalType,
        currentValue: data.currentValue,
        targetValue: computedTarget,
        unit: data.goalType === 'roadmap' ? 'levels' : data.unit,
        targetDays: data.targetDays,
        learningTarget: data.learningTarget,
        status,
        currentLevelIdx: data.currentLevelIdx,
        milestones,
      })
      .returning();
    res.status(201).json({ goal: created });
  } catch (error) {
    console.error('Create goal failed:', error);
    res.status(500).json({ error: 'Failed to create goal.' });
  }
});

learningRouter.put('/goals/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid goal ID' });
      return;
    }
    const parsed = goalUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid goal update' });
      return;
    }
    const existing = await db
      .select()
      .from(learningGoals)
      .where(and(eq(learningGoals.id, id), eq(learningGoals.userId, req.profile!.id)))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ error: 'Goal not found.' });
      return;
    }

    const prev = existing[0];
    const patch = parsed.data;
    const nextCurrent = patch.currentValue ?? prev.currentValue;
    const nextTarget = patch.targetValue ?? prev.targetValue;
    const nextLevel = patch.currentLevelIdx ?? prev.currentLevelIdx;
    const nextMilestones = patch.milestones ?? prev.milestones;
    const nextStatus =
      patch.status ??
      (prev.goalType === 'roadmap'
        ? nextMilestones.length > 0 && nextLevel >= nextMilestones.length
          ? 'completed'
          : 'in_progress'
        : nextCurrent >= nextTarget
          ? 'completed'
          : 'in_progress');

    const [updated] = await db
      .update(learningGoals)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.currentValue !== undefined ? { currentValue: patch.currentValue } : {}),
        ...(patch.targetValue !== undefined ? { targetValue: patch.targetValue } : {}),
        ...(patch.unit !== undefined ? { unit: patch.unit } : {}),
        ...(patch.targetDays !== undefined ? { targetDays: patch.targetDays } : {}),
        ...(patch.learningTarget !== undefined ? { learningTarget: patch.learningTarget } : {}),
        ...(patch.currentLevelIdx !== undefined ? { currentLevelIdx: patch.currentLevelIdx } : {}),
        ...(patch.milestones !== undefined ? { milestones: patch.milestones } : {}),
        status: nextStatus,
        updatedAt: new Date(),
      })
      .where(and(eq(learningGoals.id, id), eq(learningGoals.userId, req.profile!.id)))
      .returning();

    res.json({ goal: updated });
  } catch (error) {
    console.error('Update goal failed:', error);
    res.status(500).json({ error: 'Failed to update goal.' });
  }
});

learningRouter.delete('/goals/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid goal ID' });
      return;
    }
    const deleted = await db
      .delete(learningGoals)
      .where(and(eq(learningGoals.id, id), eq(learningGoals.userId, req.profile!.id)))
      .returning({ id: learningGoals.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Goal not found.' });
      return;
    }
    res.json({ deletedId: id });
  } catch (error) {
    console.error('Delete goal failed:', error);
    res.status(500).json({ error: 'Failed to delete goal.' });
  }
});

// STUDY SESSIONS
learningRouter.get('/study-sessions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(studySessions)
      .where(eq(studySessions.userId, req.profile!.id))
      .orderBy(desc(studySessions.createdAt))
      .limit(50);
    res.json({ sessions: rows });
  } catch (error) {
    console.error('Get study sessions failed:', error);
    res.status(500).json({ error: 'Failed to load study sessions.' });
  }
});

learningRouter.post('/study-sessions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = sessionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid study session payload' });
      return;
    }
    const data = parsed.data;
    const userId = req.profile!.id;
    const now = new Date();
    const sessionDate = data.sessionDate || now.toISOString().slice(0, 10);

    const [session] = await db
      .insert(studySessions)
      .values({
        userId,
        subjectId: data.subjectId ?? null,
        subjectName: data.subjectName,
        topic: data.topic,
        durationMinutes: data.durationMinutes,
        focusScore: data.focusScore,
        notes: data.notes,
        sessionDate,
      })
      .returning();

    // Update streak
    const studyStreak = await computeUpdatedStreak(userId, sessionDate);

    // Upsert learning_progress for this topic
    const existingProgress = await db
      .select()
      .from(learningProgress)
      .where(and(eq(learningProgress.userId, userId), eq(learningProgress.topic, data.topic)))
      .limit(1);

    if (existingProgress.length > 0) {
      const prev = existingProgress[0];
      const nextSessions = prev.sessionsCount + 1;
      const nextMinutes = prev.totalMinutes + data.durationMinutes;
      const nextMastery = Math.min(100, Math.round(prev.masteryPercent + Math.min(12, data.durationMinutes / 5)));
      await db
        .update(learningProgress)
        .set({
          totalMinutes: nextMinutes,
          sessionsCount: nextSessions,
          masteryPercent: nextMastery,
          lastStudiedAt: now,
          updatedAt: now,
        })
        .where(eq(learningProgress.id, prev.id));
    } else {
      await db.insert(learningProgress).values({
        userId,
        subjectId: data.subjectId ?? null,
        subjectName: data.subjectName,
        topic: data.topic,
        masteryPercent: Math.min(85, Math.max(25, Math.round(data.focusScore * 0.7))),
        totalMinutes: data.durationMinutes,
        sessionsCount: 1,
        quizzesTaken: 0,
        averageScore: 0,
        lastStudiedAt: now,
        updatedAt: now,
      });
    }

    // Update or create retention record for this topic using Ebbinghaus model
    const existingRetention = await db
      .select()
      .from(retentionRecords)
      .where(and(eq(retentionRecords.userId, userId), eq(retentionRecords.topic, data.topic)))
      .limit(1);

    const updatedRet = updateRetentionAfterReview(
      existingRetention[0] ?? null,
      data.focusScore,
      data.durationMinutes,
      now,
    );

    let retentionRecordId: number;
    if (existingRetention.length > 0) {
      const [row] = await db
        .update(retentionRecords)
        .set({
          initialRetention: updatedRet.initialRetention,
          stabilityDays: updatedRet.stabilityDays,
          reviewCount: updatedRet.reviewCount,
          lastScore: data.focusScore,
          lastReviewedAt: now,
          nextReviewAt: updatedRet.nextReviewAt,
          updatedAt: now,
        })
        .where(eq(retentionRecords.id, existingRetention[0].id))
        .returning();
      retentionRecordId = row.id;
    } else {
      const [row] = await db
        .insert(retentionRecords)
        .values({
          userId,
          subjectId: data.subjectId ?? null,
          subjectName: data.subjectName,
          topic: data.topic,
          initialRetention: updatedRet.initialRetention,
          stabilityDays: updatedRet.stabilityDays,
          reviewCount: updatedRet.reviewCount,
          lastScore: data.focusScore,
          lastReviewedAt: now,
          nextReviewAt: updatedRet.nextReviewAt,
        })
        .returning();
      retentionRecordId = row.id;
    }

    // Add scheduled revision reminder
    await db.insert(revisionSchedule).values({
      userId,
      subjectId: data.subjectId ?? null,
      retentionRecordId,
      subjectName: data.subjectName,
      topic: data.topic,
      scheduledFor: updatedRet.nextReviewAt,
      priority: updatedRet.priority,
      status: 'pending',
    });

    res.status(201).json({
      session,
      studyStreak,
      retentionUpdate: updatedRet,
    });
  } catch (error) {
    console.error('Create study session failed:', error);
    res.status(500).json({ error: 'Failed to log study session.' });
  }
});

// RETENTION
learningRouter.get('/retention', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(retentionRecords)
      .where(eq(retentionRecords.userId, req.profile!.id))
      .orderBy(desc(retentionRecords.updatedAt));

    const now = new Date();
    const records = rows.map((r) => ({
      ...r,
      evaluation: evaluateRetentionRecord(r, now),
    }));

    const averageRetention =
      records.length > 0
        ? Math.round(
            (records.reduce((s, r) => s + r.evaluation.currentRetention, 0) / records.length) * 10,
          ) / 10
        : null;

    res.json({
      formula: 'R(t) = R₀ × e^(-t/S)',
      disclaimer: RETENTION_MODEL_DISCLAIMER,
      averageRetention,
      records,
    });
  } catch (error) {
    console.error('Get retention failed:', error);
    res.status(500).json({ error: 'Failed to compute retention scores.' });
  }
});

learningRouter.post('/retention/:id/review', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid retention record ID' });
      return;
    }
    const parsed = reviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid review score' });
      return;
    }
    const existing = await db
      .select()
      .from(retentionRecords)
      .where(and(eq(retentionRecords.id, id), eq(retentionRecords.userId, req.profile!.id)))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ error: 'Retention topic not found.' });
      return;
    }

    const now = new Date();
    const next = updateRetentionAfterReview(
      existing[0],
      parsed.data.scorePercent,
      parsed.data.durationMinutes,
      now,
    );

    const [updated] = await db
      .update(retentionRecords)
      .set({
        initialRetention: next.initialRetention,
        stabilityDays: next.stabilityDays,
        reviewCount: next.reviewCount,
        lastScore: parsed.data.scorePercent,
        lastReviewedAt: now,
        nextReviewAt: next.nextReviewAt,
        updatedAt: now,
      })
      .where(eq(retentionRecords.id, id))
      .returning();

    res.json({
      record: {
        ...updated,
        evaluation: evaluateRetentionRecord(updated, now),
      },
    });
  } catch (error) {
    console.error('Retention review failed:', error);
    res.status(500).json({ error: 'Failed to record revision review.' });
  }
});

// PREDICTIONS
learningRouter.get('/predictions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const [profileRows, sessionRows, quizRows, retentionRows, goalRows] = await Promise.all([
      db.select({ studyStreak: profiles.studyStreak }).from(profiles).where(eq(profiles.id, userId)).limit(1),
      db.select().from(studySessions).where(eq(studySessions.userId, userId)).orderBy(desc(studySessions.createdAt)).limit(60),
      db.select().from(quizAttempts).where(eq(quizAttempts.userId, userId)).orderBy(desc(quizAttempts.createdAt)).limit(40),
      db.select().from(retentionRecords).where(eq(retentionRecords.userId, userId)),
      db.select().from(learningGoals).where(eq(learningGoals.userId, userId)),
    ]);

    const result = buildLearningPredictions({
      sessions: sessionRows,
      quizzes: quizRows,
      retentions: retentionRows,
      goals: goalRows,
      studyStreak: profileRows[0]?.studyStreak ?? 0,
    });

    res.json(result);
  } catch (error) {
    console.error('Get predictions failed:', error);
    res.status(500).json({ error: 'Failed to calculate learning predictions.' });
  }
});
