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
  const extraHint = opts.hint?.trim() ? `（補充線索：${opts.hint.trim()}）` : '';
  const cue = `（剛才安靜了${durationLabel}。你可以順著自己心裡的近況、未完念頭，或活筆記本裡與對方有關的小事，自然輕鬆地開啟一個新話題跟對方打招呼。）${extraHint}`;

  return {
    systemPrompt: base.systemPrompt,
    systemPromptChars: base.systemPromptChars,
    messages: [...base.messages, { role: 'user', content: cue }],
  };
}
