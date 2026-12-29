import { describe, expect, it } from 'vitest';
import { createAmbientProactiveBridge } from '../src/ambient/bridge.js';
import type { AmbientCollector } from '../src/ambient/collector.js';
import type { AmbientSnapshot } from '../src/ambient/types.js';
import { describeCare } from '../src/life/context.js';
import { DEFAULT_PROACTIVE_CONFIG, evaluateProactiveGate } from '../src/proactive/gate.js';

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

const bridgeFor = (snapshot: AmbientSnapshot) => createAmbientProactiveBridge({
  collector: {
    getState: () => ({ latestSnapshot: snapshot, config: { calendarEnabled: true }, permissions: {} }),
    collect: async () => snapshot,
  } as unknown as AmbientCollector,
});

describe('what the sensors may decide', () => {
  it('keeps her quiet for calendar slots, while DND still lets her write silently', async () => {
    const busy = bridgeFor(makeSnapshot({ calendar: { available: true, status: 'ok', busyNow: false, busyWithin30m: true } }));
    expect(busy.getProactiveSilence()).toEqual({ calendarBusy: true });
    expect(busy.getBackgroundSyncPatch()).toEqual({ calendarBusy: true, calendarEnabled: true });
    expect(bridgeFor(makeSnapshot({ dndActive: true })).getProactiveSilence()).toEqual({ calendarBusy: false });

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
    expect(evaluateProactiveGate({ ...gateBase, calendarBusy: true })).toMatchObject({ allowed: false, skipReason: 'calendar-busy' });
  });

  it('treats a rain forecast as a guess and never leaks readings', () => {
    const snap = makeSnapshot({
      weather: { available: true, status: 'ok', isRaining: true },
      health: { available: true, status: 'ok', sleepDurationMin: 300 },
    });
    const feeling = describeCare(snap, snap.capturedAtMs);
    expect(feeling).toContain('可能有雨');
    expect(feeling).not.toMatch(/正在下雨|\d/);
  });
});
