import type { StorageLike } from '../pwa/storage.js';
import type {
  AmbientBridgeLike, AmbientCollectorState, AmbientConfig, AmbientPermissionsMap,
  AmbientSnapshot, BaseContextSnapshot, CalendarContextSnapshot, HealthContextSnapshot,
  LayerPermissionState, OptionalAmbientLayer, WeatherContextSnapshot,
} from './types.js';

export const AMBIENT_RETENTION_MS = 24 * 60 * 60_000;
export const AMBIENT_MAX_HISTORY = 48;
export const AMBIENT_STORAGE_KEYS = {
  config: 'newaibo.v1.ambientConfig',
  history: 'newaibo.v1.ambientHistory',
} as const;
export const LAYER_TTL_MS = {
  base: 60_000,
  weather: 60 * 60_000,
  health: 30 * 60_000,
  calendar: 5 * 60_000,
} as const;

export interface AmbientCollectorOptions {
  storage: StorageLike;
  bridge: AmbientBridgeLike;
  now?: () => number;
}

export interface AmbientCollector {
  getState(): AmbientCollectorState;
  getHistory(): AmbientSnapshot[];
  refreshPermissions(): Promise<AmbientPermissionsMap>;
  setLayerEnabled(layer: OptionalAmbientLayer, enabled: boolean): Promise<{ enabled: boolean; permission: LayerPermissionState }>;
  collect(opts?: { force?: boolean }): Promise<AmbientSnapshot>;
  prune(at?: number): number;
  clearLocalData(): void;
}

const DEFAULT_CONFIG: AmbientConfig = { weatherEnabled: false, healthEnabled: false, calendarEnabled: false };

function safeParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}

function loadConfig(storage: StorageLike): AmbientConfig {
  const p = safeParse<Partial<AmbientConfig>>(storage.getItem(AMBIENT_STORAGE_KEYS.config));
  if (!p || typeof p !== 'object') return { ...DEFAULT_CONFIG };
  return {
    weatherEnabled: Boolean(p.weatherEnabled),
    healthEnabled: Boolean(p.healthEnabled),
    calendarEnabled: Boolean(p.calendarEnabled),
  };
}

function sanitizeWeather(w: WeatherContextSnapshot): WeatherContextSnapshot {
  return {
    available: Boolean(w.available),
    status: String(w.status || 'unavailable'),
    ...(typeof w.temperatureC === 'number' ? { temperatureC: w.temperatureC } : {}),
    ...(typeof w.tempDelta6hC === 'number' ? { tempDelta6hC: w.tempDelta6hC } : {}),
    ...(typeof w.isRaining === 'boolean' ? { isRaining: w.isRaining } : {}),
    ...(typeof w.rainSoon === 'boolean' ? { rainSoon: w.rainSoon } : {}),
    ...(typeof w.weatherCode === 'number' ? { weatherCode: w.weatherCode } : {}),
    ...(typeof w.condition === 'string' ? { condition: w.condition } : {}),
    ...(typeof w.fetchedAtMs === 'number' ? { fetchedAtMs: w.fetchedAtMs } : {}),
    ...(typeof w.fromCache === 'boolean' ? { fromCache: w.fromCache } : {}),
  };
}

function sanitizeHealth(h: HealthContextSnapshot): HealthContextSnapshot {
  return {
    available: Boolean(h.available),
    status: String(h.status || 'unavailable'),
    ...(typeof h.sleepDurationMin === 'number' ? { sleepDurationMin: h.sleepDurationMin } : {}),
    ...(typeof h.wakeTimeMs === 'number' ? { wakeTimeMs: h.wakeTimeMs } : {}),
    ...(typeof h.todaySteps === 'number' ? { todaySteps: h.todaySteps } : {}),
    ...(typeof h.fetchedAtMs === 'number' ? { fetchedAtMs: h.fetchedAtMs } : {}),
  };
}

function sanitizeCalendar(c: CalendarContextSnapshot): CalendarContextSnapshot {
  return {
    available: Boolean(c.available),
    status: String(c.status || 'unavailable'),
    ...(typeof c.busyNow === 'boolean' ? { busyNow: c.busyNow } : {}),
    ...(typeof c.busyWithin30m === 'boolean' ? { busyWithin30m: c.busyWithin30m } : {}),
    ...(typeof c.busyUntilMs === 'number' ? { busyUntilMs: c.busyUntilMs } : {}),
    ...(typeof c.nextBusyInMin === 'number' ? { nextBusyInMin: c.nextBusyInMin } : {}),
    ...(typeof c.fetchedAtMs === 'number' ? { fetchedAtMs: c.fetchedAtMs } : {}),
  };
}

export function pruneExpiredSnapshots(
  history: AmbientSnapshot[],
  now: number,
  retentionMs = AMBIENT_RETENTION_MS,
): AmbientSnapshot[] {
  const cutoff = now - Math.max(0, retentionMs);
  return history
    .filter((s) => s && typeof s.capturedAtMs === 'number' && s.capturedAtMs >= cutoff)
    .slice(-AMBIENT_MAX_HISTORY);
}

const isFresh = (at: number | undefined, now: number, ttl: number) =>
  typeof at === 'number' && now - at >= 0 && now - at < ttl;

export function createAmbientCollector(opts: AmbientCollectorOptions): AmbientCollector {
  const { storage, bridge } = opts;
  const nowFn = opts.now ?? (() => Date.now());
  const config: AmbientConfig = loadConfig(storage);
  let permissions: AmbientPermissionsMap = bridge.isNative
    ? { base: 'granted', weather: 'denied', health: 'denied', calendar: 'denied' }
    : { base: 'granted', weather: 'native-only', health: 'native-only', calendar: 'native-only' };
  const rawHist = safeParse<AmbientSnapshot[]>(storage.getItem(AMBIENT_STORAGE_KEYS.history));
  let history: AmbientSnapshot[] = Array.isArray(rawHist) ? pruneExpiredSnapshots(rawHist, nowFn()) : [];

  let baseCache: { at: number; data: BaseContextSnapshot } | null = null;
  let weatherCache: { at: number; data: WeatherContextSnapshot } | null = null;
  let healthCache: { at: number; data: HealthContextSnapshot } | null = null;
  let calendarCache: { at: number; data: CalendarContextSnapshot } | null = null;

  const persistConfig = () => storage.setItem(AMBIENT_STORAGE_KEYS.config, JSON.stringify(config));
  const persistHistory = () => storage.setItem(AMBIENT_STORAGE_KEYS.history, JSON.stringify(history));
  const isEnabled = (layer: OptionalAmbientLayer) =>
    layer === 'weather' ? config.weatherEnabled : layer === 'health' ? config.healthEnabled : config.calendarEnabled;
  const setEnabledFlag = (layer: OptionalAmbientLayer, val: boolean) => {
    if (layer === 'weather') config.weatherEnabled = val;
    else if (layer === 'health') config.healthEnabled = val;
    else config.calendarEnabled = val;
    persistConfig();
  };
  const dropCache = (layer: OptionalAmbientLayer) => {
    if (layer === 'weather') weatherCache = null;
    else if (layer === 'health') healthCache = null;
    else calendarCache = null;
  };

  const collectOptional = async <T extends { available: boolean; status: string }>(
    layer: OptionalAmbientLayer, cache: { at: number; data: T } | null, ttl: number, force: boolean,
    fetcher: () => Promise<T>, sanitize: (val: T) => T, setCache: (next: { at: number; data: T }) => void, now: number,
  ): Promise<T> => {
    if (!bridge.isNative) return { available: false, status: 'native-only' } as T;
    if (!isEnabled(layer)) return { available: false, status: 'disabled' } as T;
    if (!force && cache && isFresh(cache.at, now, ttl)) {
      return layer === 'weather' ? ({ ...cache.data, fromCache: true } as T) : cache.data;
    }
    const fresh = sanitize(await fetcher());
    setCache({ at: now, data: fresh });
    return fresh;
  };

  const collect = async (options: { force?: boolean } = {}): Promise<AmbientSnapshot> => {
    const force = Boolean(options.force);
    const now = nowFn();
    const base = !force && baseCache && isFresh(baseCache.at, now, LAYER_TTL_MS.base)
      ? baseCache.data
      : (baseCache = { at: now, data: await bridge.getBaseContext() }).data;
    const [weather, health, calendar] = await Promise.all([
      collectOptional('weather', weatherCache, LAYER_TTL_MS.weather, force, () => bridge.getWeatherContext(force), sanitizeWeather, (v) => { weatherCache = v; }, now),
      collectOptional('health', healthCache, LAYER_TTL_MS.health, force, () => bridge.getHealthSummary(), sanitizeHealth, (v) => { healthCache = v; }, now),
      collectOptional('calendar', calendarCache, LAYER_TTL_MS.calendar, force, () => bridge.getCalendarBusy(), sanitizeCalendar, (v) => { calendarCache = v; }, now),
    ]);
    const snapshot: AmbientSnapshot = { capturedAtMs: now, base, weather, health, calendar };
    history = pruneExpiredSnapshots([...history, snapshot], now);
    persistHistory();
    return snapshot;
  };

  return {
    getState: () => ({
      isNative: bridge.isNative,
      config: { ...config },
      permissions: { ...permissions },
      latestSnapshot: history.length > 0 ? history[history.length - 1] : null,
      historyCount: history.length,
    }),
    getHistory: () => [...history],
    refreshPermissions: async () => { permissions = await bridge.getPermissionStates(); return { ...permissions }; },
    setLayerEnabled: async (layer, enabled) => {
      if (!enabled) { setEnabledFlag(layer, false); dropCache(layer); return { enabled: false, permission: permissions[layer] }; }
      if (!bridge.isNative) { setEnabledFlag(layer, false); permissions[layer] = 'native-only'; return { enabled: false, permission: 'native-only' }; }
      const perm = await bridge.requestLayerPermission(layer);
      permissions[layer] = perm;
      if (perm !== 'granted') { setEnabledFlag(layer, false); dropCache(layer); return { enabled: false, permission: perm }; }
      setEnabledFlag(layer, true);
      await collect({ force: false });
      return { enabled: true, permission: perm };
    },
    collect,
    prune: (at = nowFn()) => {
      const before = history.length;
      history = pruneExpiredSnapshots(history, at);
      persistHistory();
      return before - history.length;
    },
    clearLocalData: () => {
      history = []; baseCache = null; weatherCache = null; healthCache = null; calendarCache = null;
      storage.removeItem(AMBIENT_STORAGE_KEYS.history);
    },
  };
}
