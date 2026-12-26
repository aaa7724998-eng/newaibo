export const CORE_MAX_FILES: number;
export const CORE_MAX_LINES_PER_FILE: number;
export const CORE_MAX_TOTAL_LINES: number;
export const PROACTIVE_MAX_FILES: number;
export const PROACTIVE_MAX_LINES_PER_FILE: number;
export const PROACTIVE_MAX_TOTAL_LINES: number;
export const CURIOSITY_MAX_FILES: number;
export const CURIOSITY_MAX_LINES_PER_FILE: number;
export const CURIOSITY_MAX_TOTAL_LINES: number;
export const STAGE_MAX_FILES: number;
export const STAGE_MAX_LINES_PER_FILE: number;
export const STAGE_MAX_TOTAL_LINES: number;
export const NATIVE_MAX_FILES: number;
export const NATIVE_MAX_LINES_PER_FILE: number;
export const NATIVE_MAX_TOTAL_LINES: number;
export const AMBIENT_MAX_FILES: number;
export const AMBIENT_MAX_LINES_PER_FILE: number;
export const AMBIENT_MAX_TOTAL_LINES: number;
export const NOTEBOOK_MAX_CHARS: number;
export const SYSTEM_PROMPT_MAX_CHARS: number;
export const REQUIRED_SCENARIO_COUNT: number;
export const NEGATIVE_RULE_PATTERNS: string[];
export const LOCKED_EVAL_PATHS: string[];

export interface GuardCheckResult {
  ok: boolean;
  errors: string[];
}

export interface CoreBudgetResult extends GuardCheckResult {
  fileCount: number;
  totalLines: number;
  files: Array<{ name: string; lines: number }>;
}

export interface ScenarioCheckResult extends GuardCheckResult {
  count: number;
}

export function checkCoreBudget(coreDir: string): CoreBudgetResult;
export function checkProactiveBudget(proactiveDir: string): CoreBudgetResult;
export function checkCuriosityBudget(curiosityDir: string): CoreBudgetResult;
export function checkStageBudget(stageDir: string): CoreBudgetResult;
export function checkNativeBudget(nativeDir: string): CoreBudgetResult;
export function checkAmbientBudget(ambientDir: string): CoreBudgetResult;
export function checkLifeBudget(lifeDir: string): CoreBudgetResult;
export function checkNegativePromptRules(text: string, fileLabel?: string): GuardCheckResult;
export function checkSecretsInText(text: string, fileLabel?: string): GuardCheckResult;
export function checkScenarios(scenariosDir: string): ScenarioCheckResult;
export function checkLockedEvalFiles(
  repoRoot: string,
  env?: Record<string, string | undefined>,
): GuardCheckResult;
export function runGuard(repoRoot: string): {
  ok: boolean;
  core: CoreBudgetResult;
  proactive: CoreBudgetResult;
  curiosity: CoreBudgetResult;
  stage: CoreBudgetResult;
  native: CoreBudgetResult;
  ambient: CoreBudgetResult;
  life: CoreBudgetResult;
  scenarios: ScenarioCheckResult;
  evalLock: GuardCheckResult;
  errors: string[];
};
