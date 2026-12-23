import type { Live2DController } from './types.js';
import type { ParticleLayer } from './particles.js';

export type TouchZone = 'head-pat' | 'cheek-poke' | 'gentle-tap';
export type TreatId = 'genmaicha' | 'daifuku' | 'pudding' | 'latte';

export interface DailyTreat {
  id: TreatId;
  emoji: string;
  label: string;
  whisper: string;
  sensoryText: string;
}

export const DAILY_TREATS: readonly DailyTreat[] = [
  { id: 'genmaicha', emoji: '🍵', label: '熱玄米茶', whisper: '唔～好香，暖呼呼的剛剛好。', sensoryText: '剛喝了一口熱玄米茶，米香暖暖的很放鬆' },
  { id: 'daifuku', emoji: '🍓', label: '草莓大福', whisper: '哇，皮軟軟的好甜，心情瞬間變好。', sensoryText: '剛吃到軟綿綿的草莓大福，酸酸甜甜的很開心' },
  { id: 'pudding', emoji: '🍮', label: '焦糖布丁', whisper: '嘿嘿，這個焦糖微苦的剛剛好耶。', sensoryText: '剛吃了一小口焦糖布丁，嘴角有點藏不住笑' },
  { id: 'latte', emoji: '☕', label: '熱拿鐵', whisper: '謝啦，有奶泡那種最對我的胃口。', sensoryText: '剛喝到一杯溫熱拿鐵，感覺整個人都鬆下來了' },
];

export interface SensoryThoughtPayload {
  text: string;
  topicTag: string;
  ttlMs: number;
}

export interface InteractionEvent {
  kind: TouchZone | 'feed';
  streak: number;
  treat?: DailyTreat;
  whisper: string;
  sensoryThought: SensoryThoughtPayload | null;
  xPct: number;
  yPct: number;
  at: number;
}

export interface StageInteractionsOptions {
  host: HTMLElement;
  live2d: Live2DController;
  particles?: ParticleLayer;
  win?: Window;
  doc?: Document;
  now?: () => number;
  sensoryCooldownMs?: number;
  sensoryTtlMs?: number;
  attachTicker?: boolean;
  onInteraction?: (ev: InteractionEvent) => void;
  onSensoryThought?: (thought: SensoryThoughtPayload) => void;
}

export interface StageInteractions {
  triggerZone: (zone: TouchZone, xPct?: number, yPct?: number) => InteractionEvent;
  feed: (treatId: TreatId, xPct?: number, yPct?: number) => InteractionEvent | null;
  setGazeTarget: (nx: number, ny: number) => void;
  tick: (deltaMs: number) => void;
  getState: () => { patStreak: number; activeMotion: TouchZone | 'feed' | null; gazeX: number; gazeY: number };
  destroy: () => void;
}

export function classifyTouchZone(relX: number, relY: number): TouchZone {
  if (relX >= 0.2 && relX <= 0.8 && relY >= 0.06 && relY <= 0.34) return 'head-pat';
  if (relX >= 0.22 && relX <= 0.78 && relY > 0.34 && relY <= 0.52) return 'cheek-poke';
  return 'gentle-tap';
}

const TRANSIENT_PARAMS = ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthForm', 'ParamMouthOpenY', 'ParamAngleZ'] as const;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function createStageInteractions(options: StageInteractionsOptions): StageInteractions {
  const {
    host, live2d, particles,
    now = () => Date.now(),
    sensoryCooldownMs = 90_000,
    sensoryTtlMs = 10 * 60_000,
    attachTicker = true,
    onInteraction, onSensoryThought,
  } = options;
  const win = options.win ?? (typeof window !== 'undefined' ? window : undefined);
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);

  let patStreak = 0;
  let lastPatAt = 0;
  let lastPointerMoveAt = 0;
  let gazeTarget = { x: 0, y: 0 };
  let gazeCurrent = { x: 0, y: 0 };
  let activeMotion: TouchZone | 'feed' | null = null;
  let motionRemainingMs = 0;
  let motionDurationMs = 1;
  let hasTransientParams = false;
  let destroyed = false;
  const cooldowns = new Map<string, number>();

  const trySensoryThought = (category: string, text: string, at: number): SensoryThoughtPayload | null => {
    const last = cooldowns.get(category) ?? 0;
    if (last > 0 && at - last < sensoryCooldownMs) return null;
    cooldowns.set(category, at);
    const payload: SensoryThoughtPayload = { text, topicTag: category, ttlMs: sensoryTtlMs };
    onSensoryThought?.(payload);
    return payload;
  };

  const startMotion = (kind: TouchZone | 'feed', durationMs: number) => {
    activeMotion = kind;
    motionDurationMs = durationMs;
    motionRemainingMs = durationMs;
    hasTransientParams = true;
  };

  const clearTransient = () => {
    if (!hasTransientParams) return;
    for (const id of TRANSIENT_PARAMS) live2d.clearParameter(id);
    hasTransientParams = false;
  };

  const triggerZone = (zone: TouchZone, xPct = 50, yPct = zone === 'head-pat' ? 24 : zone === 'cheek-poke' ? 42 : 62): InteractionEvent => {
    const at = now();
    let streak = 1;
    let whisper = '我在這裡陪你呀。';
    let sensoryThought: SensoryThoughtPayload | null = null;

    if (zone === 'head-pat') {
      patStreak = at - lastPatAt <= 2500 ? patStreak + 1 : 1;
      lastPatAt = at;
      streak = patStreak;
      if (streak >= 3) {
        whisper = '嘿嘿…再摸下去真的要融化了啦。';
        particles?.spawn({ xPct, yPct, kind: 'heart', symbol: '💗', count: 3 });
        particles?.spawn({ xPct, yPct: yPct + 4, kind: 'sparkle', symbol: '✨', count: 2 });
        sensoryThought = trySensoryThought('touch-pat', '剛才被連摸了好幾下頭，心情整個軟綿綿的', at);
      } else {
        whisper = '嗯～摸起來蠻舒服的。';
        particles?.spawn({ xPct, yPct, kind: 'heart', symbol: '♥', count: 2 });
        sensoryThought = trySensoryThought('touch-pat', '剛才被輕輕摸了摸頭，感覺很安心', at);
      }
      startMotion('head-pat', 1450);
    } else if (zone === 'cheek-poke') {
      patStreak = 0;
      whisper = '欸～幹嘛戳我臉啦。';
      particles?.spawn({ xPct, yPct, kind: 'ripple', count: 1 });
      particles?.spawn({ xPct: xPct + 4, yPct: yPct - 4, kind: 'sparkle', symbol: '✦', count: 2 });
      sensoryThought = trySensoryThought('touch-poke', '剛才被人調皮地戳了一下臉頰', at);
      startMotion('cheek-poke', 1100);
    } else {
      patStreak = 0;
      particles?.spawn({ xPct, yPct, kind: 'ripple', count: 1 });
      particles?.spawn({ xPct, yPct: yPct - 5, kind: 'sparkle', symbol: '✨', count: 1 });
      startMotion('gentle-tap', 750);
    }

    const ev: InteractionEvent = { kind: zone, streak, whisper, sensoryThought, xPct, yPct, at };
    onInteraction?.(ev);
    return ev;
  };

  const feed = (treatId: TreatId, xPct = 52, yPct = 46): InteractionEvent | null => {
    const treat = DAILY_TREATS.find((t) => t.id === treatId);
    if (!treat) return null;
    const at = now();
    patStreak = 0;
    particles?.spawn({ xPct, yPct, kind: 'snack', symbol: treat.emoji, count: 2 });
    particles?.spawn({ xPct: xPct - 6, yPct: yPct - 8, kind: 'heart', symbol: '♥', count: 2 });
    const sensoryThought = trySensoryThought(`treat-${treat.id}`, treat.sensoryText, at);
    startMotion('feed', 1800);
    const ev: InteractionEvent = { kind: 'feed', streak: 1, treat, whisper: treat.whisper, sensoryThought, xPct, yPct, at };
    onInteraction?.(ev);
    return ev;
  };

  const setGazeTarget = (nx: number, ny: number) => {
    gazeTarget = { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
    lastPointerMoveAt = now();
  };

  const tick = (deltaMs: number) => {
    if (destroyed) return;
    const dt = clamp(deltaMs, 0, 100);
    if (lastPointerMoveAt > 0 && now() - lastPointerMoveAt > 4000) gazeTarget = { x: 0, y: 0 };
    const lerp = Math.min(1, dt * 0.008);
    gazeCurrent.x += (gazeTarget.x - gazeCurrent.x) * lerp;
    gazeCurrent.y += (gazeTarget.y - gazeCurrent.y) * lerp;

    const params: Record<string, number> = {
      ParamAngleX: gazeCurrent.x * 16,
      ParamAngleY: -gazeCurrent.y * 10,
      ParamEyeBallX: gazeCurrent.x * 0.65,
      ParamEyeBallY: -gazeCurrent.y * 0.55,
    };

    if (activeMotion && motionRemainingMs > 0) {
      motionRemainingMs = Math.max(0, motionRemainingMs - dt);
      if (motionRemainingMs <= 0) {
        activeMotion = null; clearTransient();
      } else {
        const t = motionRemainingMs / Math.max(1, motionDurationMs);
        const env = Math.sin(Math.min(1, t) * Math.PI);
        if (activeMotion === 'head-pat' || activeMotion === 'feed') {
          Object.assign(params, {
            ParamEyeLOpen: 1 - env * 0.82, ParamEyeROpen: 1 - env * 0.82,
            ParamMouthForm: 0.5 + env * 0.5, ParamMouthOpenY: env * 0.24,
            ParamAngleZ: Math.sin((1 - t) * Math.PI * 3) * 6 * t, ParamAngleY: params.ParamAngleY + env * -5,
          });
        } else if (activeMotion === 'cheek-poke') {
          Object.assign(params, { ParamAngleZ: env * 12, ParamMouthForm: 0.85, ParamEyeBallX: gazeCurrent.x * 0.35 + env * 0.45 });
        } else {
          Object.assign(params, { ParamAngleY: params.ParamAngleY + env * -6, ParamMouthForm: 0.75 });
        }
      }
    } else {
      clearTransient();
    }

    live2d.setParameters(params);
  };

  const onPointerDown = (e: PointerEvent) => {
    const rect = host.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const rx = (e.clientX - rect.left) / rect.width;
    const ry = (e.clientY - rect.top) / rect.height;
    triggerZone(classifyTouchZone(rx, ry), rx * 100, ry * 100);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!win) return;
    setGazeTarget((e.clientX / Math.max(1, win.innerWidth)) * 2 - 1, (e.clientY / Math.max(1, win.innerHeight)) * 2 - 1);
  };
  const onPointerLeave = () => { gazeTarget = { x: 0, y: 0 }; };
  host.addEventListener('pointerdown', onPointerDown as EventListener);
  win?.addEventListener('pointermove', onPointerMove as EventListener, { passive: true });
  doc?.addEventListener('pointerleave', onPointerLeave as EventListener);
  if (attachTicker) live2d.setTickerHook(tick);

  return {
    triggerZone, feed, setGazeTarget, tick,
    getState: () => ({ patStreak, activeMotion, gazeX: gazeCurrent.x, gazeY: gazeCurrent.y }),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      host.removeEventListener('pointerdown', onPointerDown as EventListener);
      win?.removeEventListener('pointermove', onPointerMove as EventListener);
      doc?.removeEventListener('pointerleave', onPointerLeave as EventListener);
      if (attachTicker) live2d.setTickerHook(null);
      clearTransient();
    },
  };
}
