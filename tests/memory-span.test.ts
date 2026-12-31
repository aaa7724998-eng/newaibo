import { describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { buildPrompt, describeNow } from '../src/core/prompt.js';
import type { ChatTurn } from '../src/core/types.js';
import { buildLifeContext } from '../src/life/context.js';
import { describeSpecialDays, dropFinishedPlans, parseFactLine, selectFacts, tidyNotebook } from '../src/life/facts.js';

const at = (m: number, d: number, h = 12) => new Date(2026, m - 1, d, h).getTime();
const fact = (line: string, ms = at(3, 1)) => parseFactLine(line, 'learned', ms)!;
const turn = (content: string, ms: number, role: ChatTurn['role'] = 'user'): ChatTurn => ({ role, content, timestamp: new Date(ms).toISOString() });

describe('remembering today', () => {
  it('still sees what was said thirty messages ago', () => {
    const talk = [turn('這次要出差三天', at(3, 1)), ...Array.from({ length: 32 }, (_, i) => turn(`閒聊${i}`, at(3, 1) + i, i % 2 ? 'user' : 'assistant'))];
    const built = buildPrompt('你是 Aibo', '', talk, { now: at(3, 1, 13) });
    expect(built.messages.some((m) => m.content === '這次要出差三天')).toBe(true);
  });

  it('marks the day, so "tomorrow" said days ago is not tomorrow', () => {
    const built = buildPrompt('你是 Aibo', '', [turn('晚安', at(3, 1, 21), 'assistant'), turn('明天放假', at(3, 1, 22)), turn('好累', at(3, 3, 9))], { now: at(3, 3, 9) });
    expect(built.messages.slice(1).map((m) => m.content)).toEqual(['晚安', '（3/1 深夜）明天放假', '（3/3 上午，隔了約 1 天）好累']);
  });

  it('shows the clock once hours have passed, even right after her own message', () => {
    const talk = [turn('六點要練球', at(3, 1, 14)), turn('加油', at(3, 1, 14), 'assistant'), turn('開始了嗎', at(3, 1, 22), 'assistant'), turn('回來了', at(3, 1, 22) + 60_000), turn('好累', at(3, 1, 22) + 120_000)];
    expect(buildPrompt('你是 Aibo', '', talk, { now: at(3, 1, 22) + 120_000 }).messages.slice(1).map((m) => m.content)).toEqual(['六點要練球', '加油', '開始了嗎', '（22:01）回來了', '好累']);
  });

  it('does not celebrate the new year early', () => {
    expect(describeNow(at(12, 31, 22), [])).toBe('現在是 12/31 週四深夜 22:00，今年還剩約 2 小時，還沒跨年。');
    expect(describeNow(new Date(2027, 0, 1, 9).getTime(), [])).not.toContain('跨年');
  });

  it('gives the background notes the dates too', async () => {
    let seen = '';
    const session = createCompanionEngineWithOptions({
      llmConfig: { apiKey: 'x' },
      clock: () => at(3, 2),
      initialHistory: [turn('這次要出差三天', at(3, 1)), turn('閒聊', at(3, 2))],
      caller: async (_c, m) => { seen = m[1]?.content ?? ''; return '## 我自己的近況與念頭\n好奇。'; },
      lasting: { known: () => '', now: () => at(3, 2), onLines: () => {}, knownCares: () => '', onCares: () => {} },
    });
    await session.reply('嗨');
    await session.flushNotebook();
    expect(seen).toContain('【3/1 週日】\n對方：這次要出差三天');
    expect(seen.match(/【3\/2/g)).toHaveLength(1);
  });
});

describe('plans', () => {
  const shift = fact('對方・這次上班：3/1 到 3/4');
  const off = fact('對方・下次放假：3/5');

  it('are always at hand until they are over', () => {
    expect(selectFacts([shift, off], '嗨', at(3, 2))).toBe('對方・這次上班：3/1 到 3/4\n對方・下次放假：3/5');
    expect(selectFacts([shift, off], '放假', at(3, 8))).toBe('');
    expect(selectFacts([fact('對方・考試：6/1')], '嗨', at(3, 2))).toBe('');
    expect(describeSpecialDays([shift, off], at(3, 5))).toEqual(['今天是對方的下次放假（3/5）。']);
  });

  it('are forgotten a week later, unlike what lasts or what the owner wrote', () => {
    const own = { ...off, source: 'user' as const };
    const birthday = fact('對方・生日：1/2');
    const allergy = fact('對方・過敏：花生');
    expect(dropFinishedPlans([shift, own, birthday, allergy], at(3, 20))).toEqual([own, birthday, allergy]);
    expect(dropFinishedPlans([shift], at(3, 8))).toEqual([shift]);
  });
});

describe('one matter, one place', () => {
  const wish = fact('我・想去的地方：很想去山上的天文台看流星雨，對方答應下次帶我去');

  it('drops notebook lines that restate a kept fact', () => {
    const text = '## 我自己的近況與念頭\n一直催對方下次帶我去天文台看流星雨。\n想學織圍巾。\n\n## 關於對方與我們的默契\n對方今天感冒了。';
    expect(tidyNotebook(text, [wish])).toBe('## 我自己的近況與念頭\n想學織圍巾。\n\n## 關於對方與我們的默契\n對方今天感冒了。');
  });

  it('does not hand her what she just said', () => {
    const input = { facts: [wish], diary: [], cares: [], snapshot: null, userText: '下次去哪', now: at(3, 1) };
    expect(buildLifeContext(input)).toContain('天文台');
    expect(buildLifeContext({ ...input, said: ['你說過要帶我去天文台看流星雨的喔'] })).toBe('');
  });
});
