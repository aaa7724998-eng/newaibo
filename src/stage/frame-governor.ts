export type FrameCapPreference = 'auto' | '60';
export type FrameTier = 'active' | 'idle' | 'background';

export interface FrameGovernorSnapshot {
  tier: FrameTier;
  preference: FrameCapPreference;
  targetMaxFps: number;
  activeUntil: number | null;
}

export interface FrameGovernorOptions {
  activeWindowMs?: number;
  idleFps?: number;
  preference?: FrameCapPreference;
  onTierChange?: (snapshot: FrameGovernorSnapshot) => void;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
  now?: () => number;
}

export interface FrameGovernor {
  boost: (durationMs?: number) => void;
  setPreference: (pref: FrameCapPreference) => void;
  setBackground: (inBackground: boolean) => void;
  getSnapshot: () => FrameGovernorSnapshot;
  destroy: () => void;
}

export function createFrameGovernor(options: FrameGovernorOptions = {}): FrameGovernor {
  const activeWindowMs = options.activeWindowMs ?? 4000;
  const idleFps = options.idleFps ?? 28;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));
  const now = options.now ?? (() => Date.now());

  let tier: FrameTier = 'idle';
  let preference: FrameCapPreference = options.preference ?? 'auto';
  let activeUntil: number | null = null;
  let decayTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  const computeMaxFps = (): number => {
    if (tier === 'background') return 0;
    if (tier === 'idle') return idleFps;
    return preference === '60' ? 60 : 0;
  };

  const snapshot = (): FrameGovernorSnapshot => ({
    tier,
    preference,
    targetMaxFps: computeMaxFps(),
    activeUntil,
  });

  const emit = () => {
    if (!destroyed) options.onTierChange?.(snapshot());
  };

  const clearDecay = () => {
    if (decayTimer !== null) {
      clearTimer(decayTimer);
      decayTimer = null;
    }
  };

  const boost = (durationMs = activeWindowMs) => {
    if (destroyed || tier === 'background') return;
    const ms = Math.max(200, durationMs);
    clearDecay();
    const prevTier = tier;
    tier = 'active';
    activeUntil = now() + ms;
    decayTimer = setTimer(() => {
      decayTimer = null;
      if (destroyed || tier === 'background') return;
      tier = 'idle';
      activeUntil = null;
      emit();
    }, ms);
    if (prevTier !== 'active') emit();
  };

  const setPreference = (pref: FrameCapPreference) => {
    if (destroyed || preference === pref) return;
    preference = pref;
    emit();
  };

  const setBackground = (inBackground: boolean) => {
    if (destroyed) return;
    if (inBackground) {
      clearDecay();
      activeUntil = null;
      if (tier !== 'background') {
        tier = 'background';
        emit();
      }
      return;
    }
    if (tier === 'background') {
      tier = 'idle';
      boost(1500);
    }
  };

  return {
    boost,
    setPreference,
    setBackground,
    getSnapshot: snapshot,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      clearDecay();
      activeUntil = null;
    },
  };
}
