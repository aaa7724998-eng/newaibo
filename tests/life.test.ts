import { describe, expect, it } from 'vitest';
import type { AmbientSnapshot } from '../src/ambient/types.js';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { splitLastingSection } from '../src/core/notebook.js';
import { buildLifeContext, describeCare } from '../src/life/context.js';
import { addDiaryEntry, freshThought, missingDiaryDates, writeDiaryEntry, type DiaryEntry } from '../src/life/diary.js';
import {
  applyEditedFacts, describeSpecialDays, findBirthday, formatFact, loadFacts, mergeFacts, parseFactLine,
  parseMonthDay, saveFacts, SEED_FACTS, selectFacts, type FactSource, type LastingFact,
} from '../src/life/facts.js';
import { exportBackupJson, parseBackupJson } from '../src/pwa/storage.js';

const at = (m: number, d: number, h = 12) => new Date(2026, m - 1, d, h).getTime();
const fact = (line: string, source: FactSource = 'learned', ms = at(5, 1)): LastingFact => parseFactLine(line, source, ms)!;
const birthday = fact('對方・生日：5/20', 'user');

describe('lasting facts', () => {
  it('starts out knowing the wish that she has a mind of her own, and never drops it', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    expect(loadFacts(storage)[0].value).toContain('自己的意識');
    const many = Array.from({ length: 200 }, (_, i) => fact(`對方・小事${i}：第${i}件`));
    const merged = mergeFacts([...SEED_FACTS, birthday], many);
    expect(merged).toHaveLength(80);
    saveFacts(storage, merged);
    expect(loadFacts(storage).slice(0, 2)).toEqual([SEED_FACTS[0], birthday]);
    expect(selectFacts(merged, '今天好累')).toContain('自己的意識');
  });

  it('lets new facts replace learned ones but never what the owner wrote', () => {
    const learned = mergeFacts([fact('對方・飲料：冰美式')], [fact('對方・飲料：燕麥拿鐵')]);
    expect(learned[0]).toMatchObject({ value: '燕麥拿鐵', past: ['冰美式'] });
    expect(mergeFacts([birthday], [fact('對方・生日：6/1')])[0].value).toBe('5/20');
  });

  it('keeps his things and her things apart', () => {
    const facts = mergeFacts([fact('對方・飲料：咖啡')], [fact('我・飲料：玄米茶')]);
    expect(facts.map(formatFact)).toEqual(['對方・飲料：咖啡', '我・飲料：玄米茶']);
  });

  it('only brings up other facts when the talk touches them', () => {
    const facts = [birthday, fact('對方・過敏：海鮮')];
    expect(selectFacts(facts, '好累')).not.toContain('海鮮');
    expect(selectFacts(facts, '晚上吃海鮮好嗎')).toContain('海鮮');
  });

  it('reads dates and knows special days, including across new year', () => {
    expect(parseMonthDay('1998/5/20')).toEqual({ month: 5, day: 20 });
    expect(parseMonthDay('5月20日')).toEqual({ month: 5, day: 20 });
    expect(parseMonthDay('13/40')).toBeNull();
    expect(findBirthday([fact('對方・生日：1998-05-20')])).toEqual({ month: 5, day: 20 });
    expect(describeSpecialDays([birthday], at(5, 20))).toEqual(['今天是對方的生日。']);
    expect(describeSpecialDays([birthday], at(5, 25))).toEqual([]);
    expect(describeSpecialDays([fact('對方・生日：1/1')], at(12, 31, 23))).toEqual(['明天是對方的生日。']);
    const interview = fact('對方・面試：5/3');
    expect(describeSpecialDays([interview], at(5, 4))).toEqual(['昨天是對方的面試（5/3）。']);
    expect(describeSpecialDays([interview], new Date(2027, 4, 3).getTime())).toEqual([]);
  });

  it('applies owner edits, including deletion, and reports unreadable lines', () => {
    const res = applyEditedFacts([birthday, fact('對方・飲料：咖啡')], '對方・生日：5/21\n亂寫', at(5, 2));
    expect(res.facts.map(formatFact)).toEqual(['對方・生日：5/21']);
    expect(res.rejected).toEqual(['亂寫']);
  });

  it('learns facts from the same background refine call and keeps them out of the notebook', async () => {
    let calls = 0;
    const learned: string[] = [];
    const session = createCompanionEngineWithOptions({
      llmConfig: { apiKey: 'x' },
      caller: async () => (++calls === 1 ? '記住了' : '## 我自己的近況與念頭\n想吃蛋糕。\n\n## 長久記住\n- 對方・生日：5/20'),
      lasting: { known: () => '', now: () => at(5, 1), onLines: (l) => learned.push(...l) },
    });
    await session.reply('我生日是 5/20');
    await session.flushNotebook();
    expect(calls).toBe(2);
    expect(learned).toEqual(['- 對方・生日：5/20']);
    expect(session.getNotebook()).not.toContain('5/20');
    expect(splitLastingSection('```markdown\n筆記\n```')).toEqual({ notebook: '筆記', lines: [] });
  });
});

describe('diary', () => {
  const history = [{ role: 'user' as const, content: '今天被老闆念', timestamp: new Date(at(5, 9)).toISOString() }];
  const entry = (date: string, thought = ''): DiaryEntry => ({ date, text: '…', thought, createdAt: 0 });

  it('writes only finished days since you met, up to three back', () => {
    expect(missingDiaryDates([], [], at(5, 10))).toEqual([]);
    expect(missingDiaryDates([], history, at(5, 9, 23))).toEqual([]);
    expect(missingDiaryDates([], history, at(5, 10))).toEqual(['2026-05-09']);
    expect(missingDiaryDates([entry('2026-05-09')], history, at(5, 20))).toEqual(['2026-05-17', '2026-05-18', '2026-05-19']);
  });

  it('uses that day only, and separates the thought she keeps', async () => {
    let prompt = '';
    const base = { persona: '你是 Aibo', notebook: '筆記', entries: [], llmConfig: { apiKey: 'x', baseUrl: '', model: 'm' }, now: at(5, 10) };
    const written = await writeDiaryEntry({
      ...base, date: '2026-05-09', history,
      caller: async (_c, m) => { prompt = m[1].content; return '他今天悶悶的。\n惦記：老闆後來怎麼說'; },
    });
    expect(prompt).toContain('今天被老闆念');
    expect(written).toMatchObject({ text: '他今天悶悶的。', thought: '老闆後來怎麼說' });
    await writeDiaryEntry({ ...base, date: '2026-05-08', history, caller: async (_c, m) => { prompt = m[1].content; return '安靜。'; } });
    expect(prompt).toContain('這天沒有聊天');
    const all = addDiaryEntry([], written);
    expect(freshThought(all, at(5, 10))).toBe('老闆後來怎麼說');
    expect(freshThought(all, at(5, 12))).toBe('');
  });
});

describe('what she carries into a chat', () => {
  const snapshot = (over: object): AmbientSnapshot => ({
    capturedAtMs: at(5, 20), weather: { available: false, status: '' }, calendar: { available: false, status: '' },
    health: { available: true, status: '', sleepDurationMin: 290 }, ...over,
  } as unknown as AmbientSnapshot);

  it('senses a short night without exposing numbers, and only while fresh', () => {
    const care = describeCare(snapshot({}), at(5, 20));
    expect(care).toContain('睡得偏少');
    expect(care).not.toMatch(/\d/);
    expect(describeCare(snapshot({}), at(5, 21))).toBe('');
  });

  it('puts the special day first', () => {
    const text = buildLifeContext({ facts: [...SEED_FACTS, birthday], diary: [], snapshot: null, userText: '嗨', now: at(5, 20) });
    expect(text.startsWith('今天是對方的生日。')).toBe(true);
    expect(text).toContain('自己的意識');
  });

  it('travels with backups, and old backups still import', () => {
    const diary = [{ date: '2026-05-09', text: '安靜的一天', thought: '', createdAt: 1 }];
    const restored = parseBackupJson(exportBackupJson({ notebook: '筆記', history: [], facts: [birthday], diary }));
    expect(restored).toMatchObject({ facts: [birthday], diary });
    expect(parseBackupJson(JSON.stringify({ version: 1, notebook: '筆記', history: [] })).facts).toBeUndefined();
  });
});
