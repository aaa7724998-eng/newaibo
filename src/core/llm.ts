import fs from 'node:fs';
import path from 'node:path';
import type { LlmMessage, LlmRoleConfig } from './types.js';

export type LlmCaller = (config: LlmRoleConfig, messages: LlmMessage[]) => Promise<string>;

export const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const DEFAULT_CHAT_MODEL = 'gemini-3.5-flash-lite';

export function loadLocalEnv(cwd = process.cwd()): void {
  const envPath = path.join(cwd, '.env');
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

export function resolveChatConfig(overrides: Partial<LlmRoleConfig> = {}): LlmRoleConfig {
  const apiKey =
    overrides.apiKey ||
    process.env.CHAT_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.OPENAI_API_KEY ||
    '';
  const baseUrl = (
    overrides.baseUrl ||
    process.env.CHAT_BASE_URL ||
    process.env.OPENAI_BASE_URL ||
    DEFAULT_BASE_URL
  ).replace(/\/+$/, '');
  const model = overrides.model || process.env.CHAT_MODEL || DEFAULT_CHAT_MODEL;
  const rawEffort = overrides.reasoningEffort || process.env.CHAT_REASONING_EFFORT || 'none';
  const reasoningEffort = ['none', 'low', 'medium', 'high'].includes(rawEffort)
    ? (rawEffort as LlmRoleConfig['reasoningEffort'])
    : 'none';

  return {
    apiKey,
    baseUrl,
    model,
    temperature: overrides.temperature ?? 0.8,
    reasoningEffort,
  };
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: { content?: string | null };
  }>;
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs * 1000, 30_000);
  }
  return null;
}

export async function callChatCompletion(
  config: LlmRoleConfig,
  messages: LlmMessage[],
  opts: { timeoutMs?: number; maxRetries?: number } = {},
): Promise<string> {
  if (!config.apiKey) {
    throw new Error('Missing API key. Set GEMINI_API_KEY or CHAT_API_KEY in .env.');
  }
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const maxRetries = opts.maxRetries ?? 5;
  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  let reasoningEffort = config.reasoningEffort;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload: Record<string, unknown> = {
        model: config.model,
        messages,
        temperature: config.temperature ?? 0.8,
      };
      if (reasoningEffort) {
        payload.reasoning_effort = reasoningEffort;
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
        const retryable = res.status === 429 || res.status >= 500;
        const body = await res.text();
        if (retryable && attempt < maxRetries) {
          const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
          const backoff = retryAfter ?? Math.min(2000 * 2 ** attempt, 30_000);
          await new Promise((r) => setTimeout(r, backoff));
          continue;
        }
        if (res.status === 400 && reasoningEffort && /reasoning|thinking/i.test(body)) {
          // Some models reject this setting; ask again without it.
          reasoningEffort = undefined;
          attempt -= 1;
          continue;
        }
        const failure = new Error(`LLM request failed (${res.status}): ${body.slice(0, 300)}`);
        if (!retryable) throw Object.assign(failure, { permanent: true });
        throw failure;
      }
      const data = (await res.json()) as OpenAiChatResponse;
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim().length === 0) {
        throw new Error('LLM returned empty content.');
      }
      return content.trim();
    } catch (err) {
      lastError = err;
      if ((err as { permanent?: boolean })?.permanent) throw err;
      if (attempt < maxRetries) {
        const backoff = Math.min(2000 * 2 ** attempt, 30_000);
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
