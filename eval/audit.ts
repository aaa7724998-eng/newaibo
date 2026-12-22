#!/usr/bin/env tsx
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeSecrets } from './openai-compat.js';
import type { AbVerdict, ScenarioInfraError } from './rubric.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RUNS_DIR = path.join(REPO_ROOT, 'eval', 'runs');

export interface RunModelsMeta {
  chat: string;
  simUser: string;
  judge: string;
}

export interface RunVerdictRecord {
  mode?: 'formal' | 'dry-run' | string;
  runId?: string;
  timestamp?: string;
  hypothesis: string;
  models?: RunModelsMeta;
  verdict: AbVerdict;
}

export interface FormalRunSummary {
  runId: string;
  runDir: string;
  timestamp: string;
  hypothesis: string;
  verdict: AbVerdict['verdict'];
  completedScenarioCount: number;
  expectedScenarioCount: number;
  candidateWins: number;
  baselineWins: number;
  ties: number;
  candidateHardFails: number;
  scenario06NotebookOk: boolean;
  totalRetries: number;
  infraErrors: ScenarioInfraError[];
  erroredScenarioIds: string[];
  anomalySummary: string;
}

export interface RecurringFailureEntry {
  scenarioId: string;
  consecutiveCount: number;
  runIds: string[];
  latestError: string;
}

export interface RecurringFailureReport {
  tripped: boolean;
  threshold: number;
  inspectedRuns: string[];
  recurringScenarios: RecurringFailureEntry[];
  message: string;
}

export interface IncidentPack {
  incidentVersion: 1;
  runId: string;
  timestamp: string;
  hypothesis: string;
  models?: RunModelsMeta;
  verdict: AbVerdict['verdict'];
  expectedScenarioCount: number;
  completedScenarioCount: number;
  missingScenarioIds: string[];
  duplicateScenarioIds: string[];
  scenario06NotebookOk: boolean;
  totalRetries: number;
  reasons: string[];
  infraErrors: ScenarioInfraError[];
}

const FORMAL_RUN_DIR_RE = /^\d{4}-\d{2}-\d{2}T/;

export function isFormalRunDir(dirName: string): boolean {
  return FORMAL_RUN_DIR_RE.test(dirName);
}

function sanitizeInfraError(err: ScenarioInfraError): ScenarioInfraError {
  return {
    ...err,
    message: sanitizeSecrets(err.message),
    retries: err.retries.map((r) => ({
      ...r,
      reason: sanitizeSecrets(r.reason),
    })),
    rawOutputs: err.rawOutputs?.map((raw) => sanitizeSecrets(raw)),
  };
}

function buildAnomalySummary(
  verdict: AbVerdict,
  erroredScenarioIds: string[],
): string {
  const parts: string[] = [];
  if (verdict.verdict === 'INVALID_RUN') {
    if (verdict.infraErrors.length > 0) {
      parts.push(
        verdict.infraErrors
          .map((e) => `${e.scenarioId}:${e.code}${e.httpStatus ? `(${e.httpStatus})` : ''}`)
          .join(', '),
      );
    }
    if (verdict.missingScenarioIds.length > 0) {
      parts.push(`missing=${verdict.missingScenarioIds.join(',')}`);
    }
    if (verdict.duplicateScenarioIds.length > 0) {
      parts.push(`dup=${verdict.duplicateScenarioIds.join(',')}`);
    }
  } else {
    if (!verdict.scenario06NotebookOk) {
      parts.push('S06-notebook-fail');
    }
    if (verdict.candidateHardFails > 0) {
      parts.push(`HF=${verdict.candidateHardFails}`);
    }
    if (verdict.totalRetries > 0) {
      parts.push(`retries=${verdict.totalRetries}`);
    }
  }
  if (parts.length === 0 && erroredScenarioIds.length === 0) {
    return 'none';
  }
  return parts.join('; ');
}

function normalizeVerdictFallback(raw: Partial<AbVerdict>): AbVerdict {
  const results = Array.isArray(raw.results) ? raw.results : [];
  const infraErrors = Array.isArray(raw.infraErrors) ? raw.infraErrors : [];
  const missingScenarioIds = Array.isArray(raw.missingScenarioIds) ? raw.missingScenarioIds : [];
  const duplicateScenarioIds = Array.isArray(raw.duplicateScenarioIds)
    ? raw.duplicateScenarioIds
    : [];
  const expectedScenarioCount =
    typeof raw.expectedScenarioCount === 'number' ? raw.expectedScenarioCount : 6;
  const completedScenarioCount =
    typeof raw.completedScenarioCount === 'number' ? raw.completedScenarioCount : results.length;
  const totalRetries = typeof raw.totalRetries === 'number' ? raw.totalRetries : 0;

  return {
    verdict: raw.verdict ?? 'INVALID_RUN',
    baselineWins: raw.baselineWins ?? 0,
    candidateWins: raw.candidateWins ?? 0,
    ties: raw.ties ?? 0,
    baselineHardFails: raw.baselineHardFails ?? 0,
    candidateHardFails: raw.candidateHardFails ?? 0,
    scenario06NotebookOk: raw.scenario06NotebookOk ?? false,
    expectedScenarioCount,
    completedScenarioCount,
    missingScenarioIds,
    duplicateScenarioIds,
    infraErrors,
    totalRetries,
    reasons: Array.isArray(raw.reasons) ? raw.reasons : [],
    results,
  };
}

/**
 * Scans formal timestamped runs in eval/runs/ (newest first), ignoring dry-run/audit/self-play dirs.
 */
export function scanFormalRuns(runsDir: string, limit?: number): FormalRunSummary[] {
  if (!fs.existsSync(runsDir)) return [];

  const entries = fs
    .readdirSync(runsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && isFormalRunDir(e.name))
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a));

  const summaries: FormalRunSummary[] = [];
  for (const dirName of entries) {
    const runDir = path.join(runsDir, dirName);
    const verdictPath = path.join(runDir, 'verdict.json');
    if (!fs.existsSync(verdictPath)) continue;
    let parsed: RunVerdictRecord;
    try {
      parsed = JSON.parse(fs.readFileSync(verdictPath, 'utf8')) as RunVerdictRecord;
    } catch {
      continue;
    }
    if (parsed.mode === 'dry-run') continue;

    const verdict = normalizeVerdictFallback(parsed.verdict ?? {});
    const erroredSet = new Set<string>();
    for (const err of verdict.infraErrors) {
      erroredSet.add(err.scenarioId);
    }
    if (verdict.verdict === 'INVALID_RUN') {
      for (const id of verdict.missingScenarioIds) {
        erroredSet.add(id);
      }
    }
    const erroredScenarioIds = [...erroredSet].sort();

    summaries.push({
      runId: parsed.runId ?? dirName,
      runDir,
      timestamp: parsed.timestamp ?? dirName,
      hypothesis: parsed.hypothesis ?? 'unspecified',
      verdict: verdict.verdict,
      completedScenarioCount: verdict.completedScenarioCount,
      expectedScenarioCount: verdict.expectedScenarioCount,
      candidateWins: verdict.candidateWins,
      baselineWins: verdict.baselineWins,
      ties: verdict.ties,
      candidateHardFails: verdict.candidateHardFails,
      scenario06NotebookOk: verdict.scenario06NotebookOk,
      totalRetries: verdict.totalRetries,
      infraErrors: verdict.infraErrors,
      erroredScenarioIds,
      anomalySummary: buildAnomalySummary(verdict, erroredScenarioIds),
    });

    if (limit !== undefined && summaries.length >= limit) break;
  }

  return summaries;
}

/**
 * Dynamic recurring-failure circuit breaker:
 * Trips when the SAME scenario has infra/judge errors across the latest N consecutive formal runs.
 * Automatically clears as soon as a clean formal 6/6 run lands with 0 errored scenarios.
 */
export function checkRecurringFailures(
  runsDir: string,
  consecutiveThreshold = 2,
): RecurringFailureReport {
  const recent = scanFormalRuns(runsDir, consecutiveThreshold);
  const inspectedRuns = recent.map((r) => r.runId);
  if (recent.length < consecutiveThreshold) {
    return {
      tripped: false,
      threshold: consecutiveThreshold,
      inspectedRuns,
      recurringScenarios: [],
      message: `OK — only ${recent.length}/${consecutiveThreshold} formal runs available.`,
    };
  }

  const firstErrors = new Set(recent[0].erroredScenarioIds);
  const recurringScenarios: RecurringFailureEntry[] = [];

  for (const scenarioId of [...firstErrors].sort()) {
    const presentInAll = recent.every((run) => run.erroredScenarioIds.includes(scenarioId));
    if (!presentInAll) continue;
    const latestErrObj = recent[0].infraErrors.find((e) => e.scenarioId === scenarioId);
    const latestError = latestErrObj
      ? `${latestErrObj.code}${latestErrObj.httpStatus ? ` (${latestErrObj.httpStatus})` : ''}: ${latestErrObj.message}`
      : `missing/incomplete in ${recent[0].runId}`;
    recurringScenarios.push({
      scenarioId,
      consecutiveCount: consecutiveThreshold,
      runIds: inspectedRuns,
      latestError: sanitizeSecrets(latestError),
    });
  }

  if (recurringScenarios.length === 0) {
    return {
      tripped: false,
      threshold: consecutiveThreshold,
      inspectedRuns,
      recurringScenarios: [],
      message: `OK — no recurring scenario failures across latest ${consecutiveThreshold} formal runs.`,
    };
  }

  const list = recurringScenarios
    .map((e) => `${e.scenarioId} (${e.consecutiveCount}x: ${e.latestError})`)
    .join('; ');
  return {
    tripped: true,
    threshold: consecutiveThreshold,
    inspectedRuns,
    recurringScenarios,
    message: `RECURRING FAILURE BREAKER TRIPPED — 連續 ${consecutiveThreshold} 輪同一題出現評測/裁判系統錯誤，請先修評測工具再繼續迭代：${list}`,
  };
}

/**
 * Writes a secret-sanitized incident bundle for INVALID_RUN forensics.
 */
export function writeIncidentPack(
  incidentsDir: string,
  input: {
    runId: string;
    timestamp: string;
    hypothesis: string;
    models?: RunModelsMeta;
    verdict: AbVerdict;
  },
): string {
  fs.mkdirSync(incidentsDir, { recursive: true });
  const pack: IncidentPack = {
    incidentVersion: 1,
    runId: input.runId,
    timestamp: input.timestamp,
    hypothesis: input.hypothesis,
    models: input.models,
    verdict: input.verdict.verdict,
    expectedScenarioCount: input.verdict.expectedScenarioCount,
    completedScenarioCount: input.verdict.completedScenarioCount,
    missingScenarioIds: input.verdict.missingScenarioIds,
    duplicateScenarioIds: input.verdict.duplicateScenarioIds,
    scenario06NotebookOk: input.verdict.scenario06NotebookOk,
    totalRetries: input.verdict.totalRetries,
    reasons: input.verdict.reasons.map((r) => sanitizeSecrets(r)),
    infraErrors: input.verdict.infraErrors.map(sanitizeInfraError),
  };
  const outPath = path.join(incidentsDir, `incident-${input.runId}.json`);
  fs.writeFileSync(outPath, JSON.stringify(pack, null, 2), 'utf8');
  return outPath;
}

/**
 * Deterministic machine-generated Markdown summary directly from verdict.json,
 * preventing manual ledger edits from hiding incomplete or errored scenarios.
 */
export function formatMachineLedgerSummary(runId: string, record: RunVerdictRecord): string {
  const v = normalizeVerdictFallback(record.verdict);
  const completed = `${v.completedScenarioCount}/${v.expectedScenarioCount}`;
  const score = `${v.candidateWins}-${v.baselineWins}-${v.ties}`;
  const errItems = v.infraErrors.map(
    (e) => `${e.scenarioId}@${e.stage}:${e.code}${e.httpStatus ? `(${e.httpStatus})` : ''}`,
  );
  const missing = v.missingScenarioIds.length > 0 ? `missing=[${v.missingScenarioIds.join(',')}]` : '';
  const errorCell = [errItems.join(', '), missing].filter(Boolean).join('; ') || 'none';
  const noteStatus = v.scenario06NotebookOk ? 'S06=OK' : 'S06=FAIL/MISSING';
  return `| ${runId} | ${completed} | ${score} | C-HF=${v.candidateHardFails} | ${noteStatus} | retries=${v.totalRetries} | ${v.verdict} | errors=${errorCell} |`;
}

function parseCliArgs(argv: string[]) {
  const opts = {
    runsDir: DEFAULT_RUNS_DIR,
    ledgerRowDir: '',
    threshold: 2,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--runs-dir' && argv[i + 1]) opts.runsDir = path.resolve(argv[++i]);
    else if (a === '--ledger-row' && argv[i + 1]) opts.ledgerRowDir = path.resolve(argv[++i]);
    else if (a === '--threshold' && argv[i + 1]) opts.threshold = Number(argv[++i]) || 2;
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.ledgerRowDir) {
    const verdictPath = path.join(opts.ledgerRowDir, 'verdict.json');
    if (!fs.existsSync(verdictPath)) {
      console.error(`[audit] verdict.json not found in ${opts.ledgerRowDir}`);
      process.exit(1);
    }
    const record = JSON.parse(fs.readFileSync(verdictPath, 'utf8')) as RunVerdictRecord;
    const runId = record.runId ?? path.basename(opts.ledgerRowDir);
    console.log(formatMachineLedgerSummary(runId, record));
    return;
  }

  const recent = scanFormalRuns(opts.runsDir, 10);
  console.log(`[audit] Formal runs scanned in ${opts.runsDir}: ${recent.length}`);
  for (const r of recent) {
    const light =
      r.verdict === 'PROMOTE' ? 'GREEN' : r.verdict === 'ROLLBACK' ? 'YELLOW' : 'RED';
    console.log(
      `  [${light}] ${r.runId} | ${r.verdict} | ${r.completedScenarioCount}/${r.expectedScenarioCount} | ${r.candidateWins}-${r.baselineWins}-${r.ties} | retries=${r.totalRetries} | anomalies=${r.anomalySummary}`,
    );
  }

  const breaker = checkRecurringFailures(opts.runsDir, opts.threshold);
  if (breaker.tripped) {
    console.error(`[audit] 🚨 ${breaker.message}`);
    process.exit(3);
  }
  console.log(`[audit] ${breaker.message}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
