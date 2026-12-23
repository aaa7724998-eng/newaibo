export type AmbientLayerKey = 'base' | 'weather' | 'health' | 'calendar';
export type OptionalAmbientLayer = 'weather' | 'health' | 'calendar';
export type LayerPermissionState = 'granted' | 'denied' | 'unavailable' | 'native-only';
export type AmbientPeriod = 'late-night' | 'morning' | 'noon' | 'afternoon' | 'evening' | 'night';

export interface AmbientConfig {
  weatherEnabled: boolean;
  healthEnabled: boolean;
  calendarEnabled: boolean;
}

export interface AmbientPermissionsMap {
  base: LayerPermissionState;
  weather: LayerPermissionState;
  health: LayerPermissionState;
  calendar: LayerPermissionState;
}

export interface BaseContextSnapshot {
  timestampMs: number;
  localHour: number;
  dayOfWeek: number;
  isWeekend: boolean;
  period: AmbientPeriod;
  timeZone: string;
  batteryPercent: number | null;
  isCharging: boolean | null;
  screenInteractive: boolean;
  screenIdleMs: number;
  dndActive: boolean;
}

export interface WeatherContextSnapshot {
  available: boolean;
  status: string;
  temperatureC?: number | null;
  tempDelta6hC?: number | null;
  isRaining?: boolean;
  rainSoon?: boolean;
  weatherCode?: number | null;
  condition?: string;
  fetchedAtMs?: number;
  fromCache?: boolean;
}

export interface HealthContextSnapshot {
  available: boolean;
  status: string;
  sleepDurationMin?: number | null;
  wakeTimeMs?: number | null;
  todaySteps?: number | null;
  fetchedAtMs?: number;
}

export interface CalendarContextSnapshot {
  available: boolean;
  status: string;
  busyNow?: boolean;
  busyWithin30m?: boolean;
  busyUntilMs?: number | null;
  nextBusyInMin?: number | null;
  fetchedAtMs?: number;
}

export interface AmbientSnapshot {
  capturedAtMs: number;
  base: BaseContextSnapshot;
  weather: WeatherContextSnapshot;
  health: HealthContextSnapshot;
  calendar: CalendarContextSnapshot;
}

export interface AmbientCollectorState {
  isNative: boolean;
  config: AmbientConfig;
  permissions: AmbientPermissionsMap;
  latestSnapshot: AmbientSnapshot | null;
  historyCount: number;
}

export interface AmbientBridgeLike {
  readonly isNative: boolean;
  getBaseContext(): Promise<BaseContextSnapshot>;
  getPermissionStates(): Promise<AmbientPermissionsMap>;
  requestLayerPermission(layer: OptionalAmbientLayer): Promise<LayerPermissionState>;
  getWeatherContext(forceRefresh?: boolean): Promise<WeatherContextSnapshot>;
  getHealthSummary(): Promise<HealthContextSnapshot>;
  getCalendarBusy(): Promise<CalendarContextSnapshot>;
  openHealthConnectSettings(): Promise<boolean>;
}
