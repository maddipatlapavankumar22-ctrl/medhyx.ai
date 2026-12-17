import crypto from 'node:crypto';
import type { ExtractedDocument } from './chunker.ts';

export interface StoredTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface DocumentSession {
  sessionId: string;
  ownerKey: string;
  documents: ExtractedDocument[];
  turns: StoredTurn[];
  updatedAt: number;
}

const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const MAX_SESSIONS = 200;
const sessions = new Map<string, DocumentSession>();

function pruneExpired() {
  const now = Date.now();
  for (const [id, sess] of sessions.entries()) {
    if (now - sess.updatedAt > SESSION_TTL_MS) {
      sessions.delete(id);
    }
  }
  while (sessions.size > MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
}

export function createOrUpdateDocumentSession(params: {
  sessionId?: string | null;
  ownerKey: string;
  newDocuments?: ExtractedDocument[];
  userTurn?: string;
  assistantTurn?: string;
}): DocumentSession {
  pruneExpired();

  let session: DocumentSession | undefined;
  if (params.sessionId) {
    const existing = sessions.get(params.sessionId);
    if (existing) {
      if (existing.ownerKey !== params.ownerKey) {
        throw new Error('FORBIDDEN_DOCUMENT_ACCESS');
      }
      session = existing;
    }
  }

  if (!session) {
    const sessionId = params.sessionId || `doc_${crypto.randomUUID()}`;
    session = {
      sessionId,
      ownerKey: params.ownerKey,
      documents: [],
      turns: [],
      updatedAt: Date.now(),
    };
    sessions.set(sessionId, session);
  }

  if (params.newDocuments && params.newDocuments.length > 0) {
    // Replace or append newly uploaded documents to this conversation session
    for (const doc of params.newDocuments) {
      const idx = session.documents.findIndex((d) => d.name === doc.name && d.size === doc.size);
      if (idx >= 0) {
        session.documents[idx] = doc;
      } else {
        session.documents.push(doc);
      }
    }
  }

  if (params.userTurn) {
    session.turns.push({ role: 'user', text: params.userTurn });
  }
  if (params.assistantTurn) {
    session.turns.push({ role: 'assistant', text: params.assistantTurn });
  }
  if (session.turns.length > 20) {
    session.turns = session.turns.slice(-20);
  }
  session.updatedAt = Date.now();

  return session;
}

export function getOwnedDocumentSession(
  sessionId: string | null | undefined,
  ownerKey: string,
): DocumentSession | null {
  pruneExpired();
  if (!sessionId) return null;
  const existing = sessions.get(sessionId);
  if (!existing) return null;
  if (existing.ownerKey !== ownerKey) {
    return null;
  }
  return existing;
}

export function clearDocumentStoreForTest() {
  sessions.clear();
}
