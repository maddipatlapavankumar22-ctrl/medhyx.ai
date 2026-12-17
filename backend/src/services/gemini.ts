import type { GoogleGenAI } from '@google/genai';
import {
  retrieveRelevantChunks,
  shouldUseDirectContext,
  type ExtractedDocument,
} from './chunker.ts';
import {
  createInteractionResilientDetailed,
  getGenAIClient,
} from './geminiClient.ts';
import {
  buildVerifiedLearningResources,
  type GroundedCitation,
  type WebLearningResource,
  type YoutubeVideoResource,
} from './resources.ts';
import {
  buildTeachingSystemInstruction,
  getBcp47ForLanguage,
  sanitizeTextForSpeech,
  type LearningPreferences,
} from './teachingProfile.ts';

async function createInteractionResilient(
  ai: GoogleGenAI,
  payload: Omit<Parameters<GoogleGenAI['interactions']['create']>[0], 'model'>,
  timeoutMs = 12000,
) {
  const res = await createInteractionResilientDetailed(ai, payload, timeoutMs);
  return res.interaction;
}

function extractCitationsFromInteraction(interaction: {
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      annotations?: Array<{ type?: string; url?: string; title?: string }>;
    }>;
  }>;
}): GroundedCitation[] {
  const sources: GroundedCitation[] = [];
  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'url_citation' && ann.url) {
              sources.push({ url: ann.url, title: ann.title });
            }
          }
        }
      }
    }
  }
  return sources;
}

// Teaching prompt and file-study rules are composed dynamically via buildTeachingSystemInstruction in teachingProfile.ts

function isAllUnreadable(docs: ExtractedDocument[]): boolean {
  if (docs.length === 0) return false;
  return docs.every((doc) =>
    doc.pages.every(
      (p) =>
        /\[COMPLETELY_UNREADABLE:/i.test(p.text) ||
        p.text.replace(/\[(?:COMPLETELY_)?UNREADABLE:[^\]]*\]/gi, '').trim().length < 8,
    ),
  );
}

function buildDocumentContextBlock(docs: ExtractedDocument[], question: string): {
  contextText: string;
  topicHint: string;
} {
  const direct = shouldUseDirectContext(docs);
  const parts: string[] = [];
  const allTopics: string[] = [];

  if (direct) {
    for (const doc of docs) {
      allTopics.push(...doc.topicsOutline);
      parts.push(`=== STUDY MATERIAL: ${doc.name} (${doc.pageCount} page${doc.pageCount > 1 ? 's' : ''}) ===`);
      for (const page of doc.pages) {
        parts.push(`--- Page ${page.pageNumber} ---\n${page.text}`);
      }
      if (doc.warnings.length > 0) {
        parts.push(`Notes: ${doc.warnings.join(' ')}`);
      }
    }
  } else {
    const allChunks = docs.flatMap((d) => d.chunks);
    const relevant = retrieveRelevantChunks(allChunks, question, 6);
    for (const doc of docs) {
      allTopics.push(...doc.topicsOutline);
      parts.push(
        `=== LONG STUDY DOCUMENT: ${doc.name} (${doc.pageCount} pages) ===\nTopic List (Table of Contents):\n${doc.topicsOutline
          .map((t, i) => `${i + 1}. ${t}`)
          .join('\n')}`,
      );
      if (doc.warnings.length > 0) {
        parts.push(`Notes: ${doc.warnings.join(' ')}`);
      }
    }
    parts.push('=== RETRIEVED RELEVANT SECTIONS FOR THIS QUESTION ===');
    for (const chunk of relevant) {
      parts.push(
        `[${chunk.documentName} | Page ${chunk.pageNumber} | ${chunk.heading}]\n${chunk.content}`,
      );
    }
  }

  const topicHint = allTopics
    .slice(0, 3)
    .map((t) => t.replace(/^Page \d+:\s*/i, ''))
    .join(' ');

  return { contextText: parts.join('\n\n'), topicHint };
}

export async function answerLearningQuestion(params: {
  question: string;
  attachments?: Array<{ name: string; kind: string; textExcerpt?: string }>;
  extractedDocs?: ExtractedDocument[];
  historyTurns?: Array<{ role: 'user' | 'assistant'; text: string }>;
  learningPreferences?: Partial<LearningPreferences> | null;
  activeLanguage?: string;
  adjustment?: string;
  studentContext?: {
    fullName?: string;
    course?: string;
    weakTopics?: string[];
  };
}): Promise<{
  answerMarkdown: string;
  speechText: string;
  speechLangCode: string;
  youtubeVideos: YoutubeVideoResource[];
  webResources: WebLearningResource[];
  grounded: boolean;
  extractedTopics: string[];
}> {
  const ai = getGenAIClient(22000);
  const docs = params.extractedDocs ?? [];
  const hasDocs = docs.length > 0;
  const extractedTopics = docs.flatMap((d) => d.topicsOutline);
  const activeLanguage = params.activeLanguage || params.learningPreferences?.language || 'English';
  const speechLangCode = getBcp47ForLanguage(activeLanguage);

  // Edge Case: Every uploaded page is completely unreadable/blurry — never guess!
  if (hasDocs && isAllUnreadable(docs)) {
    const reasons = docs.flatMap((d) =>
      d.unreadableWarnings.length > 0
        ? d.unreadableWarnings.map((w) => `- **${d.name}**: ${w}`)
        : [`- **${d.name}**: The text and diagrams on the page could not be read clearly.`],
    );
    const { youtubeVideos, webResources } = buildVerifiedLearningResources(params.question, []);
    const unreadableMarkdown = [
      `## Unreadable Study Material`,
      `I could not read the uploaded study material clearly enough to explain its topics accurately, and I will not guess missing text or formulas.`,
      `### Unreadable Parts Detected`,
      reasons.join('\n'),
      `### How to Fix`,
      `- Upload a sharper, well-lit, uncropped photo or a higher-resolution scan of the page.`,
      `- Make sure formulas, symbols, and diagram labels are in focus.`,
    ].join('\n\n');
    return {
      answerMarkdown: unreadableMarkdown,
      speechText: sanitizeTextForSpeech(unreadableMarkdown),
      speechLangCode,
      youtubeVideos,
      webResources,
      grounded: false,
      extractedTopics,
    };
  }

  const profileContext = params.studentContext?.course
    ? `\nStudent context: Studying ${params.studentContext.course}.`
    : '';

  const historyBlock =
    params.historyTurns && params.historyTurns.length > 0
      ? `\n\n=== PREVIOUS CONVERSATION TURNS ===\n${params.historyTurns
          .slice(-6)
          .map((t) => `${t.role === 'user' ? 'Student' : 'MEDHYX AI'}: ${t.text.slice(0, 1500)}`)
          .join('\n\n')}`
      : '';

  const systemInstruction = buildTeachingSystemInstruction({
    prefs: params.learningPreferences,
    hasDocs,
    activeLanguage,
    adjustment: params.adjustment,
    questionText: params.question,
  });

  let promptInput = `${params.question}${profileContext}${historyBlock}`;
  let resourceQuery = params.question;

  if (hasDocs) {
    const { contextText, topicHint } = buildDocumentContextBlock(docs, params.question);
    promptInput = `Student Question / Request:\n${params.question}${profileContext}${historyBlock}\n\n${contextText}`;
    if (topicHint && /uploaded study material|read and explain/i.test(params.question)) {
      resourceQuery = topicHint;
    } else if (topicHint) {
      resourceQuery = `${params.question} ${topicHint}`.slice(0, 160);
    }
  } else if (params.attachments && params.attachments.length > 0) {
    const attachmentText = `\nAttached student study materials: ${params.attachments
      .map((a) => `${a.name} (${a.kind})${a.textExcerpt ? ` — content:\n${a.textExcerpt}` : ''}`)
      .join('\n\n')}`;
    promptInput = `${params.question}${attachmentText}${profileContext}${historyBlock}`;
  }

  if (ai) {
    const interactionRes = await createInteractionResilientDetailed(
      ai,
      {
        system_instruction: systemInstruction,
        input: promptInput,
      },
      hasDocs ? 24000 : 9000,
    );

    const interaction = interactionRes.interaction;
    if (interaction && 'output_text' in interaction) {
      const answerText = (interaction.output_text ?? '').trim();
      const citations = extractCitationsFromInteraction(
        interaction as Parameters<typeof extractCitationsFromInteraction>[0],
      );
      const { youtubeVideos, webResources } = buildVerifiedLearningResources(
        resourceQuery,
        citations,
      );

      if (answerText) {
        return {
          answerMarkdown: answerText,
          speechText: sanitizeTextForSpeech(answerText),
          speechLangCode,
          youtubeVideos,
          webResources,
          grounded: true,
          extractedTopics,
        };
      }
    }

    if (hasDocs) {
      throw new Error(
        interactionRes.lastError
          ? `Unable to explain the uploaded file right now (${interactionRes.lastError}). Please try again.`
          : 'Unable to explain the uploaded study material right now. Please try again.',
      );
    }
  } else if (hasDocs) {
    throw new Error('AI tutor service is not configured on the server.');
  }

  // Friendly structured teaching fallback when live Gemini quota is temporarily saturated
  const { youtubeVideos, webResources } = buildVerifiedLearningResources(resourceQuery, []);
  const wantsVisual =
    params.learningPreferences?.style === 'Diagram / flowchart' ||
    (params.learningPreferences?.extraMethods ?? []).some((m) => /diagram|flowchart/i.test(m)) ||
    /diagram|flowchart/i.test(params.adjustment || '') ||
    /diagram|flowchart/i.test(params.question);

  const diagramSection = wantsVisual
    ? [
        `### Quick Flowchart`,
        `\`\`\``,
        `[Core Input / Cause] --> [${params.question.slice(0, 32)} Mechanism] --> [Real-World Output]`,
        `\`\`\``,
      ].join('\n')
    : '';

  const fallbackAnswer = [
    `## Let's Understand: ${params.question}`,
    `### Simple Definition`,
    `**${params.question}** is a core idea that explains how inputs produce predictable, useful behavior in a system.`,
    diagramSection,
    `### Real-Life Analogy`,
    `Think of it like water moving through pipes: the setup sets the rules, and what flows through gives you a clear, observable outcome you can picture right away.`,
    `### Where It's Used in Real Life`,
    `- Everyday engineering tools, software systems, and problem-solving workflows rely on **${params.question}** behind the scenes.`,
    `- Industries use it whenever reliability and predictable behavior matter.`,
    `### Why You Should Learn It`,
    `Understanding **${params.question}** helps you solve practical project challenges faster, perform confidently in interviews or exams, and make sense of systems around you.`,
    `### How It Connects to Related Topics`,
    `It builds directly on basic cause-and-effect relationships and connects closely with foundational principles you'll see in **Adaptive Quizzes** and **Flashcards**.`,
    `> *Note: Live AI capacity is temporarily busy, so here is a warm structured guide in ${activeLanguage} style (${params.learningPreferences?.style || 'A mix of everything'}) while you explore the curated videos and references below.*`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    answerMarkdown: fallbackAnswer,
    speechText: sanitizeTextForSpeech(fallbackAnswer),
    speechLangCode,
    youtubeVideos,
    webResources,
    grounded: false,
    extractedTopics,
  };
}

export interface GeneratedQuizQuestion {
  questionText: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
}

export async function generateQuizQuestions(params: {
  subject: string;
  topic: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  count: number;
}): Promise<GeneratedQuizQuestion[]> {
  const ai = getGenAIClient();
  const clampedCount = Math.max(3, Math.min(10, params.count));

  if (ai) {
    const prompt = `Generate exactly ${clampedCount} multiple-choice assessment questions on subject "${params.subject}", topic "${params.topic}", difficulty "${params.difficulty}".
Return ONLY valid JSON with shape {"questions": [{"questionText": "...", "options": ["A", "B", "C", "D"], "correctIndex": 0, "explanation": "..."}]}.`;

    const interaction = await createInteractionResilient(
      ai,
      {
        input: prompt,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              questions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    questionText: { type: 'string' },
                    options: { type: 'array', items: { type: 'string' } },
                    correctIndex: { type: 'integer' },
                    explanation: { type: 'string' },
                  },
                  required: ['questionText', 'options', 'correctIndex', 'explanation'],
                },
              },
            },
            required: ['questions'],
          },
        } as unknown as Record<string, unknown>,
      },
      7000,
    );

    if (interaction && 'output_text' in interaction) {
      try {
        const parsed = JSON.parse((interaction.output_text ?? '').trim()) as {
          questions?: Array<Record<string, unknown>>;
        };
        if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
          const sanitized: GeneratedQuizQuestion[] = [];
          for (const q of parsed.questions.slice(0, clampedCount)) {
            const opts = Array.isArray(q.options) ? q.options.map(String).slice(0, 4) : [];
            if (opts.length === 4 && typeof q.questionText === 'string') {
              const cIdx = Math.max(0, Math.min(3, Number(q.correctIndex) || 0));
              sanitized.push({
                questionText: q.questionText,
                options: [opts[0], opts[1], opts[2], opts[3]],
                correctIndex: cIdx,
                explanation: String(q.explanation || 'Review the core principle behind this concept.'),
              });
            }
          }
          if (sanitized.length >= 3) return sanitized;
        }
      } catch (err) {
        console.warn('Quiz JSON parse fallback:', err);
      }
    }
  }

  const templates: GeneratedQuizQuestion[] = [
    {
      questionText: `Which foundational approach best establishes long-term mastery of ${params.topic} in ${params.subject}?`,
      options: [
        `Decomposing ${params.topic} into first principles and testing recall across spaced intervals`,
        'Passively rereading definitions without practicing application',
        'Memorizing isolated examples without checking boundary conditions',
        'Studying only once immediately before an exam',
      ],
      correctIndex: 0,
      explanation: `Combining first-principles understanding with spaced active recall maximizes memory stability S in R(t) = R₀ × e^(-t/S).`,
    },
    {
      questionText: `When applying ${params.topic} (${params.difficulty} level) to an unfamiliar problem, what should you verify first?`,
      options: [
        'Skip assumptions and apply the first formula that comes to mind',
        'Check the governing constraints, preconditions, and definitions of the system',
        'Ignore edge cases until after final submission',
        'Assume linear scaling under all inputs',
      ],
      correctIndex: 1,
      explanation: `Verifying constraints and preconditions prevents conceptual errors when transferring ${params.topic} to new scenarios.`,
    },
    {
      questionText: `What indicates genuine conceptual fluency in ${params.topic}?`,
      options: [
        'Recognizing familiar vocabulary on a multiple-choice sheet only',
        'Copying solved steps verbatim from lecture notes',
        'Explaining why each step works, diagnosing errors, and reconstructing the solution unaided',
        'Increasing study duration without measuring recall accuracy',
      ],
      correctIndex: 2,
      explanation: `Self-explanation and error diagnosis require retrieval and structural understanding rather than surface recognition.`,
    },
    {
      questionText: `In the MEDHYX retention model R(t) = R₀ × e^(-t/S), how does successful active recall of ${params.topic} affect future forgetting?`,
      options: [
        'It reduces stability S and accelerates memory decay',
        'It leaves stability S permanently unchanged',
        'It eliminates the need for any future revision',
        'It increases memory stability S, flattening the forgetting curve over longer intervals',
      ],
      correctIndex: 3,
      explanation: `Each successful retrieval raises stability S, so retention stays above threshold for progressively longer periods.`,
    },
    {
      questionText: `Which practice strategy produces the strongest error-correction signal when learning ${params.topic}?`,
      options: [
        'Reviewing missed questions immediately, identifying the misconception, and re-testing later',
        'Moving on immediately without inspecting why an answer was wrong',
        'Highlighting entire textbook chapters without retrieval checks',
        'Avoiding challenging problems until confidence reaches 100%',
      ],
      correctIndex: 0,
      explanation: `Targeted feedback on misconceptions paired with delayed re-testing directly repairs weak memory traces.`,
    },
  ];
  return templates.slice(0, clampedCount);
}

export async function summarizeStudyContent(params: {
  title: string;
  content: string;
}): Promise<{ summary: string; keyPoints: string[] }> {
  const ai = getGenAIClient();
  if (ai) {
    const interaction = await createInteractionResilient(
      ai,
      {
        input: `Summarize the student study note titled "${params.title}" into 2-3 clear sentences and 3-5 key takeaways. Return JSON {"summary": "...", "keyPoints": ["..."]}.\n\nContent:\n${params.content.slice(0, 6000)}`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              keyPoints: { type: 'array', items: { type: 'string' } },
            },
            required: ['summary', 'keyPoints'],
          },
        } as unknown as Record<string, unknown>,
      },
      6500,
    );
    if (interaction && 'output_text' in interaction) {
      try {
        const parsed = JSON.parse((interaction.output_text ?? '').trim()) as {
          summary?: string;
          keyPoints?: string[];
        };
        if (parsed.summary) {
          return {
            summary: parsed.summary,
            keyPoints: Array.isArray(parsed.keyPoints)
              ? parsed.keyPoints.map(String).slice(0, 6)
              : [],
          };
        }
      } catch (_) {}
    }
  }

  const sentences = params.content
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    summary: sentences.slice(0, 2).join(' ') || `Concise study summary for ${params.title}.`,
    keyPoints: sentences.slice(0, 4),
  };
}

export async function generateFlashcardsFromTopic(params: {
  subject: string;
  topic: string;
  count: number;
}): Promise<Array<{ front: string; back: string }>> {
  const ai = getGenAIClient();
  const count = Math.max(3, Math.min(8, params.count));
  if (ai) {
    const interaction = await createInteractionResilient(
      ai,
      {
        input: `Create ${count} high-retention active-recall flashcards for subject "${params.subject}", topic "${params.topic}". Return JSON {"cards": [{"front": "...", "back": "..."}]}.`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              cards: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    front: { type: 'string' },
                    back: { type: 'string' },
                  },
                  required: ['front', 'back'],
                },
              },
            },
            required: ['cards'],
          },
        } as unknown as Record<string, unknown>,
      },
      6500,
    );
    if (interaction && 'output_text' in interaction) {
      try {
        const parsed = JSON.parse((interaction.output_text ?? '').trim()) as {
          cards?: Array<{ front?: string; back?: string }>;
        };
        if (Array.isArray(parsed.cards) && parsed.cards.length > 0) {
          return parsed.cards
            .filter((c) => c.front && c.back)
            .slice(0, count)
            .map((c) => ({ front: String(c.front), back: String(c.back) }));
        }
      } catch (_) {}
    }
  }

  return [
    {
      front: `Define the core principle of ${params.topic} in ${params.subject}.`,
      back: `State the foundational definition, primary variables, and why ${params.topic} matters in ${params.subject}.`,
    },
    {
      front: `What are the key prerequisites or boundary conditions for ${params.topic}?`,
      back: `Identify when ${params.topic} applies cleanly and what assumptions break at edge cases.`,
    },
    {
      front: `Give one real-world or exam-style application of ${params.topic}.`,
      back: `Walk through an input-to-output example demonstrating ${params.topic} step by step.`,
    },
    {
      front: `What is the most common mistake students make with ${params.topic}?`,
      back: `Verify assumptions and units/edge cases before applying a shortcut rule.`,
    },
  ].slice(0, count);
}

export async function generateRoadmapMilestones(params: {
  goal: string;
  days: number;
  learningTarget: string;
}): Promise<
  Array<{
    num: string;
    topic: string;
    objectives: string;
    concepts: string[];
    estTime: string;
  }>
> {
  const count = Math.max(4, Math.min(12, Math.round(params.days / 2.5)));
  const estDaysPerLevel = Math.max(1, Math.round(params.days / count));
  const ai = getGenAIClient();

  if (ai) {
    const interaction = await createInteractionResilient(
      ai,
      {
        input: `Design a structured ${count}-level progressive learning roadmap to achieve "${params.goal}" in ${params.days} days (target: "${params.learningTarget}"). Return JSON {"levels": [{"topic": "...", "objectives": "...", "concepts": ["...", "...", "..."]}]}.`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              levels: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    topic: { type: 'string' },
                    objectives: { type: 'string' },
                    concepts: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['topic', 'objectives', 'concepts'],
                },
              },
            },
            required: ['levels'],
          },
        } as unknown as Record<string, unknown>,
      },
      6500,
    );
    if (interaction && 'output_text' in interaction) {
      try {
        const parsed = JSON.parse((interaction.output_text ?? '').trim()) as {
          levels?: Array<{ topic?: string; objectives?: string; concepts?: string[] }>;
        };
        if (Array.isArray(parsed.levels) && parsed.levels.length >= 3) {
          return parsed.levels.slice(0, count).map((lvl, idx) => ({
            num: String(idx + 1).padStart(2, '0'),
            topic: String(lvl.topic || `Milestone ${idx + 1}`),
            objectives: String(
              lvl.objectives || `Master ${lvl.topic} for ${params.goal} (${params.learningTarget}).`,
            ),
            concepts: Array.isArray(lvl.concepts)
              ? lvl.concepts.map(String).slice(0, 4)
              : ['Core Principles', 'Active Recall', 'Practice Drill'],
            estTime: `Day ${idx * estDaysPerLevel + 1}–${Math.min(params.days, (idx + 1) * estDaysPerLevel)} (~${estDaysPerLevel * 45} mins)`,
          }));
        }
      } catch (_) {}
    }
  }

  const defaultStages = [
    `Foundations of ${params.goal}`,
    'Core Terminology & Mental Models',
    'Essential Building Blocks',
    'Applied Patterns & Logic',
    'Structured Problem Solving',
    'Intermediate Techniques',
    'Deep Practice & Drills',
    'Edge Cases & Debugging',
    'System Integration',
    'Optimization & Speed',
    'Real-World Synthesis',
    'Mastery Assessment',
  ];

  return Array.from({ length: count }, (_, idx) => {
    const topic = defaultStages[idx % defaultStages.length];
    return {
      num: String(idx + 1).padStart(2, '0'),
      topic,
      objectives: `Master ${topic} within your ${params.days}-day ${params.goal} trajectory (${params.learningTarget}).`,
      concepts: [`${topic} Core`, 'Active Recall', 'Applied Exercise'],
      estTime: `Day ${idx * estDaysPerLevel + 1}–${Math.min(params.days, (idx + 1) * estDaysPerLevel)} (~${estDaysPerLevel * 45} mins)`,
    };
  });
}
