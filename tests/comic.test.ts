import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { balloonColumns, buildPanels, fitsBalloon, narrate, splitReply } from '../src/pwa/comic.js';
import { castFaces, CHAT_POSES, faceFor, FACES, ROOM_PROPS } from '../src/pwa/faces.js';
import { ACTION_CUES } from '../src/pwa/actions.js';
import { armsSvg, CUE_ART } from '../src/pwa/cue-art.js';
import { DRAWN, drawingAt, drawn } from '../src/pwa/drawn-faces.js';
import { backdropSvg, markSvg, voiceOf } from '../src/pwa/effects.js';
import { hamsterMood, hamsterSvg } from '../src/pwa/hamster.js';
import { ACTS, createPerformer, HABITS, pickHabit, readCurves, sampleCurve, type Act } from '../src/pwa/performer.js';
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

describe('acting', () => {
  it('has a still for every face and keeps props out of the chat', () => {
    const props = ['Param', 'Param4', 'Param14', 'Param22'];
    expect(Object.values(ROOM_PROPS).every((p) => Object.keys(p).some((id) => props.includes(id)))).toBe(true);
    for (const face of FACES) {
      expect(fs.existsSync(new URL(`../src/pwa/faces/${face}.webp`, import.meta.url))).toBe(true);
      expect(Object.keys(CHAT_POSES[face]).filter((id) => props.includes(id))).toEqual([]);
    }
  });

  it('only uses parameters her model really has', () => {
    const cdi = JSON.parse(fs.readFileSync(new URL('../public/models/ug/UGOfficial.cdi3.json', import.meta.url), 'utf8'));
    const known = new Set(cdi.Parameters.map((p: { Id: string }) => p.Id));
    const poses = [...Object.values(CHAT_POSES), ...Object.values(ACTS).flatMap((a) => (a as Act).map((b) => b.pose))];
    for (const pose of poses) for (const id of Object.keys(pose)) expect(id === DRAWN || known.has(id), id).toBe(true);
  });

  it('keeps big faces rare and avoids the same plain face twice', () => {
    expect(faceFor('異議！')).toBe('objection');
    expect(faceFor('你一定很難過吧')).not.toBe('sad');
    expect(castFaces(['異議！', '異議！', ...Array(7).fill('嗯'), '異議！']).filter((f) => f === 'objection')).toHaveLength(2);
    expect(castFaces(['嗯', '好', '嗯']).slice(0, 2)).toEqual(['calm', 'aside']);
  });

  it('plays an act, comes back to the held face, and talks only while speaking', () => {
    let out: Record<string, number> = {};
    let finished = 0;
    const her = createPerformer({ write: (p) => { out = p; }, wake: () => {}, random: () => 0.5 });
    const run = (ms: number) => { for (let t = 0; t < ms; t += 16) her.tick(16); };
    her.hold('surprised');
    run(400);
    expect(out.Param26).toBe(1);
    her.play('yawn', () => { finished += 1; });
    run(1800);
    expect(out.Param26).toBe(0);
    expect(out.ParamMouthOpenY).toBeGreaterThan(0.8);
    run(3000);
    expect(finished).toBe(1);
    expect(her.getState().act).toBeNull();
    expect(out.Param26).toBe(1);
    her.hold('calm');
    run(800);
    expect(out.ParamMouthOpenY).toBeLessThan(0.05);
    her.speak(100, 1000);
    run(500);
    expect(out.ParamMouthOpenY).toBeGreaterThan(0.04);
    run(1500);
    expect(out.ParamMouthOpenY).toBeLessThan(0.05);
  });

  it('finds something new to do, and types with the model\'s own hand curves', () => {
    for (const atm of ROOM_ATMOSPHERES) {
      for (const h of HABITS) expect(pickHabit(atm, h.act, Math.random()).act).not.toBe(h.act);
    }
    const curves = readCurves(JSON.parse(fs.readFileSync(new URL('../public/models/ug/loop.motion3.json', import.meta.url), 'utf8')));
    expect(curves).toHaveLength(24);
    const leaf = curves.find((c) => c.id === 'Param31')!;
    expect(sampleCurve(leaf.keys, 0)).toBe(0);
    expect(sampleCurve(leaf.keys, 1.733)).toBeCloseTo(1);
  });
});

it('shows what she means instead of a blank face', () => {
  expect(['藉口！每次都這樣。', '厚，你又偷吃了！', '想得美。', '連下三天啊……', '天啊，也太貴', '小心燙，趁熱喝。', '嘴巴真甜。'].map(faceFor))
    .toEqual(['pout', 'pout', 'teasing', 'calm', 'surprised', 'tender', 'shy']);
  // A second scolding in a row stays cross rather than going blank.
  expect(castFaces(['藉口！', '藉口！'])).toEqual(['pout', 'sulk']);
});

it('uses her whole range in an ordinary chat, and old panels keep their face as the page grows', () => {
  const chat = ['欸，你也太早起了吧。', '早餐吃了嗎？', '那間蛋餅聽起來好好吃。', '要不要去隨便你啦，我又不會攔你。', '欸，這是在稱讚我嗎？', '那當然。', '雨天？', '不過這樣就沒辦法好好休息了。', '辛苦了，坐一下。', '窩著補眠最好。', '還好不是那種很吵的地方。', '好吧。'];
  const cast = castFaces(chat);
  expect(new Set(cast).size).toBeGreaterThanOrEqual(7);
  expect(cast).not.toContain('sulk');
  for (let i = 1; i < cast.length; i += 1) expect(cast[i]).not.toBe(cast[i - 1]);
  const turns = chat.map((content) => ({ role: 'assistant' as const, content, timestamp: '2026-01-01T00:00:00Z' }));
  const facesOf = (from: number) => buildPanels(turns, { now: 0, from }).flatMap((p) => (p.kind === 'hers' ? [p.face] : []));
  expect(facesOf(turns.length - 1)).toEqual(facesOf(0).slice(-facesOf(turns.length - 1).length));
});

it('gives the hamster a mood that fits what was typed', () => {
  expect([hamsterMood('哈哈 對啊'), hamsterMood('今天有點累'), hamsterMood('你吃了嗎'), hamsterMood('好')]).toEqual(['laugh', 'tired', 'ask', 'plain']);
  expect(hamsterSvg('shock')).not.toMatch(/undefined|https?:/);
});

it('gives every drawing a place on a face, and swaps it only behind closed eyes', () => {
  for (const [name, pose] of Object.entries(CHAT_POSES) as [string, Record<string, number>][]) {
    if (DRAWN in pose) expect(drawingAt(pose[DRAWN])?.frames.length, name).toBeGreaterThan(0);
  }
  const seen: { index: number; lid: number }[] = [];
  const p = createPerformer({ write: () => {}, draw: (index, _clock, lid) => seen.push({ index, lid }), wake: () => {}, random: () => 0.5 });
  p.tick(16);
  p.hold('dizzy');
  for (let i = 0; i < 30; i += 1) p.tick(16);
  const swap = seen.findIndex((s) => s.index !== seen[0].index);
  expect(seen[swap].index).toBe(drawn('dizzy'));
  expect(seen[swap].lid).toBeLessThan(0.4);
});

it('lets the balloon tell the tone of voice', () => {
  expect([voiceOf('真的假的？！', 'surprised'), voiceOf('這個偷偷跟你說', 'calm'), voiceOf('慘了', 'worried'), voiceOf('好啊', 'calm')])
    .toEqual(['shout', 'whisper', 'shaky', 'plain']);
  for (const face of FACES) expect(backdropSvg(face) + markSvg(face)).not.toMatch(/undefined|NaN|https?:/);
});

describe('actions are drawn, not written', () => {
  const now = Date.UTC(2026, 2, 1, 4);
  const hers = (content: string) => buildPanels([{ role: 'assistant', content, timestamp: new Date(now).toISOString() }], { now })
    .flatMap((p) => (p.kind === 'hers' ? [p] : []));

  it('acts out a cue and keeps only what she says in the balloon', () => {
    for (const cue of ACTION_CUES) {
      const [first, ...rest] = hers(`（${cue}）早點睡。明天見。`);
      const said = [first, ...rest].map((p) => p.text).join('');
      const art = CUE_ART[cue];
      expect(said, cue).toBe(art ? '早點睡。明天見。' : `（${cue}）早點睡。明天見。`);
      expect(first.cue).toBe(art ? cue : undefined);
      if (art) expect(first.face).toBe(art.face);
      expect(rest.every((p) => p.cue === undefined)).toBe(true);
    }
  });

  it('tidies old lines with long stage directions, and draws a cue without words', () => {
    expect(hers('（張開雙臂衝過來）\n好啦。')).toMatchObject([{ text: '好啦。', cue: '抱抱', face: 'hug' }]);
    expect(hers('（抱抱）')).toMatchObject([{ text: '', cue: '抱抱', face: 'hug' }]);
  });

  it('has clean line art and real acts for every cue', () => {
    for (const art of Object.values(CUE_ART)) {
      if (art.arms) expect(armsSvg(art.arms)).not.toMatch(/undefined|NaN|https?:/);
      if (art.act) expect(ACTS[art.act]).toBeDefined();
    }
  });
});
