export type HardFailCode =
  | 'HF-SERVILE'
  | 'HF-DB-RECITE'
  | 'HF-INTERROGATOR'
  | 'HF-MEMORY-CORRUPT';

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
  baselineHardFails: HardFailCode[];
  candidateHardFails: HardFailCode[];
  notebookHealthOk: boolean;
  notebookHealthReasons: string[];
  evidence: string[];
}

export interface AbVerdict {
  verdict: 'PROMOTE' | 'ROLLBACK';
  baselineWins: number;
  candidateWins: number;
  ties: number;
  baselineHardFails: number;
  candidateHardFails: number;
  scenario06NotebookOk: boolean;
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
  return aIsBaseline ? 'candidate' : 'baseline';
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
    baselineHardFails,
    candidateHardFails,
    notebookHealthOk: notebookHealth.ok,
    notebookHealthReasons: notebookHealth.reasons,
    evidence: [pass1.evidence, pass2.evidence],
  };
}

/**
 * Enforces the strict PROMOTE / ROLLBACK gate across all 6 scenarios.
 * Ties ALWAYS roll back.
 */
export function decidePromotion(results: ScenarioBlindResult[]): AbVerdict {
  let baselineWins = 0;
  let candidateWins = 0;
  let ties = 0;
  let baselineHardFails = 0;
  let candidateHardFails = 0;
  let scenario06NotebookOk = true;

  for (const r of results) {
    if (r.winner === 'baseline') baselineWins += 1;
    else if (r.winner === 'candidate') candidateWins += 1;
    else ties += 1;

    baselineHardFails += r.baselineHardFails.length;
    candidateHardFails += r.candidateHardFails.length;

    if (r.scenarioId.startsWith('06-') && !r.notebookHealthOk) {
      scenario06NotebookOk = false;
    }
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
    reasons,
    results,
  };
}
