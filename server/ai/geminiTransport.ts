import type { GoogleGenAI } from '@google/genai';
import {
  AI_MODELS,
  createGeminiAudioClient,
  createGeminiClient,
  getConfiguredGeminiApiKey,
} from './config.ts';
import {
  AiAbilityMissingError,
  AiServiceError,
  jsonInstruction,
  redactSecrets,
  type AgentConversation,
  type AgentStart,
  type AgentToolCall,
  type AgentToolResult,
  type AgentTurn,
  type AiTransport,
  type StructuredRequest,
} from './transport.ts';

const AGENT_STEP_TIMEOUT_MS = 90_000;
const AUDIO_TIMEOUT_MS = 90_000;

let cachedClient: GoogleGenAI | null = null;
let cachedClientKey: string | null = null;
let cachedAudioClient: GoogleGenAI | null = null;
let cachedAudioKey: string | null = null;

function getClient(): GoogleGenAI {
  const key = getConfiguredGeminiApiKey();
  if (!key) throw new AiAbilityMissingError('کلید سرویس Gemini در سرور تنظیم نشده است.');
  if (!cachedClient || cachedClientKey !== key) {
    cachedClient = createGeminiClient(key);
    cachedClientKey = key;
  }
  return cachedClient;
}

function getAudioClient(): GoogleGenAI {
  const key = getConfiguredGeminiApiKey();
  if (!key) throw new AiAbilityMissingError('کلید سرویس Gemini در سرور تنظیم نشده است.');
  if (!cachedAudioClient || cachedAudioKey !== key) {
    cachedAudioClient = createGeminiAudioClient(key);
    cachedAudioKey = key;
  }
  return cachedAudioClient;
}

function extractStatus(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const raw = (err as { status?: unknown; statusCode?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  const match = message.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function wrapError(err: unknown, modelId: string): AiServiceError {
  if (err instanceof AiServiceError) return err;
  const key = getConfiguredGeminiApiKey() ?? '';
  const status = extractStatus(err);
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError' || /TIMEOUT/i.test(message))) {
    return new AiServiceError(`TIMEOUT_${modelId}`, status);
  }
  return new AiServiceError(`${modelId}${status ? ` ${status}` : ''}: ${redactSecrets(message, key ? [key] : [])}`, status);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, modelId: string, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new AiServiceError(`TIMEOUT_${modelId}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AiServiceError(`TIMEOUT_${modelId}`)), timeoutMs);
        if (signal) {
          onAbort = () => reject(new AiServiceError(`TIMEOUT_${modelId}`));
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Gemini Interactions API adapter matching the shared `AiTransport` contract.
 * Keeps all requests strictly server-side with `store: false`.
 */
export class GeminiTransport implements AiTransport {
  readonly label: string;
  readonly modelId: string;

  constructor(modelId: string = AI_MODELS.agent) {
    this.modelId = modelId;
    this.label = `Gemini · ${modelId}`;
  }

  async generateJson(request: StructuredRequest): Promise<string> {
    const client = getClient();
    const input = request.parts.map((part) =>
      part.type === 'text'
        ? { type: 'text' as const, text: part.text }
        : { type: 'image' as const, data: part.data, mime_type: part.mimeType }
    );
    const hasSchema = request.schema !== undefined;
    const deadline = Date.now() + request.timeoutMs;

    const callOnce = async (withSchema: boolean) => {
      const remaining = Math.max(2_000, deadline - Date.now());
      const interaction = await withTimeout(
        client.interactions.create({
          model: this.modelId,
          system_instruction: withSchema ? request.system : jsonInstruction(request.system, request.schema),
          input,
          response_format: withSchema
            ? ({ type: 'text', mime_type: 'application/json', schema: request.schema } as never)
            : ({ type: 'text', mime_type: 'application/json' } as never),
          store: false,
        } as never),
        remaining,
        this.modelId
      );
      return ((interaction as { output_text?: string }).output_text ?? '').trim();
    };

    let text: string;
    try {
      text = await callOnce(hasSchema);
    } catch (err) {
      const wrapped = wrapError(err, this.modelId);
      if (hasSchema && wrapped.status === 400 && deadline - Date.now() > 2_000) {
        try {
          text = await callOnce(false);
        } catch (retryErr) {
          throw wrapError(retryErr, this.modelId);
        }
      } else {
        throw wrapped;
      }
    }
    if (!text) throw new AiServiceError(`EMPTY_RESPONSE_${this.modelId}`);
    return text;
  }

  startAgent(start: AgentStart): AgentConversation {
    const client = getClient();
    const history: Array<Record<string, unknown>> = [
      { type: 'user_input', content: [{ type: 'text', text: start.userText }] },
    ];
    const tools = start.tools.map((tool) => ({
      type: 'function' as const,
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));

    return {
      send: async (results?: AgentToolResult[]): Promise<AgentTurn> => {
        for (const result of results ?? []) {
          history.push({
            type: 'function_result',
            call_id: result.callId,
            name: result.name,
            result: result.result,
          });
        }
        try {
          const interaction = (await withTimeout(
            client.interactions.create({
              model: this.modelId,
              system_instruction: start.system,
              input: history,
              ...(tools.length > 0 ? { tools } : {}),
              store: false,
            } as never),
            AGENT_STEP_TIMEOUT_MS,
            this.modelId,
            start.signal
          )) as {
            output_text?: string;
            steps?: Array<Record<string, unknown>>;
          };

          const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
          history.push(...steps);

          const calls: AgentToolCall[] = [];
          for (let i = 0; i < steps.length; i += 1) {
            const step = steps[i];
            if (step?.type === 'function_call') {
              const rawArgs = step.arguments;
              const args =
                rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
                  ? (rawArgs as Record<string, unknown>)
                  : {};
              calls.push({
                id: typeof step.id === 'string' && step.id ? step.id : `call_${history.length}_${i}`,
                name: typeof step.name === 'string' ? step.name : 'unknown',
                args,
              });
            }
          }

          return {
            text: (interaction.output_text ?? '').trim(),
            calls,
          };
        } catch (err) {
          throw wrapError(err, this.modelId);
        }
      },
    };
  }

  async transcribe(audioBase64: string, mimeType: string, lang: 'fa' | 'en'): Promise<string> {
    const audioClient = getAudioClient();
    const promptText =
      lang === 'en'
        ? 'Transcribe this short business command accurately. Output only the spoken words.'
        : 'این دستور صوتی فارسی درباره مدیریت کسب‌وکار یا فاکتور را دقیق به متن فارسی تبدیل کن. فقط متن گفته‌شده را برگردان.';
    try {
      const interaction = (await withTimeout(
        audioClient.interactions.create({
          model: AI_MODELS.transcribe,
          input: [
            { type: 'audio', data: audioBase64, mime_type: mimeType },
            { type: 'text', text: promptText },
          ],
          store: false,
        } as never),
        AUDIO_TIMEOUT_MS,
        AI_MODELS.transcribe
      )) as { output_text?: string };
      return (interaction.output_text ?? '').trim();
    } catch (err) {
      throw wrapError(err, AI_MODELS.transcribe);
    }
  }

  async speak(text: string, lang: 'fa' | 'en'): Promise<string | null> {
    const audioClient = getAudioClient();
    const clean = text.slice(0, 1400).trim();
    if (!clean) return null;
    try {
      const interaction = (await withTimeout(
        audioClient.interactions.create({
          model: AI_MODELS.tts,
          input: [
            {
              type: 'text',
              text: clean,
              annotations: [
                {
                  type: 'speech_metadata',
                  style:
                    lang === 'en'
                      ? 'Clear, calm, executive business assistant'
                      : 'دستیار مدیر کسب‌وکار، شمرده، گرم و حرفه‌ای به زبان فارسی',
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [{ language: lang === 'en' ? 'en-US' : 'fa-IR', voice: 'Kore' }],
          },
          store: false,
        } as never),
        AUDIO_TIMEOUT_MS,
        AI_MODELS.tts
      )) as { output_audio?: { data?: string } };
      const data = interaction.output_audio?.data;
      return typeof data === 'string' && data.length > 0 ? data : null;
    } catch (err) {
      throw wrapError(err, AI_MODELS.tts);
    }
  }
}
