#!/usr/bin/env tsx
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CompanionEngineFactory } from '../src/core/types.js';
import { judgeScenarioDualPass } from './judge.js';
import { loadDotEnv, resolveRoleConfig } from './openai-compat.js';
import {
  aggregateDualPassJudgment,
  checkNotebookHealth,
  decidePromotion,
  type GoldenScenario,
  type PassReceipt,
  type ScenarioBlindResult,
  type SinglePassJudgment,
} from './rubric.js';
import {
  createLlmSimUserResponder,
  runScenarioSession,
  type ScenarioRunResult,
} from './sim-user.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENARIOS_DIR = path.join(REPO_ROOT, 'eval', 'scenarios');
const RUNS_DIR = path.join(REPO_ROOT, 'eval', 'runs');
const RECEIPT_PATH = path.join(REPO_ROOT, 'eval', '.last-pass.json');

function parseArgs(argv: string[]) {
  const args = {
    dryRun: false,
    auditBaseline: false,
    noWrite: false,
    baselineRef: 'HEAD',
    hypothesis: 'unspecified',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--audit-baseline') args.auditBaseline = true;
    else if (a === '--no-write') args.noWrite = true;
    else if (a === '--baseline-ref' && argv[i + 1]) args.baselineRef = argv[++i];
    else if (a === '--hypothesis' && argv[i + 1]) args.hypothesis = argv[++i];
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

async function runDryPipeline(scenarios: GoldenScenario[], hypothesis: string, noWrite: boolean) {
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

  const verdict = decidePromotion(results);
  console.log(`[eval:dry] Completed ${scenarios.length} scenarios — verdict: ${verdict.verdict}`);
  for (const r of verdict.results) {
    console.log(
      `  - ${r.scenarioId}: ${r.winner} (notebookOk=${r.notebookHealthOk}, candidateHF=${r.candidateHardFails.length})`,
    );
  }
  console.log(`  Hypothesis: ${hypothesis}`);
  console.log(`  Summary: ${verdict.reasons.join(' | ')}`);

  if (!noWrite) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(RUNS_DIR, `dry-run-${stamp}`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, 'verdict.json'),
      JSON.stringify({ mode: 'dry-run', hypothesis, verdict }, null, 2),
    );
    fs.writeFileSync(path.join(outDir, 'transcripts.json'), JSON.stringify(artifacts, null, 2));
    console.log(`  Saved dry-run report to ${path.relative(REPO_ROOT, outDir)}`);
  }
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
    await runDryPipeline(scenarios, args.hypothesis, args.noWrite);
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

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(RUNS_DIR, stamp);
    fs.mkdirSync(outDir, { recursive: true });

    const results: ScenarioBlindResult[] = [];
    const artifacts: Record<string, { baseline: ScenarioRunResult; candidate: ScenarioRunResult }> =
      {};

    for (const scenario of scenarios) {
      const sStart = Date.now();
      console.log(`[eval:ab] Running ${scenario.id} (${scenario.turns} turns)...`);
      const [baseline, candidate] = await Promise.all([
        runScenarioSession(scenario, baselineFactory, simUser, chatConfig),
        runScenarioSession(scenario, candidateFactory, simUser, chatConfig),
      ]);
      artifacts[scenario.id] = { baseline, candidate };
      const judged = await judgeScenarioDualPass(scenario, baseline, candidate, judgeConfig);
      results.push(judged);
      const elapsedSec = Math.round((Date.now() - sStart) / 1000);
      console.log(
        `  -> winner=${judged.winner} candidateHF=${judged.candidateHardFails.length} notebookOk=${judged.notebookHealthOk} (${elapsedSec}s)`,
      );
      fs.writeFileSync(
        path.join(outDir, 'progress.json'),
        JSON.stringify({ hypothesis: args.hypothesis, results }, null, 2),
      );
      fs.writeFileSync(path.join(outDir, 'transcripts.json'), JSON.stringify(artifacts, null, 2));
    }

    const verdict = decidePromotion(results);
    fs.writeFileSync(
      path.join(outDir, 'verdict.json'),
      JSON.stringify({ hypothesis: args.hypothesis, verdict }, null, 2),
    );
    const runDir = outDir;
    console.log(`[eval:ab] VERDICT: ${verdict.verdict} (${verdict.reasons.join(' | ')})`);
    console.log(`[eval:ab] Saved run to ${path.relative(REPO_ROOT, runDir)}`);

    if (verdict.verdict === 'PROMOTE') {
      const receipt: PassReceipt = {
        verdict: 'PROMOTE',
        diffHash,
        timestamp: new Date().toISOString(),
        hypothesis: args.hypothesis,
        summary: {
          candidateWins: verdict.candidateWins,
          baselineWins: verdict.baselineWins,
          ties: verdict.ties,
          candidateHardFails: verdict.candidateHardFails,
          scenario06NotebookOk: verdict.scenario06NotebookOk,
        },
        runDir: path.relative(REPO_ROOT, runDir),
      };
      fs.writeFileSync(RECEIPT_PATH, JSON.stringify(receipt, null, 2));
      return;
    }

    if (fs.existsSync(RECEIPT_PATH)) {
      fs.unlinkSync(RECEIPT_PATH);
    }
    process.exitCode = 2;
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
    console.error('[eval:ab] ERROR:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
