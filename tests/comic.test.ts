import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { balloonColumns, buildPanels, faceFor, fitsBalloon, narrate, splitReply } from '../src/pwa/comic.js';
import { pickLine, renderGamingRoomMarkup, ROOM_SPOTS, spotLines } from '../src/pwa/gaming-room.js';
import { ROOM_ATMOSPHERES } from '../src/stage/cozy-room.js';

const squash = (s: string) => s.replace(/\s/g, '');

describe('manga chat', () => {
  it('never drops a word she said, however long the reply', () => {
    for (const reply of [
      '嗯', '……', '好啦。晚安', '那先不要動。坐著，我陪你發呆。', '第一行\n第二行\n\n第三行。第四句！第五句？',
      '「你確定？」她說。真的嗎～～', 'Google 的 v3.5 出了 https://a.b/c?d=1', '一'.repeat(300),
    ]) {
      const beats = splitReply(reply);
      expect(squash(beats.join(''))).toBe(squash(reply));
      expect(beats.length).toBeLessThanOrEqual(3);
    }
  });

  it('uses vertical balloons only for short Chinese lines and keeps every character', () => {
    expect(fitsBalloon('坐著，我陪你發呆。')).toBe(true);
    expect(fitsBalloon('你看 GitHub 了嗎')).toBe(false);
    expect(fitsBalloon('一'.repeat(19))).toBe(false);
    expect(balloonColumns('坐著，我陪你發呆。')).toEqual(['坐著，', '我陪你發呆']);
    const cols = balloonColumns('一'.repeat(18));
    expect(cols.join('')).toHaveLength(18);
    expect(Math.max(...cols.map((c) => c.length))).toBeLessThanOrEqual(7);
  });

  it('matches her face to the line and narrates the time between talks', () => {
    expect(faceFor('真的假的！')).toBe('surprised');
    expect(faceFor('嗯')).toBe('calm');
    const at = new Date(2026, 11, 26, 18, 12).getTime();
    expect(narrate(at, null, at)).toBe('週六傍晚六點多。');
    expect(narrate(at, at - 3 * 86_400_000, at)).toBe('3 天後，週六傍晚六點多。');
    expect(narrate(new Date(2026, 11, 26, 12, 55).getTime(), null, at)).toBe('週六中午快一點。');
  });

  it('builds panels from turns, with a waiting panel while she thinks', () => {
    const t = new Date(2026, 11, 26, 18, 0).toISOString();
    const panels = buildPanels([
      { role: 'assistant', content: '欸。你在嗎', timestamp: t, proactive: { eventId: 1, source: 'idle', reason: '', idleMinutes: 9, createdAt: t } },
      { role: 'user', content: '在', timestamp: t },
    ], { now: Date.parse(t), thinking: true });
    expect(panels.map((p) => p.kind)).toEqual(['narration', 'hers', 'mine', 'thinking']);
    expect(panels[1]).toMatchObject({ note: '她先開口了' });
  });
});

describe('gaming room', () => {
  it('draws every time of day without external assets, and has lines for every spot', () => {
    for (const atm of ROOM_ATMOSPHERES) {
      const html = renderGamingRoomMarkup(atm, true);
      expect(html).toContain(`is-${atm}`);
      expect(html).toContain('is-paused');
      expect(html).not.toMatch(/https?:\/\/|undefined|NaN/);
      for (const spot of ROOM_SPOTS) expect(spotLines(spot, atm).length).toBeGreaterThan(1);
    }
    expect(pickLine(['a', 'b'], 'a')).toBe('b');
    expect(pickLine(['a', 'b'], 'z')).toBe('a');
  });

  it('opens on the chat page', () => {
    const html = fs.readFileSync(new URL('../src/pwa/index.html', import.meta.url), 'utf8');
    expect(html).toContain('data-tab="chat"');
    expect(html).toContain('下一格換你');
  });
});
