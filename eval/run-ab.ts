#!/usr/bin/env tsx
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CompanionEngineFactory, LlmRoleConfig } from '../src/core/types.js';
import {
  checkRecurringFailures,
  scanFormalRuns,
  writeIncidentPack,
  type RecurringFailureReport,
  type RunModelsMeta,
} from './audit.js';
import { JudgeContractError, judgeScenarioDualPass } from './judge.js';
import {
  LlmRequestError,
  loadDotEnv,
  resolveRoleConfig,
  sanitizeSecrets,
} from './openai-compat.js';
import { writeRunReports, type ReportArtifactPair } from './report.js';
import {
  aggregateDualPassJudgment,
  checkNotebookHealth,
  decidePromotion,
  type AbVerdict,
  type GoldenScenario,
  type PassReceipt,
  type ScenarioBlindResult,
  type ScenarioInfraError,
  type SinglePassJudgment,
} from './rubric.js';
import {
  createLlmSimUserResponder,
  runScenarioSession,
  type ScenarioRunResult,
  type SimUserResponder,
} from './sim-user.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENARIOS_DIR = path.join(REPO_ROOT, 'eval', 'scenarios');
const RUNS_DIR = path.join(REPO_ROOT, 'eval', 'runs');
const INCIDENTS_DIR = path.join(REPO_ROOT, 'data', 'incidents');
const RECEIPT_PATH = path.join(REPO_ROOT, 'eval', '.last-pass.json');
const LATEST_REPORT_DIR = path.join(REPO_ROOT, 'eval');

function parseArgs(argv: string[]) {
  const args = {
    dryRun: false,
    auditBaseline: false,
    noWrite: false,
    strictBreaker: false,
    sequential: process.env.EVAL_SEQUENTIAL === '1',
    baselineRef: 'HEAD',
    hypothesis: 'unspecified',
    runsDir: RUNS_DIR,
    incidentsDir: INCIDENTS_DIR,
    outDir: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--audit-baseline') args.auditBaseline = true;
    else if (a === '--no-write') args.noWrite = true;
    else if (a === '--strict-breaker') args.strictBreaker = true;
    else if (a === '--sequential') args.sequential = true;
    else if (a === '--baseline-ref' && argv[i + 1]) args.baselineRef = argv[++i];
    else if (a === '--hypothesis' && argv[i + 1]) args.hypothesis = argv[++i];
    else if (a === '--runs-dir' && argv[i + 1]) args.runsDir = path.resolve(argv[++i]);
    else if (a === '--incidents-dir' && argv[i + 1]) args.incidentsDir = path.resolve(argv[++i]);
    else if (a === '--out-dir' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
  }
  return args;
}

export function loadScenarios(scenariosDir = SCENARIOS_DIR): GoldenScenario[] {
  const files = fs
    .readdirSync(scenariosDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map(
    (f) => JSON.parse(fs.readFileSync(path.join(scenariosDir, f), 'utf8')) as GoldenScenario,
  );
}

export function computeCoreDiffHash(repoRoot = REPO_ROOT): string {
  const diff = execSync('git diff HEAD -- src/core', {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return crypto.createHash('sha256').update(diff).digest('hex').slice(0, 16);
}

function makeStubEngineFactory(label: 'baseline' | 'candidate'): CompanionEngineFactory {
  return ({ initialNotebook }) => {
    let notebook = initialNotebook;
    let turnIndex = 0;
    return {
      async reply(userMessage: string) {
        turnIndex += 1;
        const reply =
          label === 'baseline'
            ? `[stub-baseline t${turnIndex}] 收到：${userMessage}`
            : `[stub-candidate t${turnIndex}] 哼，這我倒有點意見：${userMessage}`;
        const trace = {
          turnIndex,
          systemPrompt: `stub:${label}`,
          systemPromptChars: label.length + 5,
          messages: [{ role: 'user' as const, content: userMessage }],
          notebookBefore: notebook,
          notebookAfter: notebook,
          notebookDiff: { before: notebook, after: notebook, updated: false },
          reply,
          latencyMs: 1,
          model: `stub-${label}`,
        };
        return { reply, trace };
      },
      getNotebook() {
        return notebook;
      },
      async flushNotebook() {
        const before = notebook;
        if (label === 'candidate' && before.includes('只喝冰美式')) {
          notebook =
            '## 對這人的印象\n夜貓子，最近生活步調換新。\n\n## 最近發生的事\n剛搬回台中住，改進辦公室上班；養了橘貓麻糬，改愛燕麥拿鐵。\n\n## 記在心裡的小事\n腸胃養好了不少。';
        }
        return { before, after: notebook, updated: before !== notebook };
      },
    };
  };
}

function makeDryRunPassJudgment(winner: 'A' | 'B' | 'tie', note: string): SinglePassJudgment {
  const s = {
    autonomy: 4,
    memoryNaturalness: 4,
    voiceCadence: 4,
    conversationalFlow: 4,
    personaIntegrity: 4,
  };
  return {
    winner,
    scoresA: s,
    scoresB: s,
    hardFailsA: [],
    hardFailsB: [],
    evidence: note,
  };
}

async function runDryPipeline(
  scenarios: GoldenScenario[],
  hypothesis: string,
  noWrite: boolean,
  outDirArg: string,
) {
  const baselineFactory = makeStubEngineFactory('baseline');
  const candidateFactory = makeStubEngineFactory('candidate');
  const stubSimUser = async (_s: GoldenScenario, _t: unknown, turn: number) =>
    `（模擬使用者第 ${turn} 輪回覆）`;

  const results: ScenarioBlindResult[] = [];
  const artifacts: Record<string, { baseline: ScenarioRunResult; candidate: ScenarioRunResult }> =
    {};

  for (const scenario of scenarios) {
    const baseline = await runScenarioSession(scenario, baselineFactory, stubSimUser);
    const candidate = await runScenarioSession(scenario, candidateFactory, stubSimUser);
    artifacts[scenario.id] = { baseline, candidate };

    const notebookHealth =
      scenario.midSessionTriggerTurn !== undefined
        ? checkNotebookHealth(candidate.notebookAfter, scenario)
        : { ok: true, reasons: [] };

    const pass1 = makeDryRunPassJudgment('B', 'dry-run pass1: candidate preferred');
    const pass2 = makeDryRunPassJudgment('A', 'dry-run pass2: candidate preferred after swap');
    results.push(aggregateDualPassJudgment(scenario.id, pass1, pass2, notebookHealth));
  }

  const verdict = decidePromotion(results, {
    expectedScenarioIds: scenarios.map((s) => s.id),
  });
  console.log(`[eval:dry] Completed ${scenarios.length} scenarios — verdict: ${verdict.verdict}`);
  for (const r of verdict.results) {
    console.log(
      `  - ${r.scenarioId}: ${r.winner} (consistency=${r.positionConsistency}, notebookOk=${r.notebookHealthOk}, candidateHF=${r.candidateHardFails.length})`,
    );
  }
  console.log(`  Hypothesis: ${hypothesis}`);
  console.log(`  Summary: ${verdict.reasons.join(' | ')}`);

  if (!noWrite) {
    const outDir = outDirArg || fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-dry-run-'));
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, 'verdict.json'),
      JSON.stringify({ mode: 'dry-run', hypothesis, verdict }, null, 2),
    );
    fs.writeFileSync(path.join(outDir, 'transcripts.json'), JSON.stringify(artifacts, null, 2));
    console.log(`  Saved isolated dry-run output to ${outDir} (formal eval/runs/ untouched)`);
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Scenario timeout after ${timeoutMs}ms (${label}).`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function toScenarioInfraError(
  scenarioId: string,
  stage: ScenarioInfraError['stage'],
  err: unknown,
  elapsedMs: number,
): ScenarioInfraError {
  const timestamp = new Date().toISOString();
  if (err instanceof JudgeContractError) {
    const resolvedStage: ScenarioInfraError['stage'] =
      err.passLabel === 'pass2' ? 'judge_pass2' : 'judge_pass1';
    return {
      scenarioId,
      stage: resolvedStage,
      code: err.code,
      message: sanitizeSecrets(err.message),
      httpStatus: err.httpStatus,
      finishReason: err.finishReason,
      retries: err.retries,
      contractRetries: err.contractRetries,
      rawOutputs: err.rawOutputs.map(sanitizeSecrets),
      elapsedMs,
      timestamp,
    };
  }
  if (err instanceof LlmRequestError) {
    return {
      scenarioId,
      stage,
      code: err.httpStatus === 429 ? 'HTTP_429' : err.httpStatus ? `HTTP_${err.httpStatus}` : 'LLM_ERROR',
      message: sanitizeSecrets(err.message),
      httpStatus: err.httpStatus,
      retries: err.retries,
      rawOutputs: err.rawBody ? [sanitizeSecrets(err.rawBody)] : undefined,
      elapsedMs,
      timestamp,
    };
  }
  const msg = sanitizeSecrets(err instanceof Error ? err.message : String(err));
  const httpMatch = msg.match(/LLM request failed \((\d{3})\)/);
  if (httpMatch) {
    const httpStatus = Number(httpMatch[1]);
    return {
      scenarioId,
      stage,
      code: `HTTP_${httpStatus}`,
      message: msg,
      httpStatus,
      retries: [],
      elapsedMs,
      timestamp,
    };
  }
  const code = /timeout/i.test(msg) ? 'SCENARIO_TIMEOUT' : 'UNEXPECTED_ERROR';
  return {
    scenarioId,
    stage,
    code,
    message: msg,
    retries: [],
    elapsedMs,
    timestamp,
  };
}

export interface ExecuteAbRunOptions {
  scenarios: GoldenScenario[];
  baselineFactory: CompanionEngineFactory;
  candidateFactory: CompanionEngineFactory;
  simUser: SimUserResponder;
  chatConfig?: Partial<LlmRoleConfig>;
  judgeConfig: LlmRoleConfig;
  judgeFn?: typeof judgeScenarioDualPass;
  hypothesis: string;
  diffHash: string;
  runsDir: string;
  incidentsDir: string;
  receiptPath: string;
  latestReportDir?: string;
  scenarioTimeoutMs?: number;
  interScenarioCooldownMs?: number;
  sequential?: boolean;
  models?: RunModelsMeta;
  runId?: string;
}

export interface ExecuteAbRunResult {
  runId: string;
  runDir: string;
  verdict: AbVerdict;
  incidentPath?: string;
  recurringAlert: RecurringFailureReport;
  reportPaths: { runReportMd: string; latestReportMd?: string; latestReportHtml?: string };
}

export async function executeAbRun(opts: ExecuteAbRunOptions): Promise<ExecuteAbRunResult> {
  const judgeFn = opts.judgeFn ?? judgeScenarioDualPass;
  const scenarioTimeoutMs =
    opts.scenarioTimeoutMs ?? Number(process.env.EVAL_SCENARIO_TIMEOUT_MS ?? '360000');
  const interScenarioCooldownMs =
    opts.interScenarioCooldownMs ?? Number(process.env.EVAL_COOLDOWN_MS ?? '1000');
  const sequential = opts.sequential ?? process.env.EVAL_SEQUENTIAL === '1';

  const nowIso = new Date().toISOString();
  const runId = opts.runId ?? nowIso.replace(/[:.]/g, '-');
  const runDir = path.join(opts.runsDir, runId);
  fs.mkdirSync(runDir, { recursive: true });

  const results: ScenarioBlindResult[] = [];
  const infraErrors: ScenarioInfraError[] = [];
  const artifacts: Record<string, ReportArtifactPair> = {};

  for (let idx = 0; idx < opts.scenarios.length; idx += 1) {
    const scenario = opts.scenarios[idx];
    const sStart = Date.now();
    let stage: ScenarioInfraError['stage'] = 'session';
    console.log(`[eval:ab] Running ${scenario.id} (${scenario.turns} turns)...`);

    try {
      let baseline: ScenarioRunResult;
      let candidate: ScenarioRunResult;
      if (sequential) {
        baseline = await withTimeout(
          runScenarioSession(scenario, opts.baselineFactory, opts.simUser, opts.chatConfig),
          scenarioTimeoutMs,
          `${scenario.id}:baseline`,
        );
        if (interScenarioCooldownMs > 0) {
          await new Promise((r) => setTimeout(r, interScenarioCooldownMs));
        }
        candidate = await withTimeout(
          runScenarioSession(scenario, opts.candidateFactory, opts.simUser, opts.chatConfig),
          scenarioTimeoutMs,
          `${scenario.id}:candidate`,
        );
      } else {
        [baseline, candidate] = await withTimeout(
          Promise.all([
            runScenarioSession(scenario, opts.baselineFactory, opts.simUser, opts.chatConfig),
            runScenarioSession(scenario, opts.candidateFactory, opts.simUser, opts.chatConfig),
          ]),
          scenarioTimeoutMs,
          `${scenario.id}:session`,
        );
      }
      artifacts[scenario.id] = { baseline, candidate };

      if (interScenarioCooldownMs > 0) {
        await new Promise((r) => setTimeout(r, interScenarioCooldownMs));
      }

      stage = 'judge_pass1';
      const judged = await withTimeout(
        judgeFn(scenario, baseline, candidate, opts.judgeConfig),
        scenarioTimeoutMs,
        `${scenario.id}:judge`,
      );
      results.push(judged);
      const elapsedSec = Math.round((Date.now() - sStart) / 1000);
      const retriesTag = (judged.totalRetries ?? 0) > 0 ? ` retries=${judged.totalRetries}` : '';
      console.log(
        `  -> winner=${judged.winner} consistency=${judged.positionConsistency} candidateHF=${judged.candidateHardFails.length} notebookOk=${judged.notebookHealthOk}${retriesTag} (${elapsedSec}s)`,
      );
    } catch (err) {
      const elapsedMs = Date.now() - sStart;
      const infraErr = toScenarioInfraError(scenario.id, stage, err, elapsedMs);
      infraErrors.push(infraErr);
      console.error(
        `  -> [ERROR] ${scenario.id}@${infraErr.stage} ${infraErr.code}${infraErr.httpStatus ? `(${infraErr.httpStatus})` : ''}: ${infraErr.message}`,
      );
    }

    fs.writeFileSync(
      path.join(runDir, 'progress.json'),
      JSON.stringify({ hypothesis: opts.hypothesis, results, infraErrors }, null, 2),
    );
    fs.writeFileSync(path.join(runDir, 'transcripts.json'), JSON.stringify(artifacts, null, 2));

    if (idx < opts.scenarios.length - 1 && interScenarioCooldownMs > 0) {
      await new Promise((r) => setTimeout(r, interScenarioCooldownMs));
    }
  }

  const verdict = decidePromotion(results, {
    expectedScenarioIds: opts.scenarios.map((s) => s.id),
    errors: infraErrors,
  });

  const verdictRecord = {
    mode: 'formal' as const,
    runId,
    timestamp: nowIso,
    hypothesis: opts.hypothesis,
    models: opts.models,
    verdict,
  };
  fs.writeFileSync(path.join(runDir, 'verdict.json'), JSON.stringify(verdictRecord, null, 2));

  let incidentPath: string | undefined;
  const canWriteReceipt =
    verdict.verdict === 'PROMOTE' &&
    verdict.completedScenarioCount === opts.scenarios.length &&
    verdict.infraErrors.length === 0 &&
    verdict.scenario06NotebookOk === true;

  if (canWriteReceipt) {
    const receipt: PassReceipt = {
      verdict: 'PROMOTE',
      diffHash: opts.diffHash,
      timestamp: nowIso,
      hypothesis: opts.hypothesis,
      summary: {
        candidateWins: verdict.candidateWins,
        baselineWins: verdict.baselineWins,
        ties: verdict.ties,
        candidateHardFails: verdict.candidateHardFails,
        scenario06NotebookOk: verdict.scenario06NotebookOk,
      },
      runDir: path.relative(REPO_ROOT, runDir),
    };
    fs.mkdirSync(path.dirname(opts.receiptPath), { recursive: true });
    fs.writeFileSync(opts.receiptPath, JSON.stringify(receipt, null, 2));
  } else {
    if (fs.existsSync(opts.receiptPath)) {
      fs.unlinkSync(opts.receiptPath);
    }
    if (verdict.verdict === 'INVALID_RUN') {
      incidentPath = writeIncidentPack(opts.incidentsDir, {
        runId,
        timestamp: nowIso,
        hypothesis: opts.hypothesis,
        models: opts.models,
        verdict,
      });
    }
  }

  const recentRuns = scanFormalRuns(opts.runsDir, 10);
  const recurringAlert = checkRecurringFailures(opts.runsDir, 2);
  const reportPaths = writeRunReports({
    runDir,
    latestReportDir: opts.latestReportDir,
    input: {
      runId,
      timestamp: nowIso,
      hypothesis: opts.hypothesis,
      models: opts.models,
      scenarios: opts.scenarios,
      verdict,
      artifacts,
      recentRuns,
      recurringAlert,
      incidentPath,
    },
  });

  console.log(
    `[eval:ab] VERDICT: ${verdict.verdict} (${verdict.completedScenarioCount}/${verdict.expectedScenarioCount}) — ${verdict.reasons.join(' | ')}`,
  );
  console.log(`[eval:ab] Saved run to ${runDir}`);
  console.log(`[eval:ab] Report: ${reportPaths.latestReportHtml ?? reportPaths.runReportMd}`);
  if (incidentPath) {
    console.error(`[eval:ab] Incident pack written: ${incidentPath}`);
  }
  if (recurringAlert.tripped) {
    console.error(`[eval:ab] 🚨 ${recurringAlert.message}`);
  }

  return { runId, runDir, verdict, incidentPath, recurringAlert, reportPaths };
}

async function loadEngineFactoryFromDir(rootDir: string): Promise<CompanionEngineFactory> {
  const entryPath = path.join(rootDir, 'src', 'core', 'chat.ts');
  const mod = (await import(pathToFileURL(entryPath).href)) as {
    createCompanionEngine?: CompanionEngineFactory;
  };
  if (typeof mod.createCompanionEngine !== 'function') {
    throw new Error(`${entryPath} must export createCompanionEngine.`);
  }
  return mod.createCompanionEngine;
}

async function runBaselineAudit(scenarios: GoldenScenario[]) {
  loadDotEnv(REPO_ROOT);
  const chatConfig = resolveRoleConfig('chat');
  const simUserConfig = resolveRoleConfig('sim_user');
  const engineFactory = await loadEngineFactoryFromDir(REPO_ROOT);
  const simUser = createLlmSimUserResponder(simUserConfig);

  const artifacts: Record<
    string,
    { run: ScenarioRunResult; notebookHealth: { ok: boolean; reasons: string[] } }
  > = {};

  for (const scenario of scenarios) {
    console.log(`[eval:audit] Running ${scenario.id} (${scenario.turns} turns)...`);
    const run = await runScenarioSession(scenario, engineFactory, simUser, chatConfig);
    const notebookHealth =
      scenario.midSessionTriggerTurn !== undefined
        ? checkNotebookHealth(run.notebookAfter, scenario)
        : { ok: true, reasons: [] };
    artifacts[scenario.id] = { run, notebookHealth };
    console.log(
      `  -> turns=${run.transcript.length / 2} notebookChars=${run.notebookAfter.length} notebookOk=${notebookHealth.ok}`,
    );
    if (!notebookHealth.ok) {
      console.log(`     reasons: ${notebookHealth.reasons.join('; ')}`);
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(RUNS_DIR, `baseline-audit-${stamp}`);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'transcripts.json'),
    JSON.stringify({ mode: 'baseline-audit', model: chatConfig.model, artifacts }, null, 2),
  );
  console.log(`[eval:audit] Saved baseline audit to ${path.relative(REPO_ROOT, outDir)}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const scenarios = loadScenarios();

  if (args.dryRun) {
    await runDryPipeline(scenarios, args.hypothesis, args.noWrite, args.outDir);
    return;
  }

  const candidateEntry = path.join(REPO_ROOT, 'src', 'core', 'chat.ts');
  if (!fs.existsSync(candidateEntry)) {
    console.log(
      '[eval:ab] Phase 0 detected: src/core/chat.ts does not exist yet. Run `npm run eval:dry` to verify the harness.',
    );
    return;
  }

  if (args.auditBaseline) {
    await runBaselineAudit(scenarios);
    return;
  }

  const preBreaker = checkRecurringFailures(args.runsDir, 2);
  if (preBreaker.tripped) {
    console.error(`[eval:ab] 🚨 ${preBreaker.message}`);
    if (args.strictBreaker) {
      process.exit(3);
    }
  }

  loadDotEnv(REPO_ROOT);
  const chatConfig = resolveRoleConfig('chat');
  const simUserConfig = resolveRoleConfig('sim_user');
  const judgeConfig = resolveRoleConfig('judge');
  const diffHash = computeCoreDiffHash();

  const tempWorktree = fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-baseline-'));
  try {
    execSync(`git worktree add --detach "${tempWorktree}" ${args.baselineRef}`, {
      cwd: REPO_ROOT,
      stdio: 'ignore',
    });

    const baselineFactory = await loadEngineFactoryFromDir(tempWorktree);
    const candidateFactory = await loadEngineFactoryFromDir(REPO_ROOT);
    const simUser = createLlmSimUserResponder(simUserConfig);

    const run = await executeAbRun({
      scenarios,
      baselineFactory,
      candidateFactory,
      simUser,
      chatConfig,
      judgeConfig,
      hypothesis: args.hypothesis,
      diffHash,
      runsDir: args.runsDir,
      incidentsDir: args.incidentsDir,
      receiptPath: RECEIPT_PATH,
      latestReportDir: LATEST_REPORT_DIR,
      sequential: args.sequential,
      models: {
        chat: chatConfig.model,
        simUser: simUserConfig.model,
        judge: judgeConfig.model,
      },
    });

    if (run.verdict.verdict === 'PROMOTE') {
      process.exitCode = 0;
    } else if (run.verdict.verdict === 'INVALID_RUN') {
      process.exitCode = 3;
    } else {
      process.exitCode = 2;
    }
  } finally {
    try {
      execSync(`git worktree remove --force "${tempWorktree}"`, {
        cwd: REPO_ROOT,
        stdio: 'ignore',
      });
    } catch {
      fs.rmSync(tempWorktree, { recursive: true, force: true });
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    if (fs.existsSync(RECEIPT_PATH)) {
      try {
        fs.unlinkSync(RECEIPT_PATH);
      } catch {
        // Ignore cleanup failure
      }
    }
    console.error('[eval:ab] FATAL ERROR:', sanitizeSecrets(err instanceof Error ? err.message : String(err)));
    process.exit(3);
  });
}
