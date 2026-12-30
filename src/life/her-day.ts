import type { LlmCaller } from '../core/llm.js';
import type { LlmRoleConfig } from '../core/types.js';
import { formatFact, parseFactLine, type LastingFact } from './facts.js';

/** One day of her own, thought up in the morning. It comes true hour by hour, so her answers agree with each other. */
export interface HerDay { date: string; parts: Record<string, string> }

export const HER_DAYS_KEY = 'newaibo.v1.her-days';
/** Each part of the day and the hour it begins. */
const PARTS: ReadonlyArray<readonly [string, number]> = [['早餐', 8], ['上午', 9], ['午餐', 12], ['下午', 13], ['晚餐', 18], ['晚上', 19]];
const TASTES = ['喜歡的東西', '最近迷上'];
const ASKED_RE = /你呢|(?<!謝謝|喂|餵|陪|帶)你.{0,6}(吃|喝|玩|看|聽|做|幹嘛|在忙|喜歡|討厭|過得|興趣|好嗎|無聊)/;

const isTaste = (f: LastingFact) => f.who === '我' && TASTES.includes(f.key);
const list = (day: HerDay | undefined, until = 24) =>
  PARTS.flatMap(([name, from]) => (day?.parts[name] && from <= until ? [`${name}${day.parts[name]}`] : []));

/** The same day for the phone's background worker, which reads the clock itself. */
export const herDayByHour = (days: HerDay[], date: string): Array<[number, string]> => {
  const day = days.find((d) => d.date === date);
  return PARTS.flatMap(([name, from]) => (day?.parts[name] ? [[from, `${name}${day.parts[name]}`] as [number, string]] : []));
};

export async function planHerDay(input: {
  date: string; days: HerDay[]; facts: LastingFact[]; notebook: string; now: number; llmConfig: LlmRoleConfig; caller: LlmCaller;
}): Promise<{ day: HerDay; tastes: LastingFact[] }> {
  const system = [
    '你是 Aibo，住在自己的電競房裡：兩個螢幕、一把軟椅、漫畫櫃、小冰箱和零食。替自己想好今天這一天，都是一個人在家的小事。',
    `- 每行一段，依序寫 ${PARTS.map(([p]) => p).join('、')}，格式「早餐｜起司蛋餅，邊緣煎得太焦」。每段 18 字內，寫具體的東西和一個小細節，有順利也有小失敗。`,
    '- 三餐跟前幾天換著吃；上午、下午、晚上做的事可以接續前幾天的進度，例如遊戲打到哪、漫畫看到第幾集。',
    `- 最後兩行寫「${TASTES[0]}｜」和「${TASTES[1]}｜」，各 30 字內。已經有的就照著延續，玩膩了才換。口味可以跟對方不同。`,
    '- 只寫你自己的事，只輸出這幾行。',
  ].join('\n');
  const before = input.days.map((d) => `${d.date}：${list(d).join('；')}`).join('\n');
  const tastes = input.facts.filter(isTaste).map(formatFact).join('\n');
  const user = `今天：${input.date}\n\n前幾天\n${before || '（還沒有）'}\n\n你的喜好\n${tastes || '（第一次想，選幾樣你真心喜歡的）'}\n\n你的筆記\n${input.notebook}`;
  const raw = await input.caller({ ...input.llmConfig, temperature: 1 }, [{ role: 'system', content: system }, { role: 'user', content: user }]);
  const read = (name: string, max: number) => new RegExp(`^[\\s\\-*]*${name}\\**\\s*[｜|：:]\\s*(.+)$`, 'm').exec(raw)?.[1].trim().slice(0, max);
  const parts = Object.fromEntries(PARTS.flatMap(([name]) => { const text = read(name, 26); return text ? [[name, text]] : []; }));
  if (Object.keys(parts).length < 3) throw new Error('Her day came back empty.');
  return { day: { date: input.date, parts }, tastes: TASTES.flatMap((key) => parseFactLine(`我・${key}：${read(key, 40) ?? ''}`, 'learned', input.now) ?? []) };
}

/** What she is up to; the whole story so far when the owner asks about her. */
export function describeHerDay(days: HerDay[], facts: LastingFact[], userText: string, today: string, hour: number): string {
  const soFar = list(days.find((d) => d.date === today), hour);
  const before = list(days.filter((d) => d.date < today).at(-1));
  if (!ASKED_RE.test(userText)) return soFar.length ? `你自己正在過的一天：${soFar.at(-1)}。` : '';
  const past = /昨/.test(userText) || soFar.length === 0 ? before : [];
  const tastes = facts.filter(isTaste).map((f) => `${f.key}是${f.value}`);
  const story = [past.length ? `昨天${past.join('；')}` : '', soFar.length ? `今天到現在${soFar.join('；')}` : '', ...tastes].filter(Boolean);
  return story.length ? `對方在問你的事，這些是你真的過的日子，挑一兩件講出細節和感想：${story.join('。')}。` : '';
}
