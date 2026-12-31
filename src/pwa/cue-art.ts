import type { ActionCue } from './actions.js';
import type { Face } from './faces.js';
import type { ActName } from './performer.js';

/** How a cue such as （抱抱） is drawn. A cue that is missing here keeps its word in the balloon. */
export interface CueArt {
  face: Face;
  /** Brings the camera right up to her. */
  near?: boolean;
  /** Extra line art: on the panel, tied to her figure, or reaching up into the panel above. */
  arms?: 'hug' | 'cheek' | 'poke' | 'knock' | 'pat';
  /** Hand-lettered sound, as manga has it. */
  sound?: string;
  act?: ActName;
}

export const CUE_ART: Partial<Record<ActionCue, CueArt>> = {
  抱抱: { face: 'hug', near: true, arms: 'hug' },
  蹭蹭: { face: 'nuzzle', near: true, sound: '蹭蹭', act: 'nuzzle' },
  靠過來: { face: 'curious', near: true },
  戳戳: { face: 'teasing', arms: 'poke', sound: '戳' },
  敲敲: { face: 'pout', arms: 'knock', sound: '叩叩' },
  拍拍: { face: 'tender', arms: 'pat', sound: '拍拍' },
  托腮: { face: 'rest', arms: 'cheek' },
  打哈欠: { face: 'yawn', act: 'yawn' },
  笑: { face: 'laugh' },
  哼: { face: 'pout' },
  嚇一跳: { face: 'surprised' },
};

const INK = '#17151a';
const SKIN = '#fcf1ee';
const SLEEVE = '#4c484f';
const CUFF = '#37343a';
const LINING = '#a6a2e2';

const limb = (d: string, width: number, color: string, edge = 9) =>
  `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${width + edge}" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
const shape = (d: string, fill: string, width = 4.5) =>
  `<path d="${d}" fill="${fill}" stroke="${INK}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"/>`;
const crease = (d: string, width = 3) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${width}" stroke-linecap="round"/>`;

const REACHING_SLEEVE = `${shape('M18 200L25 106Q45 96 66 106L76 200Z', SLEEVE)}${shape('M22 118L25 98Q45 88 66 98L69 118Q45 108 22 118Z', CUFF)}`;
const FIST = 'M23 76Q17 52 29 46Q36 38 45 43Q54 37 61 46Q71 50 69 74Q67 97 45 98Q25 97 23 76Z';

const huggingArm = `${limb('M150 96Q122 80 92 88', 34, SLEEVE)}${limb('M88 88L82 94', 38, LINING)}
${shape('M46 92Q44 74 62 74H96Q112 78 110 98Q108 118 98 116Q92 114 91 108Q88 122 80 120Q73 118 73 110Q68 120 61 116Q55 113 56 106Q48 106 46 92Z', SKIN)}${crease('M91 108V97M73 110V98M57 106V97')}`;

const ARMS = {
  hug: { box: '0 0 360 124', art: `${huggingArm}<g transform="translate(360 0) scale(-1 1)">${huggingArm}</g>` },
  // Same frame as her stills, so the hand stays under her chin at every size.
  cheek: {
    box: '0 0 1260 900',
    art: `${limb('M372 720Q380 600 452 497', 74, SLEEVE, 14)}${limb('M442 513L460 487', 80, CUFF, 14)}
<g transform="translate(-20 35)">${shape('M452 440Q440 396 462 366Q470 340 486 350Q494 330 510 346Q526 336 532 360Q552 372 544 396Q590 392 590 412Q586 430 548 430Q528 470 486 470Q460 466 452 440Z', SKIN, 7)}${crease('M486 350Q482 372 488 388M510 346Q506 368 510 384', 5)}</g>`,
  },
  // Seen from the side: the index finger at one edge, thumb across, the rest folded away.
  poke: {
    box: '0 0 90 200',
    art: `<g transform="rotate(16 45 200)">${REACHING_SLEEVE}${shape('M24 78L22 28Q21 15 30 14Q39 14 40 27L42 52Q52 44 60 50Q70 49 70 60Q78 64 74 76Q72 98 47 100Q27 100 24 78Z', SKIN)}
${crease('M42 52L43 64M58 51Q62 57 58 64M70 61Q72 68 66 72')}${shape('M26 82Q30 68 42 70L58 74Q66 78 60 85Q50 88 42 84', SKIN, 3.4)}</g>`,
  },
  knock: { box: '0 0 90 200', art: `${REACHING_SLEEVE}${shape(FIST, SKIN)}${crease('M32 48V63M45 44V62M58 47V63M27 78Q42 86 56 74')}` },
  pat: {
    box: '0 0 90 200',
    art: `${REACHING_SLEEVE}${limb('M27 80L12 62', 12, SKIN, 8)}${limb('M30 62L24 32', 12, SKIN, 8)}${limb('M40 58L38 22', 12, SKIN, 8)}${limb('M51 58L54 23', 12, SKIN, 8)}${limb('M61 64L69 36', 12, SKIN, 8)}
<path d="M22 70Q22 58 45 58Q68 58 68 72Q68 98 45 99Q24 97 22 70Z" fill="${SKIN}"/>${crease('M20 84Q26 98 45 99Q66 98 68 76', 4.5)}`,
  },
} satisfies Record<NonNullable<CueArt['arms']>, { box: string; art: string }>;

export function armsSvg(arms: NonNullable<CueArt['arms']>): string {
  const { box, art } = ARMS[arms];
  return `<svg class="arms arms-${arms}" viewBox="${box}" aria-hidden="true">${art}</svg>`;
}

/** These come from behind her, out of her own panel, and touch whatever is above it. */
export const reachesUp = (art: CueArt | undefined): boolean => art?.arms === 'poke' || art?.arms === 'knock' || art?.arms === 'pat';
