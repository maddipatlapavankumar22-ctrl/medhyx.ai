import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import {
  learningProgress,
  notifications,
  quizAnswers,
  quizAttempts,
  quizQuestions,
  retentionRecords,
  revisionSchedule,
} from '../../../src/db/schema.ts';
import { requireAuth, type AuthRequest } from '../../../src/middleware/auth.ts';
import { generateQuizQuestions } from '../services/gemini.ts';
import { updateRetentionAfterReview } from '../services/retention.ts';

export const quizRouter = Router();

const generateSchema = z.object({
  subject: z.string().trim().min(1).max(120),
  topic: z.string().trim().min(1).max(160),
  difficulty: z.enum(['beginner', 'intermediate', 'advanced']).optional().default('intermediate'),
  count: z.number().int().min(3).max(10).optional().default(5),
  subjectId: z.number().int().positive().nullable().optional(),
});

const submitSchema = z.object({
  attemptId: z.number().int().positive(),
  answers: z
    .array(
      z.object({
        questionId: z.number().int().positive(),
        selectedIndex: z.number().int().min(0).max(3),
      }),
    )
    .min(1),
});

quizRouter.post('/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = generateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid quiz request' });
      return;
    }
    const data = parsed.data;
    const generated = await generateQuizQuestions({
      subject: data.subject,
      topic: data.topic,
      difficulty: data.difficulty,
      count: data.count,
    });

    const [attempt] = await db
      .insert(quizAttempts)
      .values({
        userId: req.profile!.id,
        subjectId: data.subjectId ?? null,
        subjectName: data.subject,
        topic: data.topic,
        difficulty: data.difficulty,
        totalQuestions: generated.length,
        status: 'in_progress',
      })
      .returning();

    const insertedQuestions = await db
      .insert(quizQuestions)
      .values(
        generated.map((q, idx) => ({
          attemptId: attempt.id,
          questionIndex: idx,
          questionText: q.questionText,
          options: q.options,
          correctIndex: q.correctIndex,
          explanation: q.explanation,
        })),
      )
      .returning();

    // Return questions WITHOUT correctIndex so grading remains server-authoritative
    res.status(201).json({
      attemptId: attempt.id,
      subject: attempt.subjectName,
      topic: attempt.topic,
      difficulty: attempt.difficulty,
      questions: insertedQuestions.map((q) => ({
        id: q.id,
        questionIndex: q.questionIndex,
        questionText: q.questionText,
        options: q.options,
      })),
    });
  } catch (error) {
    console.error('Quiz generation failed:', error);
    res.status(500).json({ error: 'Failed to generate adaptive quiz.' });
  }
});

quizRouter.post('/submit', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = submitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid quiz submission' });
      return;
    }
    const { attemptId, answers } = parsed.data;
    const userId = req.profile!.id;

    const attempts = await db
      .select()
      .from(quizAttempts)
      .where(and(eq(quizAttempts.id, attemptId), eq(quizAttempts.userId, userId)))
      .limit(1);
    if (attempts.length === 0) {
      res.status(404).json({ error: 'Quiz attempt not found.' });
      return;
    }
    const attempt = attempts[0];
    const questions = await db
      .select()
      .from(quizQuestions)
      .where(eq(quizQuestions.attemptId, attemptId))
      .orderBy(quizQuestions.questionIndex);

    const answerMap = new Map<number, number>();
    for (const a of answers) answerMap.set(a.questionId, a.selectedIndex);

    let correctCount = 0;
    const answerInserts: Array<{
      attemptId: number;
      questionId: number;
      selectedIndex: number;
      isCorrect: boolean;
    }> = [];

    const review = questions.map((q) => {
      const selected = answerMap.get(q.id) ?? -1;
      const isCorrect = selected === q.correctIndex;
      if (isCorrect) correctCount += 1;
      if (selected >= 0) {
        answerInserts.push({
          attemptId,
          questionId: q.id,
          selectedIndex: selected,
          isCorrect,
        });
      }
      return {
        questionId: q.id,
        questionText: q.questionText,
        options: q.options,
        selectedIndex: selected,
        correctIndex: q.correctIndex,
        isCorrect,
        explanation: q.explanation,
      };
    });

    const total = Math.max(1, questions.length);
    const scorePercent = Math.round((correctCount / total) * 1000) / 10;
    const now = new Date();

    if (answerInserts.length > 0) {
      await db.insert(quizAnswers).values(answerInserts);
    }

    await db
      .update(quizAttempts)
      .set({
        correctCount,
        scorePercent,
        status: 'completed',
        completedAt: now,
      })
      .where(eq(quizAttempts.id, attemptId));

    // Update learning_progress
    const existingProg = await db
      .select()
      .from(learningProgress)
      .where(and(eq(learningProgress.userId, userId), eq(learningProgress.topic, attempt.topic)))
      .limit(1);
    if (existingProg.length > 0) {
      const prev = existingProg[0];
      const nextCount = prev.quizzesTaken + 1;
      const nextAvg =
        Math.round(((prev.averageScore * prev.quizzesTaken + scorePercent) / nextCount) * 10) / 10;
      const nextMastery = Math.round(nextAvg * 0.65 + prev.masteryPercent * 0.35);
      await db
        .update(learningProgress)
        .set({
          quizzesTaken: nextCount,
          averageScore: nextAvg,
          masteryPercent: Math.min(100, nextMastery),
          lastStudiedAt: now,
          updatedAt: now,
        })
        .where(eq(learningProgress.id, prev.id));
    } else {
      await db.insert(learningProgress).values({
        userId,
        subjectId: attempt.subjectId,
        subjectName: attempt.subjectName,
        topic: attempt.topic,
        masteryPercent: scorePercent,
        totalMinutes: 15,
        sessionsCount: 1,
        quizzesTaken: 1,
        averageScore: scorePercent,
        lastStudiedAt: now,
        updatedAt: now,
      });
    }

    // Update retention_records + revision_schedule
    const existingRet = await db
      .select()
      .from(retentionRecords)
      .where(and(eq(retentionRecords.userId, userId), eq(retentionRecords.topic, attempt.topic)))
      .limit(1);
    const nextRet = updateRetentionAfterReview(existingRet[0] ?? null, scorePercent, 20, now);

    let retId: number;
    if (existingRet.length > 0) {
      const [row] = await db
        .update(retentionRecords)
        .set({
          initialRetention: nextRet.initialRetention,
          stabilityDays: nextRet.stabilityDays,
          reviewCount: nextRet.reviewCount,
          lastScore: scorePercent,
          lastReviewedAt: now,
          nextReviewAt: nextRet.nextReviewAt,
          updatedAt: now,
        })
        .where(eq(retentionRecords.id, existingRet[0].id))
        .returning();
      retId = row.id;
    } else {
      const [row] = await db
        .insert(retentionRecords)
        .values({
          userId,
          subjectId: attempt.subjectId,
          subjectName: attempt.subjectName,
          topic: attempt.topic,
          initialRetention: nextRet.initialRetention,
          stabilityDays: nextRet.stabilityDays,
          reviewCount: nextRet.reviewCount,
          lastScore: scorePercent,
          lastReviewedAt: now,
          nextReviewAt: nextRet.nextReviewAt,
        })
        .returning();
      retId = row.id;
    }

    await db.insert(revisionSchedule).values({
      userId,
      subjectId: attempt.subjectId,
      retentionRecordId: retId,
      subjectName: attempt.subjectName,
      topic: attempt.topic,
      scheduledFor: nextRet.nextReviewAt,
      priority: nextRet.priority,
      status: 'pending',
    });

    if (scorePercent < 70) {
      await db.insert(notifications).values({
        userId,
        type: 'weak_topic',
        title: `Revision Scheduled: ${attempt.topic}`,
        message: `You scored ${scorePercent}% on ${attempt.topic}. A high-priority spaced-repetition review has been scheduled.`,
      });
    }

    res.json({
      attemptId,
      subject: attempt.subjectName,
      topic: attempt.topic,
      difficulty: attempt.difficulty,
      totalQuestions: total,
      correctCount,
      scorePercent,
      wrongAnswersCount: total - correctCount,
      nextReviewAt: nextRet.nextReviewAt.toISOString(),
      review,
    });
  } catch (error) {
    console.error('Quiz submit failed:', error);
    res.status(500).json({ error: 'Failed to submit quiz.' });
  }
});

quizRouter.get('/history', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(quizAttempts)
      .where(eq(quizAttempts.userId, req.profile!.id))
      .orderBy(desc(quizAttempts.createdAt))
      .limit(30);
    res.json({ attempts: rows });
  } catch (error) {
    console.error('Quiz history failed:', error);
    res.status(500).json({ error: 'Failed to load quiz history.' });
  }
});
