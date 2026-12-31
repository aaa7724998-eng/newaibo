/**
 * Faces her model never had, as line art. `face-painter.ts` paints them onto the bare skin of
 * her face, so the model bends them when she turns and keeps them under her hair.
 */

const INK = '#17151a';
const LEFT = { x: -92, y: -163 };
const RIGHT = { x: 48, y: -154 };
const EYES = [LEFT, RIGHT] as const;

/** Coordinates are thousandths of the model's width, measured from its centre, y down. */
export type Shape = { d: string; fill?: string; line?: string; width?: number; alpha?: number };

const at = (p: { x: number; y: number }, dx: number, dy: number) => `${p.x + dx} ${p.y + dy}`;
const oval = (x: number, y: number, rx: number, ry: number) =>
  `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0Z`;

const cheeks = (alpha: number): Shape[] => [{ x: -122, y: -104 }, { x: 74, y: -94 }].flatMap((c) => [
  { d: oval(c.x, c.y, 31, 15), fill: '#ff7f9c', alpha },
  { d: [-13, 0, 13].map((k) => `M${c.x + k + 4} ${c.y - 8}l-7 15`).join(''), line: '#d9476b', width: 3.4 },
]);

const openEye = (iris: string): Shape[] => EYES.flatMap((e) => [
  { d: `M${at(e, -42, -24)}Q${at(e, 0, -46)} ${at(e, 42, -24)}Q${at(e, 46, 46)} ${at(e, 0, 48)}Q${at(e, -46, 46)} ${at(e, -42, -24)}Z`, fill: iris, line: '#9c86c9', width: 4 },
  { d: `M${at(e, -38, -28)}Q${at(e, 0, -44)} ${at(e, 38, -28)}L${at(e, 38, -12)}Q${at(e, 0, -26)} ${at(e, -38, -12)}Z`, fill: '#8f7cc6', alpha: 0.55 },
  { d: `M${at(e, -50, -16)}Q${at(e, -36, -46)} ${at(e, 0, -46)}Q${at(e, 38, -46)} ${at(e, 50, -18)}`, line: INK, width: 9 },
]);

const star = (x: number, y: number, r: number, tilt: number): string => {
  let d = '';
  for (let i = 0; i < 10; i += 1) {
    const a = tilt - Math.PI / 2 + (i * Math.PI) / 5;
    const q = i % 2 ? r * 0.5 : r;
    d += `${i ? 'L' : 'M'}${(x + q * Math.cos(a)).toFixed(1)} ${(y + q * Math.sin(a)).toFixed(1)}`;
  }
  return `${d}Z`;
};

const heart = (x: number, y: number, s: number): string => {
  const p = (dx: number, dy: number) => `${x + dx * s} ${y + dy * s}`;
  return `M${p(0, 10)}C${p(-15, -1)} ${p(-12, -12)} ${p(-6, -12)}C${p(-2, -12)} ${p(0, -9)} ${p(0, -7)}C${p(0, -9)} ${p(2, -12)} ${p(6, -12)}C${p(12, -12)} ${p(15, -1)} ${p(0, 10)}Z`;
};

const spiral = (x: number, y: number, turn: number, phase: number): string => {
  let d = '';
  for (let a = 0; a < Math.PI * 5.6; a += 0.25) {
    const r = 3 + a * 2.15;
    d += `${a ? 'L' : 'M'}${(x + r * Math.cos((a - phase) * turn)).toFixed(1)} ${(y + r * Math.sin((a - phase) * turn)).toFixed(1)}`;
  }
  return d;
};

const starry = (r: number, tilt: number): Shape[] => [
  ...openEye('#cfc4f5'),
  ...EYES.map((e) => ({ d: star(e.x, e.y + 6, r, tilt), fill: '#ffd84a', line: '#fff', width: 5 })),
  ...cheeks(0.35),
];

const lovestruck = (size: number): Shape[] => [
  ...EYES.flatMap((e) => [
    { d: heart(e.x, e.y + 4, size), fill: '#ff5f93', line: INK, width: 6 },
    { d: `M${at(e, -7 * size, -5 * size)}q4 -10 14 -10`, line: '#fff', width: 6 },
  ]),
  ...cheeks(0.6),
];

const spinning = (phase: number): Shape[] => [
  { d: spiral(LEFT.x, LEFT.y + 4, 1, phase) + spiral(RIGHT.x, RIGHT.y + 4, -1, phase), line: INK, width: 7 },
  { d: 'M-52 -96q9 -16 18 0t18 0t18 0t18 0', line: INK, width: 6 },
];

const welling = (rise: number): Shape[] => [
  ...openEye('#b7a5f0'),
  ...EYES.flatMap((e) => [
    { d: oval(e.x - 14, e.y - 8, 15, 16) + oval(e.x + 17, e.y + 12, 8, 9), fill: '#fff' },
    { d: `M${at(e, -43, 28 - rise)}q11 -12 22 0t22 0t22 0t20 -4Q${at(e, 38, 54)} ${at(e, 0, 54)}Q${at(e, -38, 54)} ${at(e, -43, 28 - rise)}Z`, fill: '#a5e0f8', line: '#4aa9d6', width: 4 },
  ]),
  ...cheeks(0.4),
];

const shut: Shape[] = [
  { d: EYES.map((e) => `M${at(e, -42, 4)}Q${at(e, 0, 30)} ${at(e, 42, 4)}`).join(''), line: INK, width: 9 },
  ...cheeks(0.4),
];

const streaming = (shift: number): Shape[] => [
  ...EYES.flatMap((e) => [
    { d: `M${at(e, -30, 0)}L${at(e, 30, 0)}L${at(e, 32, 130)}L${at(e, -32, 130)}Z`, fill: '#a5e0f8', line: '#4aa9d6', width: 4 },
    { d: [-14, 2, 17].map((k, n) => `M${at(e, k, 14 + ((shift + n * 13) % 26))}v24m0 16v20`).join(''), line: '#fff', width: 6 },
  ]),
  { d: EYES.map((e) => `M${at(e, -40, 2)}Q${at(e, 0, -22)} ${at(e, 40, 2)}`).join(''), line: INK, width: 10 },
];

const drooling = (length: number): Shape[] => [
  ...starry(24, 0).slice(0, -2),
  { d: `M-19 -110q-8 ${length * 0.6} 0 ${length}q9 6 14 0q4 -${length * 0.5} -2 -${length}Z`, fill: '#bfe9fb', line: '#4aa9d6', width: 3.6 },
];

const plotting = (glint: number): Shape[] => [
  { d: 'M-240 -400H200V-168Q-20 -120 -240 -172Z', fill: '#3a3160', alpha: 0.72 },
  ...EYES.flatMap((e, i) => [
    { d: `M${at(e, -42, i ? 6 : -16)}L${at(e, 42, i ? -16 : 6)}Q${at(e, 20, 36)} ${at(e, i ? -6 : 6, 32)}Q${at(e, -26, 32)} ${at(e, -42, i ? 6 : -16)}Z`, fill: '#ffe25e', line: INK, width: 7 },
    { d: oval(e.x, e.y + 11, 5, 12), fill: INK },
  ]),
  ...(glint ? [{ d: `M${at(RIGHT, 26, -34)}l5 14l14 5l-14 5l-5 14l-5 -14l-14 -5l14 -5Z`, fill: '#fff' }] : []),
];

/** `frames` loop every `ms`; `blink` is shown while her eyelids are down. */
export interface Drawing { frames: Shape[][]; ms?: number; blink?: Shape[] }

const DRAWINGS = {
  blush: { frames: [cheeks(0.7)] },
  star: { frames: [starry(34, 0), starry(29, 0.22)], ms: 420, blink: shut },
  heart: { frames: [lovestruck(3.5), lovestruck(3), lovestruck(3.7)], ms: 230 },
  squeeze: {
    frames: [[
      { d: `M${at(LEFT, -38, -26)}L${at(LEFT, 28, 4)}L${at(LEFT, -36, 26)}M${at(RIGHT, 38, -26)}L${at(RIGHT, -28, 4)}L${at(RIGHT, 36, 26)}`, line: INK, width: 10 },
      ...cheeks(0.9),
    ]],
  },
  dizzy: { frames: [spinning(0), spinning(2.1), spinning(4.2)], ms: 150 },
  pout: {
    frames: [[
      ...EYES.map((e, i) => ({ d: `M${at(e, -42, i ? 6 : -22)}L${at(e, 42, i ? -22 : 6)}`, line: INK, width: 10 })),
      ...EYES.map((e, i) => ({ d: oval(e.x + (i ? -4 : 4), e.y + 16, 16, 19), fill: INK })),
      { d: EYES.map((e, i) => oval(e.x + (i ? -9 : -1), e.y + 9, 5, 5)).join(''), fill: '#fff' },
      { d: oval(-116, -98, 38, 31) + oval(68, -88, 38, 31), fill: '#ffb0c0', alpha: 0.9 },
      { d: 'M-144 -80q26 28 56 6M44 -66q32 18 54 -8', line: '#d9476b', width: 4 },
    ]],
  },
  moved: { frames: [welling(0), welling(5)], ms: 380, blink: shut },
  speechless: {
    frames: [[{ d: EYES.map((e) => `M${at(e, -36, 6)}H${e.x + 36}`).join('') + 'M-40 -98H10', line: INK, width: 9 }]],
  },
  petrified: {
    frames: [[
      { d: 'M-240 -400H200V-190Q-20 -176 -240 -190Z', fill: '#8fa3d8', alpha: 0.5 },
      { d: [-150, -132, -114, -30, -12, 6, 24, 78, 94].map((x, i) => `M${x} -260V${-176 + (i % 3) * 12}`).join(''), line: '#5b6aa8', width: 4 },
      ...EYES.map((e) => ({ d: oval(e.x, e.y + 8, 36, 35), fill: '#fff', line: INK, width: 8 })),
      { d: 'M-44 -84L-32 -100L-20 -86L-8 -100L4 -86L14 -98', line: INK, width: 7 },
    ]],
  },
  waterfall: { frames: [streaming(0), streaming(9), streaming(18)], ms: 110 },
  drool: { frames: [drooling(24), drooling(34)], ms: 520, blink: shut },
  bliss: { frames: [[...shut.slice(0, 1), ...cheeks(0.85)]] },
  scheming: { frames: [plotting(0), plotting(0), plotting(0), plotting(1)], ms: 260 },
} satisfies Record<string, Drawing>;

export type DrawingName = keyof typeof DRAWINGS;
const NAMES = Object.keys(DRAWINGS) as DrawingName[];

/** A pose picks a drawing through this extra key; 0 is her own skin. */
export const DRAWN = 'Drawn';
export const drawn = (name: DrawingName): number => NAMES.indexOf(name) + 1;
export const drawingAt = (index: number): Drawing | undefined => DRAWINGS[NAMES[index - 1]];
