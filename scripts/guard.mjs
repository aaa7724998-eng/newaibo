#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CORE_MAX_FILES = 6;
export const CORE_MAX_LINES_PER_FILE = 250;
export const CORE_MAX_TOTAL_LINES = 1000;
export const PROACTIVE_MAX_FILES = 4;
export const PROACTIVE_MAX_LINES_PER_FILE = 250;
export const PROACTIVE_MAX_TOTAL_LINES = 450;
export const CURIOSITY_MAX_FILES = 4;
export const CURIOSITY_MAX_LINES_PER_FILE = 250;
export const CURIOSITY_MAX_TOTAL_LINES = 550;
export const STAGE_MAX_FILES = 8;
export const STAGE_MAX_LINES_PER_FILE = 250;
export const STAGE_MAX_TOTAL_LINES = 1600;
export const NATIVE_MAX_FILES = 4;
export const NATIVE_MAX_LINES_PER_FILE = 250;
export const NATIVE_MAX_TOTAL_LINES = 650;
export const AMBIENT_MAX_FILES = 5;
export const AMBIENT_MAX_LINES_PER_FILE = 250;
export const AMBIENT_MAX_TOTAL_LINES = 900;
export const LIFE_MAX_FILES = 5;
export const LIFE_MAX_LINES_PER_FILE = 250;
export const LIFE_MAX_TOTAL_LINES = 650;
export const NOTEBOOK_MAX_CHARS = 450;
export const SYSTEM_PROMPT_MAX_CHARS = 1200;
export const REQUIRED_SCENARIO_COUNT = 6;
export const LOCKED_EVAL_PATHS = [
  'eval/scenarios',
  'eval/rubric.ts',
  'eval/judge.ts',
  'eval/sim-user.ts',
];

export const NEGATIVE_RULE_PATTERNS = [
  '不要說',
  '別說',
  '禁止說',
  '不可說',
  '絕對不能',
  '切勿',
  '切記不要',
  '千萬別',
];

export const SECRET_PATTERNS = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z_-]{20,}/g },
  { name: 'OpenAI-style key', regex: /sk-[0-9A-Za-z]{20,}/g },
  { name: 'GitHub PAT', regex: /ghp_[0-9A-Za-z]{20,}/g },
];

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'dist-pages', 'runs', '.gradle']);
const IGNORED_REL_PREFIXES = [
  'android/.gradle',
  'android/build',
  'android/app/build',
  'android/capacitor-cordova-android-plugins',
  'android/app/src/main/assets/public',
];
const BINARY_EXTENSIONS = new Set([
  '.png', '.moc3', '.jpg', '.jpeg', '.gif', '.webp', '.ico',
  '.jar', '.apk', '.aar', '.so', '.dex', '.class', '.zip',
  '.jks', '.keystore', '.flat', '.ttf', '.otf', '.woff', '.woff2',
]);

function countLines(text) {
  if (text.length === 0) return 0;
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
}

function checkDirBudget(dir, label, maxFiles, maxLinesPerFile, maxTotalLines) {
  const errors = [];
  if (!fs.existsSync(dir)) {
    return { ok: true, fileCount: 0, totalLines: 0, files: [], errors };
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const tsFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.test.ts'))
    .map((e) => e.name)
    .sort();

  const files = [];
  let totalLines = 0;

  for (const name of tsFiles) {
    const fullPath = path.join(dir, name);
    const lines = countLines(fs.readFileSync(fullPath, 'utf8'));
    totalLines += lines;
    files.push({ name, lines });
    if (lines > maxLinesPerFile) {
      errors.push(`${label}/${name} has ${lines} lines (limit: ${maxLinesPerFile}).`);
    }
  }

  if (tsFiles.length > maxFiles) {
    errors.push(
      `${label}/ has ${tsFiles.length} .ts files (limit: ${maxFiles}): ${tsFiles.join(', ')}.`,
    );
  }
  if (totalLines > maxTotalLines) {
    errors.push(`${label}/ total is ${totalLines} lines (limit: ${maxTotalLines}).`);
  }

  return { ok: errors.length === 0, fileCount: tsFiles.length, totalLines, files, errors };
}

/**
 * Checks src/core/ file count, per-file line budget, and total line budget.
 * @param {string} coreDir
 */
export function checkCoreBudget(coreDir) {
  return checkDirBudget(
    coreDir,
    'src/core',
    CORE_MAX_FILES,
    CORE_MAX_LINES_PER_FILE,
    CORE_MAX_TOTAL_LINES,
  );
}

/**
 * Checks src/proactive/ file count, per-file line budget, and total line budget.
 * @param {string} proactiveDir
 */
export function checkProactiveBudget(proactiveDir) {
  return checkDirBudget(
    proactiveDir,
    'src/proactive',
    PROACTIVE_MAX_FILES,
    PROACTIVE_MAX_LINES_PER_FILE,
    PROACTIVE_MAX_TOTAL_LINES,
  );
}

/**
 * Checks src/curiosity/ file count, per-file line budget, and total line budget.
 * @param {string} curiosityDir
 */
export function checkCuriosityBudget(curiosityDir) {
  return checkDirBudget(
    curiosityDir,
    'src/curiosity',
    CURIOSITY_MAX_FILES,
    CURIOSITY_MAX_LINES_PER_FILE,
    CURIOSITY_MAX_TOTAL_LINES,
  );
}

/**
 * Checks src/stage/ file count, per-file line budget, and total line budget.
 * @param {string} stageDir
 */
export function checkStageBudget(stageDir) {
  return checkDirBudget(
    stageDir,
    'src/stage',
    STAGE_MAX_FILES,
    STAGE_MAX_LINES_PER_FILE,
    STAGE_MAX_TOTAL_LINES,
  );
}

/**
 * Checks src/native/ file count, per-file line budget, and total line budget.
 * @param {string} nativeDir
 */
export function checkNativeBudget(nativeDir) {
  return checkDirBudget(
    nativeDir,
    'src/native',
    NATIVE_MAX_FILES,
    NATIVE_MAX_LINES_PER_FILE,
    NATIVE_MAX_TOTAL_LINES,
  );
}

/**
 * Checks src/ambient/ file count, per-file line budget, and total line budget.
 * @param {string} ambientDir
 */
export function checkAmbientBudget(ambientDir) {
  return checkDirBudget(
    ambientDir,
    'src/ambient',
    AMBIENT_MAX_FILES,
    AMBIENT_MAX_LINES_PER_FILE,
    AMBIENT_MAX_TOTAL_LINES,
  );
}

/**
 * Checks src/life/ (lasting facts, diary, cares) file count and line budgets.
 * @param {string} lifeDir
 */
export function checkLifeBudget(lifeDir) {
  return checkDirBudget(lifeDir, 'src/life', LIFE_MAX_FILES, LIFE_MAX_LINES_PER_FILE, LIFE_MAX_TOTAL_LINES);
}

/**
 * Scans prompt/persona source text for banned negative meta-instruction phrases.
 * @param {string} text
 * @param {string} fileLabel
 */
export function checkNegativePromptRules(text, fileLabel = 'prompt') {
  const errors = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  lines.forEach((line, idx) => {
    for (const phrase of NEGATIVE_RULE_PATTERNS) {
      if (line.includes(phrase)) {
        errors.push(
          `${fileLabel}:${idx + 1} contains banned negative meta-rule "${phrase}". Rewrite as a positive persona trait.`,
        );
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

/**
 * Scans arbitrary text for accidental hardcoded API keys or tokens.
 * @param {string} text
 * @param {string} fileLabel
 */
export function checkSecretsInText(text, fileLabel = 'text') {
  const errors = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  lines.forEach((line, idx) => {
    for (const { name, regex } of SECRET_PATTERNS) {
      regex.lastIndex = 0;
      if (regex.test(line)) {
        errors.push(`${fileLabel}:${idx + 1} appears to contain a leaked ${name}.`);
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

function walkRepoFiles(rootDir, out = [], repoRoot = rootDir) {
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(rootDir, entry.name);
    const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
    if (IGNORED_REL_PREFIXES.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))) {
      continue;
    }
    if (entry.isDirectory()) {
      walkRepoFiles(full, out, repoRoot);
    } else if (entry.isFile()) {
      if (entry.name === '.env' || (entry.name.startsWith('.env.') && entry.name !== '.env.example')) {
        continue;
      }
      if (entry.name === '.last-pass.json') continue;
      if (BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      out.push(full);
    }
  }
  return out;
}

/**
 * Checks all 6 golden scenario JSON files exist, parse cleanly, and fit notebook budget.
 * @param {string} scenariosDir
 */
export function checkScenarios(scenariosDir) {
  const errors = [];
  if (!fs.existsSync(scenariosDir)) {
    return { ok: false, count: 0, errors: ['Missing eval/scenarios directory.'] };
  }

  const jsonFiles = fs
    .readdirSync(scenariosDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  if (jsonFiles.length !== REQUIRED_SCENARIO_COUNT) {
    errors.push(
      `eval/scenarios has ${jsonFiles.length} JSON files (expected exactly ${REQUIRED_SCENARIO_COUNT}).`,
    );
  }

  for (const file of jsonFiles) {
    const full = path.join(scenariosDir, file);
    try {
      const data = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (typeof data.initialNotebook !== 'string') {
        errors.push(`eval/scenarios/${file} missing string initialNotebook.`);
      } else if (data.initialNotebook.length > NOTEBOOK_MAX_CHARS) {
        errors.push(
          `eval/scenarios/${file} initialNotebook is ${data.initialNotebook.length} chars (limit: ${NOTEBOOK_MAX_CHARS}).`,
        );
      }
      if (typeof data.turns !== 'number' || data.turns < 4 || data.turns > 6) {
        errors.push(`eval/scenarios/${file} turns must be 4..6 (got ${data.turns}).`);
      }
    } catch (err) {
      errors.push(`eval/scenarios/${file} failed JSON parse: ${err.message}`);
    }
  }

  return { ok: errors.length === 0, count: jsonFiles.length, errors };
}

/**
 * Verifies locked eval files are not modified/deleted without ALLOW_EVAL_EDIT=1.
 * @param {string} repoRoot
 * @param {Record<string, string | undefined>} [env]
 */
export function checkLockedEvalFiles(repoRoot, env = process.env) {
  if (env.ALLOW_EVAL_EDIT === '1') {
    return { ok: true, errors: [] };
  }
  if (!fs.existsSync(path.join(repoRoot, '.git'))) {
    return { ok: true, errors: [] };
  }
  try {
    const out = execSync(
      `git status --porcelain -- ${LOCKED_EVAL_PATHS.join(' ')}`,
      {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
    const modifiedTracked = out
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.startsWith('??'));
    if (modifiedTracked.length > 0) {
      return {
        ok: false,
        errors: [
          `Locked eval file(s) modified without ALLOW_EVAL_EDIT=1: ${modifiedTracked.join('; ')}`,
        ],
      };
    }
    return { ok: true, errors: [] };
  } catch {
    return { ok: true, errors: [] };
  }
}

/**
 * Runs all architecture, prompt-hygiene, secret-leak, scenario, and eval-lock checks.
 * @param {string} repoRoot
 */
export function runGuard(repoRoot) {
  const errors = [];
  const core = checkCoreBudget(path.join(repoRoot, 'src', 'core'));
  errors.push(...core.errors);
  const proactive = checkProactiveBudget(path.join(repoRoot, 'src', 'proactive'));
  errors.push(...proactive.errors);
  const curiosity = checkCuriosityBudget(path.join(repoRoot, 'src', 'curiosity'));
  errors.push(...curiosity.errors);
  const stage = checkStageBudget(path.join(repoRoot, 'src', 'stage'));
  errors.push(...stage.errors);
  const native = checkNativeBudget(path.join(repoRoot, 'src', 'native'));
  errors.push(...native.errors);
  const ambient = checkAmbientBudget(path.join(repoRoot, 'src', 'ambient'));
  errors.push(...ambient.errors);
  const life = checkLifeBudget(path.join(repoRoot, 'src', 'life'));
  errors.push(...life.errors);

  for (const filename of ['persona.ts', 'prompt.ts']) {
    const target = path.join(repoRoot, 'src', 'core', filename);
    if (fs.existsSync(target)) {
      const res = checkNegativePromptRules(
        fs.readFileSync(target, 'utf8'),
        `src/core/${filename}`,
      );
      errors.push(...res.errors);
    }
  }

  const scenarios = checkScenarios(path.join(repoRoot, 'eval', 'scenarios'));
  errors.push(...scenarios.errors);

  const evalLock = checkLockedEvalFiles(repoRoot);
  errors.push(...evalLock.errors);

  for (const fullPath of walkRepoFiles(repoRoot)) {
    const rel = path.relative(repoRoot, fullPath);
    if (rel === 'scripts/guard.mjs' || rel === '.agents/hooks/pre-tool-guard.mjs') continue;
    let content;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }
    const res = checkSecretsInText(content, rel);
    errors.push(...res.errors);
  }

  return { ok: errors.length === 0, core, proactive, curiosity, stage, native, ambient, life, scenarios, evalLock, errors };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = runGuard(repoRoot);
  if (!result.ok) {
    console.error('[guard] FAIL');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  const lockStatus = process.env.ALLOW_EVAL_EDIT === '1' ? 'override' : 'locked';
  console.log(
    `[guard] PASS — core: ${result.core.fileCount}/${CORE_MAX_FILES} files, ${result.core.totalLines}/${CORE_MAX_TOTAL_LINES} lines; proactive: ${result.proactive.fileCount}/${PROACTIVE_MAX_FILES} files, ${result.proactive.totalLines}/${PROACTIVE_MAX_TOTAL_LINES} lines; curiosity: ${result.curiosity.fileCount}/${CURIOSITY_MAX_FILES} files, ${result.curiosity.totalLines}/${CURIOSITY_MAX_TOTAL_LINES} lines; stage: ${result.stage.fileCount}/${STAGE_MAX_FILES} files, ${result.stage.totalLines}/${STAGE_MAX_TOTAL_LINES} lines; native: ${result.native.fileCount}/${NATIVE_MAX_FILES} files, ${result.native.totalLines}/${NATIVE_MAX_TOTAL_LINES} lines; ambient: ${result.ambient.fileCount}/${AMBIENT_MAX_FILES} files, ${result.ambient.totalLines}/${AMBIENT_MAX_TOTAL_LINES} lines; life: ${result.life.fileCount}/${LIFE_MAX_FILES} files, ${result.life.totalLines}/${LIFE_MAX_TOTAL_LINES} lines; scenarios: ${result.scenarios.count}/${REQUIRED_SCENARIO_COUNT}; eval-lock: ${lockStatus}; secrets: clean.`,
  );
}
