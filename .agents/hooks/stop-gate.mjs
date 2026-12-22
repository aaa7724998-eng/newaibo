#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HOOK_DIR, '../..');
const LOCKED_EVAL_PATHS = ['eval/scenarios', 'eval/rubric.ts', 'eval/judge.ts', 'eval/sim-user.ts'];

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

  // Prevent infinite continuation loops and only gate normal completions.
  if (payload.continuationActive === true || payload.terminationReason !== 'NO_TOOL_CALL') {
    emit({ decision: 'allow' });
    return;
  }

  const repoRoot = resolveRepoRoot(payload);

  try {
    execSync('node scripts/guard.mjs', {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const out = `${err.stdout || ''}${err.stderr || ''}`.trim();
    emit({
      decision: 'continue',
      reason: `scripts/guard.mjs failed — fix guard violations before finishing:\n${out}`,
    });
    return;
  }

  if (process.env.ALLOW_EVAL_EDIT !== '1') {
    try {
      const changed = execSync(
        `git status --porcelain -- ${LOCKED_EVAL_PATHS.join(' ')}`,
        {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      ).trim();

      // Only flag modifications to already-tracked files (ignore initial Phase 0 bootstrap untracked files).
      const modifiedTracked = changed
        .split(/\r?\n/)
        .filter((line) => line.trim() && !line.startsWith('??'));

      if (modifiedTracked.length > 0) {
        emit({
          decision: 'continue',
          reason: `Locked eval files have uncommitted modifications:\n${modifiedTracked.join('\n')}\nRevert them before finishing.`,
        });
        return;
      }
    } catch {
      // Fail open if git status is unavailable.
    }
  }

  emit({ decision: 'allow' });
}

main();
