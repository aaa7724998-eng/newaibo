import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  AmbientBridgeLike,
  AmbientPeriod,
  AmbientPermissionsMap,
  BaseContextSnapshot,
  CalendarContextSnapshot,
  HealthContextSnapshot,
  LayerPermissionState,
  OptionalAmbientLayer,
  WeatherContextSnapshot,
} from '../ambient/types.js';

export interface AiboAmbientNativePlugin {
  getBaseContext(): Promise<BaseContextSnapshot>;
  getPermissionStates(): Promise<{ coarseLocation: string; calendar: string }>;
  requestLocationPermission(): Promise<{ granted: boolean }>;
  requestCalendarPermission(): Promise<{ granted: boolean }>;
  getWeatherContext(opts?: { forceRefresh?: boolean }): Promise<WeatherContextSnapshot>;
  getCalendarBusy(): Promise<CalendarContextSnapshot>;
}

export interface AiboHealthNativePlugin {
  checkStatus(): Promise<{
    available: boolean;
    status: string;
    granted: boolean;
    sleepGranted?: boolean;
    stepsGranted?: boolean;
  }>;
  requestPermissions(): Promise<{
    granted: boolean;
    sleepGranted?: boolean;
    stepsGranted?: boolean;
    status?: string;
  }>;
  openHealthConnectSettings(): Promise<{ opened: boolean }>;
  readSummary(): Promise<HealthContextSnapshot>;
}

export interface AmbientBridgeDeps {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  ambientPlugin?: AiboAmbientNativePlugin;
  healthPlugin?: AiboHealthNativePlugin;
  now?: () => number;
  getBattery?: () => Promise<{ level: number; charging: boolean }>;
}

interface BatteryNavigator extends Navigator {
  getBattery?: () => Promise<{ level: number; charging: boolean }>;
}

let cachedAmbient: AiboAmbientNativePlugin | null = null;
let cachedHealth: AiboHealthNativePlugin | null = null;

const getAmbientPlugin = () => (cachedAmbient ??= registerPlugin<AiboAmbientNativePlugin>('AiboAmbient'));
const getHealthPlugin = () => (cachedHealth ??= registerPlugin<AiboHealthNativePlugin>('AiboHealth'));

export function resolveAmbientPeriod(hour: number): AmbientPeriod {
  const h = ((Math.trunc(hour) % 24) + 24) % 24;
  if (h <= 4) return 'late-night';
  if (h <= 10) return 'morning';
  if (h <= 13) return 'noon';
  if (h <= 17) return 'afternoon';
  if (h <= 22) return 'evening';
  return 'night';
}

function resolveTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

async function readWebBaseContext(
  nowMs: number,
  getBattery?: () => Promise<{ level: number; charging: boolean }>,
): Promise<BaseContextSnapshot> {
  const d = new Date(nowMs);
  const hour = d.getHours();
  const dayOfWeek = d.getDay();
  let batteryPercent: number | null = null;
  let isCharging: boolean | null = null;
  try {
    const fn = getBattery ?? (typeof navigator !== 'undefined' ? (navigator as BatteryNavigator).getBattery?.bind(navigator) : undefined);
    if (fn) {
      const bm = await fn();
      if (typeof bm?.level === 'number' && Number.isFinite(bm.level)) {
        batteryPercent = Math.max(0, Math.min(100, Math.round(bm.level * 100)));
      }
      if (typeof bm?.charging === 'boolean') isCharging = bm.charging;
    }
  } catch {
    // Battery API unavailable or blocked; keep null gracefully
  }
  const hidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false;
  return {
    timestampMs: nowMs,
    localHour: hour,
    dayOfWeek,
    isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
    period: resolveAmbientPeriod(hour),
    timeZone: resolveTimeZone(),
    batteryPercent,
    isCharging,
    screenInteractive: !hidden,
    screenIdleMs: 0,
    dndActive: false,
  };
}

async function safeCall<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export function createAmbientBridge(deps: AmbientBridgeDeps = {}): AmbientBridgeLike {
  const nowFn = deps.now ?? (() => Date.now());
  let isNative = false;
  try {
    const platform = deps.getPlatform?.() ?? Capacitor.getPlatform();
    isNative = Boolean((deps.isNativePlatform?.() ?? Capacitor.isNativePlatform()) && platform === 'android');
  } catch {
    isNative = false;
  }

  const ambient = isNative ? (deps.ambientPlugin ?? getAmbientPlugin()) : null;
  const health = isNative ? (deps.healthPlugin ?? getHealthPlugin()) : null;

  return {
    isNative,
    getBaseContext: async () => {
      if (!ambient) return readWebBaseContext(nowFn(), deps.getBattery);
      return safeCall(async () => {
        const res = await ambient.getBaseContext();
        return {
          ...res,
          batteryPercent: typeof res.batteryPercent === 'number' ? res.batteryPercent : null,
          isCharging: typeof res.isCharging === 'boolean' ? res.isCharging : null,
        };
      }, await readWebBaseContext(nowFn(), deps.getBattery));
    },
    getPermissionStates: async (): Promise<AmbientPermissionsMap> => {
      if (!ambient || !health) {
        return { base: 'granted', weather: 'native-only', health: 'native-only', calendar: 'native-only' };
      }
      const [locCal, hc] = await Promise.all([
        safeCall(() => ambient.getPermissionStates(), { coarseLocation: 'denied', calendar: 'denied' }),
        safeCall(() => health.checkStatus(), { available: false, status: 'unavailable', granted: false }),
      ]);
      const healthState: LayerPermissionState = !hc.available
        ? 'unavailable'
        : hc.granted
          ? 'granted'
          : 'denied';
      return {
        base: 'granted',
        weather: locCal.coarseLocation === 'granted' ? 'granted' : 'denied',
        health: healthState,
        calendar: locCal.calendar === 'granted' ? 'granted' : 'denied',
      };
    },
    requestLayerPermission: async (layer: OptionalAmbientLayer): Promise<LayerPermissionState> => {
      if (!ambient || !health) return 'native-only';
      if (layer === 'weather') {
        return safeCall(async () => ((await ambient.requestLocationPermission()).granted ? 'granted' : 'denied'), 'denied');
      }
      if (layer === 'calendar') {
        return safeCall(async () => ((await ambient.requestCalendarPermission()).granted ? 'granted' : 'denied'), 'denied');
      }
      return safeCall(async () => {
        const res = await health.requestPermissions();
        if (res.status === 'unavailable') return 'unavailable';
        return res.granted ? 'granted' : 'denied';
      }, 'unavailable');
    },
    getWeatherContext: async (forceRefresh = false): Promise<WeatherContextSnapshot> => {
      if (!ambient) return { available: false, status: 'native-only' };
      return safeCall(
        () => ambient.getWeatherContext({ forceRefresh }),
        { available: false, status: 'unavailable' },
      );
    },
    getHealthSummary: async (): Promise<HealthContextSnapshot> => {
      if (!health) return { available: false, status: 'native-only' };
      return safeCall<HealthContextSnapshot>(
        async () => ({ ...(await health.readSummary()), fetchedAtMs: nowFn() }),
        { available: false, status: 'unavailable' },
      );
    },
    getCalendarBusy: async (): Promise<CalendarContextSnapshot> => {
      if (!ambient) return { available: false, status: 'native-only' };
      return safeCall<CalendarContextSnapshot>(
        async () => ({ ...(await ambient.getCalendarBusy()), fetchedAtMs: nowFn() }),
        { available: false, status: 'unavailable' },
      );
    },
    openHealthConnectSettings: async () =>
      health ? safeCall(async () => Boolean((await health.openHealthConnectSettings()).opened), false) : false,
  };
}
