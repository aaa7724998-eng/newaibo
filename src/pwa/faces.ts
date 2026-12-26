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

/**
 * How she talks, and the face that goes with it. Every rule that matches adds to its face.
 * 2 and up means the words leave little doubt; around 1 is a hint that gives way for variety.
 */
const HINTS: ReadonlyArray<readonly [Face, number, RegExp]> = [
  ['objection', 3.5, /異議|我(強烈)?反對|我不同意|不是這樣(吧|好嗎)/],
  ['angry', 3.5, /氣死|可惡|太過分|真的會生氣|我(要)?生氣了/],
  ['sad', 3.5, /嗚嗚|嗚…|QAQ|我(都)?(好|快|有點)?(想哭|難過)|要哭了/i],
  ['laugh', 2.6, /哈哈|笑死|噗/],
  ['laugh', 1.5, /好笑|太扯|笑出來/],
  ['yawn', 2.6, /哈欠|哈啊|我(也)?(好|有點|快)?(睏|想睡)/],
  ['yawn', 1.3, /補眠|睡到|躺平|賴床|天荒地老/],
  ['sleepy', 1.1, /大半夜|深夜|這麼晚|放空|發呆|晚安|早點睡/],
  ['sulk', 2.6, /^哼|不理你|隨便你[。！]?$|小氣|不公平|才不要|才沒有/],
  ['worried', 2.6, /慘了|糟了|糟糕|尷尬|^呃|心虛|對不起|抱歉/],
  ['worried', 1.3, /好累|沒辦法.{0,6}(放鬆|睡|休息)|還好嗎|擔心|肚子餓|會不會太|警鈴/],
  ['surprised', 2.4, /真的假的|蛤|天啊|竟然|不會吧|嚇|？！|！？|!{2,}/],
  ['surprised', 1.4, /^[^，,]{0,6}(\d|就放假|這麼多|這麼快)[^，,]{0,6}[？?]$/],
  ['happy', 1.5, /太棒|太好了|羨慕|萬歲|好耶|超讚|期待|開心|好吃|超香|吃爆|可愛|喜歡/],
  ['shy', 2.4, /幹嘛突然|討厭啦|臉紅|害羞/],
  ['shy', 1.4, /稱讚|謝謝你|想跟我|跟你.{0,6}(一起|聊)/],
  ['teasing', 1.5, /被.{0,3}抓到|偷跑|偷懶|太認真|也太.{1,6}了吧|少來|嘴硬|隨便你.|影響我們|小心被|你也太/],
  ['wink', 2.4, /秘密|交給我|包在我|放心啦|別跟別人說/],
  ['wink', 1.4, /約定|奉陪|磁場|默契|驕傲|考慮(看看|一下)?(啦|喔)|當然/],
  ['tender', 1.3, /辛苦|陪你|休息|打起精神|別太累|慢慢來|沒關係|我在|安心|舒服|玄米茶/],
  ['curious', 1, /[？?]$/],
  ['curious', 0.5, /好奇|為什麼|怎麼樣|然後呢|後來|打算/],
  ['aside', 0.9, /還好|算是|反正|好像|不是那種|腦中/],
];

/** What she falls back on when nothing stands out: still her, just not a frozen picture. */
const PLAIN: ReadonlyArray<readonly [Face, number]> = [['calm', 0.7], ['aside', 0.5], ['tender', 0.3], ['teasing', 0.2], ['sleepy', 0.1]];

const BIG: Partial<Record<Face, Face>> = { objection: 'sulk', angry: 'sulk', sad: 'worried' };
const BIG_FACE_GAP = 8;
/** How much a face loses for having just been used, newest first. */
const JUST_USED = [1.7, 0.8, 0.5, 0.25];

function scoreFaces(line: string): Map<Face, number> {
  const scores = new Map<Face, number>(PLAIN);
  for (const [face, weight, rule] of HINTS) if (rule.test(line)) scores.set(face, (scores.get(face) ?? 0) + weight);
  return scores;
}

/** Big faces are only funny when rare, and the same face should not come back right away. */
export function castFaces(texts: readonly string[]): Face[] {
  const cast: Face[] = [];
  for (const text of texts) {
    const scores = scoreFaces(text.trim());
    for (const face of Object.keys(BIG) as Face[]) {
      const milder = BIG[face];
      if (!milder || !scores.has(face) || !cast.slice(-(BIG_FACE_GAP - 1)).some((f) => f in BIG)) continue;
      scores.set(milder, (scores.get(milder) ?? 0) + 2);
      scores.delete(face);
    }
    JUST_USED.forEach((cost, ago) => {
      const used = cast[cast.length - 1 - ago];
      if (used && scores.has(used)) scores.set(used, (scores.get(used) ?? 0) - cost);
    });
    cast.push([...scores].reduce((best, next) => (next[1] > best[1] ? next : best))[0]);
  }
  return cast;
}

export function faceFor(text: string): Face {
  return castFaces([text])[0];
}
