import { callChatCompletion, resolveChatConfig, type LlmCaller } from './llm.js';
import { DEFAULT_NOTEBOOK, refineNotebook, sanitizeNotebook, type LastingFactHooks } from './notebook.js';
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
  /** Earlier conversation, so reopening the app continues instead of starting over. */
  initialHistory?: ChatTurn[];
  /** Real clock. Omitted by the blind eval so scenarios stay independent of wall time. */
  clock?: () => number;
  /** Lasting context for this turn (facts, care, diary), kept outside src/core. */
  getContext?: (userMessage: string) => string;
  /** Lets the background refine report lasting facts, without any extra LLM call. */
  lasting?: LastingFactHooks;
  /** Puts a finished reply in its kept form; her earlier lines are shown to her the same way. */
  tidyReply?: (reply: string) => string;
}

const RESUME_REFINE_OVERLAP = 4;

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
  const tidy = opts.tidyReply ?? ((reply: string) => reply);
  const history: ChatTurn[] = (opts.initialHistory ?? []).map(({ role, content, timestamp }) => ({
    role, content: role === 'assistant' ? tidy(content) : content, timestamp,
  }));
  let turnIndex = 0;
  let turnsSinceRefine = 0;
  let lastRefinedCount = Math.max(0, history.length - RESUME_REFINE_OVERLAP);
  let pendingRefine: Promise<NotebookDiff> | null = null;

  const nowIso = () => new Date(opts.clock?.() ?? Date.now()).toISOString();
  const extras = (userMessage = '') => ({
    now: opts.clock?.(),
    context: opts.getContext?.(userMessage),
  });

  function startRefine(reason: string): Promise<NotebookDiff> {
    if (pendingRefine) return pendingRefine;
    const before = notebook;
    const sliceStart = Math.max(0, lastRefinedCount - 2);
    const snapshot = history.slice(sliceStart);
    const coveredCount = history.length;

    const job = refineNotebook(before, snapshot, llmConfig, caller, opts.lasting)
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
    rawReply: string,
    latencyMs: number,
  ): ReplyResult {
    const replyText = tidy(rawReply);
    history.push({
      role: 'assistant',
      content: replyText,
      timestamp: nowIso(),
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
        timestamp: nowIso(),
      };
      history.push(userTurn);
      turnIndex += 1;
      turnsSinceRefine += 1;

      const notebookBefore = lastSeenNotebook;
      try {
        const built = buildPrompt(persona, notebook, history, extras(cleanedUser));
        return await executeTurn(built, notebookBefore);
      } catch (err) {
        // The message never got an answer: forget it so resending does not say it twice.
        const idx = history.lastIndexOf(userTurn);
        if (idx >= 0) history.splice(idx, 1);
        turnIndex -= 1;
        turnsSinceRefine = Math.max(0, turnsSinceRefine - 1);
        throw err;
      }
    },

    noteAssistantTurn(content: string, timestamp: string): void {
      const clean = tidy(content.trim());
      if (!clean) return;
      // It may have been sent before things already said here: keep the order it really happened in.
      const later = history.findIndex((t) => Date.parse(t.timestamp) > Date.parse(timestamp));
      history.splice(later < 0 ? history.length : later, 0, { role: 'assistant', content: clean, timestamp });
    },

    async initiateFromIdle(idleOpts: IdleTriggerOptions = {}): Promise<ReplyResult> {
      const notebookBefore = lastSeenNotebook;
      const built = buildIdlePrompt(persona, notebook, history, idleOpts, extras(idleOpts.hint));
      const started = Date.now();
      const replyText = await caller(llmConfig, built.messages);
      const latencyMs = Date.now() - started;

      if (idleOpts.allowSilence && isSilentReply(replyText)) {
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
