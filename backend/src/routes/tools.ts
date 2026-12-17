import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import {
  flashcards,
  notifications,
  retentionRecords,
  revisionSchedule,
  studentNotes,
} from '../../../src/db/schema.ts';
import { requireAuth, type AuthRequest } from '../../../src/middleware/auth.ts';
import { generateFlashcardsFromTopic } from '../services/gemini.ts';
import { updateRetentionAfterReview } from '../services/retention.ts';

export const toolsRouter = Router();

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const revisionCreateSchema = z.object({
  subjectName: z.string().trim().min(1).max(120).optional().default('General'),
  topic: z.string().trim().min(1).max(160),
  scheduledFor: z.string().trim(),
  priority: z.enum(['high', 'medium', 'low']).optional().default('medium'),
});

const revisionUpdateSchema = z.object({
  status: z.enum(['pending', 'completed', 'skipped']),
  scorePercent: z.number().min(0).max(100).optional(),
});

const flashcardCreateSchema = z.object({
  subjectName: z.string().trim().min(1).max(120).optional().default('General'),
  topic: z.string().trim().min(1).max(160),
  front: z.string().trim().min(1).max(500),
  back: z.string().trim().min(1).max(1500),
  confidence: z.number().int().min(1).max(5).optional().default(3),
});

const flashcardGenerateSchema = z.object({
  subjectName: z.string().trim().min(1).max(120),
  topic: z.string().trim().min(1).max(160),
  count: z.number().int().min(3).max(8).optional().default(4),
});

const flashcardReviewSchema = z.object({
  confidence: z.number().int().min(1).max(5),
});

const noteSchema = z.object({
  subjectName: z.string().trim().min(1).max(120).optional().default('General'),
  title: z.string().trim().min(1).max(160),
  topic: z.string().trim().max(160).optional().default(''),
  content: z.string().trim().min(1).max(20000),
  tags: z.array(z.string().trim().max(40)).max(10).optional().default([]),
});

// REVISION SCHEDULER
toolsRouter.get('/revision', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(revisionSchedule)
      .where(eq(revisionSchedule.userId, req.profile!.id))
      .orderBy(revisionSchedule.scheduledFor);
    res.json({ schedule: rows });
  } catch (error) {
    console.error('Get revision schedule failed:', error);
    res.status(500).json({ error: 'Failed to load revision schedule.' });
  }
});

toolsRouter.post('/revision', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = revisionCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid revision entry' });
      return;
    }
    const dt = new Date(parsed.data.scheduledFor);
    if (Number.isNaN(dt.getTime())) {
      res.status(400).json({ error: 'Invalid scheduledFor date' });
      return;
    }
    const [created] = await db
      .insert(revisionSchedule)
      .values({
        userId: req.profile!.id,
        subjectName: parsed.data.subjectName,
        topic: parsed.data.topic,
        scheduledFor: dt,
        priority: parsed.data.priority,
        status: 'pending',
      })
      .returning();
    res.status(201).json({ item: created });
  } catch (error) {
    console.error('Create revision failed:', error);
    res.status(500).json({ error: 'Failed to schedule revision.' });
  }
});

toolsRouter.put('/revision/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid revision ID' });
      return;
    }
    const parsed = revisionUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid revision status' });
      return;
    }

    const existing = await db
      .select()
      .from(revisionSchedule)
      .where(and(eq(revisionSchedule.id, id), eq(revisionSchedule.userId, req.profile!.id)))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ error: 'Revision item not found.' });
      return;
    }

    const now = new Date();
    const [updated] = await db
      .update(revisionSchedule)
      .set({
        status: parsed.data.status,
        completedAt: parsed.data.status === 'completed' ? now : null,
      })
      .where(eq(revisionSchedule.id, id))
      .returning();

    // Boost linked retention record when marked completed
    if (parsed.data.status === 'completed' && existing[0].retentionRecordId) {
      const retRows = await db
        .select()
        .from(retentionRecords)
        .where(
          and(
            eq(retentionRecords.id, existing[0].retentionRecordId),
            eq(retentionRecords.userId, req.profile!.id),
          ),
        )
        .limit(1);
      if (retRows.length > 0) {
        const nextRet = updateRetentionAfterReview(retRows[0], parsed.data.scorePercent ?? 85, 20, now);
        await db
          .update(retentionRecords)
          .set({
            initialRetention: nextRet.initialRetention,
            stabilityDays: nextRet.stabilityDays,
            reviewCount: nextRet.reviewCount,
            lastScore: parsed.data.scorePercent ?? 85,
            lastReviewedAt: now,
            nextReviewAt: nextRet.nextReviewAt,
            updatedAt: now,
          })
          .where(eq(retentionRecords.id, retRows[0].id));
      }
    }

    res.json({ item: updated });
  } catch (error) {
    console.error('Update revision failed:', error);
    res.status(500).json({ error: 'Failed to update revision item.' });
  }
});

// FLASHCARDS
toolsRouter.get('/flashcards', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(flashcards)
      .where(eq(flashcards.userId, req.profile!.id))
      .orderBy(desc(flashcards.updatedAt));
    res.json({ flashcards: rows });
  } catch (error) {
    console.error('Get flashcards failed:', error);
    res.status(500).json({ error: 'Failed to load flashcards.' });
  }
});

toolsRouter.post('/flashcards', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = flashcardCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid flashcard' });
      return;
    }
    const [created] = await db
      .insert(flashcards)
      .values({ ...parsed.data, userId: req.profile!.id })
      .returning();
    res.status(201).json({ flashcard: created });
  } catch (error) {
    console.error('Create flashcard failed:', error);
    res.status(500).json({ error: 'Failed to create flashcard.' });
  }
});

toolsRouter.post('/flashcards/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = flashcardGenerateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid generation request' });
      return;
    }
    const generated = await generateFlashcardsFromTopic({
      subject: parsed.data.subjectName,
      topic: parsed.data.topic,
      count: parsed.data.count,
    });
    const inserted = await db
      .insert(flashcards)
      .values(
        generated.map((c) => ({
          userId: req.profile!.id,
          subjectName: parsed.data.subjectName,
          topic: parsed.data.topic,
          front: c.front,
          back: c.back,
          confidence: 3,
        })),
      )
      .returning();
    res.status(201).json({ flashcards: inserted });
  } catch (error) {
    console.error('Generate flashcards failed:', error);
    res.status(500).json({ error: 'Failed to generate AI flashcards.' });
  }
});

toolsRouter.put('/flashcards/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid flashcard ID' });
      return;
    }
    const parsed = flashcardReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Confidence must be between 1 and 5' });
      return;
    }
    const existing = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.id, id), eq(flashcards.userId, req.profile!.id)))
      .limit(1);
    if (existing.length === 0) {
      res.status(404).json({ error: 'Flashcard not found.' });
      return;
    }
    const daysAhead = [0.5, 1, 3, 7, 14][parsed.data.confidence - 1] ?? 3;
    const nextReviewAt = new Date(Date.now() + daysAhead * 86400000);
    const [updated] = await db
      .update(flashcards)
      .set({
        confidence: parsed.data.confidence,
        reviewCount: existing[0].reviewCount + 1,
        nextReviewAt,
        updatedAt: new Date(),
      })
      .where(eq(flashcards.id, id))
      .returning();
    res.json({ flashcard: updated });
  } catch (error) {
    console.error('Update flashcard failed:', error);
    res.status(500).json({ error: 'Failed to update flashcard.' });
  }
});

toolsRouter.delete('/flashcards/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid flashcard ID' });
      return;
    }
    const deleted = await db
      .delete(flashcards)
      .where(and(eq(flashcards.id, id), eq(flashcards.userId, req.profile!.id)))
      .returning({ id: flashcards.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Flashcard not found.' });
      return;
    }
    res.json({ deletedId: id });
  } catch (error) {
    console.error('Delete flashcard failed:', error);
    res.status(500).json({ error: 'Failed to delete flashcard.' });
  }
});

// SMART NOTES
toolsRouter.get('/notes', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(studentNotes)
      .where(eq(studentNotes.userId, req.profile!.id))
      .orderBy(desc(studentNotes.updatedAt));
    res.json({ notes: rows });
  } catch (error) {
    console.error('Get notes failed:', error);
    res.status(500).json({ error: 'Failed to load notes.' });
  }
});

toolsRouter.post('/notes', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = noteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid note payload' });
      return;
    }
    const [created] = await db
      .insert(studentNotes)
      .values({ ...parsed.data, userId: req.profile!.id })
      .returning();
    res.status(201).json({ note: created });
  } catch (error) {
    console.error('Create note failed:', error);
    res.status(500).json({ error: 'Failed to save note.' });
  }
});

toolsRouter.put('/notes/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid note ID' });
      return;
    }
    const parsed = noteSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid note update' });
      return;
    }
    const updated = await db
      .update(studentNotes)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(and(eq(studentNotes.id, id), eq(studentNotes.userId, req.profile!.id)))
      .returning();
    if (updated.length === 0) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    res.json({ note: updated[0] });
  } catch (error) {
    console.error('Update note failed:', error);
    res.status(500).json({ error: 'Failed to update note.' });
  }
});

toolsRouter.delete('/notes/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid note ID' });
      return;
    }
    const deleted = await db
      .delete(studentNotes)
      .where(and(eq(studentNotes.id, id), eq(studentNotes.userId, req.profile!.id)))
      .returning({ id: studentNotes.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    res.json({ deletedId: id });
  } catch (error) {
    console.error('Delete note failed:', error);
    res.status(500).json({ error: 'Failed to delete note.' });
  }
});

// NOTIFICATIONS
toolsRouter.get('/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, req.profile!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(25);
    res.json({ notifications: rows });
  } catch (error) {
    console.error('Get notifications failed:', error);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

toolsRouter.put('/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = parseId(req.params['id'] ?? '');
    if (!id) {
      res.status(400).json({ error: 'Invalid notification ID' });
      return;
    }
    const updated = await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.id, id), eq(notifications.userId, req.profile!.id)))
      .returning();
    if (updated.length === 0) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    res.json({ notification: updated[0] });
  } catch (error) {
    console.error('Mark notification read failed:', error);
    res.status(500).json({ error: 'Failed to update notification.' });
  }
});
