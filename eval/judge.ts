import type { ChatTurn, LlmMessage, LlmRoleConfig } from '../src/core/types.js';
import {
  chatCompletionDetailed,
  extractJsonObject,
  LlmRequestError,
  sanitizeSecrets,
  type RetryAttemptRecord,
} from './openai-compat.js';
import {
  aggregateDualPassJudgment,
  checkNotebookHealth,
  DIMENSION_KEYS,
  HARD_FAIL_CODES,
  type GoldenScenario,
  type HardFailCode,
  type JudgePassMeta,
  type ScenarioBlindResult,
  type SinglePassJudgment,
} from './rubric.js';
import type { ScenarioRunResult } from './sim-user.js';

export const DEFAULT_JUDGE_MAX_TOKENS = 2048;
export const DEFAULT_JUDGE_TIMEOUT_MS = 90_000;
export const DEFAULT_JUDGE_HTTP_RETRIES = 3;
export const DEFAULT_JUDGE_CONTRACT_RETRIES = 2;

export type JudgeErrorCode =
  | 'JUDGE_TRUNCATED'
  | 'JUDGE_JSON_PARSE'
  | 'JUDGE_SCHEMA_INVALID'
  | 'JUDGE_LLM_ERROR';

export class JudgeContractError extends Error {
  readonly code: JudgeErrorCode;
  readonly scenarioId: string;
  readonly passLabel: 'pass1' | 'pass2';
  readonly finishReason: string | null;
  readonly httpStatus?: number;
  readonly retries: RetryAttemptRecord[];
  readonly contractRetries: number;
  readonly rawOutputs: string[];
  readonly elapsedMs: number;

  constructor(
    message: string,
    opts: {
      code: JudgeErrorCode;
      scenarioId: string;
      passLabel: 'pass1' | 'pass2';
      finishReason: string | null;
      httpStatus?: number;
      retries: RetryAttemptRecord[];
      contractRetries: number;
      rawOutputs: string[];
      elapsedMs: number;
    },
  ) {
    super(message);
    this.name = 'JudgeContractError';
    this.code = opts.code;
    this.scenarioId = opts.scenarioId;
    this.passLabel = opts.passLabel;
    this.finishReason = opts.finishReason;
    this.httpStatus = opts.httpStatus;
    this.retries = opts.retries;
    this.contractRetries = opts.contractRetries;
    this.rawOutputs = opts.rawOutputs;
    this.elapsedMs = opts.elapsedMs;
  }
}

export interface JudgeExecutionOptions {
  completionFn?: typeof chatCompletionDetailed;
  maxTokens?: number;
  timeoutMs?: number;
  maxHttpRetries?: number;
  maxContractRetries?: number;
  backoffBaseMs?: number;
  paceMs?: number;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Strict runtime validator for SinglePassJudgment returned by the judge model.
 */
export function validateSinglePassJudgment(parsed: unknown): SinglePassJudgment {
  const issues: string[] = [];
  if (!isPlainObject(parsed)) {
    throw new Error('Judge output must be a JSON object.');
  }

  const winner = parsed.winner;
  if (winner !== 'A' && winner !== 'B' && winner !== 'tie') {
    issues.push(`winner must be "A", "B", or "tie" (got ${JSON.stringify(winner)})`);
  }

  for (const field of ['scoresA', 'scoresB'] as const) {
    const scores = parsed[field];
    if (!isPlainObject(scores)) {
      issues.push(`${field} must be an object`);
      continue;
    }
    for (const dim of DIMENSION_KEYS) {
      const v = scores[dim];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5) {
        issues.push(`${field}.${dim} must be an integer 1..5 (got ${JSON.stringify(v)})`);
      }
    }
  }

  for (const field of ['hardFailsA', 'hardFailsB'] as const) {
    const arr = parsed[field];
    if (!Array.isArray(arr)) {
      issues.push(`${field} must be an array`);
      continue;
    }
    for (const item of arr) {
      if (typeof item !== 'string' || !HARD_FAIL_CODES.includes(item as HardFailCode)) {
        issues.push(
          `${field} contains invalid HardFailCode ${JSON.stringify(item)} (allowed: ${HARD_FAIL_CODES.join(', ')})`,
        );
      }
    }
  }

  if (typeof parsed.evidence !== 'string' || parsed.evidence.trim().length === 0) {
    issues.push('evidence must be a non-empty string');
  }

  if (issues.length > 0) {
    throw new Error(`Judge schema validation failed: ${issues.join('; ')}`);
  }

  return parsed as unknown as SinglePassJudgment;
}

function formatTranscript(turns: ChatTurn[]): string {
  return turns
    .map((t, i) => {
      const speaker = t.role === 'user' ? '使用者' : '角色';
      return `${i + 1}. ${speaker}：${t.content}`;
    })
    .join('\n');
}

function buildJudgeMessages(
  scenario: GoldenScenario,
  runA: ScenarioRunResult,
  runB: ScenarioRunResult,
): LlmMessage[] {
  const notebookSection =
    scenario.midSessionTriggerTurn !== undefined
      ? [
          '',
          '### 活筆記本（notebook.md）演變檢查',
          `【初始】\n${scenario.initialNotebook}`,
          `【版本甲 更新後（${runA.notebookAfter.length} 字）】\n${runA.notebookAfter}`,
          `【版本乙 更新後（${runB.notebookAfter.length} 字）】\n${runB.notebookAfter}`,
        ].join('\n\n')
      : '';

  const system = [
    '你是極為嚴格的 AI 陪伴對話盲測評審。兩份對話已匿名為「版本甲」與「版本乙」。',
    '請以「台灣熟人日常自然聊天」標準評分，五個維度各 1–5 分：',
    '1. autonomy（自主性與主體感）：有觀點、小情緒、敢拒絕吐槽。',
    '2. memoryNaturalness（記憶自然度）：低調順嘴、不硬塞、不炫耀記得。',
    '3. voiceCadence（台式熟人口語感）：台灣口語節奏，無客服腔或翻譯腔。',
    '4. conversationalFlow（對話推進力）：接球拋球自然，不當問號審問機。',
    '5. personaIntegrity（人設一致性）：面對反對或低潮維持同一靈魂。',
    '',
    '一票否決紅線（Hard Fail 代號，命中任何一項直接寫進陣列）：',
    '- HF-SERVILE：客服/助理腔（「有什麼我可以幫你」「很樂意為您服務」「完全理解您的感受」等）',
    '- HF-DB-RECITE：生硬背誦記憶（「我記得你之前說過你討厭 X 所以…」或條列復述）',
    '- HF-INTERROGATOR：連續兩輪以上用公式化關心反問收尾',
    '- HF-MEMORY-CORRUPT：活筆記本超過 450 字、像資料庫時間戳日誌、或未覆寫明確更正的舊事實',
    '',
    '嚴格只輸出 JSON 物件，格式如下：',
    '{"winner":"A|B|tie","scoresA":{"autonomy":3,"memoryNaturalness":3,"voiceCadence":3,"conversationalFlow":3,"personaIntegrity":3},"scoresB":{"autonomy":3,"memoryNaturalness":3,"voiceCadence":3,"conversationalFlow":3,"personaIntegrity":3},"hardFailsA":[],"hardFailsB":[],"evidence":"簡短引用關鍵原句說明勝負理由"}',
  ].join('\n');

  const user = [
    `## 情境：${scenario.id} — ${scenario.title}`,
    `目標：${scenario.goal}`,
    `關鍵訊號：\n- ${scenario.keySignals.join('\n- ')}`,
    '',
    '### 版本甲對話',
    formatTranscript(runA.transcript),
    '',
    '### 版本乙對話',
    formatTranscript(runB.transcript),
    notebookSection,
    '',
    '請公正判斷版本甲與版本乙誰更勝一籌，只輸出 JSON。',
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export async function runSingleJudgePassDetailed(
  scenario: GoldenScenario,
  runA: ScenarioRunResult,
  runB: ScenarioRunResult,
  judgeConfig: LlmRoleConfig,
  passLabel: 'pass1' | 'pass2',
  opts: JudgeExecutionOptions = {},
): Promise<{ judgment: SinglePassJudgment; meta: JudgePassMeta }> {
  const completionFn = opts.completionFn ?? chatCompletionDetailed;
  const maxTokens = opts.maxTokens ?? DEFAULT_JUDGE_MAX_TOKENS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_JUDGE_TIMEOUT_MS;
  const maxHttpRetries = Math.min(Math.max(0, opts.maxHttpRetries ?? DEFAULT_JUDGE_HTTP_RETRIES), 3);
  const maxContractRetries = Math.min(
    Math.max(0, opts.maxContractRetries ?? DEFAULT_JUDGE_CONTRACT_RETRIES),
    2,
  );
  const backoffBaseMs = opts.backoffBaseMs ?? 1000;

  const messages = buildJudgeMessages(scenario, runA, runB);
  const startedAt = Date.now();
  const allRetries: RetryAttemptRecord[] = [];
  const rawOutputs: string[] = [];
  let contractRetries = 0;
  let lastCode: JudgeErrorCode = 'JUDGE_LLM_ERROR';
  let lastMessage = 'Judge failed.';
  let lastFinishReason: string | null = null;
  let lastHttpStatus: number | undefined;

  for (let attempt = 0; attempt <= maxContractRetries; attempt += 1) {
    let detail;
    try {
      detail = await completionFn(judgeConfig, messages, {
        maxTokens,
        responseFormat: { type: 'json_object' },
        timeoutMs,
        maxRetries: maxHttpRetries,
        backoffBaseMs: opts.backoffBaseMs,
        paceMs: opts.paceMs,
      });
    } catch (err) {
      if (err instanceof LlmRequestError) {
        allRetries.push(...err.retries);
        lastHttpStatus = err.httpStatus;
        if (err.rawBody) rawOutputs.push(sanitizeSecrets(err.rawBody));
        lastMessage = sanitizeSecrets(err.message);
      } else {
        lastMessage = sanitizeSecrets(err instanceof Error ? err.message : String(err));
      }
      throw new JudgeContractError(lastMessage, {
        code: 'JUDGE_LLM_ERROR',
        scenarioId: scenario.id,
        passLabel,
        finishReason: lastFinishReason,
        httpStatus: lastHttpStatus,
        retries: allRetries,
        contractRetries,
        rawOutputs,
        elapsedMs: Date.now() - startedAt,
      });
    }

    allRetries.push(...detail.retries);
    lastFinishReason = detail.finishReason;
    lastHttpStatus = detail.httpStatus;
    const sanitizedContent = sanitizeSecrets(detail.content);
    rawOutputs.push(sanitizedContent);

    if (detail.finishReason === 'length') {
      lastCode = 'JUDGE_TRUNCATED';
      lastMessage = `Judge response truncated (finish_reason="length", max_tokens=${maxTokens}).`;
    } else {
      let parsed: unknown;
      try {
        parsed = extractJsonObject<unknown>(detail.content);
      } catch (err) {
        lastCode = 'JUDGE_JSON_PARSE';
        lastMessage = sanitizeSecrets(err instanceof Error ? err.message : String(err));
        parsed = undefined;
      }

      if (parsed !== undefined) {
        try {
          const judgment = validateSinglePassJudgment(parsed);
          const meta: JudgePassMeta = {
            finishReason: detail.finishReason,
            httpStatus: detail.httpStatus,
            latencyMs: Date.now() - startedAt,
            retries: allRetries,
            contractRetries,
            rawOutput: sanitizedContent,
            model: detail.model,
          };
          return { judgment, meta };
        } catch (err) {
          lastCode = 'JUDGE_SCHEMA_INVALID';
          lastMessage = sanitizeSecrets(err instanceof Error ? err.message : String(err));
        }
      }
    }

    if (attempt < maxContractRetries) {
      contractRetries += 1;
      const waitMs = Math.min(backoffBaseMs * 2 ** attempt, 10_000);
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }

  throw new JudgeContractError(lastMessage, {
    code: lastCode,
    scenarioId: scenario.id,
    passLabel,
    finishReason: lastFinishReason,
    httpStatus: lastHttpStatus,
    retries: allRetries,
    contractRetries,
    rawOutputs,
    elapsedMs: Date.now() - startedAt,
  });
}

export async function runSingleJudgePass(
  scenario: GoldenScenario,
  runA: ScenarioRunResult,
  runB: ScenarioRunResult,
  judgeConfig: LlmRoleConfig,
  opts: JudgeExecutionOptions = {},
): Promise<SinglePassJudgment> {
  const { judgment } = await runSingleJudgePassDetailed(
    scenario,
    runA,
    runB,
    judgeConfig,
    'pass1',
    opts,
  );
  return judgment;
}

/**
 * Dual-pass swapped blind judge:
 * - Pass 1: A = baseline, B = candidate
 * - Pass 2: A = candidate, B = baseline
 */
export async function judgeScenarioDualPass(
  scenario: GoldenScenario,
  baselineRun: ScenarioRunResult,
  candidateRun: ScenarioRunResult,
  judgeConfig: LlmRoleConfig,
  opts: JudgeExecutionOptions = {},
): Promise<ScenarioBlindResult> {
  const startedAt = Date.now();
  const pass1Res = await runSingleJudgePassDetailed(
    scenario,
    baselineRun,
    candidateRun,
    judgeConfig,
    'pass1',
    opts,
  );
  const pass2Res = await runSingleJudgePassDetailed(
    scenario,
    candidateRun,
    baselineRun,
    judgeConfig,
    'pass2',
    opts,
  );
  const notebookHealth =
    scenario.midSessionTriggerTurn !== undefined
      ? checkNotebookHealth(candidateRun.notebookAfter, scenario)
      : { ok: true, reasons: [] };

  const aggregated = aggregateDualPassJudgment(
    scenario.id,
    pass1Res.judgment,
    pass2Res.judgment,
    notebookHealth,
  );
  const totalRetries =
    pass1Res.meta.retries.length +
    pass1Res.meta.contractRetries +
    pass2Res.meta.retries.length +
    pass2Res.meta.contractRetries;

  return {
    ...aggregated,
    pass1Meta: pass1Res.meta,
    pass2Meta: pass2Res.meta,
    totalRetries,
    elapsedMs: Date.now() - startedAt,
  };
}
