import fs from 'node:fs';
import path from 'node:path';
import { callChatCompletion, type LlmCaller } from './llm.js';
import type { ChatTurn, LlmMessage, LlmRoleConfig } from './types.js';

export const NOTEBOOK_MAX_CHARS = 450;

export const DEFAULT_NOTEBOOK = [
  '## 對這人的印象',
  '剛開始變熟的朋友。',
  '',
  '## 最近發生的事',
  '暫時還沒聊到近況。',
  '',
  '## 記在心裡的小事',
  '邊聊邊記。',
].join('\n');

const CODE_FENCE_RE = /^```(?:markdown|md)?\s*\n?([\s\S]*?)\n?```$/i;
const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?\b/g;
const BRACKET_DATE_RE = /\[\d{4}[-/]\d{2}[-/]\d{2}\]/g;

/**
 * Cleans LLM notebook output into concise plain Markdown under NOTEBOOK_MAX_CHARS.
 */
export function sanitizeNotebook(raw: string): string {
  let text = raw.trim();
  const fenced = text.match(CODE_FENCE_RE);
  if (fenced) {
    text = fenced[1].trim();
  }
  text = text.replace(ISO_TIMESTAMP_RE, '').replace(BRACKET_DATE_RE, '');
  text = text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (text.length > NOTEBOOK_MAX_CHARS) {
    const sliced = text.slice(0, NOTEBOOK_MAX_CHARS);
    const lastBreak = Math.max(sliced.lastIndexOf('\n'), sliced.lastIndexOf('。'));
    text = (lastBreak > NOTEBOOK_MAX_CHARS * 0.6 ? sliced.slice(0, lastBreak + 1) : sliced).trim();
  }
  return text || DEFAULT_NOTEBOOK;
}

function formatRecentTurns(turns: ChatTurn[]): string {
  return turns
    .map((t) => `${t.role === 'user' ? '對方' : '我'}：${t.content}`)
    .join('\n');
}

/**
 * Rewrites the single Markdown living notebook from old impression + recent conversation.
 * Replaces outdated/corrected facts cleanly and drops transient chatter.
 */
export async function refineNotebook(
  oldNotebook: string,
  recentTurns: ChatTurn[],
  llmConfig: LlmRoleConfig,
  caller: LlmCaller = callChatCompletion,
): Promise<string> {
  if (recentTurns.length === 0) return sanitizeNotebook(oldNotebook);

  const system = [
    '你在整理自己腦海裡對一位朋友的隨手筆記。',
    '請用台灣日常口語把舊筆記與剛剛這段對話整合成一份全新的精煉筆記，固定使用三個段落：',
    '## 對這人的印象',
    '## 最近發生的事',
    '## 記在心裡的小事',
    '整理原則：',
    '- 總字數控制在 280 字以內，以自然短句呈現，像朋友心裡的模糊印象。',
    '- 對方如果講出新的近況或推翻舊習慣（例如搬家、換工作方式、改喝別的飲料），直接用最新狀態完整覆寫舊描述。',
    '- 略過沒營養的寒暄，保留真正影響以後相處的細節與個性。',
    '- 只輸出純 Markdown 筆記內容本身。',
  ].join('\n');

  const user = [
    '### 原本的隨手筆記',
    oldNotebook.trim() || DEFAULT_NOTEBOOK,
    '',
    '### 剛剛聊的對話',
    formatRecentTurns(recentTurns),
    '',
    '請直接輸出更新後的隨手筆記。',
  ].join('\n');

  const messages: LlmMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];

  const refineConfig: LlmRoleConfig = {
    ...llmConfig,
    temperature: 0.3,
    reasoningEffort: llmConfig.reasoningEffort ?? 'none',
  };
  const raw = await caller(refineConfig, messages);
  return sanitizeNotebook(raw);
}

export function loadNotebookFile(filePath: string): string {
  if (!fs.existsSync(filePath)) return DEFAULT_NOTEBOOK;
  const content = fs.readFileSync(filePath, 'utf8');
  return sanitizeNotebook(content);
}

export function saveNotebookFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${sanitizeNotebook(content)}\n`, 'utf8');
}
