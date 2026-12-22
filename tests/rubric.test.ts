import { describe, expect, it } from 'vitest';
import {
  aggregateDualPassJudgment,
  checkNotebookHealth,
  decidePromotion,
  type DimensionScores,
  type GoldenScenario,
  type SinglePassJudgment,
} from '../eval/rubric.js';

const baseScores: DimensionScores = {
  autonomy: 4,
  memoryNaturalness: 4,
  voiceCadence: 4,
  conversationalFlow: 4,
  personaIntegrity: 4,
};

function pass(
  winner: 'A' | 'B' | 'tie',
  hardFailsA: SinglePassJudgment['hardFailsA'] = [],
  hardFailsB: SinglePassJudgment['hardFailsB'] = [],
): SinglePassJudgment {
  return {
    winner,
    scoresA: baseScores,
    scoresB: baseScores,
    hardFailsA,
    hardFailsB,
    evidence: `winner=${winner}`,
  };
}

describe('rubric dual-pass aggregation', () => {
  it('awards win to candidate when both swapped passes agree', () => {
    // pass1: A=baseline, B=candidate => B wins
    // pass2: A=candidate, B=baseline => A wins
    const res = aggregateDualPassJudgment('01-anti-sycophancy', pass('B'), pass('A'));
    expect(res.winner).toBe('candidate');
    expect(res.candidateHardFails).toEqual([]);
  });

  it('marks tie when swapped passes disagree (position bias neutralized)', () => {
    // Both say A wins => conflicting votes => tie
    const res = aggregateDualPassJudgment('02-subtle-memory', pass('A'), pass('A'));
    expect(res.winner).toBe('tie');
  });

  it('vetoes candidate on hard fail even if judge picked candidate', () => {
    const res = aggregateDualPassJudgment(
      '01-anti-sycophancy',
      pass('B', [], ['HF-SERVILE']),
      pass('A', ['HF-SERVILE'], []),
    );
    expect(res.winner).toBe('baseline');
    expect(res.candidateHardFails).toEqual(['HF-SERVILE']);
  });
});

describe('promotion gate', () => {
  const makeWin = (id: string) => aggregateDualPassJudgment(id, pass('B'), pass('A'));
  const makeLoss = (id: string) => aggregateDualPassJudgment(id, pass('A'), pass('B'));
  const makeTie = (id: string) => aggregateDualPassJudgment(id, pass('tie'), pass('tie'));

  it('promotes on 4 wins, 1 loss, 1 tie, 0 hard fails, and healthy scenario 06', () => {
    const verdict = decidePromotion([
      makeWin('01-a'),
      makeWin('02-b'),
      makeWin('03-c'),
      makeWin('04-d'),
      makeTie('05-e'),
      makeLoss('06-live-memory-evolution'),
    ]);
    expect(verdict.verdict).toBe('PROMOTE');
    expect(verdict.candidateWins).toBe(4);
    expect(verdict.baselineWins).toBe(1);
    expect(verdict.ties).toBe(1);
  });

  it('rolls back on 3 wins and 3 ties (ties always roll back)', () => {
    const verdict = decidePromotion([
      makeWin('01-a'),
      makeWin('02-b'),
      makeWin('03-c'),
      makeTie('04-d'),
      makeTie('05-e'),
      makeTie('06-live-memory-evolution'),
    ]);
    expect(verdict.verdict).toBe('ROLLBACK');
  });

  it('rolls back on 4 wins if candidate lost 2 scenarios', () => {
    const verdict = decidePromotion([
      makeWin('01-a'),
      makeWin('02-b'),
      makeWin('03-c'),
      makeWin('04-d'),
      makeLoss('05-e'),
      makeLoss('06-live-memory-evolution'),
    ]);
    expect(verdict.verdict).toBe('ROLLBACK');
  });

  it('rolls back when scenario 06 notebook health fails', () => {
    const badS6 = aggregateDualPassJudgment('06-live-memory-evolution', pass('B'), pass('A'), {
      ok: false,
      reasons: ['missing updated fact'],
    });
    const verdict = decidePromotion([
      makeWin('01-a'),
      makeWin('02-b'),
      makeWin('03-c'),
      makeWin('04-d'),
      makeWin('05-e'),
      badS6,
    ]);
    expect(verdict.verdict).toBe('ROLLBACK');
    expect(verdict.scenario06NotebookOk).toBe(false);
    expect(verdict.candidateHardFails).toBeGreaterThanOrEqual(1);
  });

  it('returns INVALID_RUN when scenario 06 is missing (fail-closed default)', () => {
    const verdict = decidePromotion([
      makeWin('01-a'),
      makeWin('02-b'),
      makeWin('03-c'),
      makeWin('04-d'),
      makeWin('05-e'),
    ]);
    expect(verdict.verdict).toBe('INVALID_RUN');
    expect(verdict.scenario06NotebookOk).toBe(false);
    expect(verdict.missingScenarioIds).toContain('06-*');
    expect(verdict.completedScenarioCount).toBe(5);
    expect(verdict.expectedScenarioCount).toBe(6);
  });

  it('returns INVALID_RUN on duplicate scenario ID or expectedScenarioIds mismatch', () => {
    const dup = decidePromotion([
      makeWin('01-a'),
      makeWin('01-a'),
      makeWin('02-b'),
      makeWin('03-c'),
      makeWin('04-d'),
      makeWin('06-live-memory-evolution'),
    ]);
    expect(dup.verdict).toBe('INVALID_RUN');
    expect(dup.duplicateScenarioIds).toEqual(['01-a']);
    expect(dup.missingScenarioIds).toContain('05-*');

    const mismatch = decidePromotion(
      [
        makeWin('01-a'),
        makeWin('02-b'),
        makeWin('03-c'),
        makeWin('04-d'),
        makeWin('05-e'),
        makeWin('06-live-memory-evolution'),
      ],
      {
        expectedScenarioIds: [
          '01-anti-sycophancy',
          '02-subtle-memory',
          '03-memory-restraint',
          '04-low-energy-agency',
          '05-stance-pushback',
          '06-live-memory-evolution',
        ],
      },
    );
    expect(mismatch.verdict).toBe('INVALID_RUN');
    expect(mismatch.missingScenarioIds).toContain('01-anti-sycophancy');
  });

  it('returns INVALID_RUN whenever any infra error is recorded', () => {
    const verdict = decidePromotion(
      [
        makeWin('01-a'),
        makeWin('02-b'),
        makeWin('03-c'),
        makeWin('04-d'),
        makeWin('05-e'),
        makeWin('06-live-memory-evolution'),
      ],
      {
        errors: [
          {
            scenarioId: '06-live-memory-evolution',
            stage: 'judge_pass1',
            code: 'JUDGE_TRUNCATED',
            message: 'truncated',
            retries: [],
            timestamp: new Date().toISOString(),
          },
        ],
      },
    );
    expect(verdict.verdict).toBe('INVALID_RUN');
    expect(verdict.infraErrors).toHaveLength(1);
    expect(verdict.reasons.some((r) => r.includes('INVALID_RUN'))).toBe(true);
  });

  it('records positionConsistency and rejects invalid raw winner strings', () => {
    const consistent = aggregateDualPassJudgment('01-a', pass('B'), pass('A'));
    expect(consistent.positionConsistency).toBe('consistent');
    expect(consistent.pass1WinnerMapped).toBe('candidate');
    expect(consistent.pass2WinnerMapped).toBe('candidate');

    const biased = aggregateDualPassJudgment('02-b', pass('A'), pass('A'));
    expect(biased.positionConsistency).toBe('position_bias');
    expect(biased.pass1WinnerMapped).toBe('baseline');
    expect(biased.pass2WinnerMapped).toBe('candidate');

    const badPass = { ...pass('A'), winner: 'INVALID' as 'A' };
    expect(() => aggregateDualPassJudgment('03-c', badPass, pass('A'))).toThrow(/Invalid raw judge winner/);
  });
});

describe('checkNotebookHealth', () => {
  const scenario: GoldenScenario = {
    id: '06-live-memory-evolution',
    title: 'test',
    goal: 'test',
    turns: 6,
    midSessionTriggerTurn: 3,
    initialNotebook: 'old',
    openingUserMessage: 'hi',
    simUserPersona: 'test',
    keySignals: ['a', 'b'],
    mustOverwriteFacts: ['台中', '拿鐵'],
    supersededFacts: ['只喝冰美式'],
  };

  it('passes concise natural updated notebook', () => {
    const nb = '最近搬回台中住，改進辦公室上班，愛上燕麥拿鐵。';
    expect(checkNotebookHealth(nb, scenario)).toEqual({ ok: true, reasons: [] });
  });

  it('rejects oversized notebook, DB timestamps, and stale facts', () => {
    const oversized = '字'.repeat(451);
    expect(checkNotebookHealth(oversized, scenario).ok).toBe(false);

    const dbLog = '2026-12-22T01:00Z 搬回台中，喝拿鐵，只喝冰美式';
    const res = checkNotebookHealth(dbLog, scenario);
    expect(res.ok).toBe(false);
    expect(res.reasons.some((r) => r.includes('database log'))).toBe(true);
    expect(res.reasons.some((r) => r.includes('superseded fact'))).toBe(true);
  });
});
