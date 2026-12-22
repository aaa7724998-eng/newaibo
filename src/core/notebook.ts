import fs from 'node:fs';
import path from 'node:path';
import { callChatCompletion, type LlmCaller } from './llm.js';
import type { ChatTurn, LlmMessage, LlmRoleConfig } from './types.js';

export const NOTEBOOK_MAX_CHARS = 450;
export const SELF_SECTION_HEADER = '## 我自己的近況與念頭';
export const OTHER_SECTION_HEADER = '## 關於對方與我們的默契';

export const DEFAULT_NOTEBOOK = [
  SELF_SECTION_HEADER,
  '剛來到這個角落，心情輕鬆好奇，還沒聊出什麼特別的念頭。',
  '',
  OTHER_SECTION_HEADER,
  '剛認識對方，還不熟，邊聊邊感受彼此的步調。',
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
 * Maintains separate Self-Continuity and Selective Other-Modeling sections,
 * migrates legacy 3-section notebooks cleanly, and overwrites outdated facts.
 */
export async function refineNotebook(
  oldNotebook: string,
  recentTurns: ChatTurn[],
  llmConfig: LlmRoleConfig,
  caller: LlmCaller = callChatCompletion,
): Promise<string> {
  if (recentTurns.length === 0) return sanitizeNotebook(oldNotebook);

  const system = [
    '你在整理自己腦海裡的雙主體活筆記本，供自己延續脈絡與記住對方重點。',
    '請用台灣日常口語與極精簡短句，把舊筆記與剛剛的對話整合成兩個固定段落：',
    SELF_SECTION_HEADER,
    OTHER_SECTION_HEADER,
    '整理原則：',
    `- ${SELF_SECTION_HEADER}（約佔 40%–50% 版面）：只記錄「我」自己說過的重要事情、萌生或延伸出的興趣與未完念頭，以及「我」的情緒與心境轉變，維持連貫自我脈絡，略過空泛心得。`,
    `- ${OTHER_SECTION_HEADER}（約佔 50%–60% 版面）：採高顯著性選擇性保留，只用短句記下真正影響後續相處的「對方」細節、近況、互動節奏與彼此萌生的默契，濾掉無營養寒暄與過度腦補的形容詞。`,
    '- 嚴格區分「我」與「對方」各自做過的事與偏好，避免混寫；若舊筆記是舊三段式格式，將仍有效的事實自然歸入這兩區。',
    '- 對方如果講出新的近況或推翻舊習慣（例如搬家、換工作方式、改喝別的飲料），直接用最新狀態完整覆寫並刪除過時舊描述。',
    '- 總字數控制在 360 字以內，呈現自然連貫短句，不含時間戳或 JSON 格式，只輸出純 Markdown 筆記內容本身。',
  ].join('\n');

  const user = [
    '### 原本的活筆記本',
    oldNotebook.trim() || DEFAULT_NOTEBOOK,
    '',
    '### 剛剛聊的對話',
    formatRecentTurns(recentTurns),
    '',
    '請直接輸出更新後的雙主體活筆記本。',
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
