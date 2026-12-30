import { describe, expect, it } from 'vitest';
import { buildLifeContext } from '../src/life/context.js';
import { mergeFacts, parseFactLine } from '../src/life/facts.js';
import { describeHerDay, planHerDay, type HerDay } from '../src/life/her-day.js';
import { sanitizeHerDays } from '../src/pwa/storage.js';

const raw = '早餐｜草莓吐司，烤得太焦\n- **上午**｜重看偵探漫畫第三集\n午餐：番茄義大利麵\n下午｜打像素農場，南瓜又枯了\n晚餐｜咖哩飯\n晚上｜拼到一半的拼圖\n喜歡的東西｜草莓、雨聲、偵探故事\n最近迷上｜像素農場';
const plan = (text: string, seen: string[] = [], days: HerDay[] = []) => planHerDay({
  date: '2026-03-02', days, facts: [], notebook: '', now: 1, llmConfig: { apiKey: 'x', baseUrl: '', model: 'm' },
  caller: async (_c, m) => { seen.push(m.map((x) => x.content).join('\n')); return text; },
});

describe('a day of her own', () => {
  it('is thought up once, and leaves lasting tastes', async () => {
    const { day, tastes } = await plan(raw);
    expect(day.parts).toMatchObject({ 早餐: '草莓吐司，烤得太焦', 上午: '重看偵探漫畫第三集', 晚上: '拼到一半的拼圖' });
    expect(tastes.map((f) => `${f.who}${f.key}`)).toEqual(['我喜歡的東西', '我最近迷上']);
    const mine = parseFactLine('我・喜歡的東西：芒果', 'user', 1)!;
    expect(mergeFacts([mine], tastes)[0]).toEqual(mine);
    await expect(plan('今天很好')).rejects.toThrow();
    const seen: string[] = [];
    await plan(raw, seen, [day]);
    expect(seen[0]).toContain('2026-03-02：早餐草莓吐司');
  });

  it('has only happened as far as the clock says, and gives the same answer twice', async () => {
    const { day, tastes } = await plan(raw);
    const tell = (text: string, hour: number, today = '2026-03-02') => describeHerDay([day], tastes, text, today, hour);
    for (const ask of ['你吃了什麼啊', '你喜歡什麼', '那你呢', '你在幹嘛', '你今天過得怎麼樣']) {
      expect(tell(ask, 12), ask).toContain('番茄義大利麵');
      expect(tell(ask, 12), ask).not.toContain('南瓜');
    }
    expect(tell('你喜歡什麼', 12)).toContain('草莓、雨聲');
    expect(tell('你昨天做了什麼', 7, '2026-03-03')).toContain('昨天早餐草莓吐司');
    expect(tell('好累喔', 14)).toBe('你自己正在過的一天：下午打像素農場，南瓜又枯了。');
    expect(tell('謝謝你陪我吃飯', 14)).toMatch(/^你自己正在/);
    expect(describeHerDay([], [], '你吃了什麼', '2026-03-02', 12)).toBe('');
  });

  it('reaches her replies and survives bad storage', async () => {
    const { day, tastes } = await plan(raw);
    const text = buildLifeContext({ facts: tastes, diary: [], cares: [], snapshot: null, userText: '你喜歡草莓嗎', now: new Date(2026, 2, 2, 10).getTime(), herDays: [day] });
    expect(text.match(/草莓、雨聲/g)).toHaveLength(1);
    expect(sanitizeHerDays([null, { date: 'x' }, { date: 'x', parts: { a: 1 } }, day])).toEqual([day]);
  });
});
