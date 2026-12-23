import { describe, expect, it, vi } from 'vitest';
import { AMBIENT_COOLDOWNS_KEY, createAmbientProactiveBridge } from '../src/ambient/bridge.js';
import { createAmbientCollector } from '../src/ambient/collector.js';
import {
  CATEGORY_COOLDOWN_MS,
  MAX_FIREWALL_CUE_CHARS,
  evaluateAmbientFirewall,
  sanitizeFirewallCue,
} from '../src/ambient/summarizer.js';
import type { AmbientBridgeLike, AmbientSnapshot } from '../src/ambient/types.js';
import { NEGATIVE_RULE_PATTERNS } from '../scripts/guard.mjs';
import { DEFAULT_PROACTIVE_CONFIG, evaluateProactiveGate } from '../src/proactive/gate.js';
import type { StorageLike } from '../src/pwa/storage.js';

function makeMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}

function makeSnapshot(overrides: {
  timestampMs?: number;
  dndActive?: boolean;
  batteryPercent?: number | null;
  isCharging?: boolean | null;
  screenInteractive?: boolean;
  weather?: Partial<AmbientSnapshot['weather']>;
  health?: Partial<AmbientSnapshot['health']>;
  calendar?: Partial<AmbientSnapshot['calendar']>;
} = {}): AmbientSnapshot {
  const ts = overrides.timestampMs ?? new Date(2026, 11, 23, 14, 0, 0).getTime();
  return {
    capturedAtMs: ts,
    base: {
      timestampMs: ts,
      localHour: new Date(ts).getHours(),
      dayOfWeek: new Date(ts).getDay(),
      isWeekend: false,
      period: 'afternoon',
      timeZone: 'Asia/Taipei',
      batteryPercent: overrides.batteryPercent !== undefined ? overrides.batteryPercent : 68,
      isCharging: overrides.isCharging !== undefined ? overrides.isCharging : false,
      screenInteractive: overrides.screenInteractive ?? true,
      screenIdleMs: 0,
      dndActive: overrides.dndActive ?? false,
    },
    weather: { available: false, status: 'disabled', ...overrides.weather },
    health: { available: false, status: 'disabled', ...overrides.health },
    calendar: { available: false, status: 'disabled', ...overrides.calendar },
  };
}

function assertCleanCue(cue: string | null) {
  expect(cue).not.toBeNull();
  expect(cue!.length).toBeLessThanOrEqual(MAX_FIREWALL_CUE_CHARS);
  expect(cue).not.toMatch(/\[\/?OS]/i);
  expect(cue).not.toContain('{');
  expect(cue).not.toContain('}');
  expect(cue).not.toMatch(/\d+\.\d{2,}/);
  for (const banned of NEGATIVE_RULE_PATTERNS) {
    expect(cue).not.toContain(banned);
  }
}

describe('Anti-Robot Context Firewall (evaluateAmbientFirewall)', () => {
  it('returns null cue on steady/normal conditions (anti-broadcaster)', () => {
    const snap = makeSnapshot({
      weather: { available: true, status: 'ok', temperatureC: 23, tempDelta6hC: -1.5, isRaining: false, rainSoon: false, condition: 'cloudy' },
      health: { available: true, status: 'ok', sleepDurationMin: 420, todaySteps: 4500 },
      calendar: { available: true, status: 'ok', busyNow: false, busyWithin30m: false },
      batteryPercent: 72,
      isCharging: false,
    });
    const res = evaluateAmbientFirewall(snap);
    expect(res.suppressProactive).toBe(false);
    expect(res.silenceReason).toBeNull();
    expect(res.cue).toBeNull();
    expect(res.category).toBeNull();
  });

  it('enforces hard silence for system DND and busy calendar slots', () => {
    const dnd = evaluateAmbientFirewall(makeSnapshot({
      dndActive: true,
      weather: { available: true, status: 'ok', isRaining: true },
    }));
    expect(dnd.suppressProactive).toBe(true);
    expect(dnd.silenceReason).toBe('system-dnd');
    expect(dnd.cue).toBeNull();

    const busyNow = evaluateAmbientFirewall(makeSnapshot({
      calendar: { available: true, status: 'ok', busyNow: true, busyWithin30m: false },
      batteryPercent: 10,
      isCharging: false,
    }));
    expect(busyNow.suppressProactive).toBe(true);
    expect(busyNow.silenceReason).toBe('calendar-busy');
    expect(busyNow.cue).toBeNull();

    const busySoon = evaluateAmbientFirewall(makeSnapshot({
      calendar: { available: true, status: 'ok', busyNow: false, busyWithin30m: true, nextBusyInMin: 15 },
    }));
    expect(busySoon.suppressProactive).toBe(true);
    expect(busySoon.silenceReason).toBe('calendar-busy');

    // Verify foreground proactive gate integration
    const gateBase = {
      now: Date.now(),
      config: { ...DEFAULT_PROACTIVE_CONFIG, quietHours: { enabled: false, startHour: 23, endHour: 8, timeZone: 'Asia/Taipei' } },
      activeSseClients: 1,
      userInFlight: false,
      unansweredStreak: 0,
      nextAllowedAt: 0,
      lastActivityAt: Date.now() - 60 * 60_000,
      history: [],
      curiosityThought: null,
    };
    expect(evaluateProactiveGate({ ...gateBase, systemDnd: true })).toMatchObject({ allowed: false, skipReason: 'system-dnd' });
    expect(evaluateProactiveGate({ ...gateBase, calendarBusy: true })).toMatchObject({ allowed: false, skipReason: 'calendar-busy' });
  });

  it('translates each significant threshold into 1 natural cue without raw numbers or leaks', () => {
    const rain = evaluateAmbientFirewall(makeSnapshot({
      weather: { available: true, status: 'ok', isRaining: true, tempDelta6hC: -1 },
    }));
    expect(rain.category).toBe('weather');
    assertCleanCue(rain.cue);

    const drop = evaluateAmbientFirewall(makeSnapshot({
      weather: { available: true, status: 'ok', isRaining: false, rainSoon: false, tempDelta6hC: -5.5 },
    }));
    expect(drop.category).toBe('weather');
    assertCleanCue(drop.cue);

    const lateNight = evaluateAmbientFirewall(makeSnapshot({
      timestampMs: new Date(2026, 11, 23, 2, 15, 0).getTime(),
      screenInteractive: true,
    }));
    expect(lateNight.category).toBe('late-night');
    assertCleanCue(lateNight.cue);

    const earlyBoundary = evaluateAmbientFirewall(makeSnapshot({
      timestampMs: new Date(2026, 11, 23, 1, 0, 0).getTime(),
      screenInteractive: true,
    }));
    expect(earlyBoundary.cue).toBeNull();

    const screenOffLate = evaluateAmbientFirewall(makeSnapshot({
      timestampMs: new Date(2026, 11, 23, 2, 15, 0).getTime(),
      screenInteractive: false,
    }));
    expect(screenOffLate.cue).toBeNull();

    const shortSleep = evaluateAmbientFirewall(makeSnapshot({
      health: { available: true, status: 'ok', sleepDurationMin: 300 },
    }));
    expect(shortSleep.category).toBe('sleep');
    assertCleanCue(shortSleep.cue);

    const manySteps = evaluateAmbientFirewall(makeSnapshot({
      health: { available: true, status: 'ok', todaySteps: 12_345 },
    }));
    expect(manySteps.category).toBe('steps');
    assertCleanCue(manySteps.cue);

    const lowBat = evaluateAmbientFirewall(makeSnapshot({ batteryPercent: 12, isCharging: false }));
    expect(lowBat.category).toBe('battery');
    assertCleanCue(lowBat.cue);

    const chargingLowBat = evaluateAmbientFirewall(makeSnapshot({ batteryPercent: 12, isCharging: true }));
    expect(chargingLowBat.cue).toBeNull();
  });

  it('enforces per-category cooldowns and sanitizes stray OS/JSON characters', () => {
    const t0 = new Date(2026, 11, 23, 15, 0, 0).getTime();
    const lowBatSnap = makeSnapshot({ timestampMs: t0, batteryPercent: 11, isCharging: false });

    const first = evaluateAmbientFirewall(lowBatSnap, {}, t0);
    expect(first.category).toBe('battery');
    expect(first.cue).not.toBeNull();

    // Within 4h cooldown -> suppressed by cooldown
    const second = evaluateAmbientFirewall(lowBatSnap, first.updatedCooldowns, t0 + 30 * 60_000);
    expect(second.cue).toBeNull();
    expect(second.skippedByCooldown).toContain('battery');
    expect(second.cooldownRemainingMs.battery).toBe(CATEGORY_COOLDOWN_MS.battery - 30 * 60_000);

    // After 4h cooldown expires -> allowed again
    const third = evaluateAmbientFirewall(lowBatSnap, first.updatedCooldowns, t0 + CATEGORY_COOLDOWN_MS.battery + 1000);
    expect(third.category).toBe('battery');
    expect(third.cue).not.toBeNull();

    expect(sanitizeFirewallCue('[OS]mood=calm[/OS] {下雨} 好像變涼了\n快穿外套')).toBe('下雨 好像變涼了 快穿外套');
  });
});

describe('Ambient-to-Proactive low-intrusion bridge', () => {
  it('pushes natural cues into curiosity queue, persists cooldowns, and clears hint on silence', async () => {
    let nowMs = new Date(2026, 11, 23, 16, 0, 0).getTime();
    let dnd = false;
    const storage = makeMemoryStorage();
    const pushSensoryThought = vi.fn(() => true);

    const mockBridge: AmbientBridgeLike = {
      isNative: true,
      getBaseContext: vi.fn(async () => makeSnapshot({ timestampMs: nowMs, dndActive: dnd, batteryPercent: 10, isCharging: false }).base),
      getPermissionStates: vi.fn(async () => ({ base: 'granted' as const, weather: 'denied' as const, health: 'denied' as const, calendar: 'denied' as const })),
      requestLayerPermission: vi.fn(async () => 'denied' as const),
      getWeatherContext: vi.fn(async () => ({ available: false, status: 'disabled' })),
      getHealthSummary: vi.fn(async () => ({ available: false, status: 'disabled' })),
      getCalendarBusy: vi.fn(async () => ({ available: false, status: 'disabled' })),
      openHealthConnectSettings: vi.fn(async () => false),
    };

    const collector = createAmbientCollector({ storage, bridge: mockBridge, now: () => nowMs });
    const bridge = createAmbientProactiveBridge({
      collector,
      storage,
      pushSensoryThought,
      now: () => nowMs,
    });

    const first = await bridge.refreshAndEvaluate({ force: true });
    expect(first.firewall.category).toBe('battery');
    expect(pushSensoryThought).toHaveBeenCalledTimes(1);
    expect(bridge.getBackgroundSyncPatch().curiosityHint).toBe(first.firewall.cue);
    expect(storage.data.has(AMBIENT_COOLDOWNS_KEY)).toBe(true);

    // Repeating immediately hits persisted cooldown
    const second = await bridge.refreshAndEvaluate({ force: true });
    expect(second.firewall.cue).toBeNull();
    expect(pushSensoryThought).toHaveBeenCalledTimes(1);

    // When DND activates, silence flag flips true and background hint clears immediately
    dnd = true;
    const silentRes = await bridge.refreshAndEvaluate({ force: true });
    expect(silentRes.firewall.suppressProactive).toBe(true);
    expect(bridge.getProactiveSilence()).toEqual({ systemDnd: true, calendarBusy: false });
    expect(bridge.getBackgroundSyncPatch().curiosityHint).toBe('');

    const diag = bridge.getDiagnostics();
    expect(diag.queuedCueCount).toBe(1);
    expect(diag.cooldownRemainingMs.battery).toBeGreaterThan(0);

    bridge.clearCooldownsAndState();
    expect(storage.data.has(AMBIENT_COOLDOWNS_KEY)).toBe(false);
  });
});
