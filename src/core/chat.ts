import { callChatCompletion, resolveChatConfig, type LlmCaller } from './llm.js';
import { DEFAULT_NOTEBOOK, refineNotebook, sanitizeNotebook } from './notebook.js';
import { DEFAULT_PERSONA } from './persona.js';
import { buildIdlePrompt, buildPrompt, isSilentReply } from './prompt.js';
import type {
  ChatTurn,
  CompanionEngineFactory,
  CompanionSession,
  IdleTriggerOptions,
  LlmRoleConfig,
  NotebookDiff,
  ReplyResult,
  TurnTrace,
} from './types.js';

export const REFINE_INTERVAL_TURNS = 3;

export interface EngineOptions {
  initialNotebook?: string;
  persona?: string;
  llmConfig?: Partial<LlmRoleConfig>;
  refineInterval?: number;
  caller?: LlmCaller;
}

/**
 * Creates a Glass-Box companion session:
 * - Strictly 1 main LLM call per reply() (zero sidecar, zero tools).
 * - Schedules async background notebook rewrite every REFINE_INTERVAL_TURNS turns.
 * - Emits full TurnTrace for Web X-Ray and blind eval inspection.
 */
export function createCompanionEngineWithOptions(opts: EngineOptions = {}): CompanionSession {
  const llmConfig = resolveChatConfig(opts.llmConfig);
  const caller = opts.caller ?? callChatCompletion;
  const persona = opts.persona ?? DEFAULT_PERSONA;
  const refineInterval = opts.refineInterval ?? REFINE_INTERVAL_TURNS;

  let notebook = sanitizeNotebook(opts.initialNotebook ?? DEFAULT_NOTEBOOK);
  let lastSeenNotebook = notebook;
  const history: ChatTurn[] = [];
  let turnIndex = 0;
  let turnsSinceRefine = 0;
  let lastRefinedCount = 0;
  let pendingRefine: Promise<NotebookDiff> | null = null;

  function startRefine(reason: string): Promise<NotebookDiff> {
    if (pendingRefine) return pendingRefine;
    const before = notebook;
    const sliceStart = Math.max(0, lastRefinedCount - 2);
    const snapshot = history.slice(sliceStart);
    const coveredCount = history.length;

    const job = refineNotebook(before, snapshot, llmConfig, caller)
      .then((after) => {
        const updated = after !== before;
        notebook = after;
        lastRefinedCount = coveredCount;
        turnsSinceRefine = 0;
        return { before, after, updated, reason };
      })
      .catch((err) => {
        return {
          before,
          after: before,
          updated: false,
          reason: `refine-error: ${err instanceof Error ? err.message : String(err)}`,
        };
      })
      .finally(() => {
        if (pendingRefine === job) {
          pendingRefine = null;
        }
      });

    pendingRefine = job;
    return job;
  }

  function commitTurn(
    built: ReturnType<typeof buildPrompt>,
    notebookBefore: string,
    replyText: string,
    latencyMs: number,
  ): ReplyResult {
    history.push({
      role: 'assistant',
      content: replyText,
      timestamp: new Date().toISOString(),
    });

    const notebookAfter = notebook;
    const notebookDiff: NotebookDiff = {
      before: notebookBefore,
      after: notebookAfter,
      updated: notebookBefore !== notebookAfter,
      reason: notebookBefore !== notebookAfter ? 'background-refine' : undefined,
    };
    lastSeenNotebook = notebookAfter;

    if (turnsSinceRefine >= refineInterval && !pendingRefine) {
      void startRefine(`turn-${turnIndex}-interval`);
    }

    const trace: TurnTrace = {
      turnIndex,
      systemPrompt: built.systemPrompt,
      systemPromptChars: built.systemPromptChars,
      messages: built.messages,
      notebookBefore,
      notebookAfter,
      notebookDiff,
      reply: replyText,
      latencyMs,
      model: llmConfig.model,
    };

    return { reply: replyText, trace };
  }

  async function executeTurn(
    built: ReturnType<typeof buildPrompt>,
    notebookBefore: string,
  ): Promise<ReplyResult> {
    const started = Date.now();
    const replyText = await caller(llmConfig, built.messages);
    return commitTurn(built, notebookBefore, replyText, Date.now() - started);
  }

  return {
    async reply(userMessage: string): Promise<ReplyResult> {
      const cleanedUser = userMessage.trim();
      const userTurn: ChatTurn = {
        role: 'user',
        content: cleanedUser,
        timestamp: new Date().toISOString(),
      };
      history.push(userTurn);
      turnIndex += 1;
      turnsSinceRefine += 1;

      const notebookBefore = lastSeenNotebook;
      const built = buildPrompt(persona, notebook, history);
      return executeTurn(built, notebookBefore);
    },

    async initiateFromIdle(opts: IdleTriggerOptions = {}): Promise<ReplyResult> {
      const notebookBefore = lastSeenNotebook;
      const built = buildIdlePrompt(persona, notebook, history, opts);
      const started = Date.now();
      const replyText = await caller(llmConfig, built.messages);
      const latencyMs = Date.now() - started;

      if (opts.allowSilence && isSilentReply(replyText)) {
        const trace: TurnTrace = {
          turnIndex,
          systemPrompt: built.systemPrompt,
          systemPromptChars: built.systemPromptChars,
          messages: built.messages,
          notebookBefore,
          notebookAfter: notebook,
          notebookDiff: { before: notebookBefore, after: notebook, updated: false },
          reply: replyText,
          latencyMs,
          model: llmConfig.model,
        };
        return { reply: '', silent: true, trace };
      }

      turnIndex += 1;
      turnsSinceRefine += 1;
      return commitTurn(built, notebookBefore, replyText, latencyMs);
    },

    getNotebook(): string {
      return notebook;
    },

    async flushNotebook(): Promise<NotebookDiff> {
      if (pendingRefine) {
        const diff = await pendingRefine;
        lastSeenNotebook = notebook;
        return diff;
      }
      if (turnsSinceRefine === 0) {
        return {
          before: notebook,
          after: notebook,
          updated: false,
          reason: 'no-new-turns',
        };
      }
      const diff = await startRefine('flush');
      lastSeenNotebook = notebook;
      return diff;
    },
  };
}

export const createCompanionEngine: CompanionEngineFactory = (opts) =>
  createCompanionEngineWithOptions(opts);
