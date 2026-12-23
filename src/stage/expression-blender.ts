import type { AffectEmotion, AffectInference } from './affect.js';
import type { Live2DController, Live2DExpressionId } from './types.js';

export const EXCLUDED_PROP_EXPRESSIONS = ['1desk', '2mic', '7keyboard', '9'] as const;
export const APPROVED_AUTO_EXPRESSIONS = ['3clever', '4OAO'] as const;

export const AFFECT_PARAM_RECIPES: Record<AffectEmotion, Record<string, number>> = {
  happy: { ParamEyeLOpen: 0.22, ParamEyeROpen: 0.22, ParamMouthForm: 1, ParamMouthOpenY: 0.25, ParamAngleZ: 6, ParamBrowLY: 0.35, ParamBrowRY: 0.35 },
  relaxed: { ParamEyeLOpen: 0.68, ParamEyeROpen: 0.68, ParamMouthForm: 0.75, ParamAngleZ: 4, ParamAngleY: -3 },
  curious: { ParamAngleZ: -15, ParamAngleY: 6, ParamBrowLY: 0.5, ParamBrowRY: 0.5, ParamEyeBallX: 0.35, ParamMouthForm: 0.65, ParamMouthOpenY: 0.14 },
  shy: { ParamAngleZ: 10, ParamAngleY: -5, ParamEyeBallX: -0.45, ParamEyeBallY: -0.2, ParamEyeLOpen: 0.72, ParamEyeROpen: 0.72, ParamMouthForm: 0.55 },
  tender: { ParamEyeLOpen: 0.24, ParamEyeROpen: 0.24, ParamMouthForm: 0.9, ParamMouthOpenY: 0.16, ParamBrowLY: 0.2, ParamBrowRY: 0.2, ParamAngleZ: 7 },
  surprised: { ParamBrowLY: 0.8, ParamBrowRY: 0.8, ParamAngleY: 8, ParamMouthForm: 0.5, ParamMouthOpenY: 0.38 },
  teasing: { ParamAngleZ: -10, ParamBrowLAngle: -0.45, ParamBrowRAngle: 0.35, ParamMouthForm: 0.85, ParamEyeBallX: 0.4 },
  sleepy: { ParamEyeLOpen: 0.42, ParamEyeROpen: 0.42, ParamBrowLY: -0.25, ParamBrowRY: -0.25, ParamAngleY: -8, ParamAngleZ: 8, ParamMouthForm: 0.45 },
  neutral: {},
};

const MANAGED_PARAMS = [
  'ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthForm', 'ParamMouthOpenY',
  'ParamAngleY', 'ParamAngleZ', 'ParamBrowLY', 'ParamBrowRY',
  'ParamBrowLAngle', 'ParamBrowRAngle', 'ParamEyeBallX', 'ParamEyeBallY',
] as const;

const isEyeOpenParam = (id: string) => id === 'ParamEyeLOpen' || id === 'ParamEyeROpen';
const baselineFor = (id: string) => (isEyeOpenParam(id) ? 1 : 0);

export function resolveApprovedExp3(emotion: AffectEmotion, intensity: number): Live2DExpressionId | null {
  if ((emotion === 'happy' && intensity >= 0.85) || (emotion === 'curious' && intensity >= 0.92)) {
    return '3clever';
  }
  if (emotion === 'surprised' && intensity >= 0.82) {
    return '4OAO';
  }
  return null;
}

export type BlenderPhase = 'idle' | 'holding' | 'decaying';

export interface ExpressionBlenderSnapshot {
  emotion: AffectEmotion;
  intensity: number;
  reasons: string[];
  phase: BlenderPhase;
  activeExp3: Live2DExpressionId | null;
  targetParams: Record<string, number>;
  currentParams: Record<string, number>;
  remainingMs: number;
}

export interface ExpressionBlenderOptions {
  live2d: Live2DController;
  now?: () => number;
  holdMs?: number;
  expHoldMs?: number;
  decayMs?: number;
  expSwitchCooldownMs?: number;
  onChange?: (snapshot: ExpressionBlenderSnapshot) => void;
}

export interface ExpressionBlender {
  applyAffect: (inference: AffectInference) => ExpressionBlenderSnapshot;
  previewEmotion: (emotion: AffectEmotion, intensity?: number) => ExpressionBlenderSnapshot;
  tick: (deltaMs: number, opts?: { deferWrite?: boolean }) => void;
  getSnapshot: () => ExpressionBlenderSnapshot;
  reset: () => void;
  destroy: () => void;
}

export function createExpressionBlender(options: ExpressionBlenderOptions): ExpressionBlender {
  const {
    live2d,
    now = () => Date.now(),
    holdMs = 3800,
    expHoldMs = 2600,
    decayMs = 2200,
    expSwitchCooldownMs = 800,
    onChange,
  } = options;

  let emotion: AffectEmotion = 'neutral';
  let intensity = 0;
  let reasons: string[] = ['待機預設'];
  let phase: BlenderPhase = 'idle';
  let activeExp3: Live2DExpressionId | null = null;
  let activeHoldMs = holdMs;
  let elapsedMs = 0;
  let lastExpSwitchAt = 0;
  let targetParams: Record<string, number> = {};
  let currentParams: Record<string, number> = {};
  let destroyed = false;

  const getSnapshot = (): ExpressionBlenderSnapshot => {
    const remainingMs = phase === 'holding'
      ? Math.max(0, activeHoldMs + decayMs - elapsedMs)
      : phase === 'decaying'
        ? Math.max(0, decayMs - elapsedMs)
        : 0;
    return {
      emotion,
      intensity,
      reasons: [...reasons],
      phase,
      activeExp3,
      targetParams: { ...targetParams },
      currentParams: { ...currentParams },
      remainingMs: Math.round(remainingMs),
    };
  };

  const emit = () => { if (!destroyed) onChange?.(getSnapshot()); };

  const clearManaged = () => {
    for (const id of MANAGED_PARAMS) live2d.clearParameter(id);
    targetParams = {};
    currentParams = {};
  };

  const reset = () => {
    if (activeExp3) {
      live2d.resetExpression();
      activeExp3 = null;
    }
    clearManaged();
    emotion = 'neutral';
    intensity = 0;
    reasons = ['待機預設'];
    phase = 'idle';
    elapsedMs = 0;
    emit();
  };

  const applyAffect = (inference: AffectInference): ExpressionBlenderSnapshot => {
    if (destroyed) return getSnapshot();
    if (inference.emotion === 'neutral' || inference.intensity <= 0.05) {
      reset();
      return getSnapshot();
    }

    emotion = inference.emotion;
    intensity = Math.max(0, Math.min(1, inference.intensity));
    reasons = inference.reasons.length ? [...inference.reasons] : ['規則推斷'];
    const recipe = AFFECT_PARAM_RECIPES[emotion];
    const scale = 0.45 + 0.55 * intensity;

    targetParams = {};
    for (const [id, rawVal] of Object.entries(recipe)) {
      targetParams[id] = isEyeOpenParam(id)
        ? Math.round((1 - (1 - rawVal) * scale) * 1000) / 1000
        : Math.round(rawVal * scale * 1000) / 1000;
    }

    const nextExp3 = resolveApprovedExp3(emotion, intensity);
    if (nextExp3 === '3clever') {
      delete targetParams.ParamEyeLOpen;
      delete targetParams.ParamEyeROpen;
    }
    const at = now();
    if (nextExp3) {
      const canSwitch = activeExp3 === nextExp3 || at - lastExpSwitchAt >= expSwitchCooldownMs;
      if (canSwitch && activeExp3 !== nextExp3) {
        if (activeExp3) live2d.resetExpression();
        activeExp3 = nextExp3;
        lastExpSwitchAt = at;
        void live2d.setExpression(nextExp3);
      }
      activeHoldMs = expHoldMs;
    } else {
      if (activeExp3) {
        live2d.resetExpression();
        activeExp3 = null;
      }
      activeHoldMs = holdMs;
    }

    phase = 'holding';
    elapsedMs = 0;
    emit();
    return getSnapshot();
  };

  const tick = (deltaMs: number, opts?: { deferWrite?: boolean }) => {
    if (destroyed || phase === 'idle') return;
    const dt = Math.max(0, Math.min(deltaMs, 250));
    elapsedMs += dt;

    if (phase === 'holding') {
      const alpha = Math.min(1, dt * 0.012);
      for (const [id, target] of Object.entries(targetParams)) {
        const prev = currentParams[id] ?? baselineFor(id);
        currentParams[id] = prev + (target - prev) * alpha;
      }
      if (!opts?.deferWrite && Object.keys(currentParams).length > 0) {
        live2d.setParameters(currentParams);
      }
      if (elapsedMs >= activeHoldMs) {
        if (activeExp3) {
          live2d.resetExpression();
          activeExp3 = null;
        }
        phase = 'decaying';
        elapsedMs = 0;
        emit();
      }
      return;
    }

    const progress = Math.min(1, elapsedMs / Math.max(1, decayMs));
    const env = 0.5 * (1 + Math.cos(Math.PI * progress));
    for (const [id, target] of Object.entries(targetParams)) {
      const base = baselineFor(id);
      currentParams[id] = base + (target - base) * env;
    }
    if (!opts?.deferWrite && Object.keys(currentParams).length > 0) {
      live2d.setParameters(currentParams);
    }
    if (progress >= 1) {
      clearManaged();
      emotion = 'neutral';
      intensity = 0;
      reasons = ['待機預設'];
      phase = 'idle';
      elapsedMs = 0;
      emit();
    }
  };

  return {
    applyAffect,
    previewEmotion: (targetEmotion, targetIntensity = 0.88) =>
      applyAffect({ emotion: targetEmotion, intensity: targetIntensity, reasons: ['X-Ray 手動預覽'] }),
    tick,
    getSnapshot,
    reset,
    destroy: () => {
      if (destroyed) return;
      reset();
      destroyed = true;
    },
  };
}
