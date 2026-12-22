import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(process.cwd());
const HOOKS_DIR = path.join(REPO_ROOT, '.agents', 'hooks');

function runHook(scriptName: string, payload: unknown, extraEnv: Record<string, string> = {}) {
  const stdout = execFileSync('node', [path.join(HOOKS_DIR, scriptName)], {
    cwd: path.join(REPO_ROOT, '.agents'),
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
  return JSON.parse(stdout.trim()) as Record<string, unknown>;
}

describe('Antigravity hooks protojson contracts', () => {
  it('denies editing locked eval files by default', () => {
    const out = runHook('pre-tool-guard.mjs', {
      cwd: REPO_ROOT,
      toolCall: {
        name: 'write_to_file',
        args: { TargetFile: path.join(REPO_ROOT, 'eval/scenarios/01-anti-sycophancy.json') },
      },
    });
    expect(out.decision).toBe('deny');
    expect(typeof out.reason).toBe('string');
  });

  it('allows editing locked eval files when ALLOW_EVAL_EDIT=1', () => {
    const out = runHook(
      'pre-tool-guard.mjs',
      {
        cwd: REPO_ROOT,
        toolCall: {
          name: 'replace_file_content',
          args: { TargetFile: path.join(REPO_ROOT, 'eval/rubric.ts') },
        },
      },
      { ALLOW_EVAL_EDIT: '1' },
    );
    expect(out).toEqual({ decision: 'allow' });
  });

  it('denies shell commands mutating locked eval files', () => {
    const out = runHook('pre-tool-guard.mjs', {
      cwd: REPO_ROOT,
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'rm eval/scenarios/01-anti-sycophancy.json' },
      },
    });
    expect(out.decision).toBe('deny');
  });

  it('allows read-only guard/test/eval commands', () => {
    const out = runHook('pre-tool-guard.mjs', {
      cwd: REPO_ROOT,
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'node scripts/guard.mjs' },
      },
    });
    expect(out).toEqual({ decision: 'allow' });
  });

  it('post-tool-guard emits empty JSON object on clean repo edits', () => {
    const out = runHook('post-tool-guard.mjs', {
      cwd: REPO_ROOT,
      toolCall: {
        name: 'write_to_file',
        args: { TargetFile: path.join(REPO_ROOT, 'src/core/types.ts') },
      },
    });
    expect(out).toEqual({});
  });

  it('stop-gate allows stop when continuationActive is true', () => {
    const out = runHook('stop-gate.mjs', {
      cwd: REPO_ROOT,
      continuationActive: true,
      terminationReason: 'NO_TOOL_CALL',
    });
    expect(out).toEqual({ decision: 'allow' });
  });

  it('stop-gate allows stop on clean Phase 0 workspace', () => {
    const out = runHook('stop-gate.mjs', {
      cwd: REPO_ROOT,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    });
    expect(out).toEqual({ decision: 'allow' });
  });
});
