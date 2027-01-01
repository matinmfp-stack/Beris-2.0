import { GoogleGenAI } from '@google/genai';

export interface AiRuntimeStatus {
  /** `online`: a model answered. `local`: the built-in Persian rules did. */
  mode: 'online' | 'local';
  model: string;
  attemptedModel?: string;
  fallbackUsed: boolean;
  reason?: string;
  source?: 'server_local' | 'gemini';
}

export const AI_MODELS = {
  instant: process.env.GEMINI_INSTANT_MODEL?.trim() || 'gemini-3.5-flash-lite',
  fastMultimodal: process.env.GEMINI_FAST_MODEL?.trim() || 'gemini-3.5-flash-lite',
  agent: process.env.GEMINI_AGENT_MODEL?.trim() || 'gemini-3.5-flash-lite',
  transcribe: process.env.GEMINI_TRANSCRIBE_MODEL?.trim() || 'gemini-3.5-transcribe',
  tts: process.env.GEMINI_TTS_MODEL?.trim() || 'gemini-3.8-flash-lite-tts',
} as const;

export function getConfiguredGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') return null;
  return key;
}

export function isGeminiConfigured(): boolean {
  return getConfiguredGeminiApiKey() !== null;
}

/** True when Gemini should handle requests instead of local Ollama/OpenAI-compatible discovery. */
export function shouldUseGemini(): boolean {
  if (!isGeminiConfigured()) return false;
  if (process.env.AI_PROVIDER?.trim().toLowerCase() === 'local') return false;
  if (process.env.LOCAL_AI_BASE_URL?.trim()) return false;
  return true;
}

export function createGeminiClient(apiKey?: string): GoogleGenAI {
  const resolvedKey = apiKey ?? getConfiguredGeminiApiKey() ?? '';
  return new GoogleGenAI({
    apiKey: resolvedKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// Audio transcription and TTS models require v1beta on @google/genai >= 3.0.0.
export function createGeminiAudioClient(apiKey?: string): GoogleGenAI {
  const resolvedKey = apiKey ?? getConfiguredGeminiApiKey() ?? '';
  return new GoogleGenAI({
    apiKey: resolvedKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export const RULES_MODEL_ID = 'local-persian-rules';

/** `local` here means the built-in rules, the choice a person makes in Settings to leave the model out. */
export type AiMode = 'beris' | 'local';

export function rulesStatus(options: { chosen?: boolean; reason?: string; attemptedModel?: string } = {}): AiRuntimeStatus {
  return {
    mode: 'local',
    model: RULES_MODEL_ID,
    fallbackUsed: !options.chosen,
    reason: options.reason ?? (options.chosen ? 'قواعد داخلی انتخاب شده است.' : 'هوش مصنوعی بریس وصل نیست.'),
    ...(options.attemptedModel ? { attemptedModel: options.attemptedModel } : {}),
  };
}

/**
 * Safely parses JSON returned by a model even when wrapped in markdown
 * code fences (```json ... ```) or accompanied by brief prose.
 */
export function safeParseAiJson<T>(rawText: string | undefined | null, fallback?: T): T {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    if (fallback !== undefined) return fallback;
    throw new Error('پاسخ خالی از سرویس هوش مصنوعی دریافت شد.');
  }

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(unfenced) as T;
  } catch {
    const objStart = unfenced.indexOf('{');
    const objEnd = unfenced.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      try {
        return JSON.parse(unfenced.slice(objStart, objEnd + 1)) as T;
      } catch {
        // Fall through to array / error check
      }
    }
    const arrStart = unfenced.indexOf('[');
    const arrEnd = unfenced.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
      try {
        return JSON.parse(unfenced.slice(arrStart, arrEnd + 1)) as T;
      } catch {
        // Fall through
      }
    }
    if (fallback !== undefined) return fallback;
    throw new Error('ساختار خروجی هوش مصنوعی قابل خواندن نبود.');
  }
}

