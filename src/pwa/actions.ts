/**
 * What she does while she talks, as one short cue from a fixed list at the start of a reply: （抱抱）好啦。
 * The words stay in the balloon; acting it out belongs to the drawings, which can rely on this list.
 */
const RULES = [
  ['抱抱', /抱(著|緊|住|你|抱)|環住|張開雙臂|埋進|拉進/],
  ['蹭蹭', /蹭/],
  ['摸摸頭', /摸.{0,3}頭|拍.{0,5}頭|順毛/],
  ['打哈欠', /哈欠|睏/],
  ['伸懶腰', /懶腰/],
  ['揉眼睛', /揉.{0,3}眼/],
  ['躺下', /躺|爬上床|蓋.{0,3}被|鑽進被/],
  ['喝一口', /喝(一|了|口)|咬著吸管|啜/],
  ['敲敲', /敲|搥|踢/],
  ['戳戳', /戳|碰了?你|手肘/],
  ['拍拍', /拍拍|拍了拍|拍你/],
  ['揮手', /揮/],
  ['翻白眼', /白眼|瞪|斜眼/],
  ['嚇一跳', /下巴.{0,4}掉|跳起來|猛地|嚇|差點/],
  ['嘆氣', /嘆|歎/],
  ['托腮', /托(著|腮)|歪頭|歪著頭/],
  ['笑', /笑/],
  ['哼', /哼/],
  ['點頭', /點.{0,2}頭/],
  ['靠過來', /靠|湊|探出頭|跳到你|晃到你/],
] as const satisfies ReadonlyArray<readonly [string, RegExp]>;

export type ActionCue = (typeof RULES)[number][0];
export const ACTION_CUES: readonly ActionCue[] = RULES.map(([cue]) => cue);

/** Only brackets standing on their own are stage directions; 1/2（週六） is part of the sentence. */
const STAGE_RE = /(^|[\n。！？!?～~…）\s])[（(]([^（）()\n]{1,80})[）)]/g;

export function actionOf(text: string): ActionCue | null {
  const cue = /^（([^（）]{1,4})）/.exec(text)?.[1];
  return ACTION_CUES.find((c) => c === cue) ?? null;
}

/** Long stage directions become a single cue; everything she says out loud is kept word for word. */
export function condenseActions(reply: string): string {
  const seen: string[] = [];
  let spoken = reply;
  // Neighbouring brackets share a boundary, so go over the text until none are left.
  for (let before = ''; before !== spoken;) {
    before = spoken;
    spoken = spoken.replace(STAGE_RE, (_all, lead: string, action: string) => { seen.push(action); return lead; });
  }
  if (seen.length === 0) return reply;
  spoken = spoken.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const cue = seen.map((a) => RULES.find(([, rule]) => rule.test(a))?.[0] ?? ACTION_CUES.find((c) => c === a)).find(Boolean);
  if (!cue) return spoken || reply;
  return `（${cue}）${spoken}`;
}
