import type { DatabaseSync } from 'node:sqlite';
import { AI_MODELS, type AiMode, type AiRuntimeStatus, rulesStatus, shouldUseGemini } from './config.ts';
import { GeminiTransport } from './geminiTransport.ts';
import {
  discoverLocalAi,
  forgetLocalAi,
  LOCAL_AI_ROLES,
  type LocalAiChoice,
  type LocalAiRole,
  type LocalModel,
  readLocalAiChoice,
  type ResolvedLocalAi,
  resolveLocalAi,
} from './localModels.ts';
import { OpenAiCompatibleTransport } from './openAiCompatible.ts';
import { canRenderPdf, type PdfRenderer } from './pdfPages.ts';
import { type AiProvider, LocalPersianRuleProvider, ModelAiProvider } from './provider.ts';
import { AiAbilityMissingError, type AiTransport, redactSecrets } from './transport.ts';

/**
 * Where an AI answer comes from: the model on the business's own computer, then the built-in
 * Persian rules. Nothing here can reach an outside service.
 */
export interface LocalAi {
  label: string;
  /** The model that answers questions, or the one that is there when none does. */
  model: string;
  provider: AiProvider;
  transport: AiTransport;
  has: Record<LocalAiRole, boolean>;
  source?: 'server_local' | 'gemini';
}

export const LOCAL_AI_LABEL = 'هوش مصنوعی بریس';
export const GEMINI_AI_LABEL = 'Gemini';
export const NO_MODEL_FA = 'هوش مصنوعی بریس روی این رایانه وصل نیست. راه وصل کردن آن در تنظیمات، بخش هوش مصنوعی، آمده است.';

let cachedGeminiAi: { model: string; ai: LocalAi } | null = null;

function geminiAi(options: { renderPdf?: PdfRenderer } = {}): LocalAi {
  const model = AI_MODELS.agent;
  if (!options.renderPdf && cachedGeminiAi && cachedGeminiAi.model === model) {
    return cachedGeminiAi.ai;
  }
  const transport = new GeminiTransport(model);
  const ai: LocalAi = {
    label: GEMINI_AI_LABEL,
    model,
    provider: new ModelAiProvider(transport, options),
    transport,
    has: { chat: true, vision: true, hear: true, speak: true },
    source: 'gemini',
  };
  if (!options.renderPdf) cachedGeminiAi = { model, ai };
  return ai;
}

export function localAiFrom(resolved: ResolvedLocalAi, options: { renderPdf?: PdfRenderer } = {}): LocalAi | null {
  const { chat, vision, hear, speak } = resolved;
  const main = chat ?? vision ?? hear ?? speak;
  if (!main) return null;
  const label = `${LOCAL_AI_LABEL} · ${main.model}`;
  const transport = new OpenAiCompatibleTransport({ label, chat, vision, hear, speak, speakVoice: process.env.LOCAL_AI_TTS_VOICE?.trim() || undefined });
  return {
    label: LOCAL_AI_LABEL,
    model: main.model,
    provider: new ModelAiProvider(transport, options),
    transport,
    has: { chat: chat !== null, vision: vision !== null, hear: hear !== null, speak: speak !== null },
  };
}

/** The model this business uses right now, or null when none is connected. */
export async function localAiFor(db: DatabaseSync, businessId: string): Promise<LocalAi | null> {
  if (shouldUseGemini()) return geminiAi();
  return localAiFrom(resolveLocalAi(await discoverLocalAi(), readLocalAiChoice(db, businessId)));
}

/** What to tell the person when the model did not answer. Never the program's own words. */
export function describeAiFailure(err: unknown): string {
  if (err instanceof AiAbilityMissingError) return err.message;
  const activeLabel = shouldUseGemini() ? GEMINI_AI_LABEL : LOCAL_AI_LABEL;
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (status === 404) return `${activeLabel}: مدل انتخاب‌شده در دسترس نیست.`;
  if (status === 401 || status === 403) return `${activeLabel}: سرویس مدل اجازهٔ دسترسی نداد.`;
  if (/^TIMEOUT/i.test(message)) return `${activeLabel}: پاسخ به‌موقع نرسید.`;
  if (/^CUT_OFF/.test(message)) return `${activeLabel}: پاسخ نیمه‌تمام ماند. فایل را کوچک‌تر کنید یا ظرفیت متن مدل (context) را بیشتر کنید.`;
  if (/^UNREACHABLE/.test(message)) return `${activeLabel}: ارتباط با سرویس مدل برقرار نشد.`;
  if (typeof status === 'number' && status >= 500) return `${activeLabel}: سرویس مدل موقتاً پاسخ نداد.`;
  // Messages written by Beris itself are Persian and meant to be read.
  if (/^[\u0600-\u06ff]/.test(message)) return message;
  return `${activeLabel}: پاسخ درستی نداد.`;
}

/** Logs a failure without the question or the answer, and looks for the model again next time. */
export function noteAiFailure(err: unknown): void {
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (!shouldUseGemini() && (/^UNREACHABLE/.test(message) || status === 404)) forgetLocalAi();
  console.error(`[beris-ai] failed${typeof status === 'number' ? ` status=${status}` : ''} ${redactSecrets(message)}`);
}

export function modelStatus(ai: LocalAi): AiRuntimeStatus {
  return { mode: 'online', model: `${ai.label} · ${ai.model}`, fallbackUsed: false, source: ai.source ?? 'server_local' };
}

/** Asks the model; when it is missing or fails, the built-in rules answer and the status says why. */
export async function runAiTask<T>(
  mode: AiMode | undefined,
  task: (provider: AiProvider) => Promise<T>,
  ai: LocalAi | null
): Promise<{ result: T; aiStatus: AiRuntimeStatus }> {
  let failure: string | undefined;
  if (mode !== 'local' && ai?.has.chat) {
    try {
      return { result: await task(ai.provider), aiStatus: modelStatus(ai) };
    } catch (err) {
      failure = describeAiFailure(err);
      noteAiFailure(err);
    }
  }
  return {
    result: await task(new LocalPersianRuleProvider()),
    aiStatus: rulesStatus({ chosen: mode === 'local', reason: failure, attemptedModel: failure ? ai?.model : undefined }),
  };
}

/** For work the built-in rules cannot do (reading a picture or a document). Throws a message for the person. */
export async function readWithAi<T>(
  mode: AiMode | undefined,
  task: (provider: AiProvider) => Promise<T>,
  ai: LocalAi | null
): Promise<{ result: T; aiStatus: AiRuntimeStatus }> {
  if (mode === 'local') return { result: await task(new LocalPersianRuleProvider()), aiStatus: rulesStatus({ chosen: true }) };
  if (!ai) throw new AiAbilityMissingError(NO_MODEL_FA);
  try {
    return { result: await task(ai.provider), aiStatus: modelStatus(ai) };
  } catch (err) {
    if (!(err instanceof AiAbilityMissingError)) noteAiFailure(err);
    throw new Error(describeAiFailure(err), { cause: err });
  }
}

export type AbilityId = 'chat' | 'assistant' | 'photo' | 'pdf' | 'excel' | 'hear' | 'speak';

export interface AiSetupDescription {
  connected: boolean;
  /** The model that answers questions. */
  model: string | null;
  source?: 'gemini' | 'server_local';
  servers: string[];
  models: LocalModel[];
  choice: LocalAiChoice;
  /** What is used for each kind of work now, chosen or automatic. */
  using: Record<LocalAiRole, { server: string; model: string } | null>;
  missingChoices: LocalAiRole[];
  abilities: Array<{ id: AbilityId; ready: boolean; model: string | null; missing: 'chat_model' | 'tool_model' | 'vision_model' | 'hearing_model' | 'speaking_model' | 'pdf_renderer' | null }>;
  checkedAtIso: string;
}

/** Everything Settings shows about the AI. */
export async function describeAiSetup(db: DatabaseSync, businessId: string, options: { force?: boolean } = {}): Promise<AiSetupDescription> {
  if (shouldUseGemini()) {
    const model = AI_MODELS.agent;
    const hearModel = AI_MODELS.transcribe;
    const speakModel = AI_MODELS.tts;
    const pdf = await canRenderPdf();
    return {
      connected: true,
      model,
      source: 'gemini',
      servers: ['Gemini API'],
      models: [
        {
          server: 'env',
          serverLabel: 'Gemini API',
          id: model,
          can: { chat: true, tools: true, vision: true, hears: true, speaks: true },
          declared: true,
        },
      ],
      choice: readLocalAiChoice(db, businessId),
      using: {
        chat: { server: 'env', model },
        vision: { server: 'env', model },
        hear: { server: 'env', model: hearModel },
        speak: { server: 'env', model: speakModel },
      },
      missingChoices: [],
      abilities: [
        { id: 'chat', ready: true, model, missing: null },
        { id: 'assistant', ready: true, model, missing: null },
        { id: 'photo', ready: true, model, missing: null },
        { id: 'pdf', ready: pdf, model: pdf ? model : null, missing: pdf ? null : 'pdf_renderer' },
        { id: 'excel', ready: true, model, missing: null },
        { id: 'hear', ready: true, model: hearModel, missing: null },
        { id: 'speak', ready: true, model: speakModel, missing: null },
      ],
      checkedAtIso: new Date().toISOString(),
    };
  }
  const found = await discoverLocalAi(options);
  const choice = readLocalAiChoice(db, businessId);
  const resolved = resolveLocalAi(found, choice);
  const pdf = await canRenderPdf();
  const using = Object.fromEntries(
    LOCAL_AI_ROLES.map((role) => {
      const endpoint = resolved[role];
      return [role, endpoint ? { server: found.addresses.find((address) => address.baseUrl === endpoint.baseUrl)!.id, model: endpoint.model } : null];
    })
  ) as AiSetupDescription['using'];
  const { chat, vision, hear, speak } = resolved;
  return {
    connected: chat !== null,
    model: chat?.model ?? null,
    source: 'server_local',
    servers: found.reachable.map((server) => server.label),
    models: found.models,
    choice,
    using,
    missingChoices: resolved.missingChoices,
    abilities: [
      { id: 'chat', ready: chat !== null, model: chat?.model ?? null, missing: chat ? null : 'chat_model' },
      { id: 'assistant', ready: Boolean(chat?.tools), model: chat?.tools ? chat.model : null, missing: !chat ? 'chat_model' : chat.tools ? null : 'tool_model' },
      { id: 'photo', ready: vision !== null, model: vision?.model ?? null, missing: vision ? null : 'vision_model' },
      { id: 'pdf', ready: vision !== null && pdf, model: vision && pdf ? vision.model : null, missing: !vision ? 'vision_model' : pdf ? null : 'pdf_renderer' },
      { id: 'excel', ready: chat !== null, model: chat?.model ?? null, missing: chat ? null : 'chat_model' },
      { id: 'hear', ready: hear !== null, model: hear?.model ?? null, missing: hear ? null : 'hearing_model' },
      { id: 'speak', ready: speak !== null, model: speak?.model ?? null, missing: speak ? null : 'speaking_model' },
    ],
    checkedAtIso: found.checkedAtIso,
  };
}
