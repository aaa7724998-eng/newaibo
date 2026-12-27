import { describe, expect, it, vi } from 'vitest';
import { describeBackgroundRun } from '../src/native/background-status.js';
import {
  createNativeBridge,
  type AiboDeviceNativePlugin,
  type AiboProactiveNativePlugin,
} from '../src/native/bridge.js';
import { createFrameGovernor, type FrameGovernorSnapshot } from '../src/stage/frame-governor.js';

describe('native bridge graceful degradation (web/PWA)', () => {
  it('returns safe defaults and never throws on non-Android environments', async () => {
    const bridge = createNativeBridge({
      isNativePlatform: () => false,
      getPlatform: () => 'web',
    });

    expect(bridge.isNative).toBe(false);
    expect(bridge.platform).toBe('web');
    expect(await bridge.loadApiKey(' web-key ')).toEqual({ apiKey: 'web-key', storageMode: 'web' });
    expect(await bridge.saveApiKey('abc')).toBe('web');
    expect(await bridge.haptic('pat')).toBe(false);
    expect(await bridge.requestNotificationPermission()).toBe(true);
    expect(await bridge.openBatteryOptimizationSettings()).toBe(false);
    expect(await bridge.openHyperOsAutostartSettings()).toBe(false);
    expect(await bridge.openHyperOsBatterySaverSettings()).toBe(false);
    expect(await bridge.consumePendingProactiveMessages()).toEqual([]);
    expect(await bridge.triggerTestBackgroundPush()).toBe(false);
    expect(await bridge.applyInitialInsets()).toBeNull();
    expect(await bridge.getKeepAliveStatus()).toMatchObject({
      isIgnoringBatteryOptimizations: true,
      notificationsGranted: true,
      dndActive: false,
      isXiaomiHyperOs: false,
    });
    const unsub = bridge.onAppStateChange(() => {});
    unsub();
  });
});

describe('native bridge Android plugin integration', () => {
  it('delegates Keystore secrets, haptics, HyperOS keep-alive, insets, sync, and lifecycle', async () => {
    const listeners: Array<(state: { isActive: boolean }) => void> = [];
    const removeListener = vi.fn(async () => {});
    const styleProps = new Map<string, string>();

    const devicePlugin: AiboDeviceNativePlugin = {
      saveApiKey: vi.fn(async () => ({ storageMode: 'keystore' as const })),
      loadApiKey: vi.fn(async () => ({ apiKey: 'secret-placeholder', storageMode: 'keystore' as const })),
      clearApiKey: vi.fn(async () => ({ cleared: true })),
      setHapticsEnabled: vi.fn(async ({ enabled }) => ({ enabled })),
      haptic: vi.fn(async () => ({ played: true })),
      getKeepAliveStatus: vi.fn(async () => ({
        isIgnoringBatteryOptimizations: false,
        notificationsGranted: true,
        dndActive: false,
        hapticsEnabled: true,
        isXiaomiHyperOs: true,
        manufacturer: 'Xiaomi',
        model: 'POCO X8 Pro Max',
        sdkInt: 36,
      })),
      requestNotificationPermission: vi.fn(async () => ({ granted: true })),
      openBatteryOptimizationSettings: vi.fn(async () => ({ opened: true })),
      openHyperOsAutostartSettings: vi.fn(async () => ({ opened: true })),
      openHyperOsBatterySaverSettings: vi.fn(async () => ({ opened: true })),
      getWindowInsets: vi.fn(async () => ({ top: 42, bottom: 24, ime: 310 })),
      addListener: vi.fn(async (_event, cb) => {
        listeners.push(cb);
        return { remove: removeListener };
      }),
    };

    const proactivePlugin: AiboProactiveNativePlugin = {
      syncState: vi.fn(async () => ({ synced: true, enabled: true })),
      consumePendingMessages: vi.fn(async () => ({
        messages: [
          { content: '剛想到你今天忙不忙', source: 'idle' as const, reason: '背景排程', createdAt: '2026-12-23T01:00:00Z' },
          { content: '   ', source: 'idle' as const, reason: 'empty', createdAt: '2026-12-23T01:01:00Z' },
        ],
      })),
      triggerTestNotification: vi.fn(async () => ({ enqueued: true })),
      getBackgroundStatus: vi.fn(async () => ({
        enabled: true,
        lastRunAt: 1000,
        lastSkipReason: '',
        pendingCount: 1,
      })),
    };

    const bridge = createNativeBridge({
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      devicePlugin,
      proactivePlugin,
      rootStyle: { setProperty: (k, v) => styleProps.set(k, v) },
    });

    expect(bridge.isNative).toBe(true);
    expect(await bridge.saveApiKey(' test-key ')).toBe('keystore');
    expect(devicePlugin.saveApiKey).toHaveBeenCalledWith({ apiKey: 'test-key' });
    expect(await bridge.loadApiKey('')).toEqual({ apiKey: 'secret-placeholder', storageMode: 'keystore' });
    expect(await bridge.haptic('feed')).toBe(true);
    expect(devicePlugin.haptic).toHaveBeenCalledWith({ kind: 'feed' });
    expect(await bridge.openHyperOsAutostartSettings()).toBe(true);
    expect(await bridge.openHyperOsBatterySaverSettings()).toBe(true);

    const status = await bridge.getKeepAliveStatus();
    expect(status.isXiaomiHyperOs).toBe(true);
    expect(status.sdkInt).toBe(36);

    const insets = await bridge.applyInitialInsets();
    expect(insets).toEqual({ top: 42, bottom: 24, ime: 310 });
    expect(styleProps.get('--safe-top')).toBe('42px');
    expect(styleProps.get('--safe-bottom')).toBe('24px');
    expect(styleProps.get('--ime-height')).toBe('310px');

    const pending = await bridge.consumePendingProactiveMessages();
    expect(pending).toHaveLength(1);
    expect(pending[0].content).toBe('剛想到你今天忙不忙');

    const synced = await bridge.syncBackgroundProactive({
      enabled: true,
      quietEnabled: true,
      quietStartHour: 23,
      quietEndHour: 8,
      allowSilence: true,
      unansweredStreak: 0,
      maxUnansweredStreak: 1,
      nextAllowedAt: 0,
      lastActivityAt: 1000,
      idleThresholdMs: 2_700_000,
      baseUrl: 'https://example.com/v1',
      model: 'gemini-2.5-flash',
      reasoningEffort: 'none',
      notebook: '',
      recentTurnsJson: '[]',
    });
    expect(synced).toBe(true);
    expect(await bridge.triggerTestBackgroundPush()).toBe(true);

    const events: boolean[] = [];
    const unsub = bridge.onAppStateChange((active) => events.push(active));
    await Promise.resolve();
    listeners.forEach((fn) => fn({ isActive: false }));
    listeners.forEach((fn) => fn({ isActive: true }));
    expect(events).toEqual([false, true]);
    unsub();
    expect(removeListener).toHaveBeenCalled();
  });
});

describe('AMOLED 120Hz dynamic frame governor', () => {
  it('boosts to native/60fps for 4s, throttles to idle 28fps, and halts in background', () => {
    vi.useFakeTimers();
    const transitions: FrameGovernorSnapshot[] = [];
    const gov = createFrameGovernor({
      activeWindowMs: 4000,
      idleFps: 28,
      preference: 'auto',
      onTierChange: (s) => transitions.push(s),
    });

    expect(gov.getSnapshot()).toMatchObject({ tier: 'idle', targetMaxFps: 28 });

    gov.boost();
    expect(gov.getSnapshot()).toMatchObject({ tier: 'active', targetMaxFps: 0 });

    // Extend active window before 4s expires
    vi.advanceTimersByTime(3000);
    gov.boost();
    vi.advanceTimersByTime(3000);
    expect(gov.getSnapshot().tier).toBe('active');

    vi.advanceTimersByTime(1000);
    expect(gov.getSnapshot()).toMatchObject({ tier: 'idle', targetMaxFps: 28 });

    // Switching preference to 60 caps active tier to 60fps
    gov.setPreference('60');
    gov.boost();
    expect(gov.getSnapshot()).toMatchObject({ tier: 'active', targetMaxFps: 60 });

    // Background immediately freezes tier and drops active timer
    gov.setBackground(true);
    expect(gov.getSnapshot()).toMatchObject({ tier: 'background', targetMaxFps: 0 });

    // Resume boosts back to active and settles back to idle
    gov.setBackground(false);
    expect(gov.getSnapshot()).toMatchObject({ tier: 'active', targetMaxFps: 60 });
    vi.advanceTimersByTime(1600);
    expect(gov.getSnapshot()).toMatchObject({ tier: 'idle', targetMaxFps: 28 });

    expect(transitions.length).toBeGreaterThanOrEqual(5);
    gov.destroy();
    vi.useRealTimers();
  });
});

describe('why she did not write', () => {
  const now = new Date(2026, 11, 27, 13, 0).getTime();
  const status = (over = {}) => ({ enabled: true, lastRunAt: now - 10 * 60_000, lastSkipReason: '', pendingCount: 0, ...over });

  it('explains the last background check in plain words', () => {
    expect(describeBackgroundRun(null, now)).toBe('');
    expect(describeBackgroundRun(status(), now)).toBe('背景上次檢查 12/27 12:50，她傳了訊息給你。');
    expect(describeBackgroundRun(status({ lastSkipReason: 'silent' }), now)).toContain('決定先安靜');
    expect(describeBackgroundRun(status({ lastRunAt: 0 }), now)).toContain('還沒有叫醒過她');
    expect(describeBackgroundRun(status({ lastRunAt: now - 5 * 3_600_000 }), now)).toContain('超過兩小時');
  });
});
