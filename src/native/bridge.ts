import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { BackgroundStatus } from './background-status.js';

export type HapticKind = 'pat' | 'feed' | 'proactive';
export type SecretStorageMode = 'keystore' | 'fallback' | 'empty' | 'web';

export interface KeepAliveStatus {
  isIgnoringBatteryOptimizations: boolean;
  notificationsGranted: boolean;
  dndActive: boolean;
  hapticsEnabled: boolean;
  isXiaomiHyperOs: boolean;
  manufacturer: string;
  model: string;
  sdkInt: number;
}

export interface WindowInsets {
  top: number;
  bottom: number;
  ime: number;
}

export interface PendingProactiveMessage {
  content: string;
  source: 'idle' | 'curiosity' | 'unfinished';
  reason: string;
  createdAt: string;
  careId?: string;
}

export interface BackgroundSyncPayload {
  enabled: boolean;
  quietEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  allowSilence: boolean;
  unansweredStreak: number;
  maxUnansweredStreak: number;
  nextAllowedAt: number;
  lastActivityAt: number;
  idleThresholdMs: number;
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  notebook: string;
  recentTurnsJson: string;
  caresJson?: string; // [{id,text,dueAt,expiresAt}]: what she may bring up while the app is closed
  /** The same persona used in chat, so the one who writes is the one who talks. */
  persona?: string;
  lifeContext?: string;
  dayNotesJson?: string; // {"YYYY-MM-DD": {today, hers: [[hour, text]]}}
  unansweredWaitsJson?: string; // the wait after the Nth unanswered message
  birthday?: string; // M/D, or empty when unknown
  calendarBusy?: boolean;
  calendarEnabled?: boolean;
}

export interface AiboDeviceNativePlugin {
  saveApiKey(opts: { apiKey: string }): Promise<{ storageMode: SecretStorageMode }>;
  loadApiKey(): Promise<{ apiKey: string; storageMode: SecretStorageMode }>;
  clearApiKey(): Promise<{ cleared: boolean }>;
  setHapticsEnabled(opts: { enabled: boolean }): Promise<{ enabled: boolean }>;
  haptic(opts: { kind: HapticKind }): Promise<{ played: boolean }>;
  getKeepAliveStatus(): Promise<KeepAliveStatus>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  openBatteryOptimizationSettings(): Promise<{ opened: boolean }>;
  openHyperOsAutostartSettings(): Promise<{ opened: boolean }>;
  openHyperOsBatterySaverSettings(): Promise<{ opened: boolean }>;
  getWindowInsets(): Promise<WindowInsets>;
  addListener(eventName: 'appStateChange', listenerFunc: (state: { isActive: boolean }) => void): Promise<PluginListenerHandle>;
}

export interface AiboProactiveNativePlugin {
  syncState(payload: BackgroundSyncPayload): Promise<{ synced: boolean; enabled: boolean }>;
  consumePendingMessages(): Promise<{ messages: PendingProactiveMessage[] }>;
  triggerTestNotification(): Promise<{ enqueued: boolean }>;
  getBackgroundStatus(): Promise<BackgroundStatus>;
}

export interface BackupResult {
  /** Private copy written: used to restore after reinstalling, and by Android's encrypted backup. */
  privateSaved: boolean;
  /** Visible copy, e.g. Documents/Aibo/aibo-backup-2026-12-26.json; empty when it could not be written. */
  location: string;
}

export interface AiboBackupNativePlugin {
  save(opts: { json: string; date: string }): Promise<BackupResult>;
  load(): Promise<{ json: string }>;
}

export interface NativeBridgeDeps {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  devicePlugin?: AiboDeviceNativePlugin;
  proactivePlugin?: AiboProactiveNativePlugin;
  backupPlugin?: AiboBackupNativePlugin;
  rootStyle?: { setProperty: (name: string, value: string) => void } | null;
}

export interface NativeBridge {
  readonly isNative: boolean;
  readonly platform: string;
  loadApiKey(fallbackWebKey?: string): Promise<{ apiKey: string; storageMode: SecretStorageMode }>;
  saveApiKey(apiKey: string): Promise<SecretStorageMode>;
  clearApiKey(): Promise<void>;
  haptic(kind: HapticKind): Promise<boolean>;
  setHapticsEnabled(enabled: boolean): Promise<void>;
  getKeepAliveStatus(): Promise<KeepAliveStatus>;
  requestNotificationPermission(): Promise<boolean>;
  openBatteryOptimizationSettings(): Promise<boolean>;
  openHyperOsAutostartSettings(): Promise<boolean>;
  openHyperOsBatterySaverSettings(): Promise<boolean>;
  syncBackgroundProactive(payload: BackgroundSyncPayload): Promise<boolean>;
  consumePendingProactiveMessages(): Promise<PendingProactiveMessage[]>;
  triggerTestBackgroundPush(): Promise<boolean>;
  getBackgroundStatus(): Promise<BackgroundStatus | null>;
  saveBackup(json: string, date: string): Promise<BackupResult>;
  loadBackup(): Promise<string>;
  applyInitialInsets(): Promise<WindowInsets | null>;
  onAppStateChange(cb: (isActive: boolean) => void): () => void;
}

const DEFAULT_KEEP_ALIVE: KeepAliveStatus = {
  isIgnoringBatteryOptimizations: true,
  notificationsGranted: true,
  dndActive: false,
  hapticsEnabled: true,
  isXiaomiHyperOs: false,
  manufacturer: 'web',
  model: 'browser',
  sdkInt: 0,
};

let cachedDevice: AiboDeviceNativePlugin | null = null;
let cachedProactive: AiboProactiveNativePlugin | null = null;

const getDevice = () => (cachedDevice ??= registerPlugin<AiboDeviceNativePlugin>('AiboDevice'));
const getProactive = () => (cachedProactive ??= registerPlugin<AiboProactiveNativePlugin>('AiboProactive'));
let cachedBackup: AiboBackupNativePlugin | null = null;
const getBackup = () => (cachedBackup ??= registerPlugin<AiboBackupNativePlugin>('AiboBackup'));
const normalizeSource = (raw: unknown): PendingProactiveMessage['source'] =>
  raw === 'curiosity' || raw === 'unfinished' ? raw : 'idle';

async function safeRun<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export function createNativeBridge(deps: NativeBridgeDeps = {}): NativeBridge {
  let detectedPlatform = 'web';
  let isNative = false;
  try {
    detectedPlatform = deps.getPlatform?.() ?? Capacitor.getPlatform();
    isNative = Boolean((deps.isNativePlatform?.() ?? Capacitor.isNativePlatform()) && detectedPlatform === 'android');
  } catch {
    isNative = false;
  }
  const platform = isNative ? 'android' : detectedPlatform;
  const device = isNative ? (deps.devicePlugin ?? getDevice()) : null;
  const proactive = isNative ? (deps.proactivePlugin ?? getProactive()) : null;
  const backup = isNative ? (deps.backupPlugin ?? getBackup()) : null;
  const rootStyle = () =>
    deps.rootStyle !== undefined ? deps.rootStyle : (typeof document !== 'undefined' ? document.documentElement?.style ?? null : null);

  return {
    isNative,
    platform,
    loadApiKey: async (fallbackWebKey = '') => {
      if (!device) return { apiKey: fallbackWebKey.trim(), storageMode: 'web' };
      return safeRun(async () => {
        const res = await device.loadApiKey();
        return { apiKey: typeof res.apiKey === 'string' ? res.apiKey.trim() : '', storageMode: res.storageMode ?? 'empty' };
      }, { apiKey: fallbackWebKey.trim(), storageMode: 'fallback' });
    },
    saveApiKey: async (apiKey) =>
      device ? safeRun(async () => (await device.saveApiKey({ apiKey: apiKey.trim() })).storageMode ?? 'keystore', 'fallback') : 'web',
    clearApiKey: async () => { if (device) await safeRun(() => device.clearApiKey(), undefined); },
    haptic: async (kind) => (device ? safeRun(async () => Boolean((await device.haptic({ kind })).played), false) : false),
    setHapticsEnabled: async (enabled) => { if (device) await safeRun(() => device.setHapticsEnabled({ enabled }), undefined); },
    getKeepAliveStatus: async () => (device ? safeRun(() => device.getKeepAliveStatus(), { ...DEFAULT_KEEP_ALIVE }) : { ...DEFAULT_KEEP_ALIVE }),
    requestNotificationPermission: async () =>
      device ? safeRun(async () => Boolean((await device.requestNotificationPermission()).granted), false) : true,
    openBatteryOptimizationSettings: async () =>
      device ? safeRun(async () => Boolean((await device.openBatteryOptimizationSettings()).opened), false) : false,
    openHyperOsAutostartSettings: async () =>
      device ? safeRun(async () => Boolean((await device.openHyperOsAutostartSettings()).opened), false) : false,
    openHyperOsBatterySaverSettings: async () =>
      device ? safeRun(async () => Boolean((await device.openHyperOsBatterySaverSettings()).opened), false) : false,
    syncBackgroundProactive: async (payload) =>
      proactive ? safeRun(async () => Boolean((await proactive.syncState(payload)).synced), false) : false,
    consumePendingProactiveMessages: async () => {
      if (!proactive) return [];
      return safeRun(async () => {
        const res = await proactive.consumePendingMessages();
        const list = Array.isArray(res?.messages) ? res.messages : [];
        return list
          .filter((m) => typeof m?.content === 'string' && m.content.trim().length > 0)
          .map((m) => ({
            content: m.content.trim(),
            source: normalizeSource(m.source),
            reason: typeof m.reason === 'string' ? m.reason : '背景排程主動問候',
            ...(m.careId ? { careId: m.careId } : {}),
            createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
          }));
      }, []);
    },
    triggerTestBackgroundPush: async () =>
      proactive ? safeRun(async () => Boolean((await proactive.triggerTestNotification()).enqueued), false) : false,
    getBackgroundStatus: async () => (proactive ? safeRun(() => proactive.getBackgroundStatus(), null) : null),
    saveBackup: async (json, date) => {
      const failed = { privateSaved: false, location: '' };
      if (!backup) return failed;
      return safeRun(async () => {
        const res = await backup.save({ json, date });
        return { privateSaved: Boolean(res.privateSaved), location: res.location || '' };
      }, failed);
    },
    loadBackup: async () => (backup ? safeRun(async () => (await backup.load()).json || '', '') : ''),
    applyInitialInsets: async () => {
      if (!device) return null;
      return safeRun(async () => {
        const insets = await device.getWindowInsets();
        const style = rootStyle();
        if (style) {
          style.setProperty('--safe-top', `${Math.max(0, Math.round(insets.top || 0))}px`);
          style.setProperty('--safe-bottom', `${Math.max(0, Math.round(insets.bottom || 0))}px`);
          style.setProperty('--ime-height', `${Math.max(0, Math.round(insets.ime || 0))}px`);
        }
        return insets;
      }, null);
    },
    onAppStateChange: (cb) => {
      if (!device) return () => {};
      let handle: PluginListenerHandle | null = null;
      let disposed = false;
      void device.addListener('appStateChange', (state) => { if (!disposed) cb(Boolean(state?.isActive)); })
        .then((h) => { if (disposed) void h.remove(); else handle = h; })
        .catch(() => {});
      return () => {
        disposed = true;
        if (handle) void handle.remove();
      };
    },
  };
}
