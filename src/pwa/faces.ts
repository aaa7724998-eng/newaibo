import { DRAWN, drawn } from './drawn-faces.js';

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

/** Clears her own eyes away for a drawing of ours; the cup and the mouth stay. */
const BARE: Pose = { Param10: 1 };

export const CHAT_POSES = {
  calm: {},
  aside: { ParamAngleX: -20, ParamAngleZ: -4, ParamEyeBallX: -0.9, ParamEyeBallY: 0.3, ...eyes(0.85) },
  happy: { Param10: 1, Param11: 1, Param25: 0.6, ParamAngleZ: 5, ParamAngleY: 6 },
  laugh: { ...eyes(0), ParamEyeLSmile: 1, ParamEyeRSmile: 1, ParamMouthForm: 1, ParamMouthOpenY: 1, ParamAngleY: 14, ParamAngleZ: 4, ParamBodyAngleY: 8, Param25: 0.6 },
  wink: { ParamEyeLOpen: 1, ParamEyeROpen: 0, ParamEyeRSmile: 1, ParamMouthForm: 1, ParamMouthOpenY: 0.7, ParamAngleZ: -12, Param25: 0.6 },
  tender: { ...eyes(0.12), ParamMouthForm: 1, ParamMouthOpenY: 0.25, ParamAngleZ: 5 },
  shy: { ...eyes(0.5), ...brows(0.2, 0, -1), ParamEyeBallX: -1, ParamEyeBallY: -0.6, ParamMouthForm: -0.4, ParamAngleX: 20, ParamAngleY: -16, ParamAngleZ: 11, Param32: 1, [DRAWN]: drawn('blush') },
  curious: { ...brows(0.5), ParamAngleZ: -15, ParamAngleY: 6, ParamEyeBallX: 0.35, ParamMouthForm: 0.65, ParamMouthOpenY: 0.14 },
  teasing: { ...eyes(0.6), ParamAngleZ: -10, ParamBrowLAngle: -0.45, ParamBrowRAngle: 0.35, ParamMouthForm: 0.85, ParamEyeBallX: 0.5 },
  sulk: { ...eyes(0.7), ...brows(-1, -1), ParamMouthForm: -1, ParamAngleX: -26, ParamAngleZ: 5, ParamEyeBallX: 1 },
  worried: { ...eyes(0.9), ...brows(0.3, 0, -1), ParamMouthForm: -0.8, ParamEyeBallX: -1, ParamAngleX: -8, ParamAngleY: -5, Param32: 1 },
  sleepy: { ...eyes(0.42), ...brows(-0.25), ParamAngleY: -8, ParamAngleZ: 8, ParamMouthForm: 0.45 },
  yawn: { ...eyes(0), ParamMouthForm: -0.4, ParamMouthOpenY: 1, ParamAngleY: 18, ParamAngleZ: -8 },
  star: { ...BARE, [DRAWN]: drawn('star'), ParamMouthForm: 1, ParamMouthOpenY: 0.75, ParamAngleX: -5, ParamAngleY: 6, ParamAngleZ: 4, Param25: 0.6 },
  smitten: { ...BARE, [DRAWN]: drawn('heart'), ParamMouthForm: 1, ParamMouthOpenY: 0.5, ParamAngleX: -4, ParamAngleZ: -7, Param25: 0.6 },
  flustered: { ...BARE, [DRAWN]: drawn('squeeze'), ...brows(0.3, 0, -1), ParamMouthForm: -0.7, ParamMouthOpenY: 0.2, ParamAngleX: -8, ParamAngleY: -12, ParamAngleZ: 8, Param32: 1 },
  dizzy: { ...BARE, [DRAWN]: drawn('dizzy'), Param28: 1, ParamAngleX: -5, ParamAngleZ: 11, ParamAngleY: -4, Param32: 1 },
  pout: { ...BARE, [DRAWN]: drawn('pout'), ...brows(-0.6, -1), ParamMouthForm: -1, ParamAngleX: -12, ParamAngleZ: -5 },
  moved: { ...BARE, [DRAWN]: drawn('moved'), ...brows(0.6, 0, -1), ParamMouthForm: -0.5, ParamAngleX: -5, ParamAngleY: -4, ParamAngleZ: 4 },
  speechless: { ...BARE, [DRAWN]: drawn('speechless'), Param28: 1, ParamAngleX: -8, ParamAngleZ: -3, Param32: 1 },
  petrified: { ...BARE, [DRAWN]: drawn('petrified'), Param28: 1, ParamAngleX: -5 },
  waterfall: { ...BARE, [DRAWN]: drawn('waterfall'), ...brows(0.6, 0, -1), ParamMouthForm: -1, ParamMouthOpenY: 0.6, ParamAngleX: -5, ParamAngleY: 8, ParamAngleZ: 5 },
  drool: { ...BARE, [DRAWN]: drawn('drool'), ParamMouthForm: 1, ParamMouthOpenY: 0.5, ParamAngleX: -5, ParamAngleY: 4, ParamAngleZ: 6, Param25: 0.6 },
  scheming: { ...BARE, [DRAWN]: drawn('scheming'), ParamMouthForm: 1, ParamMouthOpenY: 0.35, ParamAngleX: -6, ParamAngleY: -12, ParamAngleZ: -8 },
  hug: { ...REDRAWN, Param34: 1, [DRAWN]: drawn('bliss'), ParamMouthForm: 1, ParamMouthOpenY: 0.7, ParamAngleX: -4, ParamAngleY: -4, ParamAngleZ: 6, Param25: 0.6 },
  nuzzle: { ...BARE, [DRAWN]: drawn('bliss'), ParamMouthForm: 1, ParamMouthOpenY: 0.15, ParamAngleX: -6, ParamAngleZ: -16, Param25: 0.6 },
  rest: { ...REDRAWN, Param10: 0, Param34: 1, ...eyes(0.6), ParamAngleX: -6, ParamAngleZ: -11, ParamEyeBallX: 0.3, ParamMouthForm: 0.4 },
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
  star: '星星眼', smitten: '愛心眼', flustered: '害羞到閉眼', dizzy: '頭暈', pout: '鼓臉頰', moved: '眼眶含淚',
  speechless: '傻眼', petrified: '石化', waterfall: '瀑布淚', drool: '流口水', scheming: '打壞主意', hug: '抱抱', nuzzle: '蹭蹭', rest: '托腮',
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
  ['yawn', 1.3, /補眠|睡到|賴床|天荒地老/],
  ['sleepy', 1.1, /大半夜|深夜|這麼晚|放空|發呆|晚安|早點睡/],
  ['sulk', 2.6, /不理你|隨便你[。！]?$|才沒有/],
  ['pout', 2.6, /^哼|小氣|不公平|才不要|不管啦|偏心|人家(也|才|只)/],
  ['pout', 2.4, /^厚|藉口|敷衍|賴皮|不准|說話不算話|你(還|又)不信|又(偷偷|亂)?動我|(唸|等|講)(了)?多久/],
  ['pout', 1.6, /官方說詞|你總不能|別想(逃|賴)|偷偷(幫我|把我|換)/],
  ['star', 2, /(好|超|我也)想(去|看|玩|要)|帶我去|迫不及待|一定要去|超期待/],
  ['smitten', 3, /(最|好|超)喜歡你|愛你|心動/],
  ['flustered', 2.8, /幹嘛突然|(不要|別)(這樣|亂)說|融化|羞死/],
  ['dizzy', 2.8, /頭(好|有點)?暈|聽不懂|搞混|搞糊塗|太複雜|當機|轉不過來/],
  ['moved', 2.6, /感動|對我(真|這麼|太)好|你(還|居然|竟然){0,2}記得/],
  ['speechless', 2.6, /傻眼|無言|懶得(理|說)|你認真(的)?[嗎？?]|^(\.{3,}|…+)/],
  ['petrified', 3, /石化|完蛋|晴天霹靂|腦袋一片空白|(整個人|我)(都)?愣住/],
  ['waterfall', 2.6, /好慘|好可憐|沒有了啦|賣完|太虐|心好痛|錯過了/],
  ['drool', 2.4, /流口水|(聽起來|看起來|聞起來|好像)(很|超|好)?(好吃|香)|肚子(在)?叫|嘴饞|想吃/],
  ['scheming', 2.6, /嘿嘿|呵呵|計畫通|等著瞧|壞主意|整(他|她|你)一下/],
  ['worried', 2.6, /慘了|糟了|糟糕|尷尬|^呃|心虛|對不起|抱歉/],
  ['worried', 1.3, /好累|沒辦法.{0,6}(放鬆|睡|休息)|還好嗎|擔心|肚子餓|會不會太|警鈴/],
  ['surprised', 2.4, /真的假的|蛤|(?<![\u4e00-\u9fff])天啊|不會吧|嚇|？！|！？|!{2,}/],
  ['surprised', 1.2, /竟然/],
  ['surprised', 1.4, /^[^，,]{0,6}(\d|就放假|這麼多|這麼快)[^，,]{0,6}[？?]$/],
  ['happy', 1.5, /太棒|太好了|羨慕|萬歲|好耶|超讚|期待|開心|好吃|超香|吃爆|可愛|喜歡/],
  ['happy', 1.6, /也太(好|爽|幸福)|福利|隨時(歡迎|奉陪)|^(早安|歡迎回來|你回來)/],
  ['shy', 2.4, /討厭啦|臉紅|害羞|嘴巴(真|這麼|很)甜/],
  ['shy', 1.4, /稱讚|謝謝你|想跟我|跟你.{0,6}(一起|聊)/],
  ['teasing', 1.5, /被.{0,3}抓到|偷跑|偷懶|太認真|也太.{1,6}了吧|少來|嘴硬|隨便你.|影響我們|小心被|你也太/],
  ['teasing', 2, /想得美|老實招來|該不會|游手好閒|懶得動|算盤|納涼|躺平當|打瞌睡|懷疑自己|免費(秘書|勞工)|騙不了我/],
  ['scheming', 2.4, /這可是你說的|(絕對|才)不會?(跟你)?客氣|不客氣地/],
  ['wink', 1.7, /認真(記|當)|(都|好好的?)記(在|著|得)|這次總算|生活品味|考不倒我|我就知道/],
  ['wink', 2.4, /秘密|交給我|包在我|放心啦|別跟別人說/],
  ['wink', 1.4, /約定|奉陪|磁場|默契|驕傲|考慮(看看|一下)?(啦|喔)|當然/],
  ['tender', 1.3, /辛苦|陪你|休息|打起精神|別太累|慢慢來|沒關係|我在|安心|舒服|玄米茶/],
  ['tender', 1.6, /小心(燙|感冒|著涼|點)|趁熱|記得(帶|吃|喝|穿|休息)|別(淋濕|著涼|餓著|硬撐)|快去(弄|吃|睡|休息)/],
  ['curious', 1, /[？?]$/],
  ['curious', 1.2, /^(欸|咦|嗯|喔)[？?]/],
  ['curious', 0.5, /好奇|為什麼|怎麼樣|然後呢|後來|打算/],
  ['aside', 0.9, /還好|算是|反正|好像|不是那種|腦中/],
];

/** What she falls back on when nothing stands out: still her, just not a frozen picture. */
const PLAIN: ReadonlyArray<readonly [Face, number]> = [['calm', 0.7], ['aside', 0.5], ['tender', 0.3], ['teasing', 0.2], ['sleepy', 0.1]];

/** When the fitting face was just used, one from the same mood fits better than a blank one. */
const KIN: Partial<Record<Face, Face>> = {
  teasing: 'wink', scheming: 'teasing', wink: 'teasing', pout: 'sulk', sulk: 'pout', star: 'happy', happy: 'star', drool: 'star',
  yawn: 'sleepy', laugh: 'happy', shy: 'flustered', flustered: 'shy', curious: 'aside', moved: 'tender', speechless: 'aside',
};
const KIN_SHARE = 0.6;

const BIG: Partial<Record<Face, Face>> = { objection: 'sulk', angry: 'pout', sad: 'worried', smitten: 'tender' };
const BIG_FACE_GAP = 8;
/** How much a face loses for having just been used, newest first. */
const JUST_USED = [1.7, 0.8, 0.5, 0.25];

function scoreFaces(line: string): Map<Face, number> {
  const scores = new Map<Face, number>(PLAIN);
  const add = (face: Face, weight: number) => scores.set(face, (scores.get(face) ?? 0) + weight);
  for (const [face, weight, rule] of HINTS) {
    if (!rule.test(line)) continue;
    add(face, weight);
    const kin = KIN[face];
    if (kin) add(kin, weight * KIN_SHARE);
  }
  return scores;
}

/** Big faces are only funny when rare, and the same face should not come back right away. */
export function castFaces(texts: readonly string[], given: ReadonlyMap<number, Face> = new Map()): Face[] {
  const cast: Face[] = [];
  for (const [index, text] of texts.entries()) {
    const known = given.get(index); // What she is doing decides; the words only fill in the rest.
    if (known) { cast.push(known); continue; }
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
