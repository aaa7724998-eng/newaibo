import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AMBIENT_MAX_FILES,
  AMBIENT_MAX_LINES_PER_FILE,
  AMBIENT_MAX_TOTAL_LINES,
  CORE_MAX_FILES,
  CORE_MAX_LINES_PER_FILE,
  CURIOSITY_MAX_FILES,
  CURIOSITY_MAX_LINES_PER_FILE,
  CURIOSITY_MAX_TOTAL_LINES,
  NATIVE_MAX_FILES,
  NATIVE_MAX_LINES_PER_FILE,
  NATIVE_MAX_TOTAL_LINES,
  PROACTIVE_MAX_FILES,
  PROACTIVE_MAX_LINES_PER_FILE,
  PROACTIVE_MAX_TOTAL_LINES,
  STAGE_MAX_FILES,
  STAGE_MAX_LINES_PER_FILE,
  STAGE_MAX_TOTAL_LINES,
  checkAmbientBudget,
  checkCoreBudget,
  checkCuriosityBudget,
  checkLockedEvalFiles,
  checkNativeBudget,
  checkNegativePromptRules,
  checkProactiveBudget,
  checkSecretsInText,
  checkStageBudget,
  runGuard,
} from '../scripts/guard.mjs';

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-guard-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('guard checks', () => {
  it('enforces src/core file count and per-file line budget', () => {
    const dir = makeTempDir();
    for (let i = 1; i <= CORE_MAX_FILES + 1; i += 1) {
      fs.writeFileSync(path.join(dir, `mod${i}.ts`), 'export const x = 1;\n');
    }
    const countRes = checkCoreBudget(dir);
    expect(countRes.ok).toBe(false);
    expect(countRes.errors.some((e) => e.includes(`limit: ${CORE_MAX_FILES}`))).toBe(true);

    const dir2 = makeTempDir();
    fs.writeFileSync(
      path.join(dir2, 'big.ts'),
      Array(CORE_MAX_LINES_PER_FILE + 5)
        .fill('export const a = 1;')
        .join('\n'),
    );
    const lineRes = checkCoreBudget(dir2);
    expect(lineRes.ok).toBe(false);
    expect(lineRes.errors.some((e) => e.includes('big.ts'))).toBe(true);
  });

  it('enforces src/proactive file count, per-file, and total line budgets', () => {
    const dir = makeTempDir();
    for (let i = 1; i <= PROACTIVE_MAX_FILES + 1; i += 1) {
      fs.writeFileSync(path.join(dir, `p${i}.ts`), 'export const x = 1;\n');
    }
    const countRes = checkProactiveBudget(dir);
    expect(countRes.ok).toBe(false);
    expect(countRes.errors.some((e) => e.includes(`limit: ${PROACTIVE_MAX_FILES}`))).toBe(true);

    const dir2 = makeTempDir();
    fs.writeFileSync(
      path.join(dir2, 'big.ts'),
      Array(PROACTIVE_MAX_LINES_PER_FILE + 1)
        .fill('export const a = 1;')
        .join('\n'),
    );
    expect(checkProactiveBudget(dir2).ok).toBe(false);

    const dir3 = makeTempDir();
    for (let i = 1; i <= 3; i += 1) {
      fs.writeFileSync(
        path.join(dir3, `m${i}.ts`),
        Array(160)
          .fill('export const b = 1;')
          .join('\n'),
      );
    }
    const totalRes = checkProactiveBudget(dir3);
    expect(totalRes.ok).toBe(false);
    expect(totalRes.errors.some((e) => e.includes(`limit: ${PROACTIVE_MAX_TOTAL_LINES}`))).toBe(
      true,
    );
  });

  it('enforces src/curiosity file count, per-file, and total line budgets', () => {
    const dir = makeTempDir();
    for (let i = 1; i <= CURIOSITY_MAX_FILES + 1; i += 1) {
      fs.writeFileSync(path.join(dir, `c${i}.ts`), 'export const x = 1;\n');
    }
    expect(checkCuriosityBudget(dir).ok).toBe(false);

    const dir2 = makeTempDir();
    fs.writeFileSync(path.join(dir2, 'big.ts'), Array(CURIOSITY_MAX_LINES_PER_FILE + 1).fill('export const x = 1;').join('\n'));
    expect(checkCuriosityBudget(dir2).ok).toBe(false);

    const dir3 = makeTempDir();
    for (let i = 1; i <= 3; i += 1) {
      fs.writeFileSync(path.join(dir3, `m${i}.ts`), Array(200).fill('export const x = 1;').join('\n'));
    }
    const totalRes = checkCuriosityBudget(dir3);
    expect(totalRes.ok).toBe(false);
    expect(totalRes.errors.some((e) => e.includes(`limit: ${CURIOSITY_MAX_TOTAL_LINES}`))).toBe(true);
  });

  it('enforces src/stage file count, per-file, and total line budgets', () => {
    const dir = makeTempDir();
    for (let i = 1; i <= STAGE_MAX_FILES + 1; i += 1) {
      fs.writeFileSync(path.join(dir, `s${i}.ts`), 'export const x = 1;\n');
    }
    expect(checkStageBudget(dir).ok).toBe(false);

    const dir2 = makeTempDir();
    fs.writeFileSync(
      path.join(dir2, 'big.ts'),
      Array(STAGE_MAX_LINES_PER_FILE + 1).fill('export const x = 1;').join('\n'),
    );
    expect(checkStageBudget(dir2).ok).toBe(false);

    const dir3 = makeTempDir();
    for (let i = 1; i <= 7; i += 1) {
      fs.writeFileSync(path.join(dir3, `m${i}.ts`), Array(240).fill('export const x = 1;').join('\n'));
    }
    const totalRes = checkStageBudget(dir3);
    expect(totalRes.ok).toBe(false);
    expect(totalRes.errors.some((e) => e.includes(`limit: ${STAGE_MAX_TOTAL_LINES}`))).toBe(true);
  });

  it('flags banned negative meta-instructions in persona/prompt text', () => {
    expect(checkNegativePromptRules('講話像熟人，有自己的喜好。', 'persona.ts').ok).toBe(true);
    const bad = checkNegativePromptRules('記得不要說太客氣的話，也千萬別像客服', 'persona.ts');
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('detects synthetic API key patterns without embedding real keys', () => {
    const fakeGoogleKey = ['AI', 'za', 'FakeTestKeyValue1234567890'].join('');
    const fakeOpenAiKey = ['s', 'k-', 'FakeTestKeyValue1234567890'].join('');
    expect(checkSecretsInText('GEMINI_API_KEY=your-key-here', '.env.example').ok).toBe(true);
    expect(checkSecretsInText(`KEY=${fakeGoogleKey}`, 'bad.ts').ok).toBe(false);
    expect(checkSecretsInText(`KEY=${fakeOpenAiKey}`, 'bad.ts').ok).toBe(false);
  });

  it('flags modified locked eval files unless ALLOW_EVAL_EDIT=1', () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, 'eval'), { recursive: true });
    const rubric = path.join(dir, 'eval', 'rubric.ts');
    fs.writeFileSync(rubric, 'export const v = 1;\n');
    execSync('git init && git config user.email t@t.com && git config user.name t && git add . && git commit -m init', {
      cwd: dir,
      stdio: 'ignore',
    });

    expect(checkLockedEvalFiles(dir, {}).ok).toBe(true);
    fs.writeFileSync(rubric, 'export const v = 2;\n');
    expect(checkLockedEvalFiles(dir, {}).ok).toBe(false);
    expect(checkLockedEvalFiles(dir, { ALLOW_EVAL_EDIT: '1' }).ok).toBe(true);
  });

  it('enforces src/native and src/ambient budgets', () => {
    const nativeDir = makeTempDir();
    for (let i = 1; i <= NATIVE_MAX_FILES + 1; i += 1) {
      fs.writeFileSync(path.join(nativeDir, `n${i}.ts`), 'export const x = 1;\n');
    }
    expect(checkNativeBudget(nativeDir).ok).toBe(false);

    const nativeBig = makeTempDir();
    fs.writeFileSync(
      path.join(nativeBig, 'big.ts'),
      Array(NATIVE_MAX_LINES_PER_FILE + 1).fill('export const x = 1;').join('\n'),
    );
    expect(checkNativeBudget(nativeBig).ok).toBe(false);

    const nativeTotal = makeTempDir();
    for (let i = 1; i <= 3; i += 1) {
      fs.writeFileSync(path.join(nativeTotal, `n${i}.ts`), Array(230).fill('export const x = 1;').join('\n'));
    }
    const nativeTotalRes = checkNativeBudget(nativeTotal);
    expect(nativeTotalRes.ok).toBe(false);
    expect(nativeTotalRes.errors.some((e) => e.includes(`limit: ${NATIVE_MAX_TOTAL_LINES}`))).toBe(true);

    const ambientDir = makeTempDir();
    for (let i = 1; i <= AMBIENT_MAX_FILES + 1; i += 1) {
      fs.writeFileSync(path.join(ambientDir, `a${i}.ts`), 'export const x = 1;\n');
    }
    expect(checkAmbientBudget(ambientDir).ok).toBe(false);

    const ambientBig = makeTempDir();
    fs.writeFileSync(
      path.join(ambientBig, 'big.ts'),
      Array(AMBIENT_MAX_LINES_PER_FILE + 1).fill('export const x = 1;').join('\n'),
    );
    expect(checkAmbientBudget(ambientBig).ok).toBe(false);

    const ambientTotal = makeTempDir();
    for (let i = 1; i <= 4; i += 1) {
      fs.writeFileSync(path.join(ambientTotal, `a${i}.ts`), Array(240).fill('export const x = 1;').join('\n'));
    }
    const ambientTotalRes = checkAmbientBudget(ambientTotal);
    expect(ambientTotalRes.ok).toBe(false);
    expect(ambientTotalRes.errors.some((e) => e.includes(`limit: ${AMBIENT_MAX_TOTAL_LINES}`))).toBe(true);
  });

  it('ignores android/.gradle and android/app/build during secret scanning', () => {
    const repo = makeTempDir();
    const scenariosDir = path.join(repo, 'eval', 'scenarios');
    fs.mkdirSync(scenariosDir, { recursive: true });
    for (let i = 1; i <= 6; i += 1) {
      fs.writeFileSync(
        path.join(scenariosDir, `0${i}.json`),
        JSON.stringify({ initialNotebook: 'clean', turns: 4 }),
      );
    }
    const fakeKey = ['AI', 'za', 'FakeBuildArtifactKey1234567890'].join('');
    for (const relDir of ['android/.gradle/cache', 'android/app/build/outputs']) {
      const target = path.join(repo, relDir);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'artifact.txt'), `KEY=${fakeKey}\n`);
    }
    const res = runGuard(repo);
    expect(res.ok).toBe(true);
    expect(res.native.fileCount).toBe(0);
    expect(res.ambient.fileCount).toBe(0);
  });
});
