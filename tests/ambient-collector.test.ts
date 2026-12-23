import { describe, expect, it, vi } from 'vitest';
import {
  AMBIENT_RETENTION_MS,
  AMBIENT_STORAGE_KEYS,
  createAmbientCollector,
  pruneExpiredSnapshots,
} from '../src/ambient/collector.js';
import type { AmbientBridgeLike, AmbientSnapshot } from '../src/ambient/types.js';
import { createAmbientBridge } from '../src/native/ambient-bridge.js';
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

describe('ambient bridge web graceful degradation', () => {
  it('enables base clock/battery layer and marks optional native layers as native-only', async () => {
    const bridge = createAmbientBridge({
      isNativePlatform: () => false,
      getPlatform: () => 'web',
      now: () => new Date(2026, 11, 23, 2, 30).getTime(),
      getBattery: async () => ({ level: 0.72, charging: true }),
    });

    expect(bridge.isNative).toBe(false);
    const base = await bridge.getBaseContext();
    expect(base.period).toBe('late-night');
    expect(base.batteryPercent).toBe(72);
    expect(base.isCharging).toBe(true);
    expect(base.dndActive).toBe(false);

    expect(await bridge.getPermissionStates()).toEqual({
      base: 'granted',
      weather: 'native-only',
      health: 'native-only',
      calendar: 'native-only',
    });
    expect(await bridge.requestLayerPermission('weather')).toBe('native-only');
    expect(await bridge.getWeatherContext()).toEqual({ available: false, status: 'native-only' });
    expect(await bridge.getHealthSummary()).toEqual({ available: false, status: 'native-only' });
    expect(await bridge.getCalendarBusy()).toEqual({ available: false, status: 'native-only' });
  });
});

describe('ambient collector progressive permissions, TTL cache, and 24h pruning', () => {
  it('keeps optional layers disabled until explicitly enabled and granted', async () => {
    let nowMs = 1_700_000_000_000;
    const storage = makeMemoryStorage();
    const requestLayerPermission = vi.fn(async (layer: string) => (layer === 'calendar' ? 'denied' : 'granted') as 'granted' | 'denied');
    const getWeatherContext = vi.fn(async () => ({
      available: true,
      status: 'ok',
      temperatureC: 19.5,
      tempDelta6hC: -5.2,
      isRaining: true,
      rainSoon: true,
      condition: 'rain',
      fetchedAtMs: nowMs,
      fromCache: false,
      // Attempted extra leaky fields must be stripped by sanitizer
      lat: 25.03,
      lon: 121.56,
    }));
    const getHealthSummary = vi.fn(async () => ({
      available: true,
      status: 'ok',
      sleepDurationMin: 310,
      wakeTimeMs: nowMs - 3_600_000,
      todaySteps: 10250,
      fetchedAtMs: nowMs,
      rawJson: '{"secret":true}',
    }));
    const getCalendarBusy = vi.fn(async () => ({
      available: true,
      status: 'ok',
      busyNow: true,
      title: 'SECRET MEETING',
      description: 'CONFIDENTIAL',
    }));

    const bridge: AmbientBridgeLike = {
      isNative: true,
      getBaseContext: vi.fn(async () => ({
        timestampMs: nowMs,
        localHour: 14,
        dayOfWeek: 3,
        isWeekend: false,
        period: 'afternoon' as const,
        timeZone: 'Asia/Taipei',
        batteryPercent: 55,
        isCharging: false,
        screenInteractive: true,
        screenIdleMs: 0,
        dndActive: false,
      })),
      getPermissionStates: vi.fn(async () => ({
        base: 'granted' as const,
        weather: 'denied' as const,
        health: 'denied' as const,
        calendar: 'denied' as const,
      })),
      requestLayerPermission,
      getWeatherContext,
      getHealthSummary,
      getCalendarBusy,
      openHealthConnectSettings: vi.fn(async () => true),
    };

    const collector = createAmbientCollector({ storage, bridge, now: () => nowMs });

    // Initial collect: all optional layers are opt-in disabled, zero prompts or fetches
    const snap0 = await collector.collect();
    expect(snap0.weather).toEqual({ available: false, status: 'disabled' });
    expect(snap0.health).toEqual({ available: false, status: 'disabled' });
    expect(snap0.calendar).toEqual({ available: false, status: 'disabled' });
    expect(requestLayerPermission).not.toHaveBeenCalled();
    expect(getWeatherContext).not.toHaveBeenCalled();
    expect(getHealthSummary).not.toHaveBeenCalled();
    expect(getCalendarBusy).not.toHaveBeenCalled();

    // Denied calendar stays off and never fetches calendar data
    const calRes = await collector.setLayerEnabled('calendar', true);
    expect(calRes).toEqual({ enabled: false, permission: 'denied' });
    expect(getCalendarBusy).not.toHaveBeenCalled();

    // Granted weather & health enable and fetch cleanly
    expect(await collector.setLayerEnabled('weather', true)).toEqual({ enabled: true, permission: 'granted' });
    expect(await collector.setLayerEnabled('health', true)).toEqual({ enabled: true, permission: 'granted' });
    expect(getWeatherContext).toHaveBeenCalledTimes(1);
    expect(getHealthSummary).toHaveBeenCalledTimes(1);

    // Within TTL: collect hits cache without duplicate native calls
    nowMs += 5 * 60_000;
    const cachedSnap = await collector.collect();
    expect(cachedSnap.weather.fromCache).toBe(true);
    expect(getWeatherContext).toHaveBeenCalledTimes(1);
    expect(getHealthSummary).toHaveBeenCalledTimes(1);

    // Past 30m health TTL (still < 60m weather TTL): only health refetches
    nowMs += 30 * 60_000;
    await collector.collect();
    expect(getWeatherContext).toHaveBeenCalledTimes(1);
    expect(getHealthSummary).toHaveBeenCalledTimes(2);

    // Past 60m weather TTL: weather refetches too
    nowMs += 30 * 60_000;
    await collector.collect();
    expect(getWeatherContext).toHaveBeenCalledTimes(2);

    // Verify zero raw coordinates, raw health JSON, or calendar titles in persisted storage
    const persisted = storage.data.get(AMBIENT_STORAGE_KEYS.history) ?? '';
    for (const forbidden of ['"lat"', '"lon"', 'latitude', 'longitude', 'rawJson', 'SECRET MEETING', 'CONFIDENTIAL']) {
      expect(persisted).not.toContain(forbidden);
    }

    // Clear removes history and caches
    collector.clearLocalData();
    expect(collector.getHistory()).toHaveLength(0);
    expect(storage.data.has(AMBIENT_STORAGE_KEYS.history)).toBe(false);
  });

  it('prunes snapshots older than 24 hours automatically', () => {
    const now = 1_700_100_000_000;
    const makeSnap = (capturedAtMs: number): AmbientSnapshot => ({
      capturedAtMs,
      base: {
        timestampMs: capturedAtMs,
        localHour: 12,
        dayOfWeek: 1,
        isWeekend: false,
        period: 'noon',
        timeZone: 'Asia/Taipei',
        batteryPercent: 80,
        isCharging: false,
        screenInteractive: true,
        screenIdleMs: 0,
        dndActive: false,
      },
      weather: { available: false, status: 'disabled' },
      health: { available: false, status: 'disabled' },
      calendar: { available: false, status: 'disabled' },
    });

    const pruned = pruneExpiredSnapshots([
      makeSnap(now - AMBIENT_RETENTION_MS - 1_000),
      makeSnap(now - AMBIENT_RETENTION_MS + 60_000),
      makeSnap(now),
    ], now);

    expect(pruned).toHaveLength(2);
    expect(pruned[0].capturedAtMs).toBe(now - AMBIENT_RETENTION_MS + 60_000);
    expect(pruned[1].capturedAtMs).toBe(now);
  });
});
