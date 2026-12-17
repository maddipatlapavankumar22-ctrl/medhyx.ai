import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import { profiles, notifications } from '../../../src/db/schema.ts';
import { publicFirebaseConfig } from '../../../src/lib/firebase-admin.ts';
import {
  optionalAuth,
  requireAuth,
  SESSION_COOKIE_NAME,
  signLocalSessionToken,
  type AuthRequest,
} from '../../../src/middleware/auth.ts';
import { mergeLearningPreferences } from '../services/teachingProfile.ts';

export const authRouter = Router();

const registerSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
    email: z.string().trim().email('Please provide a valid email address').max(180),
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    confirmPassword: z.string().optional(),
    college: z.string().trim().max(160).optional().default(''),
    course: z.string().trim().max(160).optional().default(''),
    yearOfStudy: z.string().trim().max(60).optional().default(''),
    interests: z.array(z.string().trim().max(60)).max(15).optional().default([]),
    preferredGoals: z.array(z.string().trim().max(120)).max(10).optional().default([]),
  })
  .refine((data) => !data.confirmPassword || data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

const forgotSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
});

const learningPreferencesSchema = z.object({
  style: z.string().trim().min(1).max(80),
  language: z.string().trim().min(1).max(60).optional().default('English'),
  extraMethods: z.array(z.string().trim().max(80)).max(12).optional().default([]),
  updatedAt: z.string().optional(),
});

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  college: z.string().trim().max(160).optional(),
  course: z.string().trim().max(160).optional(),
  yearOfStudy: z.string().trim().max(60).optional(),
  interests: z.array(z.string().trim().max(60)).max(15).optional(),
  preferredGoals: z.array(z.string().trim().max(120)).max(10).optional(),
  learningPreferences: learningPreferencesSchema.optional(),
  settings: z
    .object({
      reducedMotion: z.boolean().optional(),
      dailyTargetMinutes: z.number().int().min(10).max(480).optional(),
      aiDepth: z.enum(['concise', 'balanced', 'deep']).optional(),
      emailReminders: z.boolean().optional(),
      learningPreferences: learningPreferencesSchema.optional(),
    })
    .optional(),
});

function sanitizeProfile(row: typeof profiles.$inferSelect) {
  return {
    id: row.id,
    uid: row.uid,
    email: row.email,
    authProvider: row.authProvider,
    fullName: row.fullName,
    college: row.college ?? '',
    course: row.course ?? '',
    yearOfStudy: row.yearOfStudy ?? '',
    interests: row.interests ?? [],
    preferredGoals: row.preferredGoals ?? [],
    studyStreak: row.studyStreak,
    lastActiveDate: row.lastActiveDate,
    settings: row.settings ?? {},
    learningPreferences: row.settings?.learningPreferences ?? null,
    createdAt: row.createdAt,
  };
}

function setSessionCookie(req: AuthRequest, res: import('express').Response, token: string) {
  const isSecure =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env['NODE_ENV'] === 'production';
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? 'none' : 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

authRouter.get('/config', (_req, res) => {
  res.json({ firebaseConfig: publicFirebaseConfig });
});

authRouter.get('/session', optionalAuth, async (req: AuthRequest, res) => {
  if (!req.profile) {
    res.json({ authenticated: false, profile: null });
    return;
  }
  try {
    const rows = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, req.profile.id))
      .limit(1);
    if (rows.length === 0) {
      res.json({ authenticated: false, profile: null });
      return;
    }
    res.json({ authenticated: true, profile: sanitizeProfile(rows[0]) });
  } catch (error) {
    console.error('Session check failed:', error);
    res.json({ authenticated: false, profile: null });
  }
});

authRouter.post('/register', async (req: AuthRequest, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data' });
      return;
    }

    const data = parsed.data;
    const normalizedEmail = data.email.toLowerCase();
    const existing = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.email, normalizedEmail))
      .limit(1);

    if (existing.length > 0) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    const passwordHash = await bcrypt.hash(data.password, 12);
    const uid = `local_${crypto.randomUUID()}`;

    const [created] = await db
      .insert(profiles)
      .values({
        uid,
        email: normalizedEmail,
        passwordHash,
        authProvider: 'email',
        fullName: data.fullName,
        college: data.college,
        course: data.course,
        yearOfStudy: data.yearOfStudy,
        interests: data.interests,
        preferredGoals: data.preferredGoals,
        studyStreak: 1,
        lastActiveDate: new Date().toISOString().slice(0, 10),
      })
      .returning();

    await db.insert(notifications).values({
      userId: created.id,
      type: 'welcome',
      title: 'Welcome to MEDHYX AI',
      message: 'Log your first study session or complete an Adaptive Quiz to initialize your retention curve.',
    });

    const token = signLocalSessionToken(created.uid, created.email);
    setSessionCookie(req, res, token);
    res.status(201).json({ profile: sanitizeProfile(created) });
  } catch (error) {
    console.error('Register route failed:', error);
    res.status(500).json({ error: 'Unable to create account right now. Please try again.' });
  }
});

authRouter.post('/login', async (req: AuthRequest, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid login credentials' });
      return;
    }

    const normalizedEmail = parsed.data.email.toLowerCase();
    const rows = await db
      .select()
      .from(profiles)
      .where(eq(profiles.email, normalizedEmail))
      .limit(1);

    if (rows.length === 0 || !rows[0].passwordHash) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const match = await bcrypt.compare(parsed.data.password, rows[0].passwordHash);
    if (!match) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = signLocalSessionToken(rows[0].uid, rows[0].email);
    setSessionCookie(req, res, token);
    res.json({ profile: sanitizeProfile(rows[0]) });
  } catch (error) {
    console.error('Login route failed:', error);
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
  }
});

authRouter.post('/logout', (req: AuthRequest, res) => {
  const isSecure =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env['NODE_ENV'] === 'production';
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? 'none' : 'lax',
    path: '/',
  });
  res.json({ ok: true });
});

authRouter.post('/forgot-password', async (req, res) => {
  const parsed = forgotSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
    return;
  }
  // Always return a generic non-enumerating confirmation message
  res.json({
    ok: true,
    message:
      'If an account matches that email, recovery instructions have been recorded. For Google accounts, reset your password through Google Account Recovery.',
  });
});

authRouter.get('/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, req.profile!.id))
      .limit(1);
    if (rows.length === 0) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }
    res.json({ profile: sanitizeProfile(rows[0]) });
  } catch (error) {
    console.error('Fetch profile failed:', error);
    res.status(500).json({ error: 'Failed to load profile.' });
  }
});

authRouter.put('/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile update' });
      return;
    }
    const patch = parsed.data;
    let mergedSettings: typeof profiles.$inferSelect.settings | undefined;

    if (patch.settings !== undefined || patch.learningPreferences !== undefined) {
      const existingRows = await db
        .select({ settings: profiles.settings })
        .from(profiles)
        .where(eq(profiles.id, req.profile!.id))
        .limit(1);
      const currentSettings = existingRows[0]?.settings ?? {};
      const incomingPrefs = patch.learningPreferences ?? patch.settings?.learningPreferences;

      mergedSettings = {
        ...currentSettings,
        ...(patch.settings ?? {}),
        ...(incomingPrefs
          ? {
              learningPreferences: mergeLearningPreferences(
                currentSettings.learningPreferences,
                incomingPrefs,
              ),
            }
          : currentSettings.learningPreferences
            ? { learningPreferences: currentSettings.learningPreferences }
            : {}),
      };
    }

    const [updated] = await db
      .update(profiles)
      .set({
        ...(patch.fullName !== undefined ? { fullName: patch.fullName } : {}),
        ...(patch.college !== undefined ? { college: patch.college } : {}),
        ...(patch.course !== undefined ? { course: patch.course } : {}),
        ...(patch.yearOfStudy !== undefined ? { yearOfStudy: patch.yearOfStudy } : {}),
        ...(patch.interests !== undefined ? { interests: patch.interests } : {}),
        ...(patch.preferredGoals !== undefined ? { preferredGoals: patch.preferredGoals } : {}),
        ...(mergedSettings !== undefined ? { settings: mergedSettings } : {}),
        updatedAt: new Date(),
      })
      .where(eq(profiles.id, req.profile!.id))
      .returning();

    res.json({ profile: sanitizeProfile(updated) });
  } catch (error) {
    console.error('Update profile failed:', error);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});
