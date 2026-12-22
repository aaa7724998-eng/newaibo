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
  const defaultModel = role === 'judge' ? 'gemini-3-flash-preview' : 'gemini-2.5-flash';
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

interface ChatCompletionResponse {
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

export async function chatCompletion(
  config: LlmRoleConfig,
  messages: LlmMessage[],
  opts: { timeoutMs?: number; maxRetries?: number } = {},
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const maxRetries = opts.maxRetries ?? 5;
  const paceMs = Number(process.env.EVAL_PACE_MS ?? '300');
  const url = `${config.baseUrl}/chat/completions`;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (paceMs > 0) {
      await new Promise((r) => setTimeout(r, paceMs));
    }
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
        throw new Error(`LLM request failed (${res.status}): ${body.slice(0, 300)}`);
      }
      const data = (await res.json()) as ChatCompletionResponse;
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim().length === 0) {
        throw new Error('LLM returned empty content.');
      }
      return content.trim();
    } catch (err) {
      lastError = err;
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
