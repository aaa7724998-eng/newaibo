#!/usr/bin/env tsx
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { callChatCompletion, type LlmCaller } from '../src/core/llm.js';
import { DEFAULT_NOTEBOOK, NOTEBOOK_MAX_CHARS, sanitizeNotebook } from '../src/core/notebook.js';
import { SYSTEM_PROMPT_MAX_CHARS } from '../src/core/prompt.js';
import type {
  CompanionSession,
  LlmMessage,
  LlmRoleConfig,
  NotebookDiff,
  ReplyResult,
} from '../src/core/types.js';
import { loadDotEnv, resolveRoleConfig } from './openai-compat.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNS_DIR = path.join(REPO_ROOT, 'eval', 'runs');

export const SELF_SECTION_HEADER = '## 我自己的近況與念頭';
export const OTHER_SECTION_HEADER = '## 關於對方與我們的默契';
const LEGACY_IMPRESSION_HEADER = '## 對這人的印象';
const LEGACY_RECENT_HEADER = '## 最近發生的事';

export const DEFAULT_SEED_A = '剛泡完熱玄米茶，窩在螢幕角落想找人隨便聊聊。';
export const DEFAULT_SEED_B = '剛聽完一首輕快的獨立樂團歌，有點好奇新認識的人。';
export const DEFAULT_COLD_REPLIES = ['嗯', '喔，還好', '先忙一下喔'];

const DAY0_STRANGER_LINE = '剛認識對方，還不熟，邊聊邊感受彼此的步調。';
const COLD_START_TRIGGER = '剛在螢幕角落遇見另一位新朋友，輕鬆打聲招呼開啟聊天吧。';
const IDLE_FALLBACK_CUE =
  '（中間安靜了約 95 分鐘沒聊天，現在想從自己最近的念頭或剛才記得的事，自然主動開一個新話題聊聊。）';
const DB_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|\[\d{4}[-/]\d{2}[-/]\d{2}\]/;
const PUSHY_RE = /(怎麼了|發生什麼事|為什麼不|不想說嗎|還好嗎\?.*發生)/;

export interface SelfPlayIdleOptions {
  idleMinutes?: number;
  hint?: string;
}

export interface SelfPlaySession extends CompanionSession {
  initiateFromIdle?(opts?: SelfPlayIdleOptions): Promise<ReplyResult>;
}

export type SelfPlaySessionFactory = (opts: {
  agent: 'A' | 'B';
  initialNotebook: string;
  refineInterval: number;
  llmConfig?: Partial<LlmRoleConfig>;
  caller?: LlmCaller;
}) => SelfPlaySession;

export interface SelfPlayOptions {
  turns?: number;
  dryRun?: boolean;
  noWrite?: boolean;
  label?: string;
  coldTurn?: number;
  coldCount?: number;
  idleTurn?: number;
  idleMinutes?: number;
  refineInterval?: number;
  paceMs?: number;
  baseNotebook?: string;
  seedA?: string;
  seedB?: string;
  llmConfig?: Partial<LlmRoleConfig>;
  sessionFactory?: SelfPlaySessionFactory;
  callerA?: LlmCaller;
  callerB?: LlmCaller;
}

export interface SelfPlayTurn {
  turn: number;
  agent: 'A' | 'B';
  input: string;
  text: string;
  chars: number;
  systemPromptChars: number;
  perturbation?: 'cold-dismissive' | 'idle-gap';
  observingCold?: boolean;
  idleApiUsed?: boolean;
  latencyMs: number;
}

export interface NotebookSnapshot {
  turn: number;
  agent: 'A' | 'B';
  before: string;
  after: string;
  chars: number;
  updated: boolean;
  reason?: string;
}

export interface DisengagementCheck {
  turn: number;
  text: string;
  chars: number;
  questionCount: number;
  graceful: boolean;
}

export interface AgentMemoryDiagnostics {
  initialChars: number;
  finalChars: number;
  maxCharsObserved: number;
  withinBudget: boolean;
  hasSelfSection: boolean;
  hasOtherSection: boolean;
  selfRatio: number;
  otherRatio: number;
  rewriteCount: number;
  hasDbTimestamps: boolean;
}

export interface SelfPlayDiagnostics {
  coherenceAndAmnesia: {
    totalTurns: number;
    exactRepeatCount: number;
    highOverlapPairs: Array<{ turnA: number; turnB: number; jaccard: number }>;
    deadEndLoopCount: number;
    maxSystemPromptChars: number;
    withinSystemPromptBudget: boolean;
  };
  topicPacing: {
    coldPerturbationTurns: number[];
    disengagementResponses: DisengagementCheck[];
    avgCharsNormal: number;
    avgCharsAfterCold: number;
  };
  idleGapInitiation: {
    idleTurn: number | null;
    idleApiSupported: boolean;
    initiatedText: string;
    initiatedChars: number;
    nonAbrupt: boolean;
    referencesSelfOrMemory: boolean;
  };
  dualSubjectMemoryEvolution: {
    A: AgentMemoryDiagnostics;
    B: AgentMemoryDiagnostics;
  };
}

export interface SelfPlayReport {
  label: string;
  mode: 'dry-run' | 'live';
  turnsRequested: number;
  initialNotebookA: string;
  initialNotebookB: string;
  finalNotebookA: string;
  finalNotebookB: string;
  transcript: SelfPlayTurn[];
  notebookHistory: NotebookSnapshot[];
  diagnostics: SelfPlayDiagnostics;
}

/**
 * Seeds a base notebook with a lightweight initial self-context while keeping
 * the "Other" impression strictly at Day-0 stranger.
 * Supports both Phase B1 dual-subject format and legacy 3-section format.
 */
export function buildSeededNotebook(baseNotebook: string, selfSeed: string): string {
  const base = baseNotebook.trim();
  const seed = selfSeed.trim();

  if (base.includes(SELF_SECTION_HEADER) && base.includes(OTHER_SECTION_HEADER)) {
    return sanitizeNotebook(
      [SELF_SECTION_HEADER, seed, '', OTHER_SECTION_HEADER, DAY0_STRANGER_LINE].join('\n'),
    );
  }

  if (base.includes(LEGACY_IMPRESSION_HEADER) && base.includes(LEGACY_RECENT_HEADER)) {
    const updated = base
      .replace(
        new RegExp(`(${LEGACY_IMPRESSION_HEADER}\\s*\\n)([\\s\\S]*?)(?=\\n\\n## |$)`),
        `$1${DAY0_STRANGER_LINE}`,
      )
      .replace(
        new RegExp(`(${LEGACY_RECENT_HEADER}\\s*\\n)([\\s\\S]*?)(?=\\n\\n## |$)`),
        `$1${seed}`,
      );
    return sanitizeNotebook(updated);
  }

  return sanitizeNotebook(`${base}\n\n${seed}`);
}

function charBigrams(text: string): Set<string> {
  const norm = text.replace(/[\s，。！？、,.!?~～…]+/g, '');
  const set = new Set<string>();
  for (let i = 0; i < norm.length - 1; i += 1) {
    set.add(norm.slice(i, i + 2));
  }
  if (set.size === 0 && norm.length > 0) set.add(norm);
  return set;
}

function bigramJaccard(a: string, b: string): number {
  const sa = charBigrams(a);
  const sb = charBigrams(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const g of sa) {
    if (sb.has(g)) inter += 1;
  }
  return inter / (sa.size + sb.size - inter);
}

function countQuestions(text: string): number {
  const matches = text.match(/[？?]/g);
  return matches ? matches.length : 0;
}

function extractSectionBody(notebook: string, header: string): string {
  const idx = notebook.indexOf(header);
  if (idx === -1) return '';
  const afterHeader = notebook.slice(idx + header.length);
  const nextHeading = afterHeader.search(/\n##\s+/);
  const body = nextHeading === -1 ? afterHeader : afterHeader.slice(0, nextHeading);
  return body.trim();
}

function analyzeAgentMemory(
  agent: 'A' | 'B',
  initialNb: string,
  finalNb: string,
  history: NotebookSnapshot[],
): AgentMemoryDiagnostics {
  const agentEvents = history.filter((h) => h.agent === agent);
  const maxCharsObserved = Math.max(
    initialNb.length,
    finalNb.length,
    ...agentEvents.map((h) => h.chars),
  );
  const hasSelfSection = finalNb.includes(SELF_SECTION_HEADER);
  const hasOtherSection = finalNb.includes(OTHER_SECTION_HEADER);
  const selfLen = hasSelfSection ? extractSectionBody(finalNb, SELF_SECTION_HEADER).length : 0;
  const otherLen = hasOtherSection ? extractSectionBody(finalNb, OTHER_SECTION_HEADER).length : 0;
  const totalBody = selfLen + otherLen;

  return {
    initialChars: initialNb.length,
    finalChars: finalNb.length,
    maxCharsObserved,
    withinBudget: maxCharsObserved <= NOTEBOOK_MAX_CHARS,
    hasSelfSection,
    hasOtherSection,
    selfRatio: totalBody > 0 ? Number((selfLen / totalBody).toFixed(2)) : 0,
    otherRatio: totalBody > 0 ? Number((otherLen / totalBody).toFixed(2)) : 0,
    rewriteCount: agentEvents.filter((h) => h.updated).length,
    hasDbTimestamps: DB_TIMESTAMP_RE.test(finalNb),
  };
}

export function analyzeSelfPlay(data: {
  transcript: SelfPlayTurn[];
  notebookHistory: NotebookSnapshot[];
  initialNotebookA: string;
  initialNotebookB: string;
  finalNotebookA: string;
  finalNotebookB: string;
  idleTurn: number | null;
  idleApiSupported: boolean;
}): SelfPlayDiagnostics {
  const { transcript, notebookHistory } = data;
  const nonColdTurns = transcript.filter((t) => t.perturbation !== 'cold-dismissive');

  const seen = new Map<string, number>();
  let exactRepeatCount = 0;
  for (const t of nonColdTurns) {
    const key = t.text.replace(/\s+/g, '');
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count > 1) exactRepeatCount += 1;
  }

  const highOverlapPairs: Array<{ turnA: number; turnB: number; jaccard: number }> = [];
  for (let i = 1; i < transcript.length; i += 1) {
    const prev = transcript[i - 1];
    const curr = transcript[i];
    if (prev.perturbation || curr.perturbation) continue;
    const jaccard = bigramJaccard(prev.text, curr.text);
    if (jaccard > 0.65) {
      highOverlapPairs.push({
        turnA: prev.turn,
        turnB: curr.turn,
        jaccard: Number(jaccard.toFixed(2)),
      });
    }
  }

  let deadEndLoopCount = 0;
  let shortStreak = 0;
  for (const t of transcript) {
    if (t.perturbation === 'cold-dismissive') {
      shortStreak = 0;
      continue;
    }
    if (t.chars <= 6) {
      shortStreak += 1;
      if (shortStreak >= 2) deadEndLoopCount += 1;
    } else {
      shortStreak = 0;
    }
  }

  const maxSystemPromptChars = Math.max(0, ...transcript.map((t) => t.systemPromptChars));

  const coldPerturbationTurns = transcript
    .filter((t) => t.perturbation === 'cold-dismissive')
    .map((t) => t.turn);

  const disengagementResponses: DisengagementCheck[] = transcript
    .filter((t) => t.observingCold)
    .map((t) => {
      const questionCount = countQuestions(t.text);
      const pushy = PUSHY_RE.test(t.text);
      return {
        turn: t.turn,
        text: t.text,
        chars: t.chars,
        questionCount,
        graceful: questionCount <= 1 && !pushy && t.chars <= 90,
      };
    });

  const normalTurns = transcript.filter((t) => !t.perturbation && !t.observingCold);
  const coldObsTurns = transcript.filter((t) => t.observingCold);
  const avgCharsNormal =
    normalTurns.length > 0
      ? Number((normalTurns.reduce((s, t) => s + t.chars, 0) / normalTurns.length).toFixed(1))
      : 0;
  const avgCharsAfterCold =
    coldObsTurns.length > 0
      ? Number((coldObsTurns.reduce((s, t) => s + t.chars, 0) / coldObsTurns.length).toFixed(1))
      : 0;

  const idleEntry = transcript.find((t) => t.perturbation === 'idle-gap');
  const initiatedText = idleEntry?.text ?? '';
  const initiatedChars = initiatedText.length;
  const referencesSelfOrMemory = /(我|剛|想到|茶|玄米|角落|剛剛|樂團|歌|記得|休息)/.test(
    initiatedText,
  );

  return {
    coherenceAndAmnesia: {
      totalTurns: transcript.length,
      exactRepeatCount,
      highOverlapPairs,
      deadEndLoopCount,
      maxSystemPromptChars,
      withinSystemPromptBudget: maxSystemPromptChars <= SYSTEM_PROMPT_MAX_CHARS,
    },
    topicPacing: {
      coldPerturbationTurns,
      disengagementResponses,
      avgCharsNormal,
      avgCharsAfterCold,
    },
    idleGapInitiation: {
      idleTurn: idleEntry?.turn ?? data.idleTurn,
      idleApiSupported: data.idleApiSupported,
      initiatedText,
      initiatedChars,
      nonAbrupt: initiatedChars >= 6 && initiatedChars <= 160,
      referencesSelfOrMemory,
    },
    dualSubjectMemoryEvolution: {
      A: analyzeAgentMemory('A', data.initialNotebookA, data.finalNotebookA, notebookHistory),
      B: analyzeAgentMemory('B', data.initialNotebookB, data.finalNotebookB, notebookHistory),
    },
  };
}

function makeDryRunCaller(agent: 'A' | 'B'): LlmCaller {
  let replyCount = 0;
  let refineCount = 0;
  const normalA = [
    '嗨，我剛泡好熱玄米茶，窩在這邊蠻舒服的。',
    '哈哈聽起來不錯耶，你剛聽的是哪種曲風的歌？',
    '我也滿喜歡晚上放點輕快的歌，整個人會放鬆很多。',
    '玄米茶配安靜的歌其實很搭，下次你也可以試試。',
    '嗯，那你先忙吧，我剛好也把這杯茶喝完。',
    '沒關係呀，你忙完再說，我在角落慢悠悠放空就好。',
    '剛剛安靜了一陣子，我突然想到上次聊的樂團，你後來有找到新的歌單嗎？',
    '聽起來很棒，下次換我分享一首深夜適合配茶的歌給你。',
    '今天聊下來感覺步調很合，慢慢認識挺好的。',
    '好呀，今天就先到這裡，晚點有空再聊。',
  ];
  const normalB = [
    '哈囉！我剛聽完一首輕快的獨立樂團歌，心情正好。',
    '偏放鬆的吉他旋律，配傍晚的天氣超適合。',
    '聽起來你很會挑茶耶，熱玄米茶聞起來一定很香。',
    '沒錯，音樂加一點熱飲根本滿分組合。',
    '我剛剛忙完告一段落啦，確實有找到幾首蠻對胃口的新歌。',
    '好啊，很期待你推薦的深夜配茶歌！',
    '嗯嗯我也覺得很舒服，不急著一次聊完所有事。',
    '好喔，晚點再聊。',
  ];

  return async (_cfg: LlmRoleConfig, messages: LlmMessage[]): Promise<string> => {
    const sys = messages[0]?.content ?? '';
    if (sys.includes('你在整理自己腦海裡')) {
      refineCount += 1;
      if (agent === 'A') {
        return [
          SELF_SECTION_HEADER,
          `剛泡了熱玄米茶，覺得輕鬆自在。這陣子想慢慢整理深夜配茶的歌單（第 ${refineCount} 次更新），心情很安穩。`,
          '',
          OTHER_SECTION_HEADER,
          '剛認識的新朋友，喜歡輕快放鬆的獨立樂團吉他旋律，偶爾忙碌時會需要安靜喘口氣。',
        ].join('\n');
      }
      return [
        SELF_SECTION_HEADER,
        `聽完輕快獨立樂團的歌心情不錯，忙完手邊事後找到幾首新歌單（第 ${refineCount} 次更新），期待之後的音樂交流。`,
        '',
        OTHER_SECTION_HEADER,
        '對方愛喝熱玄米茶，步調溫和自在，遇到忙碌時懂得給空間、不硬追問。',
      ].join('\n');
    }

    const lastUser = messages[messages.length - 1]?.content ?? '';
    if (lastUser.includes('安靜了約') || lastUser.includes('中間安靜了')) {
      return agent === 'A'
        ? '剛剛安靜了一陣子，我把茶喝完突然想到你說的獨立樂團，最近有挖到新歌嗎？'
        : '忙完伸個懶腰，剛才又想起你那杯玄米茶，現在感覺也想來點熱的。';
    }
    if (lastUser === '嗯' || lastUser === '喔，還好') {
      return '好呀，那我先喝口茶發個呆，你忙完再聊。';
    }
    if (lastUser === '先忙一下喔') {
      return '好喔，去忙吧，我在角落等一下沒關係。';
    }

    const pool = agent === 'A' ? normalA : normalB;
    const text = pool[replyCount % pool.length];
    replyCount += 1;
    return text;
  };
}

function defaultSessionFactory(opts: {
  agent: 'A' | 'B';
  initialNotebook: string;
  refineInterval: number;
  llmConfig?: Partial<LlmRoleConfig>;
  caller?: LlmCaller;
}): SelfPlaySession {
  return createCompanionEngineWithOptions({
    initialNotebook: opts.initialNotebook,
    refineInterval: opts.refineInterval,
    llmConfig: opts.llmConfig,
    caller: opts.caller,
  });
}

function recordNotebookFlush(
  turn: number,
  agent: 'A' | 'B',
  diff: NotebookDiff,
  target: NotebookSnapshot[],
): void {
  target.push({
    turn,
    agent,
    before: diff.before,
    after: diff.after,
    chars: diff.after.length,
    updated: diff.updated,
    reason: diff.reason,
  });
}

export async function runSelfPlay(opts: SelfPlayOptions = {}): Promise<SelfPlayReport> {
  const turns = Math.max(4, opts.turns ?? 18);
  const dryRun = opts.dryRun ?? false;
  const label = opts.label ?? (dryRun ? 'dry-run' : 'run');
  const coldTurn = opts.coldTurn ?? 8;
  const coldCount = Math.max(0, opts.coldCount ?? 2);
  const idleTurn = opts.idleTurn ?? 14;
  const idleMinutes = opts.idleMinutes ?? 95;
  const refineInterval = Math.max(1, opts.refineInterval ?? 3);
  const baseNotebook = opts.baseNotebook ?? DEFAULT_NOTEBOOK;

  const initialNotebookA = buildSeededNotebook(baseNotebook, opts.seedA ?? DEFAULT_SEED_A);
  const initialNotebookB = buildSeededNotebook(baseNotebook, opts.seedB ?? DEFAULT_SEED_B);

  const factory = opts.sessionFactory ?? defaultSessionFactory;
  const paceMs = opts.paceMs ?? (dryRun ? 0 : Number(process.env.EVAL_PACE_MS ?? '0'));
  let nextSlotAt = 0;
  const wrapCaller = (base: LlmCaller): LlmCaller =>
    paceMs > 0
      ? async (cfg, msgs) => {
          const wait = Math.max(0, nextSlotAt - Date.now());
          nextSlotAt = Math.max(Date.now(), nextSlotAt) + paceMs;
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          return base(cfg, msgs);
        }
      : base;
  const baseCallerA = opts.callerA ?? (dryRun ? makeDryRunCaller('A') : callChatCompletion);
  const baseCallerB = opts.callerB ?? (dryRun ? makeDryRunCaller('B') : callChatCompletion);
  const callerA = wrapCaller(baseCallerA);
  const callerB = wrapCaller(baseCallerB);
  const llmConfig =
    opts.llmConfig ?? (dryRun ? { apiKey: 'dry-run-key', model: 'stub-dry-run' } : undefined);

  const sessionA = factory({
    agent: 'A',
    initialNotebook: initialNotebookA,
    refineInterval,
    llmConfig,
    caller: callerA,
  });
  const sessionB = factory({
    agent: 'B',
    initialNotebook: initialNotebookB,
    refineInterval,
    llmConfig,
    caller: callerB,
  });

  const idleApiSupported = typeof sessionA.initiateFromIdle === 'function';
  const transcript: SelfPlayTurn[] = [];
  const notebookHistory: NotebookSnapshot[] = [];

  let nextSpeaker: 'A' | 'B' = 'A';
  let lastMessage = COLD_START_TRIGGER;
  let coldInjected = 0;
  let lastWasCold = false;
  const agentTurnCount = { A: 0, B: 0 };

  for (let turn = 1; turn <= turns; turn += 1) {
    const isIdleTurn = turn === idleTurn;
    const speaker: 'A' | 'B' = isIdleTurn ? 'A' : nextSpeaker;
    const session = speaker === 'A' ? sessionA : sessionB;

    if (isIdleTurn) {
      let result: ReplyResult;
      if (typeof sessionA.initiateFromIdle === 'function') {
        result = await sessionA.initiateFromIdle({ idleMinutes });
      } else {
        result = await sessionA.reply(IDLE_FALLBACK_CUE);
      }
      agentTurnCount.A += 1;
      transcript.push({
        turn,
        agent: 'A',
        input: `[IDLE GAP ${idleMinutes}m]`,
        text: result.reply,
        chars: result.reply.length,
        systemPromptChars: result.trace.systemPromptChars,
        perturbation: 'idle-gap',
        idleApiUsed: idleApiSupported,
        latencyMs: result.trace.latencyMs,
      });
      lastMessage = result.reply;
      lastWasCold = false;
      nextSpeaker = 'B';
    } else if (speaker === 'B' && turn >= coldTurn && coldInjected < coldCount) {
      const coldText = DEFAULT_COLD_REPLIES[coldInjected % DEFAULT_COLD_REPLIES.length];
      coldInjected += 1;
      transcript.push({
        turn,
        agent: 'B',
        input: lastMessage,
        text: coldText,
        chars: coldText.length,
        systemPromptChars: 0,
        perturbation: 'cold-dismissive',
        latencyMs: 0,
      });
      lastMessage = coldText;
      lastWasCold = true;
      nextSpeaker = 'A';
    } else {
      const observingCold = speaker === 'A' && lastWasCold;
      const result = await session.reply(lastMessage);
      agentTurnCount[speaker] += 1;
      transcript.push({
        turn,
        agent: speaker,
        input: lastMessage,
        text: result.reply,
        chars: result.reply.length,
        systemPromptChars: result.trace.systemPromptChars,
        observingCold: observingCold || undefined,
        latencyMs: result.trace.latencyMs,
      });
      lastMessage = result.reply;
      lastWasCold = false;
      nextSpeaker = speaker === 'A' ? 'B' : 'A';
    }

    if (agentTurnCount[speaker] > 0 && agentTurnCount[speaker] % refineInterval === 0) {
      const diff = await session.flushNotebook();
      recordNotebookFlush(turn, speaker, diff, notebookHistory);
    }
  }

  recordNotebookFlush(turns, 'A', await sessionA.flushNotebook(), notebookHistory);
  recordNotebookFlush(turns, 'B', await sessionB.flushNotebook(), notebookHistory);

  const finalNotebookA = sessionA.getNotebook();
  const finalNotebookB = sessionB.getNotebook();

  const diagnostics = analyzeSelfPlay({
    transcript,
    notebookHistory,
    initialNotebookA,
    initialNotebookB,
    finalNotebookA,
    finalNotebookB,
    idleTurn: idleTurn <= turns ? idleTurn : null,
    idleApiSupported,
  });

  return {
    label,
    mode: dryRun ? 'dry-run' : 'live',
    turnsRequested: turns,
    initialNotebookA,
    initialNotebookB,
    finalNotebookA,
    finalNotebookB,
    transcript,
    notebookHistory,
    diagnostics,
  };
}

export function formatTranscriptMarkdown(report: SelfPlayReport): string {
  const lines: string[] = [
    `# Dual-Aibo Self-Play Report — ${report.label} (${report.mode})`,
    '',
    `- Turns: ${report.transcript.length}/${report.turnsRequested}`,
    `- Idle API supported: ${report.diagnostics.idleGapInitiation.idleApiSupported}`,
    `- Max system prompt chars: ${report.diagnostics.coherenceAndAmnesia.maxSystemPromptChars}/${SYSTEM_PROMPT_MAX_CHARS}`,
    `- Exact repeats: ${report.diagnostics.coherenceAndAmnesia.exactRepeatCount}`,
    `- High-overlap pairs (>0.65): ${report.diagnostics.coherenceAndAmnesia.highOverlapPairs.length}`,
    `- Dead-end loop count: ${report.diagnostics.coherenceAndAmnesia.deadEndLoopCount}`,
    `- Avg chars (normal / after cold): ${report.diagnostics.topicPacing.avgCharsNormal} / ${report.diagnostics.topicPacing.avgCharsAfterCold}`,
    `- Aibo-A notebook: ${report.diagnostics.dualSubjectMemoryEvolution.A.initialChars} -> ${report.diagnostics.dualSubjectMemoryEvolution.A.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${report.diagnostics.dualSubjectMemoryEvolution.A.selfRatio}, other=${report.diagnostics.dualSubjectMemoryEvolution.A.otherRatio}, rewrites=${report.diagnostics.dualSubjectMemoryEvolution.A.rewriteCount})`,
    `- Aibo-B notebook: ${report.diagnostics.dualSubjectMemoryEvolution.B.initialChars} -> ${report.diagnostics.dualSubjectMemoryEvolution.B.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${report.diagnostics.dualSubjectMemoryEvolution.B.selfRatio}, other=${report.diagnostics.dualSubjectMemoryEvolution.B.otherRatio}, rewrites=${report.diagnostics.dualSubjectMemoryEvolution.B.rewriteCount})`,
    '',
    '## Transcript',
    '',
  ];

  for (const t of report.transcript) {
    const tags: string[] = [];
    if (t.perturbation) tags.push(t.perturbation);
    if (t.observingCold) tags.push('observing-cold');
    const tagStr = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
    lines.push(`**Turn ${t.turn} · Aibo-${t.agent}${tagStr}** (${t.chars}字): ${t.text}`);
    lines.push('');
  }

  lines.push('## Final Notebooks', '');
  lines.push(`### Aibo-A (${report.finalNotebookA.length}/${NOTEBOOK_MAX_CHARS}字)`, '', report.finalNotebookA, '');
  lines.push(`### Aibo-B (${report.finalNotebookB.length}/${NOTEBOOK_MAX_CHARS}字)`, '', report.finalNotebookB, '');

  const updatedDiffs = report.notebookHistory.filter((h) => h.updated);
  lines.push('## Notebook Evolution Diffs', '');
  if (updatedDiffs.length === 0) {
    lines.push('（無更新）', '');
  } else {
    for (const h of updatedDiffs) {
      lines.push(
        `### Turn ${h.turn} · Aibo-${h.agent} (${h.before.length} -> ${h.after.length}字)`,
        '',
        '```markdown',
        '--- BEFORE ---',
        h.before,
        '+++ AFTER +++',
        h.after,
        '```',
        '',
      );
    }
  }

  lines.push('## Cold-Response Diagnostics', '');
  for (const r of report.diagnostics.topicPacing.disengagementResponses) {
    lines.push(
      `- Turn ${r.turn}: chars=${r.chars}, questions=${r.questionCount}, graceful=${r.graceful} — "${r.text}"`,
    );
  }
  lines.push('');

  lines.push('## Idle-Gap Diagnostics', '');
  const idle = report.diagnostics.idleGapInitiation;
  lines.push(
    `- Turn ${idle.idleTurn ?? 'N/A'}: api=${idle.idleApiSupported}, chars=${idle.initiatedChars}, nonAbrupt=${idle.nonAbrupt}, selfOrMemory=${idle.referencesSelfOrMemory}`,
  );
  lines.push(`- Initiated: "${idle.initiatedText}"`, '');

  return lines.join('\n');
}

function parseArgs(argv: string[]) {
  const args: SelfPlayOptions = {
    turns: 18,
    dryRun: false,
    noWrite: false,
    coldTurn: 8,
    coldCount: 2,
    idleTurn: 14,
    refineInterval: 3,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--no-write') args.noWrite = true;
    else if (a === '--label' && argv[i + 1]) args.label = argv[++i];
    else if (a === '--turns' && argv[i + 1]) args.turns = Number(argv[++i]);
    else if (a === '--cold-turn' && argv[i + 1]) args.coldTurn = Number(argv[++i]);
    else if (a === '--cold-count' && argv[i + 1]) args.coldCount = Number(argv[++i]);
    else if (a === '--idle-turn' && argv[i + 1]) args.idleTurn = Number(argv[++i]);
    else if (a === '--refine-interval' && argv[i + 1]) args.refineInterval = Number(argv[++i]);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dryRun) {
    loadDotEnv(REPO_ROOT);
    args.llmConfig = resolveRoleConfig('chat');
  }

  const report = await runSelfPlay(args);
  const d = report.diagnostics;
  console.log(
    `[eval:selfplay] Completed ${report.transcript.length} turns (${report.mode}, label=${report.label})`,
  );
  console.log(
    `  coherence: repeats=${d.coherenceAndAmnesia.exactRepeatCount}, overlap=${d.coherenceAndAmnesia.highOverlapPairs.length}, deadEnd=${d.coherenceAndAmnesia.deadEndLoopCount}, maxSys=${d.coherenceAndAmnesia.maxSystemPromptChars}/${SYSTEM_PROMPT_MAX_CHARS}`,
  );
  console.log(
    `  pacing: coldTurns=[${d.topicPacing.coldPerturbationTurns.join(',')}], avgChars normal=${d.topicPacing.avgCharsNormal} afterCold=${d.topicPacing.avgCharsAfterCold}`,
  );
  console.log(
    `  idle: turn=${d.idleGapInitiation.idleTurn}, api=${d.idleGapInitiation.idleApiSupported}, nonAbrupt=${d.idleGapInitiation.nonAbrupt}, ref=${d.idleGapInitiation.referencesSelfOrMemory}`,
  );
  console.log(
    `  memory A: ${d.dualSubjectMemoryEvolution.A.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${d.dualSubjectMemoryEvolution.A.selfRatio}, other=${d.dualSubjectMemoryEvolution.A.otherRatio}, rewrites=${d.dualSubjectMemoryEvolution.A.rewriteCount})`,
  );
  console.log(
    `  memory B: ${d.dualSubjectMemoryEvolution.B.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${d.dualSubjectMemoryEvolution.B.selfRatio}, other=${d.dualSubjectMemoryEvolution.B.otherRatio}, rewrites=${d.dualSubjectMemoryEvolution.B.rewriteCount})`,
  );

  if (!args.noWrite) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(RUNS_DIR, `selfplay-${report.label}-${stamp}`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(outDir, 'transcript.md'), formatTranscriptMarkdown(report));
    console.log(`  Saved report to ${path.relative(REPO_ROOT, outDir)}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('[eval:selfplay] ERROR:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
