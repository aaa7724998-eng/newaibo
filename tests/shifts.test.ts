import { describe, expect, it } from 'vitest';
import { wornPhrases } from '../src/life/context.js';
import { applyShift, describeToday, formatFact, isShiftFact, parseFactLine, readShift } from '../src/life/facts.js';

const at = (m: number, d: number, h = 12) => new Date(2026, m - 1, d, h).getTime();
const read = (text: string, ms = at(3, 1)) => readShift(text, ms)?.facts.map(formatFact) ?? null;

describe('shifts are counted, not guessed', () => {
  it('works out the last day and the day off', () => {
    const four = ['對方・這次上班：3/1（週日） 到 3/4（週三）', '對方・下次放假：3/5（週四）'];
    for (const text of ['回來工作了，這次上四天', '連上4天QQ', '這次要上四天班']) expect(read(text)).toEqual(four);
    expect(read('明天開始上兩天')).toEqual(['對方・這次上班：3/2（週一） 到 3/3（週二）', '對方・下次放假：3/4（週三）']);
    expect(readShift('這次上四天', at(3, 1))).toMatchObject({ offAt: at(3, 5, 10), days: 4 });
    expect(read('這次上三天', at(12, 30))).toEqual(['對方・這次上班：12/30（週三） 到 1/1（週五）', '對方・下次放假：1/2（週六）']);
  });

  it('knows days off and when work starts again', () => {
    expect(read('明天開始休假，共兩天')).toEqual(['對方・下次放假：3/2（週一） 到 3/3（週二）', '對方・下次上班：3/4（週三）']);
    expect(read('今天放假')).toEqual(['對方・這次放假：3/1（週日）']);
  });

  it('stays out of it when nothing certain was said', () => {
    for (const text of ['你記得我什麼時候放假嗎', '這次上四天嗎', '上次上四天好累', '還要上三天', '明天沒有放假', '希望明天放假', '早上三天沒睡好', '我們聊了四天', '下次放假一起出門']) {
      expect(read(text), text).toBeNull();
    }
  });

  it('replaces the previous shift, but not dates the owner wrote that are still ahead', () => {
    const first = readShift('明天放假兩天', at(3, 1))!.facts;
    const job = parseFactLine('對方・工作：輪班', 'user', at(3, 1))!;
    const next = applyShift([job, ...first], readShift('這次上四天', at(3, 4))!.facts, at(3, 4));
    expect(next.map((f) => f.key)).toEqual(['工作', '這次上班', '下次放假']);
    expect(isShiftFact(job)).toBe(false);
    const own = parseFactLine('對方・下次放假：3/9', 'user', at(3, 4))!;
    expect(applyShift([own], readShift('這次上四天', at(3, 4))!.facts, at(3, 4)).filter((f) => f.key === '下次放假')).toEqual([own]);
    expect(applyShift([own], readShift('這次上四天', at(3, 12))!.facts, at(3, 12)).some((f) => f.value === '3/9')).toBe(false);
  });
});

describe('today', () => {
  const four = readShift('這次上四天', at(3, 1))!.facts;
  it('is said outright: working, off, or unknown', () => {
    expect(describeToday(four, at(3, 1))).toBe('今天對方在上班（第 1 天，共 4 天），明天也要上班，3/5（週四）才開始放假。');
    expect(describeToday(four, at(3, 4, 23))).toBe('今天是對方這輪最後一個上班日（第 4 天，共 4 天），明天才開始放假。');
    expect(describeToday(four, at(3, 5))).toBe('今天對方放假。');
    expect(describeToday(four, at(3, 6))).toBe('');
    expect(describeToday(readShift('明天放假兩天', at(3, 1))!.facts, at(3, 3))).toBe('今天對方放假（第 2 天，共 2 天）。');
    expect(describeToday(readShift('這次上三天', at(12, 30))!.facts, new Date(2027, 0, 1, 9).getTime())).toContain('第 3 天');
    expect(describeToday([parseFactLine('對方・工作：早班', 'user', at(3, 1))!], at(3, 1))).toBe('');
  });
});

describe('pet phrases', () => {
  it('notices a joke that comes every time, and nothing in ordinary talk', () => {
    const joke = ['你這隻愛睡覺的企鵝', '果然是愛睡覺的企鵝', '晚安囉，愛睡覺的企鵝'];
    expect(wornPhrases(joke).join()).toContain('愛睡覺的企鵝');
    expect(wornPhrases(joke.slice(0, 2))).toEqual([]);
    expect(wornPhrases(['今天好冷', '晚餐吃什麼', '早點睡喔'])).toEqual([]);
  });
});
