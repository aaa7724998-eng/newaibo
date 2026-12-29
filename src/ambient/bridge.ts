import type { AmbientCollector } from './collector.js';
import type { AmbientConfig, AmbientPermissionsMap, AmbientSnapshot } from './types.js';

export interface AmbientDiagnostics {
  config: AmbientConfig;
  permissions: AmbientPermissionsMap;
  latestSnapshot: AmbientSnapshot | null;
}

/**
 * What the sensors may decide: only whether she should stay quiet because the calendar is busy.
 * They never supply sentences; how she feels about them is up to her (src/life/context.ts).
 */
export interface AmbientProactiveBridge {
  refresh(opts?: { force?: boolean }): Promise<AmbientSnapshot>;
  getProactiveSilence(): { calendarBusy: boolean };
  getBackgroundSyncPatch(): { calendarBusy: boolean; calendarEnabled: boolean };
  getDiagnostics(): AmbientDiagnostics;
}

export function createAmbientProactiveBridge(opts: {
  collector: AmbientCollector;
  onChange?: () => void;
}): AmbientProactiveBridge {
  const isBusy = (): boolean => {
    const calendar = opts.collector.getState().latestSnapshot?.calendar;
    return Boolean(calendar?.available && (calendar.busyNow === true || calendar.busyWithin30m === true));
  };
  return {
    async refresh(refreshOpts = {}) {
      const snapshot = await opts.collector.collect({ force: Boolean(refreshOpts.force) });
      opts.onChange?.();
      return snapshot;
    },
    getProactiveSilence: () => ({ calendarBusy: isBusy() }),
    getBackgroundSyncPatch: () => ({
      calendarBusy: isBusy(),
      calendarEnabled: opts.collector.getState().config.calendarEnabled,
    }),
    getDiagnostics: () => {
      const { config, permissions, latestSnapshot } = opts.collector.getState();
      return { config, permissions, latestSnapshot };
    },
  };
}
