import { GoogleGenAI } from '@google/genai';

export const PRIMARY_MODEL = 'gemini-4-hydrogen';
export const FALLBACK_MODEL = 'gemini-3.5-flash-lite';

const modelCooldownUntil = new Map<string, number>();

export function getGenAIClient(timeoutMs = 20000): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function runWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Gemini timeout after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface ResilientInteractionResult {
  interaction: Awaited<ReturnType<GoogleGenAI['interactions']['create']>> | null;
  modelUsed: string | null;
  lastError: string | null;
}

export async function createInteractionResilientDetailed(
  ai: GoogleGenAI,
  payload: Omit<Parameters<GoogleGenAI['interactions']['create']>[0], 'model'>,
  timeoutMs = 15000,
): Promise<ResilientInteractionResult> {
  const now = Date.now();
  let lastError: string | null = null;

  for (const model of [PRIMARY_MODEL, FALLBACK_MODEL]) {
    const cooldown = modelCooldownUntil.get(model) ?? 0;
    if (cooldown > now) continue;
    try {
      const res = await runWithTimeout(
        ai.interactions.create({
          ...payload,
          model,
          store: false,
        } as Parameters<GoogleGenAI['interactions']['create']>[0]),
        timeoutMs,
      );
      return { interaction: res, modelUsed: model, lastError: null };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      lastError = msg;
      if (/429|rate limit|quota|resource_exhausted|timeout/i.test(msg)) {
        modelCooldownUntil.set(model, Date.now() + 60_000);
      }
      console.warn(`Gemini model ${model} failed:`, msg);
    }
  }

  return { interaction: null, modelUsed: null, lastError };
}
