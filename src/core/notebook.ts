import fs from 'node:fs';
import path from 'node:path';
import { callChatCompletion, type LlmCaller } from './llm.js';
import type { ChatTurn, LlmMessage, LlmRoleConfig } from './types.js';

export const NOTEBOOK_MAX_CHARS = 450;
export const SELF_SECTION_HEADER = '## 我自己的近況與念頭';
export const OTHER_SECTION_HEADER = '## 關於對方與我們的默契';

export const LASTING_SECTION_HEADER = '## 長久記住';
export const CARE_SECTION_HEADER = '## 惦記';

export interface LastingFactHooks {
  /** Facts already kept, so the model only reports new or changed ones. */
  known: () => string;
  onLines: (lines: string[]) => void;
  /** Matters she already plans to bring up, and the new ones she just thought of. */
  knownCares: () => string;
  onCares: (lines: string[]) => void;
  /** Removes notebook lines that only repeat what is already kept elsewhere. */
  tidy?: (notebook: string) => string;
  now: () => number;
}

export const DEFAULT_NOTEBOOK = [
  SELF_SECTION_HEADER,
  '剛來到這個角落，心情輕鬆好奇，還沒聊出什麼特別的念頭。',
  '',
  OTHER_SECTION_HEADER,
  '剛認識對方，還不熟，邊聊邊感受彼此的步調。',
].join('\n');

const WEEKDAYS = '日一二三四五六';
const CODE_FENCE_RE = /^```(?:markdown|md)?\s*\n?([\s\S]*?)\n?```$/i;
const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?\b/g;
/** Lasting facts live in their own list; copies here would crowd out what is new. */
const FACT_COPY_RE = /^[ \t]*[-*•]?[ \t]*(?:對方|我們|我)・[^：:\n]{1,12}[：:].*$/gm;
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
  text = text.replace(ISO_TIMESTAMP_RE, '').replace(BRACKET_DATE_RE, '').replace(FACT_COPY_RE, '');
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

function formatRecentTurns(turns: ChatTurn[], dated: boolean): string {
  let day = '';
  return turns.flatMap((t) => {
    const line = `${t.role === 'user' ? '對方' : '我'}：${t.content}`;
    const d = new Date(t.timestamp);
    const label = `【${d.getMonth() + 1}/${d.getDate()} 週${WEEKDAYS[d.getDay()]}】`;
    if (!dated || Number.isNaN(d.getTime()) || label === day) return [line];
    day = label;
    return [label, line];
  }).join('\n');
}

function lastingInstructions(lasting: LastingFactHooks): string[] {
  const d = new Date(lasting.now());
  const today = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} 週${WEEKDAYS[d.getDay()]} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return [
    `- 現在是 ${today}。日期一律寫成 月/日。`,
    '- 筆記本只放近況、心情和最近在聊的事；下面「已經記住的」另外保存著，筆記本就把空間留給新的事。對方親口說過的情況，照原意保留；已經說過幾次的期待或玩笑就讓它休息。',
    `- 筆記本寫完後，若對話裡出現不太會變的事，另起一段「${LASTING_SECTION_HEADER}」，每行一件，格式「- 對方・生日：5/20」。開頭用「對方」「我」「我們」分清是誰的事；只記明確說出口的。適合的有：生日與重要日子、工作與作息、重要的人、過敏與忌口、對方要你記住的事；兩人說好的寫成「- 我們・某某約定：…」；你認真表達過的看法寫成「- 我・對某事的看法：…因為…」。`,
    `- 班表、放假、考試、出門這類近期行程也寫進「${LASTING_SECTION_HEADER}」，從說的那天算起，換算成日期，例如「- 對方・這次上班：3/1 到 3/4」「- 對方・下次放假：3/5」。只寫算得出來的。`,
    `- 若對話裡提到之後會發生、你到時候會想關心的事（班表、休假、面試、出門、身體不舒服），另起一段「${CARE_SECTION_HEADER}」，每行一件，格式「- 1/1 18:00｜問期末考順不順利」：前面是最適合開口的日期時間，後面像寫給自己的備忘，20 字內。`,
    '- 這兩段沒有新的就省略。',
    `- 已經記住的（內容改變時才用相同名稱重寫）：\n${lasting.known() || '（還沒有）'}`,
    `- 已經惦記著的：\n${lasting.knownCares() || '（還沒有）'}`,
  ];
}

/** Separates the notebook from the lists the model appended after it, in whatever order they came. */
export function splitLastingSection(raw: string): { notebook: string; lines: string[]; cares: string[] } {
  const out = { notebook: [] as string[], lines: [] as string[], cares: [] as string[] };
  let into: keyof typeof out = 'notebook';
  for (const line of raw.replace(/^```.*$/gm, '').trim().split(/\r?\n/)) {
    if (line.startsWith(LASTING_SECTION_HEADER)) into = 'lines';
    else if (line.startsWith(CARE_SECTION_HEADER)) into = 'cares';
    else {
      if (line.startsWith('## ')) into = 'notebook';
      out[into].push(line);
    }
  }
  const tidy = (list: string[]) => list.map((l) => l.trim()).filter(Boolean);
  return { notebook: out.notebook.join('\n').trim(), lines: tidy(out.lines), cares: tidy(out.cares) };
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
  lasting?: LastingFactHooks,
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
    ...(lasting ? lastingInstructions(lasting) : []),
  ].join('\n');

  const user = [
    '### 原本的活筆記本',
    oldNotebook.trim() || DEFAULT_NOTEBOOK,
    '',
    '### 剛剛聊的對話',
    formatRecentTurns(recentTurns, Boolean(lasting)),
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
  if (!lasting) return sanitizeNotebook(raw);
  const { notebook, lines, cares } = splitLastingSection(raw);
  if (lines.length > 0) lasting.onLines(lines);
  if (cares.length > 0) lasting.onCares(cares);
  const clean = sanitizeNotebook(notebook || oldNotebook);
  return lasting.tidy?.(clean) ?? clean;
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
