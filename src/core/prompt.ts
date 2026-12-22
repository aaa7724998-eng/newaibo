import type { ChatTurn, IdleTriggerOptions, LlmMessage } from './types.js';

export const SYSTEM_PROMPT_MAX_CHARS = 1200;
export const SLIDING_WINDOW_MESSAGES = 12;

export interface BuiltPrompt {
  systemPrompt: string;
  systemPromptChars: number;
  messages: LlmMessage[];
}

/**
 * Pure Glass-Box prompt assembler: persona + living notebook + recent sliding window.
 * Enforces SYSTEM_PROMPT_MAX_CHARS strictly without hidden injections or sidecars.
 */
export function buildPrompt(
  persona: string,
  notebook: string,
  recentTurns: ChatTurn[],
): BuiltPrompt {
  const cleanPersona = persona.trim();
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
      systemPrompt = `${cleanPersona}${header}${cleanNotebook.slice(0, allowedNotebookChars).trim()}`;
    } else {
      systemPrompt = cleanPersona.slice(0, SYSTEM_PROMPT_MAX_CHARS).trim();
    }
  }

  const windowTurns = recentTurns.slice(-SLIDING_WINDOW_MESSAGES);
  const messages: LlmMessage[] = [
    { role: 'system', content: systemPrompt },
    ...windowTurns.map((t) => ({ role: t.role, content: t.content })),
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
): BuiltPrompt {
  const base = buildPrompt(persona, notebook, recentTurns);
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
