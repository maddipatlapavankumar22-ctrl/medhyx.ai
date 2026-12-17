import crypto from 'node:crypto';
import { Router, type NextFunction, type Response } from 'express';
import { and, asc, desc, eq } from 'drizzle-orm';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import {
  aiRecommendations,
  chatConversations,
  chatMessages,
  learningGoals,
  profiles,
  quizAttempts,
  retentionRecords,
  studentNotes,
  studySessions,
} from '../../../src/db/schema.ts';
import {
  getSessionSecret,
  optionalAuth,
  parseCookies,
  requireAuth,
  type AuthRequest,
} from '../../../src/middleware/auth.ts';
import {
  chunkDocumentPages,
  extractTopicsOutline,
  shouldUseDirectContext,
  type ExtractedDocument,
  type PageContent,
} from '../services/chunker.ts';
import {
  createOrUpdateDocumentSession,
  getOwnedDocumentSession,
} from '../services/documentStore.ts';
import { extractUploadedFile, MAX_UPLOAD_BYTES } from '../services/fileExtractor.ts';
import { answerLearningQuestion, summarizeStudyContent } from '../services/gemini.ts';
import { getGenAIClient } from '../services/geminiClient.ts';
import { buildLearningPredictions } from '../services/prediction.ts';
import {
  detectExplicitLanguageRequest,
  detectScriptLanguage,
  detectStyleChangeIntent,
  getBcp47ForLanguage,
  mergeLearningPreferences,
  normalizeAdjustmentToMethods,
  normalizeLanguageName,
  sanitizeTextForSpeech,
  type LearningPreferences,
} from '../services/teachingProfile.ts';

export const aiRouter = Router();

const DOC_OWNER_COOKIE = 'medhyx_doc_owner';
const MAX_FILES_PER_UPLOAD = 5;

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: MAX_FILES_PER_UPLOAD,
  },
});

function handleOptionalMultipart(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }
  uploadMiddleware.array('files', MAX_FILES_PER_UPLOAD)(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ error: 'Each uploaded file must be 10 MB or smaller.' });
        return;
      }
      if (err.code === 'LIMIT_FILE_COUNT') {
        res.status(400).json({ error: `You can upload up to ${MAX_FILES_PER_UPLOAD} files at once.` });
        return;
      }
      res.status(400).json({ error: `Upload error: ${err.message}` });
      return;
    }
    res.status(400).json({ error: 'Invalid file upload request.' });
  });
}

function resolveDocumentOwnerKey(req: AuthRequest, res: Response): string {
  if (req.profile) {
    return `user:${req.profile.id}`;
  }
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[DOC_OWNER_COOKIE];
  if (rawToken) {
    try {
      const payload = jwt.verify(rawToken, getSessionSecret(), { issuer: 'medhyx-ai-doc' }) as {
        ownerUuid?: string;
      };
      if (payload.ownerUuid) {
        return `guest:${payload.ownerUuid}`;
      }
    } catch {
      // Mint fresh owner cookie below
    }
  }
  const ownerUuid = crypto.randomUUID();
  const token = jwt.sign({ ownerUuid }, getSessionSecret(), {
    issuer: 'medhyx-ai-doc',
    expiresIn: '2d',
  });
  const isSecure =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env['NODE_ENV'] === 'production';
  res.cookie(DOC_OWNER_COOKIE, token, {
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? 'none' : 'lax',
    maxAge: 2 * 24 * 60 * 60 * 1000,
    path: '/',
  });
  return `guest:${ownerUuid}`;
}

function serializePagesForStorage(doc: ExtractedDocument): string {
  return doc.pages
    .map((p) => `--- Page ${p.pageNumber} ---\n${p.text}`)
    .join('\n\n')
    .slice(0, 60000);
}

function rehydrateDocumentFromAttachment(att: {
  name: string;
  kind: string;
  size?: number;
  pageCount?: number;
  isLongDocument?: boolean;
  topicsOutline?: string[];
  extractedText?: string;
}): ExtractedDocument | null {
  if (!att.extractedText) return null;
  const pageBlocks = att.extractedText.split(/--- Page (\d+) ---\n/);
  const pages: PageContent[] = [];
  if (pageBlocks.length >= 3) {
    for (let i = 1; i < pageBlocks.length; i += 2) {
      const num = Number(pageBlocks[i]) || pages.length + 1;
      const text = (pageBlocks[i + 1] ?? '').trim();
      if (text) {
        pages.push({
          pageNumber: num,
          text,
          isScanned: att.kind === 'image',
          unreadableParts: [],
          uncertainParts: [],
        });
      }
    }
  }
  if (pages.length === 0) {
    pages.push({
      pageNumber: 1,
      text: att.extractedText,
      isScanned: att.kind === 'image',
      unreadableParts: [],
      uncertainParts: [],
    });
  }
  const totalChars = pages.reduce((s, p) => s + p.text.length, 0);
  return {
    name: att.name,
    kind: att.kind === 'image' ? 'image' : att.kind === 'pdf' ? 'pdf' : 'text',
    mimeType: att.kind === 'image' ? 'image/png' : att.kind === 'pdf' ? 'application/pdf' : 'text/plain',
    size: att.size ?? totalChars,
    pageCount: att.pageCount ?? pages.length,
    totalChars,
    isLongDocument: att.isLongDocument ?? !shouldUseDirectContext([{ pageCount: pages.length, totalChars }]),
    pages,
    topicsOutline:
      att.topicsOutline && att.topicsOutline.length > 0
        ? att.topicsOutline
        : extractTopicsOutline(att.name, pages),
    chunks: chunkDocumentPages(att.name, pages),
    unreadableWarnings: [],
    uncertainWarnings: [],
    warnings: [],
  };
}

const chatSchema = z.object({
  question: z.string().trim().min(1, 'Please enter a question').max(4000),
  conversationId: z.coerce.number().int().positive().nullable().optional(),
  documentSessionId: z.string().trim().max(120).nullable().optional(),
  subjectName: z.string().trim().max(120).optional().default('General'),
  adjustment: z.string().trim().max(240).optional(),
  savePreferenceUpdate: z.boolean().optional().default(false),
  learningPreferences: z
    .object({
      style: z.string().trim().max(80).optional(),
      language: z.string().trim().max(60).optional(),
      extraMethods: z.array(z.string().trim().max(80)).max(12).optional(),
    })
    .optional(),
  attachments: z
    .array(
      z.object({
        name: z.string().max(180),
        kind: z.string().max(40),
        size: z.number().optional(),
        textExcerpt: z.string().max(60000).optional(),
      }),
    )
    .max(6)
    .optional()
    .default([]),
});

const summarizeSchema = z.object({
  title: z.string().trim().min(1).max(160),
  content: z.string().trim().min(10, 'Provide at least 10 characters to summarize').max(12000),
  noteId: z.number().int().positive().optional(),
});

// POST /api/ai/chat — works for both signed-in students (persists to DB) and guests exploring Scene 5
aiRouter.post('/chat', optionalAuth, handleOptionalMultipart, async (req: AuthRequest, res) => {
  try {
    const rawBody = req.body as Record<string, unknown>;
    const bodyForValidation = {
      question: rawBody.question,
      conversationId:
        rawBody.conversationId === '' || rawBody.conversationId === 'null' || rawBody.conversationId === undefined
          ? null
          : rawBody.conversationId,
      documentSessionId:
        rawBody.documentSessionId === '' ||
        rawBody.documentSessionId === 'null' ||
        rawBody.documentSessionId === undefined
          ? null
          : rawBody.documentSessionId,
      subjectName: rawBody.subjectName || 'General',
      adjustment: typeof rawBody.adjustment === 'string' ? rawBody.adjustment : undefined,
      savePreferenceUpdate:
        rawBody.savePreferenceUpdate === true || rawBody.savePreferenceUpdate === 'true',
      learningPreferences:
        rawBody.learningPreferences && typeof rawBody.learningPreferences === 'object'
          ? rawBody.learningPreferences
          : undefined,
      attachments: Array.isArray(rawBody.attachments) ? rawBody.attachments : [],
    };

    const parsed = chatSchema.safeParse(bodyForValidation);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid AI question' });
      return;
    }

    const { question, attachments, subjectName, adjustment, savePreferenceUpdate } = parsed.data;
    const uploadedFiles = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
    const ownerKey = resolveDocumentOwnerKey(req, res);

    let studentContext: { fullName?: string; course?: string } | undefined;
    let existingProfileSettings: typeof profiles.$inferSelect.settings = {};
    let savedLearningPrefs: LearningPreferences | null = null;

    if (req.profile) {
      const pRows = await db
        .select({
          fullName: profiles.fullName,
          course: profiles.course,
          settings: profiles.settings,
        })
        .from(profiles)
        .where(eq(profiles.id, req.profile.id))
        .limit(1);
      if (pRows[0]) {
        studentContext = {
          fullName: pRows[0].fullName,
          course: pRows[0].course ?? undefined,
        };
        existingProfileSettings = pRows[0].settings ?? {};
        savedLearningPrefs = existingProfileSettings.learningPreferences ?? null;
      }
    }

    const styleChangeRequested = detectStyleChangeIntent(question);
    const explicitLanguage = detectExplicitLanguageRequest(question);
    const scriptLanguage = detectScriptLanguage(question);

    let effectivePrefs: LearningPreferences | null = savedLearningPrefs
      ? { ...savedLearningPrefs }
      : parsed.data.learningPreferences
        ? mergeLearningPreferences(null, parsed.data.learningPreferences)
        : null;

    let updatedProfilePreferences: LearningPreferences | null = null;
    const adjParsed = adjustment ? normalizeAdjustmentToMethods(adjustment) : {};
    const switchedLanguage = explicitLanguage ?? adjParsed.languageSwitch ?? null;

    if (switchedLanguage || (savePreferenceUpdate && adjParsed.extraMethod)) {
      effectivePrefs = mergeLearningPreferences(effectivePrefs, {
        ...(switchedLanguage ? { language: switchedLanguage } : {}),
        ...(adjParsed.extraMethod ? { extraMethod: adjParsed.extraMethod } : {}),
      });
      if (req.profile) {
        const nextSettings = {
          ...existingProfileSettings,
          learningPreferences: effectivePrefs,
        };
        await db
          .update(profiles)
          .set({ settings: nextSettings, updatedAt: new Date() })
          .where(eq(profiles.id, req.profile.id));
        updatedProfilePreferences = effectivePrefs;
      }
    }

    const activeLanguage = normalizeLanguageName(
      switchedLanguage || scriptLanguage || effectivePrefs?.language || 'English',
    );

    if (styleChangeRequested) {
      const msg =
        'Sure! Pick the explanation style and preferred language that work best for you below, and I will update your account right away.';
      res.json({
        conversationId: parsed.data.conversationId ?? null,
        documentSessionId: parsed.data.documentSessionId ?? null,
        question,
        answerMarkdown: msg,
        speechText: sanitizeTextForSpeech(msg),
        speechLangCode: getBcp47ForLanguage(activeLanguage),
        appliedLanguage: activeLanguage,
        appliedPreferences: effectivePrefs,
        updatedProfilePreferences,
        styleChangeRequested: true,
        youtubeVideos: [],
        webResources: [],
        extractedTopics: [],
        grounded: false,
        savedToAccount: Boolean(req.profile),
        createdAt: new Date().toISOString(),
      });
      return;
    }

    // Extract newly uploaded files (images via multimodal transcription, PDFs page-by-page + Ghostscript OCR for scans)
    const newlyExtractedDocs: ExtractedDocument[] = [];
    if (uploadedFiles.length > 0) {
      const ai = getGenAIClient(22000);
      for (const file of uploadedFiles) {
        const extracted = await extractUploadedFile(
          {
            originalname: file.originalname,
            mimetype: file.mimetype,
            size: file.size,
            buffer: file.buffer,
          },
          ai,
        );
        newlyExtractedDocs.push(extracted);
      }
    }

    let conversationId = parsed.data.conversationId ?? null;
    let docSessionId = parsed.data.documentSessionId ?? null;
    let activeDocs: ExtractedDocument[] = [...newlyExtractedDocs];
    let historyTurns: Array<{ role: 'user' | 'assistant'; text: string }> = [];

    if (docSessionId) {
      const existingSess = getOwnedDocumentSession(docSessionId, ownerKey);
      if (existingSess) {
        if (newlyExtractedDocs.length === 0) {
          activeDocs = existingSess.documents;
        } else {
          // Merge previously uploaded docs in this conversation unless duplicated
          const merged = [...existingSess.documents];
          for (const nd of newlyExtractedDocs) {
            const idx = merged.findIndex((d) => d.name === nd.name && d.size === nd.size);
            if (idx >= 0) merged[idx] = nd;
            else merged.push(nd);
          }
          activeDocs = merged;
        }
        historyTurns = existingSess.turns;
      } else {
        // Never allow accessing another user's document session
        docSessionId = null;
      }
    }

    // For signed-in users, verify conversation ownership and rehydrate stored docs/turns from PostgreSQL if needed
    if (req.profile && conversationId) {
      const userId = req.profile.id;
      const owned = await db
        .select({ id: chatConversations.id })
        .from(chatConversations)
        .where(and(eq(chatConversations.id, conversationId), eq(chatConversations.userId, userId)))
        .limit(1);

      if (owned.length === 0) {
        conversationId = null;
      } else if (activeDocs.length === 0 || historyTurns.length === 0) {
        const dbMsgs = await db
          .select()
          .from(chatMessages)
          .where(and(eq(chatMessages.conversationId, conversationId), eq(chatMessages.userId, userId)))
          .orderBy(asc(chatMessages.createdAt))
          .limit(30);

        if (historyTurns.length === 0) {
          historyTurns = dbMsgs.map((m) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user',
            text: m.content,
          }));
        }
        if (activeDocs.length === 0) {
          for (const m of dbMsgs) {
            for (const att of m.attachments ?? []) {
              const doc = rehydrateDocumentFromAttachment(att);
              if (doc) activeDocs.push(doc);
            }
          }
        }
      }
    }

    const aiResult = await answerLearningQuestion({
      question,
      attachments,
      extractedDocs: activeDocs,
      historyTurns,
      learningPreferences: effectivePrefs,
      activeLanguage,
      adjustment,
      studentContext,
    });

    // Update user-scoped in-memory document session when documents are active
    if (activeDocs.length > 0 || docSessionId) {
      try {
        const updatedSess = createOrUpdateDocumentSession({
          sessionId: docSessionId,
          ownerKey,
          newDocuments: newlyExtractedDocs,
          userTurn: question,
          assistantTurn: aiResult.answerMarkdown,
        });
        docSessionId = updatedSess.sessionId;
      } catch (err) {
        if (err instanceof Error && err.message === 'FORBIDDEN_DOCUMENT_ACCESS') {
          res.status(403).json({ error: 'You do not have permission to access that uploaded file.' });
          return;
        }
        throw err;
      }
    }

    if (req.profile) {
      const userId = req.profile.id;
      if (!conversationId) {
        const [conv] = await db
          .insert(chatConversations)
          .values({
            userId,
            title: question.slice(0, 120),
            subjectName,
          })
          .returning();
        conversationId = conv.id;
      } else {
        await db
          .update(chatConversations)
          .set({ updatedAt: new Date() })
          .where(eq(chatConversations.id, conversationId));
      }

      const persistedAttachments =
        newlyExtractedDocs.length > 0
          ? newlyExtractedDocs.map((d) => ({
              name: d.name,
              kind: d.kind,
              size: d.size,
              pageCount: d.pageCount,
              isLongDocument: d.isLongDocument,
              topicsOutline: d.topicsOutline,
              extractedText: serializePagesForStorage(d),
            }))
          : attachments.map((a) => ({ name: a.name, kind: a.kind, size: a.size }));

      await db.insert(chatMessages).values([
        {
          conversationId,
          userId,
          role: 'user',
          content: question,
          attachments: persistedAttachments,
          youtubeVideos: [],
          webResources: [],
        },
        {
          conversationId,
          userId,
          role: 'assistant',
          content: aiResult.answerMarkdown,
          attachments: [],
          youtubeVideos: aiResult.youtubeVideos,
          webResources: aiResult.webResources,
        },
      ]);
    }

    res.json({
      conversationId,
      documentSessionId: docSessionId,
      question,
      answerMarkdown: aiResult.answerMarkdown,
      speechText: aiResult.speechText,
      speechLangCode: aiResult.speechLangCode,
      appliedLanguage: activeLanguage,
      appliedPreferences: effectivePrefs,
      updatedProfilePreferences,
      styleChangeRequested: false,
      youtubeVideos: aiResult.youtubeVideos,
      webResources: aiResult.webResources,
      extractedTopics: aiResult.extractedTopics,
      grounded: aiResult.grounded,
      savedToAccount: Boolean(req.profile),
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('AI chat route failed:', error);
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'MEDHYX AI could not process your question right now.';
    const status = /limit|unsupported|empty|exceeds/i.test(message) ? 400 : 500;
    res.status(status).json({ error: message });
  }
});

// GET /api/ai/conversations
aiRouter.get('/conversations', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const convs = await db
      .select()
      .from(chatConversations)
      .where(eq(chatConversations.userId, userId))
      .orderBy(desc(chatConversations.updatedAt))
      .limit(20);

    const messages = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.userId, userId))
      .orderBy(desc(chatMessages.createdAt))
      .limit(60);

    res.json({ conversations: convs, recentMessages: messages });
  } catch (error) {
    console.error('Fetch AI conversations failed:', error);
    res.status(500).json({ error: 'Failed to load AI conversation history.' });
  }
});

// POST /api/ai/summarize
aiRouter.post('/summarize', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = summarizeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid summarize request' });
      return;
    }

    const result = await summarizeStudyContent({
      title: parsed.data.title,
      content: parsed.data.content,
    });

    if (parsed.data.noteId) {
      await db
        .update(studentNotes)
        .set({ aiSummary: result.summary, updatedAt: new Date() })
        .where(
          and(eq(studentNotes.id, parsed.data.noteId), eq(studentNotes.userId, req.profile!.id)),
        );
    }

    res.json(result);
  } catch (error) {
    console.error('Summarize failed:', error);
    res.status(500).json({ error: 'Failed to generate AI summary.' });
  }
});

// GET /api/ai/recommendations
aiRouter.get('/recommendations', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.profile!.id;
    const [profileRows, sessionRows, quizRows, retentionRows, goalRows, storedRows] = await Promise.all([
      db.select({ studyStreak: profiles.studyStreak }).from(profiles).where(eq(profiles.id, userId)).limit(1),
      db.select().from(studySessions).where(eq(studySessions.userId, userId)).orderBy(desc(studySessions.createdAt)).limit(50),
      db.select().from(quizAttempts).where(eq(quizAttempts.userId, userId)).orderBy(desc(quizAttempts.createdAt)).limit(30),
      db.select().from(retentionRecords).where(eq(retentionRecords.userId, userId)),
      db.select().from(learningGoals).where(eq(learningGoals.userId, userId)),
      db.select().from(aiRecommendations).where(eq(aiRecommendations.userId, userId)).orderBy(desc(aiRecommendations.createdAt)).limit(10),
    ]);

    const prediction = buildLearningPredictions({
      sessions: sessionRows,
      quizzes: quizRows,
      retentions: retentionRows,
      goals: goalRows,
      studyStreak: profileRows[0]?.studyStreak ?? 0,
    });

    res.json({
      hasSufficientData: prediction.hasSufficientData,
      recommendations: prediction.recommendations,
      savedRecommendations: storedRows,
    });
  } catch (error) {
    console.error('Recommendations failed:', error);
    res.status(500).json({ error: 'Failed to load AI recommendations.' });
  }
});
