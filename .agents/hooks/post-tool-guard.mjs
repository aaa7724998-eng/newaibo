#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HOOK_DIR, '../..');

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
    emit({});
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    emit({});
    return;
  }

  const repoRoot = resolveRepoRoot(payload);
  const args = payload?.toolCall?.args || {};
  const target = args.TargetFile || args.targetFile || '';
  if (!target || typeof target !== 'string') {
    emit({});
    return;
  }

  const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(repoRoot, target);
  const rel = path.relative(repoRoot, abs).replace(/\\/g, '/');
  if (!rel.startsWith('src/') && !rel.startsWith('eval/scenarios/')) {
    emit({});
    return;
  }

  try {
    execSync('node scripts/guard.mjs', {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    emit({});
  } catch (err) {
    const output = `${err.stdout || ''}${err.stderr || ''}`.trim();
    emit({
      overwriteResult: `⚠️ Architecture/Constitution Guard FAILED after editing ${rel}:\n${output}\nFix this violation immediately before continuing.`,
    });
  }
}

main();
