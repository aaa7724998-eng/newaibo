import type { ChatTurn, LlmMessage } from './types.js';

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
