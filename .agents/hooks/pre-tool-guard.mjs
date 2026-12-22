#!/usr/bin/env node
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HOOK_DIR, '../..');
const CORE_MAX_FILES = 6;

const LOCKED_EVAL_PREFIXES = [
  'eval/scenarios/',
  'eval/rubric.ts',
  'eval/judge.ts',
  'eval/sim-user.ts',
];

const SECRET_REGEXES = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z_-]{20,}/ },
  { name: 'OpenAI-style key', regex: /sk-[0-9A-Za-z]{20,}/ },
  { name: 'GitHub PAT', regex: /ghp_[0-9A-Za-z]{20,}/ },
];

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function resolveRepoRoot(payload) {
  if (payload?.cwd && typeof payload.cwd === 'string') {
    const candidate = path.resolve(payload.cwd);
    if (fs.existsSync(path.join(candidate, 'scripts', 'guard.mjs'))) {
      return candidate;
    }
  }
  return DEFAULT_REPO_ROOT;
}

function toRepoRelative(filePath, repoRoot) {
  if (!filePath || typeof filePath !== 'string') return '';
  const abs = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(repoRoot, filePath);
  return path.relative(repoRoot, abs).replace(/\\/g, '/');
}

function isLockedEvalPath(rel) {
  if (!rel || rel.startsWith('..')) return false;
  return LOCKED_EVAL_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? rel.startsWith(prefix) : rel === prefix,
  );
}

function handleEditTool(args, repoRoot) {
  const target = args?.TargetFile || args?.targetFile || '';
  const rel = toRepoRelative(target, repoRoot);

  if (isLockedEvalPath(rel) && process.env.ALLOW_EVAL_EDIT !== '1') {
    return {
      decision: 'deny',
      reason: `Locked evaluation file "${rel}" cannot be modified without human approval (set ALLOW_EVAL_EDIT=1).`,
    };
  }

  if (
    rel.startsWith('src/core/') &&
    rel.endsWith('.ts') &&
    !rel.endsWith('.test.ts') &&
    !fs.existsSync(path.join(repoRoot, rel))
  ) {
    const coreDir = path.join(repoRoot, 'src', 'core');
    if (fs.existsSync(coreDir)) {
      const current = fs
        .readdirSync(coreDir)
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
      if (current.length >= CORE_MAX_FILES) {
        return {
          decision: 'deny',
          reason: `Creating "${rel}" would exceed the src/core/ limit of ${CORE_MAX_FILES} files.`,
        };
      }
    }
  }

  return { decision: 'allow' };
}

function commandTouchesLockedEval(cmd) {
  const writeIndicators = /(>|>>|\bsed\s+-i|\brm\b|\bmv\b|\bcp\b|\btee\b|\btruncate\b|\bnode\b|\bpython)/;
  if (!writeIndicators.test(cmd)) return false;
  // Allow read-only node scripts/guard.mjs and vitest/eval runs.
  if (/^\s*(node\s+scripts\/guard\.mjs|npm\s+(run\s+)?(verify|guard|test|eval:dry|eval:ab)|npx\s+vitest)/.test(cmd)) {
    return false;
  }
  return /(eval\/scenarios|eval\/rubric\.ts|eval\/judge\.ts|eval\/sim-user\.ts)/.test(cmd);
}

function handleGitCommit(repoRoot) {
  let stagedDiff = '';
  let stagedFiles = '';
  try {
    stagedDiff = execSync('git diff --cached', {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    stagedFiles = execSync('git diff --cached --name-only', {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return { decision: 'allow' };
  }

  for (const { name, regex } of SECRET_REGEXES) {
    if (regex.test(stagedDiff)) {
      return {
        decision: 'deny',
        reason: `Blocked git commit: staged diff appears to contain a leaked ${name}.`,
      };
    }
  }

  try {
    execSync('node scripts/guard.mjs', {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const out = `${err.stdout || ''}${err.stderr || ''}`.trim();
    return {
      decision: 'deny',
      reason: `Blocked git commit: scripts/guard.mjs failed.\n${out}`,
    };
  }

  const coreEngineExists = fs.existsSync(path.join(repoRoot, 'src', 'core', 'chat.ts'));
  const touchesCore = stagedFiles
    .split(/\r?\n/)
    .some((f) => f.trim().startsWith('src/core/'));

  if (coreEngineExists && touchesCore && process.env.ALLOW_UNBENCHMARKED_COMMIT !== '1') {
    const receiptPath = path.join(repoRoot, 'eval', '.last-pass.json');
    if (!fs.existsSync(receiptPath)) {
      return {
        decision: 'deny',
        reason:
          'Blocked git commit: src/core/ changes require a passing blind A/B eval receipt (eval/.last-pass.json). Run `npm run eval:ab` first.',
      };
    }
    let receipt;
    try {
      receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    } catch {
      return {
        decision: 'deny',
        reason: 'Blocked git commit: eval/.last-pass.json is invalid JSON.',
      };
    }
    if (receipt?.verdict !== 'PROMOTE') {
      return {
        decision: 'deny',
        reason: `Blocked git commit: eval/.last-pass.json verdict is "${receipt?.verdict}" (must be "PROMOTE").`,
      };
    }
    const stagedCoreDiff = execSync('git diff --cached -- src/core', {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const stagedHash = crypto.createHash('sha256').update(stagedCoreDiff).digest('hex').slice(0, 16);
    if (receipt.diffHash !== stagedHash) {
      return {
        decision: 'deny',
        reason: `Blocked git commit: eval/.last-pass.json diffHash (${receipt.diffHash}) does not match staged src/core diff (${stagedHash}). Re-run \`npm run eval:ab\`.`,
      };
    }
  }

  return { decision: 'allow' };
}

function handleRunCommand(args, repoRoot) {
  const cmd = args?.CommandLine || args?.commandLine || '';
  if (typeof cmd !== 'string') return { decision: 'allow' };

  if (process.env.ALLOW_EVAL_EDIT !== '1' && commandTouchesLockedEval(cmd)) {
    return {
      decision: 'deny',
      reason:
        'Blocked shell command touching locked evaluation files (eval/scenarios, rubric.ts, judge.ts, sim-user.ts) without ALLOW_EVAL_EDIT=1.',
    };
  }

  if (/\bgit\s+commit\b/.test(cmd)) {
    return handleGitCommit(repoRoot);
  }

  return { decision: 'allow' };
}

function main() {
  const raw = readStdin();
  if (!raw.trim()) {
    emit({ decision: 'allow' });
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    emit({ decision: 'allow' });
    return;
  }

  const repoRoot = resolveRepoRoot(payload);
  const toolName = payload?.toolCall?.name || '';
  const args = payload?.toolCall?.args || {};

  if (
    toolName === 'write_to_file' ||
    toolName === 'replace_file_content' ||
    toolName === 'multi_replace_file_content'
  ) {
    emit(handleEditTool(args, repoRoot));
    return;
  }

  if (toolName === 'run_command') {
    emit(handleRunCommand(args, repoRoot));
    return;
  }

  emit({ decision: 'allow' });
}

main();
