import { inferAffect, type AffectEmotion } from '../stage/affect.js';

/**
 * Every look she has, as raw model parameters. The live canvas and the stills in older
 * panels both come from this table: after changing a pose run `node scripts/render-faces.mjs`.
 */
export type Pose = Readonly<Record<string, number>>;

const eyes = (open: number): Pose => ({ ParamEyeLOpen: open, ParamEyeROpen: open });
const brows = (y: number, angle = 0, form = 0): Pose => ({
  ParamBrowLY: y, ParamBrowRY: y, ParamBrowLAngle: angle, ParamBrowRAngle: angle, ParamBrowLForm: form, ParamBrowRForm: form,
});
/** Puts the cup away so a drawn face with its own arms can take over. */
const REDRAWN: Pose = { Param10: 1, Param13: 1 };

export const CHAT_POSES = {
  calm: {},
  aside: { ParamAngleX: -20, ParamAngleZ: -4, ParamEyeBallX: -0.9, ParamEyeBallY: 0.3, ...eyes(0.85) },
  happy: { Param10: 1, Param11: 1, Param25: 0.6, ParamAngleZ: 5, ParamAngleY: 6 },
  laugh: { ...eyes(0), ParamEyeLSmile: 1, ParamEyeRSmile: 1, ParamMouthForm: 1, ParamMouthOpenY: 1, ParamAngleY: 14, ParamAngleZ: 4, ParamBodyAngleY: 8, Param25: 0.6 },
  wink: { ParamEyeLOpen: 1, ParamEyeROpen: 0, ParamEyeRSmile: 1, ParamMouthForm: 1, ParamMouthOpenY: 0.7, ParamAngleZ: -12, Param25: 0.6 },
  tender: { ...eyes(0.12), ParamMouthForm: 1, ParamMouthOpenY: 0.25, ParamAngleZ: 5 },
  shy: { ...eyes(0.5), ...brows(0.2, 0, -1), ParamEyeBallX: -1, ParamEyeBallY: -0.6, ParamMouthForm: -0.4, ParamAngleX: 20, ParamAngleY: -16, ParamAngleZ: 11, Param32: 1 },
  curious: { ...brows(0.5), ParamAngleZ: -15, ParamAngleY: 6, ParamEyeBallX: 0.35, ParamMouthForm: 0.65, ParamMouthOpenY: 0.14 },
  teasing: { ...eyes(0.6), ParamAngleZ: -10, ParamBrowLAngle: -0.45, ParamBrowRAngle: 0.35, ParamMouthForm: 0.85, ParamEyeBallX: 0.5 },
  sulk: { ...eyes(0.7), ...brows(-1, -1), ParamMouthForm: -1, ParamAngleX: -26, ParamAngleZ: 5, ParamEyeBallX: 1 },
  worried: { ...eyes(0.9), ...brows(0.3, 0, -1), ParamMouthForm: -0.8, ParamEyeBallX: -1, ParamAngleX: -8, ParamAngleY: -5, Param32: 1 },
  sleepy: { ...eyes(0.42), ...brows(-0.25), ParamAngleY: -8, ParamAngleZ: 8, ParamMouthForm: 0.45 },
  yawn: { ...eyes(0), ParamMouthForm: -0.4, ParamMouthOpenY: 1, ParamAngleY: 18, ParamAngleZ: -8 },
  surprised: { ...REDRAWN, Param26: 1, Param34: 1, Param28: 1, Param53: 1, Param25: 0.6, Param32: 1 },
  sad: { ...REDRAWN, Param23: 1, Param34: 1, Param25: 0.8, ParamAngleY: -12, ParamAngleZ: 8 },
  angry: { ...REDRAWN, Param27: 1, Param28: 1, Param53: 1, Param25: 1 },
  objection: { ...REDRAWN, Param24: 1, Param28: 1, Param25: 0.8, Param33: 1, Param34: 1 },
} satisfies Record<string, Pose>;

export type Face = keyof typeof CHAT_POSES;
export const FACES = Object.keys(CHAT_POSES) as Face[];

export const FACE_LABELS: Record<Face, string> = {
  calm: '平常', aside: '看旁邊', happy: '眼睛發亮', laugh: '大笑', wink: '眨眼', tender: '溫柔', shy: '害羞',
  curious: '好奇', teasing: '壞笑', sulk: '不服氣', worried: '心虛', sleepy: '想睡', yawn: '打哈欠',
  surprised: '嚇到', sad: '大哭', angry: '生氣', objection: '異議！',
};

/** Props belong to her gaming room. They never appear in the chat. */
export const ROOM_PROPS = {
  desk: { Param4: 1 },
  mic: { Param: 1 },
  keyboard: { ...REDRAWN, Param22: 1, Param28: 1, Param14: 1, Param25: 0.6, Param33: 1, Param53: 1 },
} satisfies Record<string, Pose>;

const FACE_BY_EMOTION: Record<AffectEmotion, Face> = {
  happy: 'happy', relaxed: 'tender', curious: 'curious', shy: 'shy', tender: 'tender',
  surprised: 'surprised', teasing: 'teasing', sleepy: 'sleepy', neutral: 'calm',
};

/** Checked before the general emotion rules; the first match wins. */
const LINES: ReadonlyArray<readonly [Face, RegExp]> = [
  ['objection', /異議|我(強烈)?反對|我不同意|不是這樣(吧|好嗎)/],
  ['angry', /氣死|可惡|太過分|真的會生氣|我(要)?生氣了/],
  ['sad', /嗚嗚|嗚…|QAQ|我(都)?(好|快|有點)?(想哭|難過)|要哭了/i],
  ['laugh', /哈哈|笑死|噗/],
  ['yawn', /哈欠|哈啊|我(也)?(好|有點|快)?(睏|想睡)/],
  ['sulk', /^哼|不理你|隨便你|小氣|不公平|才不要|才沒有/],
  ['worried', /慘了|糟了|糟糕|尷尬|^呃|心虛|對不起|抱歉/],
  ['shy', /幹嘛突然|討厭啦|臉紅|害羞/],
  ['wink', /秘密|偷偷|交給我|包在我|放心啦|別跟別人說/],
];

export function faceFor(text: string): Face {
  const line = text.trim();
  for (const [face, rule] of LINES) if (rule.test(line)) return face;
  return FACE_BY_EMOTION[inferAffect({ replyText: line }).emotion];
}

const BIG: Partial<Record<Face, Face>> = { objection: 'sulk', angry: 'sulk', sad: 'worried' };
const BIG_FACE_GAP = 8;

/** Big faces are only funny when rare, and two plain panels in a row should not look the same. */
export function castFaces(texts: readonly string[]): Face[] {
  let sinceBig = BIG_FACE_GAP;
  let previous: Face | null = null;
  return texts.map((text) => {
    let face = faceFor(text);
    const milder = BIG[face];
    if (milder && sinceBig < BIG_FACE_GAP) face = milder;
    sinceBig = face in BIG ? 1 : sinceBig + 1;
    if (face === 'calm' && previous === 'calm') face = 'aside';
    previous = face;
    return face;
  });
}
