import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../src/core/types.js';
import { buildLifeContext, restingWishes, traceOrigin } from '../src/life/context.js';
import { parseFactLine } from '../src/life/facts.js';

const at = (d: number) => new Date(2026, 2, d, 12).getTime();
const turn = (role: ChatTurn['role'], content: string, d = 1): ChatTurn => ({ role, content, timestamp: new Date(at(d)).toISOString() });
const fact = (line: string) => parseFactLine(line, 'learned', at(1))!;

describe('who said it first', () => {
  const history = [turn('user', '我住在海邊', 1), turn('assistant', '海邊的烤花枝聽說很有名', 2), turn('user', '下次去吃烤花枝', 3)];

  it('finds the first one to bring it up, and when', () => {
    expect(traceOrigin('烤花枝你是哪裡查到的啊 真的很好吃嗎', history)).toContain('「烤花枝」是你自己在 3/2 先提起的');
    expect(traceOrigin('你怎麼知道我住在海邊', history)).toContain('是對方在 3/1 先跟你說的');
  });

  it('admits it when the source cannot be found, and stays silent otherwise', () => {
    expect(traceOrigin('你怎麼知道的', history)).toContain('說不準');
    expect(traceOrigin('誰跟你說我放假的', history)).toContain('對方親口');
    expect(traceOrigin('烤花枝好吃嗎', history)).toBe('');
  });
});

describe('a wish that has been heard', () => {
  const wish = fact('我・想去的地方：很想吃海邊的烤花枝，等對方放假帶我去');
  const said = ['帶我去吃烤花枝', '烤花枝什麼時候吃', '記得烤花枝喔', '晚安'];
  const input = { facts: [wish], diary: [], cares: [], snapshot: null, userText: '好累', now: at(3), said };

  it('rests after three times', () => {
    expect(restingWishes([wish], said)).toEqual(['烤花枝']);
    expect(restingWishes([wish], said.slice(1))).toEqual([]);
    expect(buildLifeContext(input)).toContain('「烤花枝」的事對方已經聽到了');
  });

  it('comes back when you bring it up, and on the day off', () => {
    expect(buildLifeContext({ ...input, userText: '那烤花枝呢' })).not.toContain('已經聽到');
    expect(buildLifeContext({ ...input, facts: [wish, fact('對方・下次放假：3/3（週二）')] })).not.toContain('已經聽到');
  });
});
