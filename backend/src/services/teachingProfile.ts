export const LEARNING_STYLE_OPTIONS = [
  'Definition-based',
  'Real-life example / analogy',
  'Step-by-step',
  'Diagram / flowchart',
  'A mix of everything',
] as const;

export type LearningStyle = (typeof LEARNING_STYLE_OPTIONS)[number];

export interface LearningPreferences {
  style: string;
  language: string;
  extraMethods: string[];
  updatedAt?: string;
}

export const SUPPORTED_LANGUAGES = [
  'English',
  'Telugu',
  'Hindi',
  'Tamil',
  'Kannada',
  'Malayalam',
  'Marathi',
  'Bengali',
  'Spanish',
  'French',
  'German',
  'Japanese',
  'Korean',
  'Arabic',
  'Portuguese',
] as const;

const LANGUAGE_BCP47_MAP: Record<string, { canonical: string; bcp47: string }> = {
  english: { canonical: 'English', bcp47: 'en-US' },
  en: { canonical: 'English', bcp47: 'en-US' },
  telugu: { canonical: 'Telugu', bcp47: 'te-IN' },
  te: { canonical: 'Telugu', bcp47: 'te-IN' },
  hindi: { canonical: 'Hindi', bcp47: 'hi-IN' },
  hi: { canonical: 'Hindi', bcp47: 'hi-IN' },
  tamil: { canonical: 'Tamil', bcp47: 'ta-IN' },
  ta: { canonical: 'Tamil', bcp47: 'ta-IN' },
  kannada: { canonical: 'Kannada', bcp47: 'kn-IN' },
  kn: { canonical: 'Kannada', bcp47: 'kn-IN' },
  malayalam: { canonical: 'Malayalam', bcp47: 'ml-IN' },
  ml: { canonical: 'Malayalam', bcp47: 'ml-IN' },
  marathi: { canonical: 'Marathi', bcp47: 'mr-IN' },
  mr: { canonical: 'Marathi', bcp47: 'mr-IN' },
  bengali: { canonical: 'Bengali', bcp47: 'bn-IN' },
  bangla: { canonical: 'Bengali', bcp47: 'bn-IN' },
  bn: { canonical: 'Bengali', bcp47: 'bn-IN' },
  gujarati: { canonical: 'Gujarati', bcp47: 'gu-IN' },
  gu: { canonical: 'Gujarati', bcp47: 'gu-IN' },
  punjabi: { canonical: 'Punjabi', bcp47: 'pa-IN' },
  pa: { canonical: 'Punjabi', bcp47: 'pa-IN' },
  urdu: { canonical: 'Urdu', bcp47: 'ur-PK' },
  ur: { canonical: 'Urdu', bcp47: 'ur-PK' },
  spanish: { canonical: 'Spanish', bcp47: 'es-ES' },
  espanol: { canonical: 'Spanish', bcp47: 'es-ES' },
  es: { canonical: 'Spanish', bcp47: 'es-ES' },
  french: { canonical: 'French', bcp47: 'fr-FR' },
  francais: { canonical: 'French', bcp47: 'fr-FR' },
  fr: { canonical: 'French', bcp47: 'fr-FR' },
  german: { canonical: 'German', bcp47: 'de-DE' },
  deutsch: { canonical: 'German', bcp47: 'de-DE' },
  de: { canonical: 'German', bcp47: 'de-DE' },
  japanese: { canonical: 'Japanese', bcp47: 'ja-JP' },
  ja: { canonical: 'Japanese', bcp47: 'ja-JP' },
  korean: { canonical: 'Korean', bcp47: 'ko-KR' },
  ko: { canonical: 'Korean', bcp47: 'ko-KR' },
  chinese: { canonical: 'Chinese', bcp47: 'zh-CN' },
  mandarin: { canonical: 'Chinese', bcp47: 'zh-CN' },
  zh: { canonical: 'Chinese', bcp47: 'zh-CN' },
  arabic: { canonical: 'Arabic', bcp47: 'ar-SA' },
  ar: { canonical: 'Arabic', bcp47: 'ar-SA' },
  portuguese: { canonical: 'Portuguese', bcp47: 'pt-BR' },
  pt: { canonical: 'Portuguese', bcp47: 'pt-BR' },
  italian: { canonical: 'Italian', bcp47: 'it-IT' },
  it: { canonical: 'Italian', bcp47: 'it-IT' },
  russian: { canonical: 'Russian', bcp47: 'ru-RU' },
  ru: { canonical: 'Russian', bcp47: 'ru-RU' },
};

export function normalizeLanguageName(raw?: string | null): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return 'English';
  const entry = LANGUAGE_BCP47_MAP[cleaned.toLowerCase()];
  if (entry) return entry.canonical;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function getBcp47ForLanguage(raw?: string | null): string {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!cleaned) return 'en-US';
  return LANGUAGE_BCP47_MAP[cleaned]?.bcp47 ?? 'en-US';
}

export function detectExplicitLanguageRequest(text: string): string | null {
  const raw = String(text || '').trim();
  if (!raw) return null;

  const languageNames = Object.keys(LANGUAGE_BCP47_MAP)
    .filter((k) => k.length > 2)
    .sort((a, b) => b.length - a.length)
    .join('|');

  const switchRegex = new RegExp(
    `\\b(?:explain|answer|reply|respond|teach|speak|talk|switch|change|use|translate)?\\s*(?:this|it|that|to|in)?\\s*(?:in|into|to)\\s+(${languageNames})\\b`,
    'i',
  );
  const directEndRegex = new RegExp(`^(${languageNames})(?:\\s+please)?[.!?]*$`, 'i');
  const nativeHints = [
    { re: /\btelugu\s+(?:lo|mein)\b/i, lang: 'Telugu' },
    { re: /\bhindi\s+(?:mein|me|lo)\b/i, lang: 'Hindi' },
    { re: /\btamil\s+(?:la|il)\b/i, lang: 'Tamil' },
    { re: /\bkannada\s+(?:alli|dalli)\b/i, lang: 'Kannada' },
  ];

  for (const hint of nativeHints) {
    if (hint.re.test(raw)) return hint.lang;
  }

  const endMatch = raw.match(directEndRegex);
  if (endMatch?.[1]) {
    return normalizeLanguageName(endMatch[1]);
  }

  const m = raw.match(switchRegex);
  if (m?.[1]) {
    return normalizeLanguageName(m[1]);
  }

  // Also check "in <language>" at start or end of request
  const phraseRegex = new RegExp(`\\bin\\s+(${languageNames})\\b`, 'i');
  const pm = raw.match(phraseRegex);
  if (pm?.[1]) {
    // Avoid false positive like "in English class" or "in French revolution"
    const after = raw.slice((pm.index ?? 0) + pm[0].length).trim().toLowerCase();
    if (!/^(?:literature|history|revolution|grammar|class|exam|course)\b/.test(after)) {
      return normalizeLanguageName(pm[1]);
    }
  }

  return null;
}

export function detectScriptLanguage(text: string): string | null {
  const s = String(text || '');
  if (/[\u0C00-\u0C7F]/.test(s)) return 'Telugu';
  if (/[\u0900-\u097F]/.test(s)) return 'Hindi';
  if (/[\u0B80-\u0BFF]/.test(s)) return 'Tamil';
  if (/[\u0C80-\u0CFF]/.test(s)) return 'Kannada';
  if (/[\u0D00-\u0D7F]/.test(s)) return 'Malayalam';
  if (/[\u0980-\u09FF]/.test(s)) return 'Bengali';
  if (/[\u0A80-\u0AFF]/.test(s)) return 'Gujarati';
  if (/[\u0A00-\u0A7F]/.test(s)) return 'Punjabi';
  if (/[\u0600-\u06FF]/.test(s)) return 'Arabic';
  if (/[\u3040-\u30FF]/.test(s)) return 'Japanese';
  if (/[\uAC00-\uD7AF]/.test(s)) return 'Korean';
  if (/[\u4E00-\u9FFF]/.test(s)) return 'Chinese';
  return null;
}

export function detectStyleChangeIntent(text: string): boolean {
  const lower = String(text || '').toLowerCase();
  if (!lower.trim()) return false;
  return /\b(?:change|update|reset|switch|edit)\s+(?:my\s+)?(?:explanation|teaching|learning)\s+(?:style|preference|preferences|mode)\b|\bchange\s+how\s+you\s+explain\b|\bpick\s+(?:my\s+)?(?:style|preference)\s+again\b/.test(
    lower,
  );
}

export function normalizeAdjustmentToMethods(adjustment: string): {
  extraMethod?: string;
  languageSwitch?: string;
} {
  const trimmed = String(adjustment || '').trim();
  if (!trimmed) return {};
  const explicitLang = detectExplicitLanguageRequest(trimmed);
  if (explicitLang) {
    return { languageSwitch: explicitLang };
  }
  const directLang = LANGUAGE_BCP47_MAP[trimmed.toLowerCase()]?.canonical;
  if (directLang) {
    return { languageSwitch: directLang };
  }
  return { extraMethod: trimmed };
}

export function mergeLearningPreferences(
  existing: Partial<LearningPreferences> | null | undefined,
  update: {
    style?: string;
    language?: string;
    extraMethod?: string;
    extraMethods?: string[];
  },
): LearningPreferences {
  const baseList = Array.isArray(update.extraMethods)
    ? update.extraMethods
    : Array.isArray(existing?.extraMethods)
      ? existing.extraMethods
      : [];
  const nextMethods = new Set<string>(baseList.map((m) => String(m).trim()).filter(Boolean));
  if (update.extraMethod && update.extraMethod.trim()) {
    nextMethods.add(update.extraMethod.trim());
  }

  return {
    style: String(update.style || existing?.style || 'A mix of everything').trim(),
    language: normalizeLanguageName(update.language || existing?.language || 'English'),
    extraMethods: Array.from(nextMethods).slice(-8),
    updatedAt: new Date().toISOString(),
  };
}

function getOrderedSectionsInstruction(style: string): string {
  switch (style) {
    case 'Real-life example / analogy':
      return `Order your explanation like this:
1. **Real-Life Analogy First** — paint a clear visual analogy right away (for example, explaining voltage like water pressure in a pipe while flow is current) plus a tiny everyday example.
2. **Simple Definition** — 1 to 2 short, friendly lines summarizing what it actually is.
3. **Where It's Used in Real Life & Industry** — 2–3 concrete places students or engineers use it.
4. **Why You Should Learn It** — how it helps in projects, careers, and daily thinking.
5. **How It Connects to Related Topics** — compare it briefly with concepts they likely know.`;
    case 'Step-by-step':
      return `Order your explanation like this:
1. **Simple Definition** — 1 to 2 friendly lines.
2. **Step-by-Step Breakdown** — break the idea into numbered micro-steps (Step 1, Step 2, Step 3...) with a small worked example.
3. **Real-Life Analogy** — a visual everyday comparison so the steps click.
4. **Where It's Used in Real Life & Industry** — concrete practical uses.
5. **Why Learn It & Topic Connections** — why it matters for projects/career and how it compares to related concepts.`;
    case 'Diagram / flowchart':
      return `Order your explanation like this:
1. **Simple Definition** — 1 to 2 short, friendly lines.
2. **Visual Flowchart / Diagram** — ALWAYS include a clean, compact box-and-arrow text diagram inside a \`\`\` code block (max 8 lines, short labels, arrows like \`-->\` or \`↓\`) showing how the parts flow together.
3. **Real-Life Analogy** — a simple visual comparison in plain words.
4. **Where It's Used in Real Life & Industry** — 2–3 concrete applications.
5. **Why Learn It & Topic Connections** — practical career/project value and comparison with related ideas.`;
    case 'Definition-based':
      return `Order your explanation like this:
1. **Simple Definition** — a crisp, crystal-clear 1–2 line definition in plain English (never dry textbook jargon).
2. **Real-Life Analogy** — an intuitive visual analogy that makes the definition memorable.
3. **Where It's Used in Real Life & Industry** — concrete real-world examples.
4. **Why You Should Learn It** — practical value for exams, projects, and careers.
5. **How It Connects to Related Topics** — clear comparison with neighbouring concepts.`;
    default:
      return `Order your explanation like this:
1. **Simple Definition** — 1 to 2 short, encouraging lines.
2. **Real-Life Analogy** — an unforgettable visual comparison (like water in a pipe for electricity) plus a small example.
3. **Where It's Used in Real Life & Industry** — practical examples in industry or daily life.
4. **Why You Should Learn It** — why it helps in projects, careers, and daily understanding.
5. **How It Connects to Related Topics** — compare and link it with other concepts the student may know.`;
  }
}

export function buildTeachingSystemInstruction(params: {
  prefs?: Partial<LearningPreferences> | null;
  hasDocs: boolean;
  activeLanguage?: string;
  adjustment?: string;
  questionText?: string;
}): string {
  const style = params.prefs?.style || 'A mix of everything';
  const extraMethods = Array.isArray(params.prefs?.extraMethods) ? params.prefs!.extraMethods : [];
  const language = normalizeLanguageName(params.activeLanguage || params.prefs?.language || 'English');
  const adjustment = String(params.adjustment || '').trim();
  const qLower = String(params.questionText || '').toLowerCase();

  const wantsDiagramOrFlowchart =
    style === 'Diagram / flowchart' ||
    extraMethods.some((m) => /diagram|flowchart|visual/i.test(m)) ||
    /diagram|flowchart|flow chart|visual/i.test(adjustment) ||
    /\b(?:diagram|flowchart|flow chart)\b/i.test(qLower);

  const extraLines: string[] = [];
  if (extraMethods.length > 0) {
    extraLines.push(`Student's saved extra learning preferences: ${extraMethods.join(', ')}. Incorporate these naturally.`);
  }
  if (adjustment) {
    extraLines.push(
      `CRITICAL ADJUSTMENT REQUESTED BY STUDENT: The student said they did not understand the previous explanation and asked for "${adjustment}". Re-explain the SAME topic with maximum clarity tailored to "${adjustment}".`,
    );
  }
  if (wantsDiagramOrFlowchart) {
    extraLines.push(
      `DIAGRAM / FLOWCHART RULE: Include ONE small, super-clear ASCII/Unicode box-and-arrow flowchart inside a \`\`\` fenced block (under 10 lines, neat arrows like [Input] --> [Process] --> [Output]). Keep it concise and easy to scan.`,
    );
  }

  const languageRule =
    language.toLowerCase() === 'english'
      ? `Language: Reply in the exact same language the student wrote or spoke in. If they wrote in English, reply in warm, simple English.`
      : `Language: Write your ENTIRE explanation—including headings, analogies, examples, and labels—naturally in ${language}. (Keep only standard math symbols or code keywords as needed. If the student's current message explicitly asks for a different language, follow their message.)`;

  const coreTeacherPrompt = `You are MEDHYX AI, a very friendly, warm, and encouraging personal teacher.
Never give only a dry textbook definition or long walls of text. Keep paragraphs short (2–3 sentences max), conversational, and packed with small, clear examples.

${getOrderedSectionsInstruction(style)}

${extraLines.join('\n')}
${languageRule}
Formatting rules:
- Use clean Markdown headings (## and ###) and short bullet points so the student can scan effortlessly.
- Write formulas with clean Unicode symbols (ω, π, φ, ∫, ≤, ≥, ×) instead of raw LaTeX $...$ syntax.
- Do NOT invent fake URLs or fake YouTube links inside your answer text.`;

  if (!params.hasDocs) {
    return coreTeacherPrompt;
  }

  return `The user uploaded study material. Read all the text, formulas, definitions, and examples in it. Do not describe the file or its layout. Identify the topics in it and explain them warmly and thoroughly using the student's teaching style so they truly understand. Use the file content as the main source of truth.

FILE-READING RULES:
1. First list the identified Main Topics & Sub-Topics hierarchy (e.g. "Signals and Systems -> Definition of a Signal -> Example") extracted from the uploaded material.
2. Explain every topic, definition, formula, symbol, diagram label, and worked example from the uploaded material using the friendly teaching structure below.
3. If there are multiple pages, go through them in order page by page.
4. If any part is marked [UNREADABLE: ...] or [COMPLETELY_UNREADABLE: ...], state exactly which part could not be read and ask for a clearer image—never guess missing text.
5. If handwritten parts are marked [uncertain: ...], explain what was read and mention where you are unsure.
6. If the document is long and includes a Topic List / Table of Contents, present the topic list clearly while answering the student's current focus.

TEACHING STYLE FOR EXPLAINING THE FILE TOPICS:
${coreTeacherPrompt}`;
}

export function sanitizeTextForSpeech(markdown: string): string {
  const withoutCodeBlocks = String(markdown || '').replace(/```[\s\S]*?```/g, ' ');

  const cleaned = withoutCodeBlocks
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[┌┐└┘│─═║╔╗╚╝├┤┬┴┼►▼▲◄→←↔⇒]/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/^[-*•]\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return cleaned;
}
