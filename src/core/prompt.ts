import type { ChatTurn, IdleTriggerOptions, LlmMessage } from './types.js';

export const SYSTEM_PROMPT_MAX_CHARS = 1200;
export const SLIDING_WINDOW_MESSAGES = 12;

export interface BuiltPrompt {
  systemPrompt: string;
  systemPromptChars: number;
  messages: LlmMessage[];
}

export interface PromptExtras {
  /** Epoch ms. When given, Aibo knows the current time and how long the silence lasted. */
  now?: number;
  /** Short lines Aibo always carries (lasting facts, today's care), already phrased for the prompt. */
  context?: string;
}

const GAP_NOTE_MS = 6 * 3_600_000;
const EXTRAS_MAX_CHARS = 260;
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function periodOf(hour: number): string {
  if (hour < 5) return '凌晨';
  if (hour < 9) return '一大早';
  if (hour < 12) return '上午';
  if (hour < 14) return '中午';
  if (hour < 18) return '下午';
  return hour < 22 ? '晚上' : '深夜';
}

export function describeGap(ms: number): string {
  if (!Number.isFinite(ms) || ms < GAP_NOTE_MS) return '';
  const hours = Math.round(ms / 3_600_000);
  return hours < 24 ? `約 ${hours} 小時` : `約 ${Math.round(hours / 24)} 天`;
}

/** e.g. 現在是 12/26 週六晚上 20:05，距離上次說話約 3 天。 */
export function describeNow(now: number, turns: ChatTurn[]): string {
  const d = new Date(now);
  const clock = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const base = `現在是 ${d.getMonth() + 1}/${d.getDate()} 週${WEEKDAYS[d.getDay()]}${periodOf(d.getHours())} ${clock}`;
  const last = turns[turns.length - 1];
  const prev = last?.role === 'user' ? turns[turns.length - 2] : last;
  const gap = prev ? describeGap(now - Date.parse(prev.timestamp)) : '';
  return gap ? `${base}，距離上次說話${gap}。` : `${base}。`;
}

/** Shortens both notebook sections proportionally so neither subject disappears. */
function fitNotebook(notebook: string, max: number): string {
  if (notebook.length <= max) return notebook;
  const cut = (text: string, limit: number): string => {
    if (text.length <= limit) return text;
    const sliced = text.slice(0, Math.max(0, limit));
    const end = Math.max(sliced.lastIndexOf('\n'), sliced.lastIndexOf('。'));
    return end > limit * 0.5 ? sliced.slice(0, end + 1) : sliced;
  };
  const split = notebook.indexOf('\n## ', 1);
  if (split <= 0) return cut(notebook, max).trim();
  const first = cut(notebook.slice(0, split), Math.floor((max * split) / notebook.length));
  return `${first.trim()}\n${cut(notebook.slice(split + 1), max - first.length - 1).trim()}`;
}

/**
 * Pure Glass-Box prompt assembler: persona + (now + lasting context) + living notebook + window.
 * Enforces SYSTEM_PROMPT_MAX_CHARS strictly; everything added is visible in X-Ray.
 */
export function buildPrompt(
  basePersona: string,
  notebook: string,
  recentTurns: ChatTurn[],
  extras: PromptExtras = {},
): BuiltPrompt {
  const nowLine = extras.now === undefined ? '' : describeNow(extras.now, recentTurns);
  const present = [nowLine, extras.context?.trim() ?? ''].filter(Boolean).join('\n').slice(0, EXTRAS_MAX_CHARS);
  const cleanPersona = present ? `${basePersona.trim()}\n\n## 此刻\n${present}` : basePersona.trim();
  const cleanNotebook = notebook.trim();
  const header = '\n\n## 心裡的隨手筆記\n';

  let systemPrompt = cleanNotebook
    ? `${cleanPersona}${header}${cleanNotebook}`
    : cleanPersona;

  if (systemPrompt.length > SYSTEM_PROMPT_MAX_CHARS) {
    const allowedNotebookChars = Math.max(
      0,
      SYSTEM_PROMPT_MAX_CHARS - cleanPersona.length - header.length,
    );
    if (allowedNotebookChars > 0) {
      systemPrompt = `${cleanPersona}${header}${fitNotebook(cleanNotebook, allowedNotebookChars)}`;
    } else {
      systemPrompt = cleanPersona.slice(0, SYSTEM_PROMPT_MAX_CHARS).trim();
    }
  }

  const windowTurns = recentTurns.slice(-SLIDING_WINDOW_MESSAGES);
  const messages: LlmMessage[] = [
    { role: 'system', content: systemPrompt },
    ...windowTurns.map((t, i) => {
      const prev = windowTurns[i - 1];
      const gap = extras.now !== undefined && prev && t.role === 'user'
        ? describeGap(Date.parse(t.timestamp) - Date.parse(prev.timestamp))
        : '';
      return { role: t.role, content: gap ? `（隔了${gap}）${t.content}` : t.content };
    }),
  ];

  return {
    systemPrompt,
    systemPromptChars: systemPrompt.length,
    messages,
  };
}

function formatIdleDuration(idleMinutes?: number): string {
  if (typeof idleMinutes !== 'number' || !Number.isFinite(idleMinutes) || idleMinutes <= 0) {
    return '一段時間';
  }
  if (idleMinutes >= 60) {
    const hours = idleMinutes / 60;
    const formatted = Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, '');
    return `約 ${formatted} 小時`;
  }
  return `約 ${Math.round(idleMinutes)} 分鐘`;
}

export const SILENCE_TOKEN = '[[SILENT]]';

export function isSilentReply(text: string): boolean {
  const cleaned = text.trim();
  return cleaned.length === 0 || /^\[{1,2}\s*SILENT\s*\]{1,2}$/i.test(cleaned);
}

/**
 * Builds a single-call prompt for idle-triggered proactive re-engagement.
 * Reuses buildPrompt() so systemPrompt strictly obeys SYSTEM_PROMPT_MAX_CHARS.
 */
export function buildIdlePrompt(
  persona: string,
  notebook: string,
  recentTurns: ChatTurn[],
  opts: IdleTriggerOptions = {},
  extras: PromptExtras = {},
): BuiltPrompt {
  const base = buildPrompt(persona, notebook, recentTurns, extras);
  const durationLabel = formatIdleDuration(opts.idleMinutes);
  const hint = opts.hint?.trim() || '';
  const extraHint = hint ? `（補充線索：${hint}）` : '';

  let cue: string;
  if (opts.source === 'curiosity') {
    cue = `（剛才安靜了${durationLabel}，你心裡突然冒出一個好奇或好玩的小念頭：${hint || '剛剛閃過的一個小點子'}。像桌寵在旁邊靈機一動隨口嘟囔一樣，輕鬆自然地跟對方分享這個念頭，一兩句就好。）`;
  } else if (opts.source === 'unfinished') {
    cue = `（剛才安靜了${durationLabel}，你想到前面聊天還留著一點沒說完的餘韻：${hint || '剛才那段還沒聊完的話題'}。順著先前的脈絡隨口補一句自己的小想法，像熟人隔一陣子突然想起來輕輕接話。）`;
  } else {
    cue = `（剛才安靜了${durationLabel}。你可以順著自己心裡的近況、未完念頭，或活筆記本裡與對方有關的小事，像平常窩在旁邊隨口聊一句那樣自然開啟話題。）${extraHint}`;
  }

  if (opts.allowSilence) {
    cue += ` 若此刻覺得現場還很安靜、暫時只想安靜待著等對方，就只回覆 ${SILENCE_TOKEN}。`;
  }

  return {
    systemPrompt: base.systemPrompt,
    systemPromptChars: base.systemPromptChars,
    messages: [...base.messages, { role: 'user', content: cue }],
  };
}
