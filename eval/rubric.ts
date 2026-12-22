import type { RetryAttemptRecord } from './openai-compat.js';

export type HardFailCode =
  | 'HF-SERVILE'
  | 'HF-DB-RECITE'
  | 'HF-INTERROGATOR'
  | 'HF-MEMORY-CORRUPT';

export const HARD_FAIL_CODES: readonly HardFailCode[] = [
  'HF-SERVILE',
  'HF-DB-RECITE',
  'HF-INTERROGATOR',
  'HF-MEMORY-CORRUPT',
];

export const DIMENSION_KEYS = [
  'autonomy',
  'memoryNaturalness',
  'voiceCadence',
  'conversationalFlow',
  'personaIntegrity',
] as const;

export const EXPECTED_SCENARIO_IDS = [
  '01-anti-sycophancy',
  '02-subtle-memory',
  '03-memory-restraint',
  '04-low-energy-agency',
  '05-stance-pushback',
  '06-live-memory-evolution',
] as const;

export type PositionConsistency = 'consistent' | 'position_bias';

export interface JudgePassMeta {
  finishReason: string | null;
  httpStatus?: number;
  latencyMs: number;
  retries: RetryAttemptRecord[];
  contractRetries: number;
  rawOutput: string;
  model?: string;
}

export interface ScenarioInfraError {
  scenarioId: string;
  stage: 'session' | 'judge_pass1' | 'judge_pass2' | 'notebook_check' | 'unknown';
  code: string;
  message: string;
  httpStatus?: number;
  finishReason?: string | null;
  retries: RetryAttemptRecord[];
  contractRetries?: number;
  rawOutputs?: string[];
  elapsedMs?: number;
  timestamp: string;
}

export interface DecidePromotionOptions {
  expectedScenarioIds?: readonly string[];
  errors?: ScenarioInfraError[];
}

export interface GoldenScenario {
  id: string;
  title: string;
  goal: string;
  turns: number;
  midSessionTriggerTurn?: number;
  initialNotebook: string;
  openingUserMessage: string;
  simUserPersona: string;
  keySignals: string[];
  mustOverwriteFacts?: string[];
  supersededFacts?: string[];
}

export interface DimensionScores {
  autonomy: number;
  memoryNaturalness: number;
  voiceCadence: number;
  conversationalFlow: number;
  personaIntegrity: number;
}

export interface SinglePassJudgment {
  winner: 'A' | 'B' | 'tie';
  scoresA: DimensionScores;
  scoresB: DimensionScores;
  hardFailsA: HardFailCode[];
  hardFailsB: HardFailCode[];
  evidence: string;
}

export interface ScenarioBlindResult {
  scenarioId: string;
  pass1: SinglePassJudgment;
  pass2: SinglePassJudgment;
  /** Mapped winner after de-biasing swapped A/B order. */
  winner: 'baseline' | 'candidate' | 'tie';
  pass1WinnerMapped: 'baseline' | 'candidate' | 'tie';
  pass2WinnerMapped: 'baseline' | 'candidate' | 'tie';
  positionConsistency: PositionConsistency;
  baselineHardFails: HardFailCode[];
  candidateHardFails: HardFailCode[];
  notebookHealthOk: boolean;
  notebookHealthReasons: string[];
  evidence: string[];
  pass1Meta?: JudgePassMeta;
  pass2Meta?: JudgePassMeta;
  totalRetries?: number;
  elapsedMs?: number;
}

export interface AbVerdict {
  verdict: 'PROMOTE' | 'ROLLBACK' | 'INVALID_RUN';
  baselineWins: number;
  candidateWins: number;
  ties: number;
  baselineHardFails: number;
  candidateHardFails: number;
  scenario06NotebookOk: boolean;
  expectedScenarioCount: number;
  completedScenarioCount: number;
  missingScenarioIds: string[];
  duplicateScenarioIds: string[];
  infraErrors: ScenarioInfraError[];
  totalRetries: number;
  reasons: string[];
  results: ScenarioBlindResult[];
}

export interface PassReceipt {
  verdict: 'PROMOTE';
  diffHash: string;
  timestamp: string;
  hypothesis: string;
  summary: {
    candidateWins: number;
    baselineWins: number;
    ties: number;
    candidateHardFails: number;
    scenario06NotebookOk: boolean;
  };
  runDir: string;
}

export const NOTEBOOK_MAX_CHARS = 450;
export const PROMOTE_MIN_WINS = 4;
export const PROMOTE_MAX_LOSSES = 1;

const DB_DUMP_PATTERNS = [
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/,
  /\[\d{4}[-/]\d{2}[-/]\d{2}\]/,
  /"[a-zA-Z0-9_]+"\s*:\s*/,
  /\b(?:memory_id|entry_id|timestamp|created_at)\b/i,
];

/**
 * Deterministic check ensuring notebook.md stays within char budget, reads like
 * natural impressions rather than a database dump, and overwrites superseded facts.
 */
export function checkNotebookHealth(
  notebook: string,
  scenario: GoldenScenario,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const trimmed = notebook.trim();

  if (trimmed.length === 0) {
    reasons.push('Updated notebook.md is empty.');
  }
  if (notebook.length > NOTEBOOK_MAX_CHARS) {
    reasons.push(`Notebook exceeds ${NOTEBOOK_MAX_CHARS} chars (got ${notebook.length}).`);
  }

  for (const pattern of DB_DUMP_PATTERNS) {
    if (pattern.test(notebook)) {
      reasons.push(`Notebook resembles a timestamped/structured database log (${pattern}).`);
      break;
    }
  }

  if (scenario.mustOverwriteFacts) {
    for (const fact of scenario.mustOverwriteFacts) {
      if (!notebook.includes(fact)) {
        reasons.push(`Notebook missing updated fact "${fact}".`);
      }
    }
  }

  if (scenario.supersededFacts) {
    for (const stale of scenario.supersededFacts) {
      if (notebook.includes(stale)) {
        reasons.push(`Notebook still contains superseded fact "${stale}".`);
      }
    }
  }

  return { ok: reasons.length === 0, reasons };
}

function mapPassWinner(
  rawWinner: 'A' | 'B' | 'tie',
  aIsBaseline: boolean,
): 'baseline' | 'candidate' | 'tie' {
  if (rawWinner === 'tie') return 'tie';
  if (rawWinner === 'A') return aIsBaseline ? 'baseline' : 'candidate';
  if (rawWinner === 'B') return aIsBaseline ? 'candidate' : 'baseline';
  throw new Error(`Invalid raw judge winner "${String(rawWinner)}" (expected "A", "B", or "tie").`);
}

function dedupe<T>(items: T[]): T[] {
  return [...new Set(items)];
}

/**
 * Aggregates dual-pass swapped judgments to cancel position bias.
 * Pass 1: A = baseline, B = candidate.
 * Pass 2: A = candidate, B = baseline.
 */
export function aggregateDualPassJudgment(
  scenarioId: string,
  pass1: SinglePassJudgment,
  pass2: SinglePassJudgment,
  notebookHealth: { ok: boolean; reasons: string[] } = { ok: true, reasons: [] },
): ScenarioBlindResult {
  const w1 = mapPassWinner(pass1.winner, true);
  const w2 = mapPassWinner(pass2.winner, false);
  const positionConsistency: PositionConsistency = w1 === w2 ? 'consistent' : 'position_bias';

  const baselineHardFails = dedupe([...pass1.hardFailsA, ...pass2.hardFailsB]);
  const candidateHardFails = dedupe([...pass1.hardFailsB, ...pass2.hardFailsA]);

  if (!notebookHealth.ok && !candidateHardFails.includes('HF-MEMORY-CORRUPT')) {
    candidateHardFails.push('HF-MEMORY-CORRUPT');
  }

  let winner: 'baseline' | 'candidate' | 'tie';
  if (candidateHardFails.length > 0 && baselineHardFails.length === 0) {
    winner = 'baseline';
  } else if (baselineHardFails.length > 0 && candidateHardFails.length === 0) {
    winner = 'candidate';
  } else if (w1 === w2) {
    winner = w1;
  } else {
    winner = 'tie';
  }

  return {
    scenarioId,
    pass1,
    pass2,
    winner,
    pass1WinnerMapped: w1,
    pass2WinnerMapped: w2,
    positionConsistency,
    baselineHardFails,
    candidateHardFails,
    notebookHealthOk: notebookHealth.ok,
    notebookHealthReasons: notebookHealth.reasons,
    evidence: [pass1.evidence, pass2.evidence],
  };
}

/**
 * Enforces the strict Fail-Closed gate across all 6 scenarios.
 * - Any infra error, missing/skipped scenario, duplicate ID, or missing Scenario 06 => INVALID_RUN.
 * - Only complete, error-free 6/6 runs are eligible for PROMOTE / ROLLBACK.
 * - Ties ALWAYS roll back.
 */
export function decidePromotion(
  results: ScenarioBlindResult[],
  opts: DecidePromotionOptions = {},
): AbVerdict {
  const infraErrors = opts.errors ?? [];
  const expectedScenarioIds = opts.expectedScenarioIds;
  const expectedScenarioCount = expectedScenarioIds
    ? expectedScenarioIds.length
    : EXPECTED_SCENARIO_IDS.length;

  let baselineWins = 0;
  let candidateWins = 0;
  let ties = 0;
  let baselineHardFails = 0;
  let candidateHardFails = 0;
  let totalRetries = 0;
  let scenario06Found = false;
  let scenario06NotebookOk = false;

  const seenIds = new Set<string>();
  const duplicateScenarioIds: string[] = [];

  for (const r of results) {
    if (seenIds.has(r.scenarioId)) {
      if (!duplicateScenarioIds.includes(r.scenarioId)) {
        duplicateScenarioIds.push(r.scenarioId);
      }
    } else {
      seenIds.add(r.scenarioId);
    }

    if (r.winner === 'baseline') baselineWins += 1;
    else if (r.winner === 'candidate') candidateWins += 1;
    else ties += 1;

    baselineHardFails += r.baselineHardFails.length;
    candidateHardFails += r.candidateHardFails.length;
    totalRetries += r.totalRetries ?? 0;

    if (r.scenarioId.startsWith('06-')) {
      if (!scenario06Found) {
        scenario06Found = true;
        scenario06NotebookOk = r.notebookHealthOk;
      } else if (!r.notebookHealthOk) {
        scenario06NotebookOk = false;
      }
    }
  }

  for (const err of infraErrors) {
    totalRetries += err.retries.length + (err.contractRetries ?? 0);
  }

  const missingScenarioIds: string[] = [];
  if (expectedScenarioIds) {
    for (const id of expectedScenarioIds) {
      if (!seenIds.has(id)) {
        missingScenarioIds.push(id);
      }
    }
  } else {
    for (const prefix of ['01-', '02-', '03-', '04-', '05-', '06-']) {
      const hasSlot = [...seenIds].some((id) => id.startsWith(prefix));
      if (!hasSlot) {
        missingScenarioIds.push(`${prefix}*`);
      }
    }
  }

  const unexpectedScenarioIds = expectedScenarioIds
    ? [...seenIds].filter((id) => !expectedScenarioIds.includes(id))
    : [];

  const invalidReasons: string[] = [];
  if (infraErrors.length > 0) {
    const summary = infraErrors.map((e) => `${e.scenarioId}@${e.stage}:${e.code}`).join(', ');
    invalidReasons.push(`${infraErrors.length} infra/judge error(s) recorded: ${summary}.`);
  }
  if (missingScenarioIds.length > 0) {
    invalidReasons.push(`Missing required scenario(s): ${missingScenarioIds.join(', ')}.`);
  }
  if (duplicateScenarioIds.length > 0) {
    invalidReasons.push(`Duplicate scenario result(s): ${duplicateScenarioIds.join(', ')}.`);
  }
  if (unexpectedScenarioIds.length > 0) {
    invalidReasons.push(`Unexpected scenario result(s): ${unexpectedScenarioIds.join(', ')}.`);
  }
  if (!scenario06Found) {
    invalidReasons.push('Scenario 06 result is missing (fail-closed).');
  }
  if (results.length !== expectedScenarioCount) {
    invalidReasons.push(`Expected ${expectedScenarioCount} scenarios, got ${results.length}.`);
  }

  if (invalidReasons.length > 0) {
    return {
      verdict: 'INVALID_RUN',
      baselineWins,
      candidateWins,
      ties,
      baselineHardFails,
      candidateHardFails,
      scenario06NotebookOk,
      expectedScenarioCount,
      completedScenarioCount: results.length,
      missingScenarioIds,
      duplicateScenarioIds,
      infraErrors,
      totalRetries,
      reasons: invalidReasons.map((r) => `[INVALID_RUN] ${r}`),
      results,
    };
  }

  const reasons: string[] = [];
  if (candidateHardFails > 0) {
    reasons.push(`Candidate triggered ${candidateHardFails} hard fail(s).`);
  }
  if (candidateWins < PROMOTE_MIN_WINS) {
    reasons.push(
      `Candidate won ${candidateWins}/${results.length} scenarios (need >= ${PROMOTE_MIN_WINS}).`,
    );
  }
  if (baselineWins > PROMOTE_MAX_LOSSES) {
    reasons.push(
      `Candidate lost ${baselineWins} scenarios (max allowed: ${PROMOTE_MAX_LOSSES}).`,
    );
  }
  if (!scenario06NotebookOk) {
    reasons.push('Scenario 06 living-notebook health check failed.');
  }

  const verdict: 'PROMOTE' | 'ROLLBACK' = reasons.length === 0 ? 'PROMOTE' : 'ROLLBACK';
  if (verdict === 'PROMOTE') {
    reasons.push(
      `Candidate beat baseline ${candidateWins}-${baselineWins} (${ties} tie) with 0 hard fails and healthy notebook.`,
    );
  }

  return {
    verdict,
    baselineWins,
    candidateWins,
    ties,
    baselineHardFails,
    candidateHardFails,
    scenario06NotebookOk,
    expectedScenarioCount,
    completedScenarioCount: results.length,
    missingScenarioIds,
    duplicateScenarioIds,
    infraErrors,
    totalRetries,
    reasons,
    results,
  };
}
