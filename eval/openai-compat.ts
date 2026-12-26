import fs from 'node:fs';
import path from 'node:path';
import type { LlmMessage, LlmRoleConfig } from '../src/core/types.js';

export type EvalRole = 'chat' | 'sim_user' | 'judge';

export const DEFAULT_GEMINI_OPENAI_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai';

/**
 * Loads KEY=VALUE pairs from repo .env without overwriting existing process.env vars.
 */
export function loadDotEnv(repoRoot: string): void {
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function resolveRoleConfig(role: EvalRole): LlmRoleConfig {
  const prefix = role.toUpperCase();
  const apiKey =
    process.env[`${prefix}_API_KEY`] ||
    process.env.GEMINI_API_KEY ||
    process.env.OPENAI_API_KEY ||
    '';
  const baseUrl = (
    process.env[`${prefix}_BASE_URL`] ||
    process.env.OPENAI_BASE_URL ||
    DEFAULT_GEMINI_OPENAI_BASE_URL
  ).replace(/\/+$/, '');
  const defaultModel = role === 'judge' ? 'gemini-3-flash-preview' : 'gemini-3.5-flash-lite';
  const model = process.env[`${prefix}_MODEL`] || defaultModel;
  const defaultEffort = role === 'judge' ? 'low' : 'none';
  const rawEffort = process.env[`${prefix}_REASONING_EFFORT`] || defaultEffort;
  const reasoningEffort = ['none', 'low', 'medium', 'high'].includes(rawEffort)
    ? (rawEffort as LlmRoleConfig['reasoningEffort'])
    : defaultEffort;

  if (!apiKey) {
    throw new Error(
      `Missing API key for role "${role}". Set ${prefix}_API_KEY or GEMINI_API_KEY in .env.`,
    );
  }

  return {
    apiKey,
    baseUrl,
    model,
    temperature: role === 'judge' ? 0.1 : 0.7,
    reasoningEffort,
  };
}

export interface RetryAttemptRecord {
  attempt: number;
  status?: number;
  reason: string;
  backoffMs: number;
  elapsedMs: number;
}

export interface ChatCompletionOptions {
  timeoutMs?: number;
  maxRetries?: number;
  maxTokens?: number;
  responseFormat?: { type: 'json_object' | 'text' };
  paceMs?: number;
  backoffBaseMs?: number;
}

export interface ChatCompletionDetail {
  content: string;
  finishReason: string | null;
  httpStatus: number;
  latencyMs: number;
  retries: RetryAttemptRecord[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  model: string;
}

export class LlmRequestError extends Error {
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly retries: RetryAttemptRecord[];
  readonly rawBody?: string;
  readonly elapsedMs: number;

  constructor(
    message: string,
    opts: {
      retryable: boolean;
      httpStatus?: number;
      retries: RetryAttemptRecord[];
      rawBody?: string;
      elapsedMs: number;
    },
  ) {
    super(message);
    this.name = 'LlmRequestError';
    this.retryable = opts.retryable;
    this.httpStatus = opts.httpStatus;
    this.retries = opts.retries;
    this.rawBody = opts.rawBody;
    this.elapsedMs = opts.elapsedMs;
  }
}

interface ChatCompletionResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

const SECRET_REDACTION_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /sk-[0-9A-Za-z]{20,}/g,
  /ghp_[0-9A-Za-z]{20,}/g,
  /Bearer\s+\S+/gi,
];

export function sanitizeSecrets(text: string): string {
  let out = text;
  for (const regex of SECRET_REDACTION_PATTERNS) {
    regex.lastIndex = 0;
    out = out.replace(regex, (match) =>
      match.toLowerCase().startsWith('bearer ') ? 'Bearer [REDACTED]' : '[REDACTED]',
    );
  }
  return out;
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs * 1000, 65_000);
  }
  return null;
}

const DAILY_QUOTA_RE = /RequestsPerDay|per day limit exceeded|Please retry in \d+h/i;

export function parseRetryDelayFromBody(
  body: string,
): { delayMs: number; isDailyQuota: boolean } | null {
  const isDailyText = DAILY_QUOTA_RE.test(body);
  const jsonMatch = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  const textMatch = body.match(/Please retry in (\d+(?:\.\d+)?)s/i);
  const rawSecs = jsonMatch?.[1] ?? textMatch?.[1];
  const secs = rawSecs !== undefined ? Number(rawSecs) : Number.NaN;

  if (isDailyText || (Number.isFinite(secs) && secs > 65)) {
    const delayMs = Number.isFinite(secs) ? Math.ceil(secs * 1000) : 0;
    return { delayMs, isDailyQuota: true };
  }
  if (Number.isFinite(secs) && secs >= 0) {
    return {
      delayMs: Math.min(Math.ceil(secs * 1000) + 1000, 65_000),
      isDailyQuota: false,
    };
  }
  return null;
}

let paceQueue: Promise<void> = Promise.resolve();
let nextAllowedAt = 0;

function waitForPaceSlot(paceMs: number): Promise<void> {
  if (paceMs <= 0) return Promise.resolve();
  const task = paceQueue.then(async () => {
    const waitMs = Math.max(0, nextAllowedAt - Date.now());
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    nextAllowedAt = Date.now() + paceMs;
  });
  paceQueue = task.catch(() => {});
  return task;
}

export async function chatCompletionDetailed(
  config: LlmRoleConfig,
  messages: LlmMessage[],
  opts: ChatCompletionOptions = {},
): Promise<ChatCompletionDetail> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const maxRetries = Math.min(Math.max(0, opts.maxRetries ?? 3), 3);
  const paceMs = opts.paceMs ?? Number(process.env.EVAL_PACE_MS ?? '600');
  const backoffBaseMs = opts.backoffBaseMs ?? 2000;
  const url = `${config.baseUrl}/chat/completions`;

  const startedAt = Date.now();
  const retries: RetryAttemptRecord[] = [];
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    await waitForPaceSlot(paceMs);
    const attemptStart = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload: Record<string, unknown> = {
        model: config.model,
        messages,
        temperature: config.temperature ?? 0.7,
      };
      if (config.reasoningEffort) {
        payload.reasoning_effort = config.reasoningEffort;
      }
      if (opts.maxTokens !== undefined) {
        payload.max_tokens = opts.maxTokens;
      }
      if (opts.responseFormat) {
        payload.response_format = opts.responseFormat;
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = sanitizeSecrets(await res.text());
        const bodyDelay = res.status === 429 ? parseRetryDelayFromBody(body) : null;
        const retryable =
          res.status >= 500 || (res.status === 429 && bodyDelay?.isDailyQuota !== true);
        const elapsedMs = Date.now() - attemptStart;
        if (retryable && attempt < maxRetries) {
          const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
          const backoffMs =
            retryAfter ?? bodyDelay?.delayMs ?? Math.min(backoffBaseMs * 2 ** attempt, 65_000);
          retries.push({
            attempt: attempt + 1,
            status: res.status,
            reason: `HTTP ${res.status}`,
            backoffMs,
            elapsedMs,
          });
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw new LlmRequestError(
          `LLM request failed (${res.status}): ${body.slice(0, 300)}`,
          {
            retryable,
            httpStatus: res.status,
            retries,
            rawBody: body.slice(0, 500),
            elapsedMs: Date.now() - startedAt,
          },
        );
      }

      const data = (await res.json()) as ChatCompletionResponse;
      const choice = data.choices?.[0];
      const finishReason = choice?.finish_reason ?? null;
      const content = choice?.message?.content;
      if (typeof content !== 'string' || content.trim().length === 0) {
        throw new LlmRequestError('LLM returned empty content.', {
          retryable: true,
          httpStatus: res.status,
          retries,
          elapsedMs: Date.now() - startedAt,
        });
      }

      const usage = data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined;

      return {
        content: content.trim(),
        finishReason,
        httpStatus: res.status,
        latencyMs: Date.now() - startedAt,
        retries,
        usage,
        model: config.model,
      };
    } catch (err) {
      if (err instanceof LlmRequestError && !err.retryable) {
        throw err;
      }
      lastError = err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const elapsedMs = Date.now() - attemptStart;
      if (attempt < maxRetries) {
        const backoffMs = Math.min(backoffBaseMs * 2 ** attempt, 30_000);
        const msg = isAbort
          ? 'timeout'
          : sanitizeSecrets(err instanceof Error ? err.message : String(err)).slice(0, 120);
        retries.push({
          attempt: attempt + 1,
          status: err instanceof LlmRequestError ? err.httpStatus : undefined,
          reason: msg,
          backoffMs,
          elapsedMs,
        });
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastError instanceof LlmRequestError) {
    throw new LlmRequestError(sanitizeSecrets(lastError.message), {
      retryable: lastError.retryable,
      httpStatus: lastError.httpStatus,
      retries,
      rawBody: lastError.rawBody,
      elapsedMs: Date.now() - startedAt,
    });
  }
  const msg = sanitizeSecrets(lastError instanceof Error ? lastError.message : String(lastError));
  throw new LlmRequestError(msg, {
    retryable: true,
    retries,
    elapsedMs: Date.now() - startedAt,
  });
}

export async function chatCompletion(
  config: LlmRoleConfig,
  messages: LlmMessage[],
  opts: ChatCompletionOptions = {},
): Promise<string> {
  const detail = await chatCompletionDetailed(config, messages, opts);
  return detail.content;
}

export function extractJsonObject<T>(raw: string): T {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Could not find JSON object in judge response: ${raw.slice(0, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1)) as T;
}
