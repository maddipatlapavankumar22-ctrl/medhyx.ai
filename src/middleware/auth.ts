import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { profiles } from '../db/schema.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

export function getSessionSecret(): string {
  return process.env['SESSION_SECRET'] && process.env['SESSION_SECRET'] !== 'CHANGE_ME_IN_PRODUCTION'
    ? process.env['SESSION_SECRET']
    : EPHEMERAL_SECRET;
}

export const SESSION_COOKIE_NAME = 'medhyx_session';

export interface AuthenticatedProfile {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  authProvider: string;
}

export interface AuthRequest extends Request {
  profile?: AuthenticatedProfile;
}

interface LocalJwtPayload {
  sub: string;
  email: string;
  provider: 'email';
}

export function signLocalSessionToken(uid: string, email: string): string {
  return jwt.sign({ sub: uid, email, provider: 'email' } satisfies LocalJwtPayload, getSessionSecret(), {
    expiresIn: '7d',
    issuer: 'medhyx-ai',
  });
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export async function upsertFirebaseProfile(uid: string, email: string, fullName?: string) {
  try {
    const normalizedEmail = email.trim().toLowerCase();
    const existingByUid = await db.select().from(profiles).where(eq(profiles.uid, uid)).limit(1);
    if (existingByUid.length > 0) {
      return existingByUid[0];
    }

    // If an account with the same email already exists, link its uid safely
    const existingByEmail = await db
      .select()
      .from(profiles)
      .where(eq(profiles.email, normalizedEmail))
      .limit(1);
    if (existingByEmail.length > 0) {
      const updated = await db
        .update(profiles)
        .set({
          uid,
          authProvider: 'google',
          fullName: existingByEmail[0].fullName || fullName || normalizedEmail.split('@')[0],
          updatedAt: new Date(),
        })
        .where(eq(profiles.id, existingByEmail[0].id))
        .returning();
      return updated[0];
    }

    const inserted = await db
      .insert(profiles)
      .values({
        uid,
        email: normalizedEmail,
        authProvider: 'google',
        fullName: fullName || normalizedEmail.split('@')[0] || 'MEDHYX Learner',
      })
      .onConflictDoUpdate({
        target: profiles.uid,
        set: { email: normalizedEmail, updatedAt: new Date() },
      })
      .returning();
    return inserted[0];
  } catch (error) {
    console.error('Database profile upsert failed:', error);
    throw new Error('Authentication profile sync failed.', { cause: error });
  }
}

async function resolveProfileFromRequest(req: Request): Promise<AuthenticatedProfile | null> {
  // 1. Check Bearer token (Firebase ID token or local session JWT)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) {
      // First try Firebase Admin cryptographic verification
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        const row = await upsertFirebaseProfile(
          decoded.uid,
          decoded.email ?? `${decoded.uid}@firebase.local`,
          decoded.name,
        );
        return {
          id: row.id,
          uid: row.uid,
          email: row.email,
          fullName: row.fullName,
          authProvider: row.authProvider,
        };
      } catch {
        // Fall through to local JWT verification
      }

      try {
        const payload = jwt.verify(token, getSessionSecret(), {
          issuer: 'medhyx-ai',
        }) as LocalJwtPayload;
        const rows = await db.select().from(profiles).where(eq(profiles.uid, payload.sub)).limit(1);
        if (rows.length > 0) {
          const row = rows[0];
          return {
            id: row.id,
            uid: row.uid,
            email: row.email,
            fullName: row.fullName,
            authProvider: row.authProvider,
          };
        }
      } catch {
        return null;
      }
    }
  }

  // 2. Check HttpOnly session cookie (used by email/password login)
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    try {
      const payload = jwt.verify(cookieToken, getSessionSecret(), {
        issuer: 'medhyx-ai',
      }) as LocalJwtPayload;
      const rows = await db.select().from(profiles).where(eq(profiles.uid, payload.sub)).limit(1);
      if (rows.length > 0) {
        const row = rows[0];
        return {
          id: row.id,
          uid: row.uid,
          email: row.email,
          fullName: row.fullName,
          authProvider: row.authProvider,
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const profile = await resolveProfileFromRequest(req);
    if (profile) req.profile = profile;
  } catch (error) {
    console.error('Optional auth resolution error:', error);
  }
  next();
};

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const profile = await resolveProfileFromRequest(req);
    if (!profile) {
      res.status(401).json({ error: 'Authentication required. Please sign in to continue.' });
      return;
    }
    req.profile = profile;
    next();
  } catch (error) {
    console.error('Auth verification error:', error);
    res.status(401).json({ error: 'Authentication verification failed.' });
  }
};
