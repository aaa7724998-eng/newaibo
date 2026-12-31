import type { RoomAtmosphere } from '../stage/cozy-room.js';
import { DRAWN } from './drawn-faces.js';
import { CHAT_POSES, ROOM_PROPS, type Face, type Pose } from './faces.js';

/** Moves her: a held face, short acts on top of it, speech, blinking and breathing. */

export interface Beat { pose: Pose; ms: number; talk?: boolean; hands?: boolean }
export type Act = readonly Beat[];

const face = (name: Face, extra: Pose = {}): Pose => ({ ...CHAT_POSES[name], ...extra });

export const ACTS = {
  sip: [
    { pose: { ParamAngleY: -22, ParamAngleZ: 4, ParamEyeLOpen: 0.3, ParamEyeROpen: 0.3 }, ms: 700 },
    { pose: { ParamAngleY: -26, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthOpenY: 0.35 }, ms: 1300 },
    { pose: face('tender', { ParamAngleY: 8 }), ms: 1700 },
  ],
  yawn: [
    { pose: face('sleepy'), ms: 900 },
    { pose: face('yawn', { ParamAngleY: 24 }), ms: 1500 },
    { pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamAngleZ: 9, ParamAngleY: -8 }, ms: 350 },
    { pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamAngleZ: -9, ParamAngleY: -8 }, ms: 350 },
    { pose: {}, ms: 500 },
  ],
  nodOff: [
    { pose: face('sleepy', { ParamAngleY: -12 }), ms: 1500 },
    { pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamAngleY: -28, ParamAngleZ: 14 }, ms: 2300 },
    { pose: face('surprised'), ms: 900 },
    { pose: face('aside'), ms: 1600 },
  ],
  watchGame: [
    { pose: { ParamAngleX: -28, ParamAngleY: 20, ParamEyeBallX: -1, ParamEyeBallY: 0.9 }, ms: 1900 },
    { pose: { ParamAngleX: -28, ParamAngleY: 12, ParamAngleZ: -8, ParamEyeBallX: -1, ParamEyeBallY: 0.6, ParamMouthOpenY: 0.4 }, ms: 1300 },
    { pose: face('teasing'), ms: 1100 },
  ],
  watchComic: [
    { pose: { ParamAngleX: 28, ParamAngleY: 20, ParamEyeBallX: 1, ParamEyeBallY: 0.9 }, ms: 1900 },
    { pose: face('laugh', { ParamAngleX: 14 }), ms: 1300 },
  ],
  hum: [-1, 1, -1, 1, -1, 1].map((side) => ({ pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthForm: 1, ParamAngleZ: side * 13, ParamBodyAngleZ: side * 5 }, ms: 620 })),
  sing: [-1, 1, -1, 1, -1, 1, -1, 1].map((side) => ({ pose: { ...ROOM_PROPS.mic, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthForm: 0.8, ParamAngleY: 8, ParamAngleZ: side * 11, ParamBodyAngleZ: side * 5 }, ms: 640, talk: true })),
  play: [
    { pose: { ...ROOM_PROPS.keyboard, ParamAngleY: -6 }, ms: 2400, hands: true },
    { pose: { ...ROOM_PROPS.keyboard, ParamAngleX: -12, ParamAngleZ: -8 }, ms: 1700, hands: true },
    { pose: { ...ROOM_PROPS.keyboard, ParamAngleX: 12, ParamAngleZ: 8 }, ms: 1700, hands: true },
  ],
  win: [{ pose: face('scheming'), ms: 1500 }, { pose: face('laugh'), ms: 1600 }],
  lose: [{ pose: face('dizzy'), ms: 1300 }, { pose: face('pout'), ms: 1900 }],
  patted: [
    { pose: { ParamEyeLOpen: 0.1, ParamEyeROpen: 0.1, ParamMouthForm: 1, ParamAngleY: -14, ParamAngleZ: 7 }, ms: 420 },
    { pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthForm: 1, ParamAngleY: -10, ParamAngleZ: -7 }, ms: 420 },
    { pose: face('tender'), ms: 1100 },
  ],
  melted: [
    { pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeLSmile: 1, ParamEyeRSmile: 1, ParamMouthForm: 1, ParamMouthOpenY: 0.5, ParamAngleY: -12, ParamAngleZ: 12 }, ms: 700 },
    { pose: face('flustered'), ms: 1900 },
  ],
  nuzzle: [-1, 1, -1, 1, -1].map((side) => ({ pose: face('nuzzle', { ParamAngleZ: -9 + side * 9, ParamAngleX: side * 9 }), ms: 420 })),
  poked: [
    { pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamAngleX: 26, ParamAngleZ: 13, ParamMouthOpenY: 0.4, ParamMouthForm: -0.6 }, ms: 320 },
    { pose: face('sulk'), ms: 1700 },
  ],
  startled: [
    { pose: face('surprised', { ParamAngleY: 14 }), ms: 1200 },
    { pose: face('sulk'), ms: 1200 },
  ],
  furious: [{ pose: face('angry'), ms: 2900, hands: true }],
  treat: [
    { pose: { ...ROOM_PROPS.desk, ...CHAT_POSES.drool, ParamAngleY: -10 }, ms: 1300 },
    { pose: { ...ROOM_PROPS.desk, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthOpenY: 1, ParamAngleY: -18 }, ms: 420 },
    { pose: { ...ROOM_PROPS.desk, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeLSmile: 1, ParamEyeRSmile: 1, ParamMouthForm: 1, ParamAngleZ: 6 }, ms: 2300 },
  ],
  lookOut: [
    { pose: { ParamAngleX: -26, ParamAngleY: 26, ParamEyeBallX: -1, ParamEyeBallY: 1 }, ms: 2000 },
    { pose: face('tender', { ParamAngleX: -14, ParamAngleY: 12 }), ms: 1500 },
  ],
  guardShelf: [
    { pose: { ParamAngleX: 28, ParamAngleY: 22, ParamEyeBallX: 1, ParamEyeBallY: 1 }, ms: 1000 },
    { pose: face('sulk'), ms: 1600 },
  ],
  lookDown: [{ pose: { ParamAngleX: 26, ParamAngleY: -24, ParamEyeBallX: 1, ParamEyeBallY: -1 }, ms: 1700 }],
  squint: [
    { pose: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamAngleY: -20, ParamAngleX: 14, ParamMouthForm: -1, ParamBrowLY: -1, ParamBrowRY: -1 }, ms: 1500 },
    { pose: face('sleepy'), ms: 900 },
  ],
  noticed: [{ pose: face('curious'), ms: 1500 }],
  refuse: [
    { pose: { ParamAngleX: -24, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthForm: -1 }, ms: 300 },
    { pose: { ParamAngleX: 24, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthForm: -1 }, ms: 300 },
    { pose: face('teasing'), ms: 1500 },
  ],
} satisfies Record<string, Act>;

export type ActName = keyof typeof ACTS;

export interface Habit { act: ActName; then?: readonly { act: ActName; line: string }[]; weight: (atm: RoomAtmosphere) => number }

/** What she does by herself when nobody is touching anything. */
export const HABITS: readonly Habit[] = [
  { act: 'sip', weight: () => 4 },
  { act: 'watchGame', weight: () => 4 },
  { act: 'watchComic', weight: () => 2 },
  { act: 'hum', weight: () => 2 },
  { act: 'play', weight: (atm) => (atm === 'morning' ? 1 : 3), then: [{ act: 'win', line: '贏了。你有看到嗎？' }, { act: 'lose', line: '剛剛那場不算。' }] },
  { act: 'sing', weight: (atm) => (atm === 'night' ? 0 : 1) },
  { act: 'yawn', weight: (atm) => (atm === 'night' || atm === 'morning' ? 4 : 1) },
  { act: 'nodOff', weight: (atm) => (atm === 'night' ? 2 : 0), then: [{ act: 'yawn', line: '我沒睡著。' }] },
];

export function pickHabit(atm: RoomAtmosphere, previous: ActName | null, random: number): Habit {
  const pool = HABITS.filter((h) => h.act !== previous && h.weight(atm) > 0);
  let at = random * pool.reduce((sum, h) => sum + h.weight(atm), 0);
  return pool.find((h) => (at -= h.weight(atm)) < 0) ?? pool[0];
}

/** Hand curves from the model's own loop.motion3.json: typing and punching. */
export type Curves = ReadonlyArray<{ id: string; keys: ReadonlyArray<readonly [number, number, boolean]> }>;

export function readCurves(motion: { Curves: Array<{ Id: string; Segments: number[] }> }): Curves {
  return motion.Curves.map(({ Id, Segments: s }) => {
    const keys: [number, number, boolean][] = [[s[0], s[1], false]];
    for (let i = 2; i < s.length;) {
      const end = s[i] === 1 ? i + 5 : i + 1;
      keys.push([s[end], s[end + 1], s[i] === 2]);
      i = end + 2;
    }
    return { id: Id, keys };
  });
}

export function sampleCurve(keys: Curves[number]['keys'], t: number): number {
  const next = keys.findIndex((k) => k[0] > t);
  if (next === 0) return keys[0][1];
  if (next < 0) return keys[keys.length - 1][1];
  const [t0, v0] = keys[next - 1];
  const [t1, v1, stepped] = keys[next];
  return stepped ? v0 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
}

const LID_MS = 75;
const HAND_LOOP_SECONDS = 1.767;
/** Face and body angles glide; everything named Param<number> is a drawing that is either there or not. */
const isDrawing = (id: string) => id === DRAWN || /^Param\d*$/.test(id);
const restOf = (id: string) => (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen' ? 1 : 0);
const LIVE_PARAMS = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX', 'ParamBodyAngleZ', 'ParamEyeBallX', 'ParamEyeBallY', 'ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthOpenY'];
const ALL_PARAMS = [...new Set([
  ...LIVE_PARAMS, ...[...Object.values(CHAT_POSES), ...Object.values(ACTS).flatMap((a) => (a as Act).map((b) => b.pose))].flatMap((p) => Object.keys(p)),
])];

export interface PerformerOptions {
  write: (params: Record<string, number>) => void;
  /** Which of our own drawings is on her face, 0 for none. */
  draw?: (index: number, clock: number, eyelids: number) => void;
  /** Asks for a smooth frame rate for this long. */
  wake: (ms: number) => void;
  curves?: () => Curves;
  random?: () => number;
  still?: boolean;
}

export interface PerformerState { face: Face; act: ActName | null; talking: boolean }

export interface Performer {
  hold: (face: Face) => void;
  play: (act: ActName, done?: () => void) => void;
  speak: (delayMs: number, durationMs: number) => void;
  look: (x: number, y: number) => void;
  tick: (deltaMs: number) => void;
  getState: () => PerformerState;
}

export function createPerformer({ write, draw, wake, curves, random = Math.random, still = false }: PerformerOptions): Performer {
  const now = new Map(ALL_PARAMS.map((id) => [id, restOf(id)]));
  let held: Face = 'calm';
  let act: { name: ActName; beats: Act; index: number; left: number; done?: () => void } | null = null;
  let clock = 0;
  let nextBlink = 2200;
  let blinkAt = -1000;
  let talkFrom = 0;
  let talkUntil = 0;
  let posed: Pose = CHAT_POSES.calm;
  let swapAt = 0;
  let gaze = { x: 0, y: 0, until: 0 };
  let look = { x: 0, y: 0 };

  const talking = () => clock >= talkFrom && clock < talkUntil;

  const advance = (dt: number) => {
    if (!act) return;
    act.left -= dt;
    while (act && act.left <= 0) {
      act.index += 1;
      if (act.index < act.beats.length) act.left += act.beats[act.index].ms;
      else {
        const { done } = act;
        act = null;
        done?.();
      }
    }
  };

  const tick = (deltaMs: number) => {
    const dt = Math.max(0, Math.min(deltaMs, 250));
    clock += dt;
    advance(dt);
    const beat = act?.beats[act.index];
    const pose: Pose = beat?.pose ?? CHAT_POSES[held];
    if (pose !== posed) {
      // Swap drawings behind closed eyes, so nothing seems to jump.
      const swaps = ALL_PARAMS.some((id) => isDrawing(id) && (pose[id] ?? 0) !== (now.get(id) ?? 0));
      posed = pose;
      swapAt = swaps && !still ? clock + LID_MS : clock;
      if (swaps && !still) blinkAt = clock;
    }
    const ease = 1 - Math.exp(-dt / 95);
    for (const id of ALL_PARAMS) {
      const target = pose[id] ?? restOf(id);
      const from = now.get(id) ?? target;
      now.set(id, isDrawing(id) ? (clock >= swapAt ? target : from) : from + (target - from) * ease);
    }
    const out: Record<string, number> = Object.fromEntries(now);

    if (!still) {
      if (clock > gaze.until) gaze = { x: 0, y: 0, until: Infinity };
      const follow = 1 - Math.exp(-dt / 160);
      look = { x: look.x + (gaze.x - look.x) * follow, y: look.y + (gaze.y - look.y) * follow };
      const room = act ? 0.3 : 1;
      out.ParamAngleX += room * (look.x * 14 + Math.sin(clock / 2300) * 2.6);
      out.ParamAngleY += room * (-look.y * 9 + Math.sin(clock / 1700) * 1.4);
      // A small dip and rebound right after a new expression lands.
      const since = clock - swapAt;
      if (since >= 0 && since < 700) out.ParamAngleY -= 11 * Math.exp(-since / 150) * Math.cos(since / 62);
      out.ParamAngleZ += Math.sin(clock / 2900) * 1.8;
      out.ParamBodyAngleX += Math.sin(clock / 2600) * 1.6;
      out.ParamEyeBallX += room * look.x * 0.6;
      out.ParamEyeBallY += room * -look.y * 0.5;
    }

    if (clock >= nextBlink) {
      blinkAt = clock;
      nextBlink = clock + (random() < 0.16 ? 260 : 2200 + random() * 3600);
    }
    const lid = Math.min(1, Math.abs((clock - blinkAt) / LID_MS - 1));
    out.ParamEyeLOpen *= lid;
    out.ParamEyeROpen *= lid;

    if (talking() || beat?.talk) {
      const flap = 0.5 + 0.32 * Math.sin(clock / 48) + 0.18 * Math.sin(clock / 29 + 1);
      out.ParamMouthOpenY = Math.max(0.05, flap) * 0.85;
    }
    if (beat?.hands && curves) {
      const t = (clock / 1000) % HAND_LOOP_SECONDS;
      for (const { id, keys } of curves()) out[id] = sampleCurve(keys, t);
    }
    draw?.(out[DRAWN] ?? 0, still ? 0 : clock, lid);
    delete out[DRAWN];
    write(out);
  };

  return {
    hold: (next) => { if (next !== held) { held = next; wake(1200); } },
    play: (name, done) => {
      const beats: Act = ACTS[name];
      act = { name, beats, index: 0, left: beats[0].ms, done };
      wake(beats.reduce((sum, b) => sum + b.ms, 600));
    },
    speak: (delayMs, durationMs) => {
      talkFrom = clock + delayMs;
      talkUntil = talkFrom + (still ? 0 : durationMs);
      wake(delayMs + durationMs + 600);
    },
    look: (x, y) => { gaze = { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)), until: clock + 4000 }; },
    tick,
    getState: () => ({ face: held, act: act?.name ?? null, talking: talking() }),
  };
}
