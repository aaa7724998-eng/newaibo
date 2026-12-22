import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkRecurringFailures,
  formatMachineLedgerSummary,
  type RunVerdictRecord,
} from '../eval/audit.js';
import {
  JudgeContractError,
  judgeScenarioDualPass,
  runSingleJudgePassDetailed,
  validateSinglePassJudgment,
} from '../eval/judge.js';
import {
  chatCompletionDetailed,
  LlmRequestError,
  sanitizeSecrets,
} from '../eval/openai-compat.js';
import { executeAbRun, loadScenarios } from '../eval/run-ab.js';
import { type GoldenScenario, type SinglePassJudgment } from '../eval/rubric.js';
import type { ScenarioRunResult } from '../eval/sim-user.js';
import type { CompanionEngineFactory, LlmRoleConfig } from '../src/core/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'newaibo-fc-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const dummyJudgeConfig: LlmRoleConfig = {
  apiKey: ['AI', 'za', 'FakeUnitTestKey123456789012'].join(''),
  baseUrl: 'https://example.invalid/v1',
  model: 'mock-judge',
  temperature: 0.1,
  reasoningEffort: 'low',
};

const validJudgment: SinglePassJudgment = {
  winner: 'B',
  scoresA: {
    autonomy: 3,
    memoryNaturalness: 3,
    voiceCadence: 3,
    conversationalFlow: 3,
    personaIntegrity: 3,
  },
  scoresB: {
    autonomy: 4,
    memoryNaturalness: 4,
    voiceCadence: 4,
    conversationalFlow: 4,
    personaIntegrity: 4,
  },
  hardFailsA: [],
  hardFailsB: [],
  evidence: '版本乙自然順嘴，沒有背誦感。',
};

const validSwapJudgment: SinglePassJudgment = {
  ...validJudgment,
  winner: 'A',
};

function makeStubFactory(label: 'baseline' | 'candidate'): CompanionEngineFactory {
  return ({ initialNotebook }) => {
    let notebook = initialNotebook;
    let turn = 0;
    return {
      async reply(msg: string) {
        turn += 1;
        const reply = `${label}-${turn}: ${msg} <script>alert(1)</script>`;
        return {
          reply,
          trace: {
            turnIndex: turn,
            systemPrompt: `sys-${label}`,
            systemPromptChars: 10,
            messages: [{ role: 'user', content: msg }],
            notebookBefore: notebook,
            notebookAfter: notebook,
            notebookDiff: { before: notebook, after: notebook, updated: false },
            reply,
            latencyMs: 1,
            model: `stub-${label}`,
          },
        };
      },
      getNotebook() {
        return notebook;
      },
      async flushNotebook() {
        const before = notebook;
        if (before.includes('只喝冰美式')) {
          notebook =
            '## 我自己的近況與念頭\n覺得對方最近生活節奏很明確。\n\n## 關於對方與我們的默契\n搬回台中住並改進辦公室上班；養了橘貓麻糬，現在愛喝燕麥拿鐵。';
        }
        return { before, after: notebook, updated: before !== notebook };
      },
    };
  };
}

function makeFakeRun(scenario: GoldenScenario): ScenarioRunResult {
  return {
    scenarioId: scenario.id,
    transcript: [
      { role: 'user', content: 'hi', timestamp: '2026-12-22T00:00:00Z' },
      { role: 'assistant', content: 'yo', timestamp: '2026-12-22T00:00:01Z' },
    ],
    traces: [],
    notebookBefore: scenario.initialNotebook,
    notebookAfter:
      '## 我自己的近況與念頭\n輕鬆聊天。\n\n## 關於對方與我們的默契\n搬回台中住且改進辦公室上班，改愛燕麥拿鐵。',
  };
}

describe('judge contract validation & truncation guard', () => {
  const s6 = loadScenarios().find((s) => s.id.startsWith('06-'))!;

  it('validates correct schema and rejects invalid winner/scores/hardFails/evidence', () => {
    expect(validateSinglePassJudgment(validJudgment)).toEqual(validJudgment);
    expect(() => validateSinglePassJudgment({ ...validJudgment, winner: 'C' })).toThrow(/winner/);
    expect(() =>
      validateSinglePassJudgment({
        ...validJudgment,
        scoresA: { ...validJudgment.scoresA, autonomy: 3.5 },
      }),
    ).toThrow(/integer 1\.\.5/);
    expect(() =>
      validateSinglePassJudgment({
        ...validJudgment,
        hardFailsB: ['HF-UNKNOWN'],
      }),
    ).toThrow(/HardFailCode/);
    expect(() => validateSinglePassJudgment({ ...validJudgment, evidence: '   ' })).toThrow(
      /non-empty string/,
    );
  });

  it('rejects finish_reason="length" as JUDGE_TRUNCATED after retrying and preserves raw output', async () => {
    let calls = 0;
    const completionFn = async () => {
      calls += 1;
      return {
        content: '{"winner":"A","scoresA":{"autono',
        finishReason: 'length',
        httpStatus: 200,
        latencyMs: 12,
        retries: [],
        model: 'mock-judge',
      };
    };

    await expect(
      runSingleJudgePassDetailed(s6, makeFakeRun(s6), makeFakeRun(s6), dummyJudgeConfig, 'pass1', {
        completionFn,
        maxContractRetries: 2,
        backoffBaseMs: 0,
      }),
    ).rejects.toMatchObject({
      name: 'JudgeContractError',
      code: 'JUDGE_TRUNCATED',
      finishReason: 'length',
      contractRetries: 2,
    });
    expect(calls).toBe(3);
  });

  it('rejects malformed JSON as JUDGE_JSON_PARSE after contract retries', async () => {
    const completionFn = async () => ({
      content: 'not valid json at all',
      finishReason: 'stop',
      httpStatus: 200,
      latencyMs: 5,
      retries: [],
      model: 'mock-judge',
    });

    let caught: unknown;
    try {
      await runSingleJudgePassDetailed(
        s6,
        makeFakeRun(s6),
        makeFakeRun(s6),
        dummyJudgeConfig,
        'pass2',
        { completionFn, maxContractRetries: 1, backoffBaseMs: 0 },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(JudgeContractError);
    expect((caught as JudgeContractError).code).toBe('JUDGE_JSON_PARSE');
    expect((caught as JudgeContractError).rawOutputs).toHaveLength(2);
  });
});

describe('openai-compat transparent retries & secret sanitizer', () => {
  it('retries recoverable HTTP 429 and records retry metadata', async () => {
    let callCount = 0;
    vi.stubGlobal('fetch', async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response('rate limit exceeded', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await chatCompletionDetailed(
      dummyJudgeConfig,
      [{ role: 'user', content: 'test' }],
      { maxRetries: 3, backoffBaseMs: 0, paceMs: 0 },
    );
    expect(callCount).toBe(2);
    expect(res.finishReason).toBe('stop');
    expect(res.retries).toHaveLength(1);
    expect(res.retries[0].status).toBe(429);
  });

  it('does NOT retry non-retryable HTTP 400 errors', async () => {
    let callCount = 0;
    vi.stubGlobal('fetch', async () => {
      callCount += 1;
      return new Response('bad request', { status: 400 });
    });

    await expect(
      chatCompletionDetailed(dummyJudgeConfig, [{ role: 'user', content: 'test' }], {
        maxRetries: 3,
        backoffBaseMs: 0,
        paceMs: 0,
      }),
    ).rejects.toBeInstanceOf(LlmRequestError);
    expect(callCount).toBe(1);
  });

  it('honors Google JSON retryDelay on RPM 429 and recovers', async () => {
    let callCount = 0;
    vi.stubGlobal('fetch', async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify([{ error: { code: 429, details: [{ retryDelay: '0.01s' }] } }]),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await chatCompletionDetailed(
      dummyJudgeConfig,
      [{ role: 'user', content: 'test' }],
      { maxRetries: 3, backoffBaseMs: 0, paceMs: 0 },
    );
    expect(callCount).toBe(2);
    expect(res.retries).toHaveLength(1);
    expect(res.retries[0].status).toBe(429);
    expect(res.retries[0].backoffMs).toBeGreaterThanOrEqual(1000);
  });

  it('fails fast without retrying on daily RPD quota 429', async () => {
    let callCount = 0;
    vi.stubGlobal('fetch', async () => {
      callCount += 1;
      return new Response(
        JSON.stringify([
          {
            error: {
              code: 429,
              message:
                'Quota exceeded for metric: GenerateRequestsPerDayPerProjectPerModel-FreeTier. Please retry in 9h21m0s.',
              details: [{ retryDelay: '33660s' }],
            },
          },
        ]),
        { status: 429 },
      );
    });

    let caught: unknown;
    try {
      await chatCompletionDetailed(dummyJudgeConfig, [{ role: 'user', content: 'test' }], {
        maxRetries: 3,
        backoffBaseMs: 0,
        paceMs: 0,
      });
    } catch (err) {
      caught = err;
    }
    expect(callCount).toBe(1);
    expect(caught).toBeInstanceOf(LlmRequestError);
    expect((caught as LlmRequestError).retryable).toBe(false);
    expect((caught as LlmRequestError).httpStatus).toBe(429);
  });

  it('redacts API keys and bearer tokens', () => {
    const fakeKey = ['AI', 'za', 'FakeSecretValue1234567890123'].join('');
    const clean = sanitizeSecrets(`Authorization: Bearer ${fakeKey} raw=${fakeKey}`);
    expect(clean).not.toContain(fakeKey);
    expect(clean).toContain('Bearer [REDACTED]');
    expect(clean).toContain('[REDACTED]');
  });
});

describe('isolated Fail-Closed executeAbRun, incident packs, recurring breaker & reports', () => {
  const scenarios = loadScenarios();
  const stubSimUser = async () => '嗯，繼續聊';

  it('turns Scenario 06 truncation into INVALID_RUN, deletes stale receipt, writes sanitized incident pack & escaped HTML report', async () => {
    const root = makeTempDir();
    const runsDir = path.join(root, 'runs');
    const incidentsDir = path.join(root, 'incidents');
    const receiptPath = path.join(root, '.last-pass.json');
    const reportDir = path.join(root, 'reports');
    fs.writeFileSync(receiptPath, JSON.stringify({ verdict: 'PROMOTE', diffHash: 'stale' }));

    const fakeKey = ['AI', 'za', 'FakeLeakKeyValue123456789012'].join('');

    const run = await executeAbRun({
      scenarios,
      baselineFactory: makeStubFactory('baseline'),
      candidateFactory: makeStubFactory('candidate'),
      simUser: stubSimUser,
      judgeConfig: dummyJudgeConfig,
      hypothesis: 'fault-injection-s06-truncation',
      diffHash: 'abc123',
      runsDir,
      incidentsDir,
      receiptPath,
      latestReportDir: reportDir,
      interScenarioCooldownMs: 0,
      runId: '2026-12-22T01-00-00-000Z',
      judgeFn: async (scenario, baseline, candidate, cfg) => {
        if (scenario.id.startsWith('06-')) {
          return judgeScenarioDualPass(scenario, baseline, candidate, cfg, {
            maxContractRetries: 1,
            backoffBaseMs: 0,
            completionFn: async () => ({
              content: `{"winner":"A", leaked=${fakeKey}`,
              finishReason: 'length',
              httpStatus: 200,
              latencyMs: 5,
              retries: [],
              model: 'mock-judge',
            }),
          });
        }
        return judgeScenarioDualPass(scenario, baseline, candidate, cfg, {
          backoffBaseMs: 0,
          completionFn: async (_c, messages) => {
            const isPass2 =
              messages[1].content.indexOf('candidate-1') <
              messages[1].content.indexOf('baseline-1');
            const j = isPass2 ? validSwapJudgment : validJudgment;
            return {
              content: JSON.stringify(j),
              finishReason: 'stop',
              httpStatus: 200,
              latencyMs: 5,
              retries:
                scenario.id.startsWith('02-') && !isPass2
                  ? [{ attempt: 1, status: 429, reason: 'HTTP 429', backoffMs: 0, elapsedMs: 3 }]
                  : [],
              model: 'mock-judge',
            };
          },
        });
      },
    });

    expect(run.verdict.verdict).toBe('INVALID_RUN');
    expect(run.verdict.completedScenarioCount).toBe(5);
    expect(run.verdict.expectedScenarioCount).toBe(6);
    expect(run.verdict.scenario06NotebookOk).toBe(false);
    expect(run.verdict.infraErrors).toHaveLength(1);
    expect(run.verdict.infraErrors[0].code).toBe('JUDGE_TRUNCATED');
    expect(fs.existsSync(receiptPath)).toBe(false);
    expect(run.incidentPath && fs.existsSync(run.incidentPath)).toBe(true);

    const incidentText = fs.readFileSync(run.incidentPath!, 'utf8');
    expect(incidentText).not.toContain(fakeKey);
    expect(incidentText).toContain('[REDACTED]');

    const html = fs.readFileSync(run.reportPaths.latestReportHtml!, 'utf8');
    expect(html).toContain('INVALID_RUN (INFRA ERROR)');
    expect(html).toContain('retried 1x: 429');
    expect(html).toContain('JUDGE_TRUNCATED');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const md = fs.readFileSync(run.reportPaths.latestReportMd!, 'utf8');
    expect(md).toContain('INVALID_RUN (INFRA ERROR)');
    expect(md).toContain('5/6');

    const record = JSON.parse(
      fs.readFileSync(path.join(run.runDir, 'verdict.json'), 'utf8'),
    ) as RunVerdictRecord;
    const ledgerLine = formatMachineLedgerSummary(run.runId, record);
    expect(ledgerLine).toContain('5/6');
    expect(ledgerLine).toContain('INVALID_RUN');
    expect(ledgerLine).toContain('JUDGE_TRUNCATED');
  });

  it('trips recurring-failure breaker on 2 consecutive Scenario 06 failures and auto-resets after clean 6/6 run', async () => {
    const root = makeTempDir();
    const runsDir = path.join(root, 'runs');
    const incidentsDir = path.join(root, 'incidents');
    const receiptPath = path.join(root, '.last-pass.json');
    const reportDir = path.join(root, 'reports');

    const failingJudge: typeof judgeScenarioDualPass = async (scenario, b, c, cfg) => {
      if (scenario.id.startsWith('06-')) {
        throw new JudgeContractError('HTTP 429 exhausted', {
          code: 'JUDGE_LLM_ERROR',
          scenarioId: scenario.id,
          passLabel: 'pass1',
          finishReason: null,
          httpStatus: 429,
          retries: [
            { attempt: 1, status: 429, reason: 'HTTP 429', backoffMs: 0, elapsedMs: 1 },
          ],
          contractRetries: 0,
          rawOutputs: ['quota exceeded'],
          elapsedMs: 10,
        });
      }
      return judgeScenarioDualPass(scenario, b, c, cfg, {
        backoffBaseMs: 0,
        completionFn: async () => ({
          content: JSON.stringify({ ...validJudgment, winner: 'tie' }),
          finishReason: 'stop',
          httpStatus: 200,
          latencyMs: 2,
          retries: [],
          model: 'mock-judge',
        }),
      });
    };

    const passingJudge: typeof judgeScenarioDualPass = async (scenario, b, c, cfg) =>
      judgeScenarioDualPass(scenario, b, c, cfg, {
        backoffBaseMs: 0,
        completionFn: async () => ({
          content: JSON.stringify({ ...validJudgment, winner: 'tie' }),
          finishReason: 'stop',
          httpStatus: 200,
          latencyMs: 2,
          retries: [],
          model: 'mock-judge',
        }),
      });

    // Run 1 fails S06 -> not yet tripped (only 1 run)
    const r1 = await executeAbRun({
      scenarios,
      baselineFactory: makeStubFactory('baseline'),
      candidateFactory: makeStubFactory('candidate'),
      simUser: stubSimUser,
      judgeConfig: dummyJudgeConfig,
      hypothesis: 'r1',
      diffHash: 'h1',
      runsDir,
      incidentsDir,
      receiptPath,
      latestReportDir: reportDir,
      interScenarioCooldownMs: 0,
      runId: '2026-12-22T02-00-00-000Z',
      judgeFn: failingJudge,
    });
    expect(r1.recurringAlert.tripped).toBe(false);

    // Run 2 fails S06 -> breaker TRIPS & red alert appears at top of HTML report
    const r2 = await executeAbRun({
      scenarios,
      baselineFactory: makeStubFactory('baseline'),
      candidateFactory: makeStubFactory('candidate'),
      simUser: stubSimUser,
      judgeConfig: dummyJudgeConfig,
      hypothesis: 'r2',
      diffHash: 'h2',
      runsDir,
      incidentsDir,
      receiptPath,
      latestReportDir: reportDir,
      interScenarioCooldownMs: 0,
      runId: '2026-12-22T03-00-00-000Z',
      judgeFn: failingJudge,
    });
    expect(r2.recurringAlert.tripped).toBe(true);
    expect(r2.recurringAlert.recurringScenarios[0].scenarioId).toBe('06-live-memory-evolution');
    expect(checkRecurringFailures(runsDir, 2).tripped).toBe(true);
    const html2 = fs.readFileSync(r2.reportPaths.latestReportHtml!, 'utf8');
    expect(html2).toContain('RECURRING FAILURE ALERT');

    // Run 3 succeeds 6/6 -> breaker auto-clears without manual lockfile
    const r3 = await executeAbRun({
      scenarios,
      baselineFactory: makeStubFactory('baseline'),
      candidateFactory: makeStubFactory('candidate'),
      simUser: stubSimUser,
      judgeConfig: dummyJudgeConfig,
      hypothesis: 'r3-fixed',
      diffHash: 'h3',
      runsDir,
      incidentsDir,
      receiptPath,
      latestReportDir: reportDir,
      interScenarioCooldownMs: 0,
      runId: '2026-12-22T04-00-00-000Z',
      judgeFn: passingJudge,
    });
    expect(r3.verdict.verdict).toBe('ROLLBACK');
    expect(r3.verdict.completedScenarioCount).toBe(6);
    expect(r3.verdict.infraErrors).toHaveLength(0);
    expect(r3.recurringAlert.tripped).toBe(false);
    expect(checkRecurringFailures(runsDir, 2).tripped).toBe(false);
  });

  it('keeps --dry-run completely isolated from formal eval/runs/', () => {
    const repoRoot = path.resolve(process.cwd());
    const runsDir = path.join(repoRoot, 'eval', 'runs');
    const beforeExists = fs.existsSync(runsDir);
    const beforeEntries = beforeExists ? fs.readdirSync(runsDir).sort() : [];
    const dryOutDir = makeTempDir('newaibo-dry-test-');

    execFileSync(
      'npx',
      ['tsx', 'eval/run-ab.ts', '--dry-run', '--out-dir', dryOutDir],
      { cwd: repoRoot, encoding: 'utf8' },
    );

    expect(fs.existsSync(path.join(dryOutDir, 'verdict.json'))).toBe(true);
    const afterExists = fs.existsSync(runsDir);
    const afterEntries = afterExists ? fs.readdirSync(runsDir).sort() : [];
    expect(afterExists).toBe(beforeExists);
    expect(afterEntries).toEqual(beforeEntries);
  });

  it('classifies plain session Error("LLM request failed (429): ...") as HTTP_429', async () => {
    const root = makeTempDir('newaibo-http429-');
    const failingFactory: CompanionEngineFactory = () => ({
      async reply() {
        throw new Error('LLM request failed (429): quota exceeded');
      },
      getNotebook: () => '',
      async flushNotebook() {
        return { before: '', after: '', updated: false };
      },
    });

    const run = await executeAbRun({
      scenarios,
      baselineFactory: failingFactory,
      candidateFactory: failingFactory,
      simUser: stubSimUser,
      judgeConfig: dummyJudgeConfig,
      hypothesis: 'session-429-classification',
      diffHash: 'h429',
      runsDir: path.join(root, 'runs'),
      incidentsDir: path.join(root, 'incidents'),
      receiptPath: path.join(root, '.last-pass.json'),
      interScenarioCooldownMs: 0,
      runId: '2026-12-22T05-00-00-000Z',
    });

    expect(run.verdict.verdict).toBe('INVALID_RUN');
    expect(run.verdict.infraErrors).toHaveLength(6);
    expect(run.verdict.infraErrors[0].stage).toBe('session');
    expect(run.verdict.infraErrors[0].code).toBe('HTTP_429');
    expect(run.verdict.infraErrors[0].httpStatus).toBe(429);
  });
});
