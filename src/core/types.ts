export type ChatRole = 'user' | 'assistant';

export interface ChatTurn {
  role: ChatRole;
  content: string;
  timestamp: string;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRoleConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature?: number;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
}

export interface NotebookDiff {
  before: string;
  after: string;
  updated: boolean;
  reason?: string;
}

/**
 * Full Glass-Box snapshot emitted for every assistant turn.
 * Exposed directly in the Web X-Ray panel and recorded in eval runs.
 */
export interface TurnTrace {
  turnIndex: number;
  systemPrompt: string;
  systemPromptChars: number;
  messages: LlmMessage[];
  notebookBefore: string;
  notebookAfter: string;
  notebookDiff: NotebookDiff;
  reply: string;
  latencyMs: number;
  model: string;
}

export interface ReplyResult {
  reply: string;
  trace: TurnTrace;
}

export interface IdleTriggerOptions {
  idleMinutes?: number;
  hint?: string;
}

export interface CompanionSession {
  reply(userMessage: string): Promise<ReplyResult>;
  initiateFromIdle?(opts?: IdleTriggerOptions): Promise<ReplyResult>;
  getNotebook(): string;
  flushNotebook(): Promise<NotebookDiff>;
}

export type CompanionEngineFactory = (opts: {
  initialNotebook: string;
  llmConfig?: Partial<LlmRoleConfig>;
}) => CompanionSession;
