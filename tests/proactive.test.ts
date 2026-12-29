import { describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { DEFAULT_NOTEBOOK } from '../src/core/notebook.js';
import { SILENCE_TOKEN } from '../src/core/prompt.js';
import {
  DEFAULT_PROACTIVE_CONFIG,
  computeNextCooldownAt,
  evaluateProactiveGate,
  isWithinQuietHours,
} from '../src/proactive/gate.js';
import { assessProactiveNaturalness, runProactiveRehearsal } from '../src/proactive/rehearsal.js';
import {
  createMemoryIncidentRecorder,
  createProactiveScheduler,
} from '../src/proactive/scheduler.js';
import type { CuriosityThought, ProactiveSseEvent } from '../src/proactive/types.js';

function makeLocalTime(hour: number, minute = 0): number {
  return new Date(2026, 11, 22, hour, minute, 0, 0).getTime();
}

describe('proactive Layer-1 hard gate (0 Token)', () => {
  const baseInput = () => ({
    now: makeLocalTime(14, 0),
    config: { ...DEFAULT_PROACTIVE_CONFIG, idleThresholdMs: 45 * 60_000, quietHours: { startHour: 23, endHour: 8 } },
    activeSseClients: 1,
    userInFlight: false,
    unansweredStreak: 0,
    nextAllowedAt: 0,
    lastActivityAt: makeLocalTime(12, 0),
    history: [],
    curiosityThought: null as CuriosityThought | null,
  });

  it('denies when no active SSE client or during quiet hours', () => {
    const noSse = evaluateProactiveGate({ ...baseInput(), activeSseClients: 0 });
    expect(noSse).toMatchObject({ allowed: false, skipReason: 'no-active-sse' });

    expect(isWithinQuietHours(makeLocalTime(23, 30), { startHour: 23, endHour: 8 })).toBe(true);
    expect(isWithinQuietHours(makeLocalTime(7, 59), { startHour: 23, endHour: 8 })).toBe(true);
    expect(isWithinQuietHours(makeLocalTime(8, 0), { startHour: 23, endHour: 8 })).toBe(false);
    expect(isWithinQuietHours(makeLocalTime(14, 0), { startHour: 13, endHour: 15 })).toBe(true);
    expect(isWithinQuietHours(makeLocalTime(15, 0), { startHour: 13, endHour: 15 })).toBe(false);

    const quiet = evaluateProactiveGate({ ...baseInput(), now: makeLocalTime(1, 0) });
    expect(quiet).toMatchObject({ allowed: false, skipReason: 'quiet-hours' });
    if (!quiet.allowed) expect(quiet.detail).toContain('23:00–08:00');

    expect(isWithinQuietHours(makeLocalTime(1, 0), { enabled: false, startHour: 23, endHour: 8 })).toBe(false);
  });

  it('enforces maxUnansweredStreak and cooldown + jitter', () => {
    const streak = evaluateProactiveGate({ ...baseInput(), unansweredStreak: 3 });
    expect(streak).toMatchObject({ allowed: false, skipReason: 'unanswered-streak' });

    const streak2 = evaluateProactiveGate({
      ...baseInput(),
      unansweredStreak: 1,
      config: { ...DEFAULT_PROACTIVE_CONFIG, idleThresholdMs: 45 * 60_000, maxUnansweredStreak: 2 },
    });
    expect(streak2.allowed).toBe(true);

    const next = computeNextCooldownAt(1000, 30_000, 10_000, () => 0.5);
    expect(next).toBe(36_000);
    const cool = evaluateProactiveGate({ ...baseInput(), nextAllowedAt: baseInput().now + 5000 });
    expect(cool).toMatchObject({ allowed: false, skipReason: 'cooldown' });
  });

  it('prioritizes fresh curiosity > unfinished thread > idle gap and ignores expired curiosity', () => {
    const now = makeLocalTime(14, 0);
    const threadHistory = [
      { role: 'user' as const, content: '晚餐還沒決定，等下再想好了', timestamp: new Date(now - 20 * 60_000).toISOString() },
    ];
    const expired: CuriosityThought = { id: 'c0', text: '過期念頭', createdAt: now - 90_000, expiresAt: now - 1000 };
    const fresh: CuriosityThought = { id: 'c1', text: '超商飯糰海苔為什麼特別脆？', createdAt: now - 5_000, expiresAt: now + 60_000 };

    const withCuriosity = evaluateProactiveGate({
      ...baseInput(),
      now,
      lastActivityAt: now - 15 * 60_000,
      history: threadHistory,
      curiosityThought: fresh,
    });
    expect(withCuriosity).toMatchObject({ allowed: true, source: 'curiosity', curiosityId: 'c1' });

    const withExpired = evaluateProactiveGate({
      ...baseInput(),
      now,
      lastActivityAt: now - 15 * 60_000,
      history: threadHistory,
      curiosityThought: expired,
    });
    expect(withExpired).toMatchObject({ allowed: true, source: 'unfinished' });

    const withIdle = evaluateProactiveGate({
      ...baseInput(),
      now,
      lastActivityAt: now - 60 * 60_000,
      history: [],
      curiosityThought: null,
    });
    expect(withIdle).toMatchObject({ allowed: true, source: 'idle' });
  });
});

describe('proactive scheduler behavior', () => {
  it('keeps 0 LLM calls without SSE, handles Silence-by-Default, streak reset, and race cancellation', async () => {
    let now = makeLocalTime(14, 0);
    let activeSse = 0;
    let inFlight = false;
    let epoch = 0;
    let llmCalls = 0;
    let nextReply = SILENCE_TOKEN;
    const sent: ProactiveSseEvent[] = [];

    const session = createCompanionEngineWithOptions({
      initialNotebook: DEFAULT_NOTEBOOK,
      llmConfig: { apiKey: 'test', model: 'mock' },
      caller: async () => {
        llmCalls += 1;
        if (nextReply === 'RACE') {
          epoch += 1;
          return '不該送出的競態訊息';
        }
        return nextReply;
      },
    });

    const scheduler = createProactiveScheduler({
      config: { idleThresholdMs: 30 * 60_000, cooldownMs: 10 * 60_000, jitterMs: 5 * 60_000, maxUnansweredStreak: 1 },
      getSession: () => session,
      getHistory: () => [],
      getActiveSseClients: () => activeSse,
      isUserInFlight: () => inFlight,
      getEpoch: () => epoch,
      now: () => now,
      random: () => 0.4,
      onProactiveMessage: (payload) => {
        const ev = { ...payload, eventId: sent.length + 1 };
        sent.push(ev);
        return ev;
      },
    });

    now += 40 * 60_000;
    expect((await scheduler.tickOnce()).status).toBe('skipped');
    expect(llmCalls).toBe(0);

    // Silence-by-Default: calls LLM once, emits nothing, sets cooldown + jitter, keeps streak at 0
    activeSse = 1;
    const silentRes = await scheduler.tickOnce();
    expect(silentRes.status).toBe('silent');
    expect(llmCalls).toBe(1);
    expect(sent).toHaveLength(0);
    expect(scheduler.getStatus().unansweredStreak).toBe(0);
    expect(scheduler.getStatus().nextAllowedAt).toBe(now + 12 * 60_000);

    // Blocked by cooldown + jitter
    now += 11 * 60_000;
    expect(await scheduler.tickOnce()).toMatchObject({ status: 'skipped', reason: 'cooldown' });
    expect(llmCalls).toBe(1);

    // Race activity during LLM call discards output cleanly
    now += 2 * 60_000;
    nextReply = 'RACE';
    expect(await scheduler.tickOnce()).toMatchObject({ status: 'discarded', reason: 'race-activity' });
    expect(sent).toHaveLength(0);

    // Real proactive send increments streak to 1 and blocks second consecutive push
    nextReply = '欸，剛泡好熱玄米茶想到你。';
    const okRes = await scheduler.tickOnce();
    expect(okRes.status).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(scheduler.getStatus().unansweredStreak).toBe(1);

    now += 60 * 60_000;
    expect(await scheduler.tickOnce()).toMatchObject({ status: 'skipped', reason: 'unanswered-streak' });

    // User reply resets streak
    scheduler.notifyUserActivity(now);
    expect(scheduler.getStatus().unansweredStreak).toBe(0);
    now += 40 * 60_000;
    expect((await scheduler.tickOnce()).status).toBe('sent');
    expect(sent).toHaveLength(2);
    inFlight = true;
    expect(await scheduler.tickOnce()).toMatchObject({ status: 'skipped', reason: 'user-in-flight' });
  });

  it('records exceptions to incident blackbox with capped exponential backoff and self-heals', async () => {
    let now = makeLocalTime(14, 0);
    let attempts = 0;
    const incidents = createMemoryIncidentRecorder();
    const session = createCompanionEngineWithOptions({
      initialNotebook: DEFAULT_NOTEBOOK,
      llmConfig: { apiKey: 'test', model: 'mock' },
      caller: async () => {
        attempts += 1;
        if (attempts <= 3) throw new Error(`boom-${attempts}`);
        return '恢復正常啦，剛想到你';
      },
    });
    const scheduler = createProactiveScheduler({
      config: { idleThresholdMs: 1000, cooldownMs: 1000, jitterMs: 0, backoffBaseMs: 2000, backoffMaxMs: 5000 },
      getSession: () => session,
      getHistory: () => [],
      getActiveSseClients: () => 1,
      isUserInFlight: () => false,
      getEpoch: () => 0,
      incidentRecorder: incidents,
      now: () => now,
      onProactiveMessage: (p) => ({ ...p, eventId: 1 }),
    });

    now += 5000;
    expect(await scheduler.tickOnce()).toMatchObject({ status: 'error', backoffMs: 2000 });
    expect(await scheduler.tickOnce()).toMatchObject({ status: 'error', backoffMs: 4000 });
    expect(await scheduler.tickOnce()).toMatchObject({ status: 'error', backoffMs: 5000 });
    expect(incidents.list!()).toHaveLength(3);
    expect(incidents.list!()[2].message).toBe('boom-3');

    expect(await scheduler.tickOnce()).toMatchObject({ status: 'sent' });
    expect(scheduler.getStatus().consecutiveFailures).toBe(0);
    expect(scheduler.getStatus().currentBackoffMs).toBe(0);
  });

  it('rehearses all 3 trigger sources and flags push-notification cliches', async () => {
    expect(assessProactiveNaturalness('嗨～在忙嗎？').natural).toBe(false);
    expect(assessProactiveNaturalness('剛泡了熱茶突然想到海苔為什麼都不會軟。').natural).toBe(true);

    const samples = await runProactiveRehearsal({
      llmConfig: { apiKey: 'test', model: 'mock' },
      caller: async (_cfg, msgs) => `隨口一說：${msgs[msgs.length - 1].content.slice(0, 12)}`,
    });
    expect(samples.map((s) => s.source)).toEqual(['idle', 'curiosity', 'unfinished']);
    expect(samples.every((s) => s.natural && s.systemPromptChars <= 1200)).toBe(true);
  });
});
