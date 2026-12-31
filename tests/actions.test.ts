import { describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { buildPrompt } from '../src/core/prompt.js';
import { ACTION_CUES, actionOf, condenseActions } from '../src/pwa/actions.js';

describe('what she does while she talks', () => {
  it('becomes one short cue, and no spoken word is lost', () => {
    expect(condenseActions('（張開雙臂衝過去，把臉埋進你懷裡）\n\n好啦，抱緊處理。\n\n（輕輕拍了拍你的背）\n辛苦了。')).toBe('（抱抱）好啦，抱緊處理。\n\n辛苦了。');
    expect(condenseActions('欸！（拿枕頭輕輕搥你）（笑出來） 別鬧。')).toBe('（敲敲）欸！ 別鬧。');
    expect(condenseActions('（望向遠方）風好大。')).toBe('風好大。');
    expect(condenseActions('（抱緊你）')).toBe('（抱抱）');
    expect(condenseActions('（望向遠方）')).toBe('（望向遠方）');
  });

  it('leaves brackets inside a sentence alone', () => {
    for (const text of ['下次見是 3/5（週四）對吧？', '全連（FC）了！', '晚安。']) expect(condenseActions(text)).toBe(text);
  });

  it('only ever uses the listed cues, and keeps them when run again', () => {
    for (const cue of ACTION_CUES) {
      const text = `（${cue}）嗨。`;
      expect(condenseActions(text), cue).toBe(text);
      expect(actionOf(text)).toBe(cue);
    }
    expect(actionOf('嗨（笑）')).toBeNull();
  });

  it('cleans what she sees of herself, so long habits fade', async () => {
    let seen: string[] = [];
    const session = createCompanionEngineWithOptions({
      llmConfig: { apiKey: 'x' }, tidyReply: condenseActions,
      initialHistory: [{ role: 'assistant', content: '（慢慢伸了個大懶腰，跳到窗邊）早。', timestamp: '2026-03-01T00:00:00Z' }],
      caller: async (_c, m) => { seen = m.map((x) => x.content); return '（猛地抬起頭笑出來）早安。'; },
    });
    expect((await session.reply('早')).reply).toBe('（嚇一跳）早安。');
    expect(seen[1]).toBe('（伸懶腰）早。');
  });
});

it('asks for a short answer only when she has been going on and the owner has not', () => {
  const now = Date.UTC(2026, 2, 1, 4);
  const turn = (role: 'user' | 'assistant', content: string) => ({ role, content, timestamp: new Date(now).toISOString() });
  const last = (hers: string, mine: string, clock?: number) =>
    buildPrompt('你是 Aibo', '', [turn('assistant', hers), turn('user', mine)], { now: clock }).messages.at(-1)!.content;
  expect(last('長'.repeat(90), '好', now)).toBe('好（像傳訊息那樣，回一兩句、四十字左右）');
  expect(last('嗯，好啊', '好', now)).toBe('好');
  expect(last('長'.repeat(90), '說'.repeat(60), now)).toBe('說'.repeat(60));
  expect(last('長'.repeat(90), '好')).toBe('好');
});
