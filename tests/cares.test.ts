import { describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { sanitizeNotebook, splitLastingSection } from '../src/core/notebook.js';
import { DEFAULT_PERSONA } from '../src/core/persona.js';
import {
  addCares, CARE_VALID_MS, dueCare, formatCare, markDone, newCare, openCares, parseCareLine, sanitizeCares, settleAfterReply,
} from '../src/life/cares.js';
import { buildLifeContext } from '../src/life/context.js';
import { entriesWithoutMoments, findMoments, recallMoments, writeDiaryEntry, type DiaryEntry } from '../src/life/diary.js';
import { mergeFacts, parseFactLine } from '../src/life/facts.js';
import { exportBackupJson, parseBackupJson } from '../src/pwa/storage.js';

const HOUR = 3_600_000;
const at = (m: number, d: number, h = 12, y = 2026) => new Date(y, m - 1, d, h).getTime();
const care = (line: string, now: number) => parseCareLine(line, now)!;

describe('what is on her mind', () => {
  it('reads when to bring it up, across new year, and ignores what is over or far away', () => {
    const now = at(12, 29, 14);
    expect(care('- 1/1 18:00｜問期末考順不順利', now)).toMatchObject({ text: '問期末考順不順利', dueAt: at(1, 1, 18, 2027) });
    expect(care('- 12/30 晚上｜問面試順不順利', now).dueAt).toBe(at(12, 30, 20));
    expect(care('12/30：問牙齒還痛嗎', now).dueAt).toBe(at(12, 30, 10));
    expect(care('- 12/29 9:00｜早上的事', now).dueAt).toBe(now);
    expect(parseCareLine('- 12/20｜過去的事', now)).toBeNull();
    expect(parseCareLine('- 8/1｜很久以後', now)).toBeNull();
    expect(parseCareLine('- 13/40｜壞掉', now)).toBeNull();
    expect(parseCareLine('問期末考順不順利', now)).toBeNull();
  });

  it('comes up when its time arrives, once, and rests after two days', () => {
    const now = at(12, 29, 14);
    const list = addCares([], [care('- 1/1 18:00｜問期末考順不順利', now)], now);
    expect(dueCare(list, at(1, 1, 17, 2027))).toBeNull();
    const due = dueCare(list, at(1, 1, 18, 2027))!;
    expect(formatCare(due)).toBe('1/1 18:00｜問期末考順不順利');
    expect(dueCare(markDone(list, due.id, at(1, 1, 19, 2027)), at(1, 1, 20, 2027))).toBeNull();
    expect(dueCare(list, due.dueAt + CARE_VALID_MS)).toBeNull();
  });

  it('reschedules the same matter, and does not pick up again what she just raised', () => {
    const now = at(12, 29, 14);
    const list = addCares([], [care('- 1/1 18:00｜問期末考順不順利', now)], now);
    const moved = addCares(list, [care('- 1/2 18:00｜問他期末考順不順利', now)], now);
    expect(moved).toHaveLength(1);
    expect(moved[0].dueAt).toBe(at(1, 2, 18, 2027));
    const done = markDone(moved, moved[0].id, now);
    expect(openCares(addCares(done, [care('- 1/3｜問期末考順不順利', now)], now), now)).toEqual([]);
  });

  it('crosses off what her reply raised; otherwise keeps it for a quiet moment only', () => {
    const now = at(1, 1, 18);
    const list = [newCare('問期末考順不順利', now, now)];
    expect(settleAfterReply(list, '期末考順利嗎，辛苦了', now)[0].doneAt).toBe(now);
    const passed = settleAfterReply(list, '哈哈那隻貓好可愛', now);
    expect(passed[0]).toMatchObject({ offeredAt: now });
    const context = (cares: typeof list) => buildLifeContext({ facts: [], diary: [], cares, snapshot: null, userText: '嗨', now });
    expect(context(list)).toContain('期末考');
    expect(context(passed)).toBe('');
    expect(dueCare(passed, now + HOUR)?.text).toBe('問期末考順不順利');
  });

  it('is learned from the same background call and stays out of the notebook', async () => {
    let prompt = '';
    const heard: string[] = [];
    const session = createCompanionEngineWithOptions({
      llmConfig: { apiKey: 'x' }, refineInterval: 99,
      caller: async (_c, m) => {
        prompt = m.map((x) => x.content).join('\n');
        return prompt.includes('## 惦記') ? '## 我自己的近況與念頭\n有點想睡。\n\n## 惦記\n- 1/1 18:00｜問期末考順不順利\n\n## 長久記住\n- 對方・工作：咖啡師' : '辛苦了';
      },
      lasting: { known: () => '', now: () => at(12, 29), onLines: (l) => heard.push(...l), knownCares: () => '12/31 10:00｜問牙齒', onCares: (l) => heard.push(...l) },
    });
    await session.reply('下週期末考');
    await session.flushNotebook();
    expect(prompt).toContain('問牙齒');
    expect(prompt).toContain('2026/12/29 週二');
    expect(heard).toEqual(['- 對方・工作：咖啡師', '- 1/1 18:00｜問期末考順不順利']);
    expect(session.getNotebook()).toBe('## 我自己的近況與念頭\n有點想睡。');
    expect(splitLastingSection('## 惦記\n- a\n## 其他\n內文')).toEqual({ notebook: '## 其他\n內文', lines: [], cares: ['- a'] });
  });

  it('survives backups and malformed storage', () => {
    const cares = [newCare('問期末考', 5, 5)];
    expect(parseBackupJson(exportBackupJson({ notebook: '筆記', history: [], cares })).cares).toEqual(cares);
    expect(sanitizeCares([null, { id: 1 }, cares[0]])).toEqual(cares);
    expect(sanitizeCares('x')).toEqual([]);
  });
});

describe('shared moments', () => {
  const turn = (content: string, d: number) => ({ role: 'user' as const, content, timestamp: new Date(at(12, d, 20)).toISOString() });
  const base = { persona: DEFAULT_PERSONA, notebook: '', entries: [], llmConfig: { apiKey: 'x', baseUrl: '', model: 'm' }, now: at(12, 28) };
  const page = (moments?: string[]): DiaryEntry => ({ date: '2026-12-27', text: '…', thought: '', createdAt: 0, ...(moments ? { moments } : {}) });

  it('are copied from the conversation, and come back only when the talk touches them', async () => {
    const history = [turn('我們去看流星吧', 27), { ...turn('好啊！我要許一個很大很大的願望。', 27), role: 'assistant' as const }, turn('晚安', 27)];
    const write = (line: string) => writeDiaryEntry({ ...base, date: '2026-12-27', history, caller: async () => `好亮。\n惦記：無\n${line}` });
    const quote = '對方說「我們去看流星吧」，我說「我要許一個很大很大的願望」';
    const entry = await write('一起：2｜看流星');
    expect(entry).toMatchObject({ text: '好亮。', thought: '', moments: [`聊到看流星，${quote}`] });
    expect((await write('- 一起：1｜一起去爬山')).moments).toEqual([quote]);
    expect((await write('一起：9｜看流星')).moments).toEqual([]);
    expect((await write('一起：我們一起去了海邊')).moments).toEqual([]);
    expect(recallMoments([entry], '聽說今晚有流星')).toEqual([`12/27 聊到看流星，${quote}`]);
    expect(recallMoments([entry], '今天晚上好累')).toEqual([]);
  });

  it('claims nothing shared on a day without talk', async () => {
    const entry = await writeDiaryEntry({ ...base, date: '2026-12-26', history: [], caller: async () => '安靜。\n一起：去看海' });
    expect(entry.moments).toEqual([]);
  });

  it('recovers them for older pages whose conversation is still here, once', async () => {
    const history = [turn('一起看流星吧', 27)];
    expect(entriesWithoutMoments([page()], history)).toHaveLength(1);
    expect(entriesWithoutMoments([page([])], history)).toEqual([]);
    expect(entriesWithoutMoments([page()], [])).toEqual([]);
    expect(await findMoments({ date: '2026-12-27', history, llmConfig: base.llmConfig, caller: async () => '一起：無' })).toEqual([]);
  });
});

describe('a tidier memory', () => {
  it('drops copies of lasting facts from the notebook', () => {
    const text = '## 關於對方與我們的默契\n- 對方・生日：5/20\n我們・約定：一起看流星\n最近在準備搬家。';
    expect(sanitizeNotebook(text)).toBe('## 關於對方與我們的默契\n\n最近在準備搬家。');
  });

  it('does not treat a rewording as a change of mind', () => {
    const line = (v: string) => parseFactLine(`對方・心願：${v}`, 'learned', 1)!;
    const merged = mergeFacts([line('明年想跑完一場完整的馬拉松')], [line('明年想要跑完一場完整的馬拉松')]);
    expect(merged[0].past).toBeUndefined();
  });

  it('puts a message sent earlier where it happened', async () => {
    let seen: string[] = [];
    let now = at(12, 28, 10);
    const session = createCompanionEngineWithOptions({
      llmConfig: { apiKey: 'x' }, refineInterval: 99, clock: () => now,
      caller: async (_c, m) => { seen = m.slice(1).map((x) => x.content); return '嗯'; },
    });
    await session.reply('先說');
    session.noteAssistantTurn?.('更早傳的', new Date(now - HOUR).toISOString());
    now += HOUR;
    await session.reply('後說');
    expect(seen).toEqual(['更早傳的', '先說', '嗯', '後說']);
  });
});
