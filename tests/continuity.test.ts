import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { callChatCompletion } from '../src/core/llm.js';
import { OTHER_SECTION_HEADER, SELF_SECTION_HEADER } from '../src/core/notebook.js';
import { DEFAULT_PERSONA } from '../src/core/persona.js';
import { buildPrompt, SYSTEM_PROMPT_MAX_CHARS } from '../src/core/prompt.js';
import type { ChatTurn, LlmMessage } from '../src/core/types.js';
import { PROACTIVE_PACES } from '../src/proactive/gate.js';
import { createProactiveScheduler } from '../src/proactive/scheduler.js';

const HOUR = 3_600_000;
const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).getTime();
const turn = (role: ChatTurn['role'], content: string, ms: number): ChatTurn => ({
  role, content, timestamp: new Date(ms).toISOString(),
});

function engine(opts: { history?: ChatTurn[]; now?: number; fail?: number; context?: string } = {}) {
  const sent: LlmMessage[][] = [];
  let failures = opts.fail ?? 0;
  const session = createCompanionEngineWithOptions({
    llmConfig: { apiKey: 'test' },
    initialHistory: opts.history,
    clock: opts.now === undefined ? undefined : () => opts.now!,
    getContext: opts.context ? () => opts.context! : undefined,
    caller: async (_c, messages) => {
      sent.push(messages);
      if (failures-- > 0) throw new Error('offline');
      return '好啊';
    },
  });
  return { session, sent };
}

afterEach(() => vi.unstubAllGlobals());

describe('she lives in the same time as you', () => {
  it('knows date, time, and that three days passed', async () => {
    const { session, sent } = engine({
      history: [turn('user', '晚安', at(23, 20)), turn('assistant', '晚安啦', at(23, 20))],
      now: at(26, 20),
    });
    await session.reply('我回來了');
    expect(sent[0][0].content).toContain('現在是 12/26 週六晚上 20:05，距離上次說話約 3 天。');
    expect(sent[0].at(-1)!.content).toBe('（12/26 晚上，隔了約 3 天）我回來了');
  });

  it('stays quiet about short gaps and adds nothing without a clock', async () => {
    const recent = [turn('user', '嗨', at(26, 19)), turn('assistant', '嗨', at(26, 19))];
    const timed = engine({ history: recent, now: at(26, 20) });
    await timed.session.reply('在嗎');
    expect(timed.sent[0][0].content).not.toContain('距離上次');
    expect(timed.sent[0].at(-1)!.content).toBe('在嗎');
    const evalLike = engine();
    await evalLike.session.reply('在嗎');
    expect(evalLike.sent[0][0].content).not.toContain('## 此刻');
  });

  it('fits time, context and both notebook sections inside the hard cap', () => {
    const nb = `${SELF_SECTION_HEADER}\n${'我想看雨。'.repeat(40)}\n\n${OTHER_SECTION_HEADER}\n${'對方愛喝茶。'.repeat(40)}`;
    const built = buildPrompt(DEFAULT_PERSONA, nb, [], { now: at(26, 20), context: '我們的約定。'.repeat(60) });
    expect(built.systemPromptChars).toBeLessThanOrEqual(SYSTEM_PROMPT_MAX_CHARS);
    expect(built.systemPrompt).toContain('我想看雨');
    expect(built.systemPrompt).toContain('對方愛喝茶');
  });
});

describe('she is one continuous person', () => {
  it('continues the conversation after the app reopens', async () => {
    const { session, sent } = engine({
      history: [turn('user', '我明天要面試', at(26, 19)), turn('assistant', '那早點睡', at(26, 19))],
      now: at(26, 20),
    });
    await session.reply('睡不著');
    expect(sent[0].map((m) => m.content)).toContain('我明天要面試');
  });

  it('remembers what she said in a background message', async () => {
    const { session, sent } = engine({ now: at(26, 20) });
    session.noteAssistantTurn!('你面試還好嗎', new Date(at(26, 18)).toISOString());
    await session.reply('還不錯');
    expect(sent[0].slice(1).map((m) => m.content)).toEqual(['你面試還好嗎', '還不錯']);
  });

  it('does not hear a failed message twice after resending', async () => {
    const { session, sent } = engine({ fail: 1 });
    await expect(session.reply('在嗎')).rejects.toThrow('offline');
    await session.reply('在嗎');
    expect(sent[1].slice(1)).toEqual([{ role: 'user', content: '在嗎' }]);
  });
});

describe('connection errors', () => {
  const cfg = { apiKey: 'x', baseUrl: 'https://example.com', model: 'm', reasoningEffort: 'none' as const };

  it('reports a bad key at once instead of retrying for a minute', async () => {
    const fetchMock = vi.fn(async () => new Response('bad key', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(callChatCompletion(cfg, [])).rejects.toThrow('401');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('drops reasoning_effort when a model rejects it', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1
        ? new Response('reasoning_effort none is not supported', { status: 400 })
        : new Response(JSON.stringify({ choices: [{ message: { content: '好' } }] }));
    });
    expect(await callChatCompletion(cfg, [], { maxRetries: 0 })).toBe('好');
    expect(bodies[1]).not.toHaveProperty('reasoning_effort');
  });
});

describe('unanswered messages space out instead of stopping', () => {
  it('waits 3h, then 6h, and recovers as soon as you answer', async () => {
    let now = at(20, 10);
    const { session } = engine({ now });
    const scheduler = createProactiveScheduler({
      config: { jitterMs: 0, idleThresholdMs: 45 * 60_000, quietHours: { enabled: false } },
      initialState: { lastActivityAt: now - 2 * HOUR },
      getSession: () => session, getHistory: () => [], getActiveSseClients: () => 1,
      isUserInFlight: () => false, getEpoch: () => 0, now: () => now, random: () => 0,
      onProactiveMessage: (e) => ({ ...e, eventId: 1 }),
    });
    expect((await scheduler.tickOnce()).status).toBe('sent');
    now += 2 * HOUR;
    expect(await scheduler.tickOnce()).toMatchObject({ reason: 'cooldown' });
    now += 2 * HOUR;
    expect((await scheduler.tickOnce()).status).toBe('sent');
    now += 5 * HOUR;
    expect(await scheduler.tickOnce()).toMatchObject({ reason: 'cooldown' });
    scheduler.notifyUserActivity(now);
    now += HOUR;
    expect((await scheduler.tickOnce()).status).toBe('sent');
  });

  it('may hold back once, then speaks up; a quicker pace shortens the wait at once', async () => {
    let now = at(20, 10);
    const allowed: (boolean | undefined)[] = [];
    const session = { ...engine({ now }).session, initiateFromIdle: async (o: { allowSilence?: boolean }) => {
      allowed.push(o.allowSilence);
      return { reply: '嗨', silent: allowed.length === 1, trace: {} };
    } } as unknown as ReturnType<typeof engine>['session'];
    const scheduler = createProactiveScheduler({
      config: { ...PROACTIVE_PACES.sometimes, jitterMs: 0, quietHours: { enabled: false } },
      initialState: { lastActivityAt: now - 5 * HOUR },
      getSession: () => session, getHistory: () => [], getActiveSseClients: () => 1,
      isUserInFlight: () => false, getEpoch: () => 0, now: () => now, random: () => 0,
      onProactiveMessage: (e) => ({ ...e, eventId: 1 }),
    });
    expect((await scheduler.tickOnce()).status).toBe('silent');
    now += HOUR;
    expect((await scheduler.tickOnce()).status).toBe('sent');
    expect(allowed).toEqual([true, false]);
    expect(scheduler.getStatus().nextAllowedAt).toBe(now + 20 * HOUR);
    scheduler.updateConfig(PROACTIVE_PACES.clingy);
    scheduler.stop();
    expect(scheduler.getStatus().nextAllowedAt).toBe(now + 1.5 * HOUR);
  });

  it('counts messages the phone sent in the background', () => {
    const now = at(26, 12);
    const scheduler = createProactiveScheduler({
      config: { jitterMs: 0 }, getSession: () => engine().session, getHistory: () => [],
      getActiveSseClients: () => 1, isUserInFlight: () => false, getEpoch: () => 0, now: () => now,
      onProactiveMessage: (e) => ({ ...e, eventId: 1 }),
    });
    scheduler.noteBackgroundMessages(1, now);
    expect(scheduler.getStatus()).toMatchObject({ unansweredStreak: 1, nextAllowedAt: now + 3 * HOUR });
  });
});
