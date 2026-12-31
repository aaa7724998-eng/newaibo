import type { Face } from './faces.js';

/**
 * Manga grammar around her: what the background says about the mood, the little marks beside
 * her head, and how the outline of a balloon tells the tone of voice. All vector, all drawn here.
 */

const INK = 'var(--ink)';
const line = (d: string, width = 3, color = INK) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** The same scatter every time, so a panel does not change when the page is redrawn. Keeps clear of her head. */
const scatter = (count: number, seed: number) => Array.from({ length: count * 3 }, (_, i) => {
  const r = (n: number) => { const v = Math.sin((i + 1) * n + seed) * 43758.5453; return v - Math.floor(v); };
  return { x: Math.round(r(12.9898) * 360), y: Math.round(r(78.233) * 220), size: r(37.719) };
}).filter((p) => Math.hypot((p.x - 140) / 125, (p.y - 125) / 105) > 1).slice(0, count);

const glint = (x: number, y: number, r: number) =>
  `M${x} ${y - r}Q${x + r * 0.14} ${y - r * 0.14} ${x + r} ${y}Q${x + r * 0.14} ${y + r * 0.14} ${x} ${y + r}Q${x - r * 0.14} ${y + r * 0.14} ${x - r} ${y}Q${x - r * 0.14} ${y - r * 0.14} ${x} ${y - r}Z`;
const heart = (x: number, y: number, s: number) =>
  `<path transform="translate(${x} ${y}) scale(${s.toFixed(2)})" d="M0 9C-14 -1 -11 -12 -5 -12C-2 -12 0 -9 0 -7C0 -9 2 -12 5 -12C11 -12 14 -1 0 9Z"/>`;

const BACKDROPS = {
  sparkle: () => scatter(15, 3).map((p, i) => `<path class="${i % 2 ? 'fx-twinkle' : 'fx-twinkle late'}" fill="${INK}" d="${glint(p.x, p.y, 6 + p.size * 15)}"/>`).join(''),
  hearts: () => `<g fill="#ff8fb4">${scatter(13, 8).map((p) => heart(p.x, p.y, 0.7 + p.size * 1.3)).join('')}</g>`,
  bubbles: () => scatter(17, 5).map((p, i) => `<circle cx="${p.x}" cy="${p.y}" r="${(8 + p.size * 26).toFixed(0)}" ${i % 3 ? `fill="none" stroke="${INK}" stroke-width="2"` : 'fill="#b9a9ee"'} opacity="${i % 3 ? 0.35 : 0.4}"/>`).join(''),
  gloom: () => `<rect width="360" height="220" fill="url(#fxDusk)"/>${Array.from({ length: 41 }, (_, i) => line(`M${i * 9} 0V${70 + ((i * 47) % 90)}`, i % 3 ? 1.6 : 3)).join('')}`,
  focus: () => Array.from({ length: 72 }, (_, i) => {
    const a = (i / 72) * Math.PI * 2;
    const inner = 118 + ((i * 53) % 34);
    const p = (r: number, off: number) => `${(150 + Math.cos(a + off) * r * 1.25).toFixed(0)} ${(120 + Math.sin(a + off) * r * 0.85).toFixed(0)}`;
    return `<path fill="${INK}" d="M${p(inner, 0)}L${p(330, 0.012 + (i % 4) * 0.007)}L${p(330, -0.012 - (i % 3) * 0.007)}Z"/>`;
  }).join(''),
  swirl: () => [0, 1, 2, 3, 4].map((k) => line(`M-20 ${20 + k * 48}q30 -34 60 0t60 0t60 0t60 0t60 0t60 0t60 0`, 2 + (k % 2) * 3)).join(''),
  dark: () => `<rect width="360" height="220" fill="#17151a"/>${scatter(9, 11).map((p) => line(`M${p.x} ${p.y}q14 -18 28 0t28 0`, 3, '#6d5bb0')).join('')}`,
} satisfies Record<string, () => string>;

const MARKS = {
  vein: line('M20 8q2 14 -12 14M34 8q-2 14 12 14M8 36q14 -2 14 12M46 36q-14 -2 -14 12', 6, '#d8364f'),
  sweat: `<path d="M28 6Q8 34 28 48Q48 34 28 6Z" fill="#a5e0f8" stroke="${INK}" stroke-width="4"/>`,
  ask: `${line('M16 18Q18 5 31 7Q45 11 36 24Q28 31 28 38', 7)}<circle cx="28" cy="50" r="4.6" fill="${INK}"/>`,
  dots: `<g fill="${INK}"><circle cx="10" cy="30" r="5"/><circle cx="28" cy="30" r="5"/><circle cx="46" cy="30" r="5"/></g>`,
  steam: line('M12 48q-9 -10 0 -19t0 -20M30 46q-9 -10 0 -19t0 -20M48 48q-9 -10 0 -19t0 -20', 5),
  note: `${line('M20 42V12L44 7V36', 5)}<g fill="${INK}"><ellipse cx="14" cy="43" rx="8" ry="6"/><ellipse cx="38" cy="37" rx="8" ry="6"/></g>`,
  sleep: `${line('M8 30H24L8 48H24', 5)}${line('M32 8H50L32 27H50', 6)}`,
  soul: `<path d="M12 46Q4 10 28 8Q52 10 44 40Q38 34 34 44Q28 34 24 46Q18 38 12 46Z" fill="#fff" stroke="${INK}" stroke-width="4"/>${line('M22 22l5 5m0 -5l-5 5M33 22l5 5m0 -5l-5 5', 3)}`,
  glints: `<g fill="#ffd84a" stroke="${INK}" stroke-width="3" stroke-linejoin="round"><path d="${glint(22, 24, 22)}"/><path d="${glint(47, 46, 11)}"/></g>`,
  hearts: `<g fill="#ff5f93" stroke="${INK}" stroke-width="1.8">${heart(20, 24, 1.6)}${heart(46, 44, 0.9)}</g>`,
  burst: line('M12 46L4 32M22 36L16 10M36 34L42 8', 7),
} satisfies Record<string, string>;

type Backdrop = keyof typeof BACKDROPS;
type Mark = keyof typeof MARKS;

/** Faces that are missing keep the plain dots. Focus lines are kept for shock, where they work. */
export const MOODS: Partial<Record<Face, { backdrop?: Backdrop; mark?: Mark }>> = {
  happy: { backdrop: 'sparkle' }, star: { backdrop: 'sparkle', mark: 'glints' }, drool: { backdrop: 'sparkle', mark: 'glints' },
  smitten: { backdrop: 'hearts', mark: 'hearts' }, tender: { backdrop: 'bubbles' }, moved: { backdrop: 'bubbles' },
  flustered: { backdrop: 'bubbles', mark: 'steam' }, shy: { mark: 'steam' },
  laugh: { mark: 'burst' }, wink: { mark: 'note' }, curious: { mark: 'ask' }, pout: { mark: 'vein' }, sulk: { mark: 'vein' },
  worried: { mark: 'sweat' }, speechless: { mark: 'dots' }, sleepy: { mark: 'sleep' }, yawn: { mark: 'sleep' },
  hug: { backdrop: 'hearts', mark: 'hearts' }, nuzzle: { backdrop: 'hearts' },
  petrified: { backdrop: 'gloom', mark: 'soul' }, waterfall: { backdrop: 'gloom' }, dizzy: { backdrop: 'swirl' },
  scheming: { backdrop: 'dark' }, surprised: { backdrop: 'focus' },
};

export function backdropSvg(face: Face): string {
  const kind = MOODS[face]?.backdrop;
  if (!kind) return '';
  const dusk = kind === 'gloom' ? '<linearGradient id="fxDusk" x2="0" y2="1"><stop stop-color="#4a5590" stop-opacity=".75"/><stop offset="1" stop-color="#4a5590" stop-opacity=".08"/></linearGradient>' : '';
  return `<svg class="backdrop fx-${kind}" viewBox="0 0 360 220" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${dusk}${BACKDROPS[kind]()}</svg>`;
}

export function markSvg(face: Face): string {
  const kind = MOODS[face]?.mark;
  return kind ? `<svg class="mark mark-${kind}" viewBox="0 0 56 56" aria-hidden="true">${MARKS[kind]}</svg>` : '';
}

export type Voice = 'plain' | 'shout' | 'whisper' | 'shaky';

const SHOUTING: readonly Face[] = ['surprised', 'angry', 'petrified'];
const WHISPERING: readonly Face[] = ['shy', 'flustered', 'speechless'];
const SHAKY: readonly Face[] = ['worried', 'dizzy', 'waterfall', 'moved', 'yawn'];

export function voiceOf(text: string, face: Face): Voice {
  if (/偷偷|小聲|噓/.test(text)) return 'whisper';
  if (SHOUTING.includes(face) || /[！!]{2,}|[？?][！!]|[！!][？?]/.test(text)) return 'shout';
  if (WHISPERING.includes(face)) return 'whisper';
  return SHAKY.includes(face) ? 'shaky' : 'plain';
}

/** Points around the ellipse; `radius` bends it into spikes or ripples. */
const ring = (count: number, radius: (i: number) => number) => Array.from({ length: count }, (_, i) => {
  const a = (i / count) * Math.PI * 2;
  return `${(50 + Math.cos(a) * radius(i)).toFixed(1)} ${(50 + Math.sin(a) * radius(i)).toFixed(1)}`;
});

export function balloonSvg(voice: Voice): string {
  const shapes = {
    plain: '<ellipse cx="50" cy="50" rx="50" ry="50"/>',
    whisper: '<ellipse cx="50" cy="50" rx="50" ry="50" stroke-dasharray="7 7"/>',
    shaky: `<path d="M${ring(96, (i) => 50 + Math.sin(i * 0.93) * 1.7).join('L')}Z"/>`,
    shout: `<path stroke-linejoin="miter" d="M${ring(44, (i) => (i % 2 ? 48.5 : 54 + ((i * 7) % 5))).join('L')}Z"/>`,
  };
  const dash = voice === 'whisper' ? ' stroke-dasharray="7 7"' : '';
  return `<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
<path class="tail" d="M12 66L-16 84L30 86Z"${dash}/>${shapes[voice]}<path class="mend" d="M12 64L-11 82L34 82Z"/></svg>`;
}
