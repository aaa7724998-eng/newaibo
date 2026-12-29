import { describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import {
  DEFAULT_NOTEBOOK,
  NOTEBOOK_MAX_CHARS,
  OTHER_SECTION_HEADER,
  SELF_SECTION_HEADER,
  refineNotebook,
  sanitizeNotebook,
} from '../src/core/notebook.js';
import { DEFAULT_PERSONA } from '../src/core/persona.js';
import {
  SILENCE_TOKEN,
  SLIDING_WINDOW_MESSAGES,
  SYSTEM_PROMPT_MAX_CHARS,
  buildIdlePrompt,
  buildPrompt,
  isSilentReply,
} from '../src/core/prompt.js';
import type { ChatTurn, LlmMessage } from '../src/core/types.js';

describe('prompt builder', () => {
  it('assembles persona, notebook, and sliding window cleanly within cap', () => {
    const turns: ChatTurn[] = Array.from({ length: 60 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i + 1}`,
      timestamp: '2026-12-22T00:00:00Z',
    }));

    const built = buildPrompt(DEFAULT_PERSONA, DEFAULT_NOTEBOOK, turns);
    expect(built.systemPromptChars).toBe(built.systemPrompt.length);
    expect(built.systemPromptChars).toBeLessThanOrEqual(SYSTEM_PROMPT_MAX_CHARS);
    expect(built.systemPrompt).toContain('Aibo');
    expect(built.messages[0].role).toBe('system');
    expect(built.messages.length).toBe(1 + SLIDING_WINDOW_MESSAGES);
    expect(built.messages[1].content).toBe('msg-21');
    expect(built.messages[built.messages.length - 1].content).toBe('msg-60');
  });

  it('trims oversized notebook to respect SYSTEM_PROMPT_MAX_CHARS', () => {
    const hugeNb = '長筆記'.repeat(600);
    const built = buildPrompt(DEFAULT_PERSONA, hugeNb, []);
    expect(built.systemPromptChars).toBeLessThanOrEqual(SYSTEM_PROMPT_MAX_CHARS);
  });
});

describe('notebook sanitizer', () => {
  it('defaults to Day-0 dual-subject notebook within budget', () => {
    expect(DEFAULT_NOTEBOOK).toContain(SELF_SECTION_HEADER);
    expect(DEFAULT_NOTEBOOK).toContain(OTHER_SECTION_HEADER);
    expect(DEFAULT_NOTEBOOK).toContain('剛認識對方');
    expect(DEFAULT_NOTEBOOK.length).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);
  });

  it('instructs Self-Continuity and Selective Other-Modeling during refineNotebook', async () => {
    let capturedSystem = '';
    const out = await refineNotebook(
      DEFAULT_NOTEBOOK,
      [
        { role: 'user', content: '我改喝燕麥拿鐵了', timestamp: '2026-12-22T00:00:00Z' },
        { role: 'assistant', content: '我還是喜歡熱玄米茶', timestamp: '2026-12-22T00:00:05Z' },
      ],
      { apiKey: 'test', baseUrl: 'https://example.com', model: 'mock' },
      async (_cfg, messages) => {
        capturedSystem = messages[0].content;
        return `${SELF_SECTION_HEADER}\n喜歡熱玄米茶。\n\n${OTHER_SECTION_HEADER}\n對方改喝燕麥拿鐵。`;
      },
    );
    expect(capturedSystem).toContain('你在整理自己腦海裡');
    expect(capturedSystem).toContain(SELF_SECTION_HEADER);
    expect(capturedSystem).toContain(OTHER_SECTION_HEADER);
    expect(capturedSystem).toContain('40%–50%');
    expect(capturedSystem).toContain('50%–60%');
    expect(out).toContain(SELF_SECTION_HEADER);
    expect(out).toContain(OTHER_SECTION_HEADER);
  });

  it('strips code fences and timestamps and caps at NOTEBOOK_MAX_CHARS', () => {
    const raw =
      '```markdown\n## 我自己的近況與念頭\n2026-12-22T01:02:03Z [2026-12-22] 愛喝紅茶。\n' +
      '記得很多事情。'.repeat(80) +
      '\n```';
    const cleaned = sanitizeNotebook(raw);
    expect(cleaned.startsWith('```')).toBe(false);
    expect(cleaned).not.toContain('2026-12-22T');
    expect(cleaned).not.toContain('[2026-12-22]');
    expect(cleaned.length).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);
  });
});

describe('companion engine invariants', () => {
  it('makes strictly 1 LLM call per reply and emits complete TurnTrace', async () => {
    const calls: LlmMessage[][] = [];
    const session = createCompanionEngineWithOptions({
      initialNotebook: DEFAULT_NOTEBOOK,
      llmConfig: { apiKey: 'test-key', model: 'mock-model' },
      refineInterval: 3,
      caller: async (_cfg, messages) => {
        calls.push(messages);
        return `reply-${calls.length}`;
      },
    });

    const r1 = await session.reply('嗨');
    expect(calls).toHaveLength(1);
    expect(r1.trace.turnIndex).toBe(1);
    expect(r1.trace.model).toBe('mock-model');
    expect(r1.trace.systemPromptChars).toBeLessThanOrEqual(SYSTEM_PROMPT_MAX_CHARS);
    expect(r1.trace.messages[r1.trace.messages.length - 1].content).toBe('嗨');

    await session.reply('好累喔');
    expect(calls).toHaveLength(2);
  });

  it('triggers background notebook refine on turn 3 and deduplicates flushNotebook', async () => {
    let refineCalls = 0;
    const session = createCompanionEngineWithOptions({
      initialNotebook: '## 對這人的印象\n舊印象\n',
      llmConfig: { apiKey: 'test-key', model: 'mock-model' },
      refineInterval: 3,
      caller: async (_cfg, messages) => {
        if (messages[0].content.includes('你在整理自己腦海裡')) {
          refineCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return '## 對這人的印象\n剛搬回台中\n\n## 最近發生的事\n改喝燕麥拿鐵\n\n## 記在心裡的小事\n養橘貓';
        }
        return '好啦我知道了';
      },
    });

    await session.reply('我搬回台中了');
    await session.reply('現在改進辦公室');
    await session.reply('最近都喝燕麥拿鐵');

    const diff1 = await session.flushNotebook();
    expect(refineCalls).toBe(1);
    expect(diff1.updated).toBe(true);
    expect(diff1.after).toContain('台中');

    // Second flush with no new turns should be a no-op
    const diff2 = await session.flushNotebook();
    expect(refineCalls).toBe(1);
    expect(diff2.updated).toBe(false);
    expect(diff2.reason).toBe('no-new-turns');
  });

  it('supports initiateFromIdle with 1 LLM call and keeps synthetic cues out of history', async () => {
    const built = buildIdlePrompt(DEFAULT_PERSONA, DEFAULT_NOTEBOOK, [], {
      idleMinutes: 95,
      hint: '剛泡完茶',
    });
    expect(built.systemPromptChars).toBeLessThanOrEqual(SYSTEM_PROMPT_MAX_CHARS);
    expect(built.messages[built.messages.length - 1].role).toBe('user');
    expect(built.messages[built.messages.length - 1].content).toContain('約 1.6 小時');
    expect(built.messages[built.messages.length - 1].content).toContain('剛泡完茶');

    const calls: LlmMessage[][] = [];
    const session = createCompanionEngineWithOptions({
      initialNotebook: DEFAULT_NOTEBOOK,
      llmConfig: { apiKey: 'test-key', model: 'mock-model' },
      refineInterval: 5,
      caller: async (_cfg, messages) => {
        calls.push(messages);
        return calls.length === 1 ? '欸，剛泡好玄米茶想到你。' : '哈哈對啊！';
      },
    });

    const idleRes = await session.initiateFromIdle!({ idleMinutes: 95 });
    expect(calls).toHaveLength(1);
    expect(idleRes.trace.turnIndex).toBe(1);
    expect(idleRes.trace.systemPromptChars).toBeLessThanOrEqual(SYSTEM_PROMPT_MAX_CHARS);
    expect(idleRes.reply).toContain('玄米茶');

    await session.reply('真的假的，我剛也在找茶喝');
    expect(calls).toHaveLength(2);
    const secondHistory = calls[1].slice(1);
    expect(secondHistory).toHaveLength(2);
    expect(secondHistory[0]).toEqual({ role: 'assistant', content: '欸，剛泡好玄米茶想到你。' });
    expect(secondHistory[1]).toEqual({ role: 'user', content: '真的假的，我剛也在找茶喝' });
  });

  it('honors Silence-by-Default without mutating history or turnIndex', async () => {
    expect(isSilentReply(SILENCE_TOKEN)).toBe(true);
    expect(isSilentReply(' [silent] ')).toBe(true);
    expect(isSilentReply('   ')).toBe(true);
    expect(isSilentReply('嘿，剛想到你')).toBe(false);

    const cur = buildIdlePrompt(DEFAULT_PERSONA, DEFAULT_NOTEBOOK, [], {
      source: 'curiosity',
      idleMinutes: 30,
      hint: '雨天會讓人更想喝熱茶嗎',
      allowSilence: true,
    });
    expect(cur.messages[cur.messages.length - 1].content).toContain('雨天會讓人更想喝熱茶嗎');
    expect(cur.messages[cur.messages.length - 1].content).toContain(SILENCE_TOKEN);

    const unf = buildIdlePrompt(DEFAULT_PERSONA, DEFAULT_NOTEBOOK, [], {
      source: 'unfinished',
      idleMinutes: 20,
      hint: '晚餐想吃的店還沒決定',
      allowSilence: true,
    });
    expect(unf.messages[unf.messages.length - 1].content).toContain('晚餐想吃的店還沒決定');

    const calls: LlmMessage[][] = [];
    const session = createCompanionEngineWithOptions({
      initialNotebook: DEFAULT_NOTEBOOK,
      llmConfig: { apiKey: 'test-key', model: 'mock-model' },
      refineInterval: 3,
      caller: async (_cfg, messages) => {
        calls.push(messages);
        return calls.length === 1 ? SILENCE_TOKEN : '嗯，我懂';
      },
    });

    const silentRes = await session.initiateFromIdle!({
      source: 'idle',
      idleMinutes: 60,
      allowSilence: true,
    });
    expect(silentRes.silent).toBe(true);
    expect(silentRes.reply).toBe('');
    expect(silentRes.trace.turnIndex).toBe(0);

    const nextRes = await session.reply('還在嗎');
    expect(nextRes.trace.turnIndex).toBe(1);
    expect(calls[1].slice(1)).toEqual([{ role: 'user', content: '還在嗎' }]);
  });
});
