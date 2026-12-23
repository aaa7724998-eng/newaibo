import type { StorageLike } from '../pwa/storage.js';
import type { AmbientCollector } from './collector.js';
import {
  AMBIENT_SIGNAL_CATEGORIES,
  evaluateAmbientFirewall,
  type AmbientCooldownMap,
  type AmbientFirewallResult,
  type AmbientSignalCategory,
} from './summarizer.js';
import type {
  AmbientConfig,
  AmbientPermissionsMap,
  AmbientSnapshot,
} from './types.js';

export const AMBIENT_COOLDOWNS_KEY = 'newaibo.v1.ambientCooldowns';
export const AMBIENT_CUE_TTL_MS = 15 * 60_000;

export interface AmbientDiagnostics {
  isNative: boolean;
  config: AmbientConfig;
  permissions: AmbientPermissionsMap;
  latestSnapshot: AmbientSnapshot | null;
  lastFirewall: AmbientFirewallResult | null;
  evaluatedAtMs: number | null;
  queuedCueCount: number;
  cooldownRemainingMs: Record<AmbientSignalCategory, number>;
}

export interface AmbientProactiveBridgeOptions {
  collector: AmbientCollector;
  storage: StorageLike;
  pushSensoryThought: (text: string, topicTag: string, ttlMs?: number) => boolean;
  onChange?: () => void;
  now?: () => number;
}

export interface AmbientProactiveBridge {
  evaluateSnapshot(snapshot: AmbientSnapshot): AmbientFirewallResult;
  refreshAndEvaluate(opts?: { force?: boolean }): Promise<{
    snapshot: AmbientSnapshot;
    firewall: AmbientFirewallResult;
  }>;
  getProactiveSilence(): { systemDnd: boolean; calendarBusy: boolean };
  getBackgroundSyncPatch(): {
    curiosityHint: string;
    calendarBusy: boolean;
    calendarEnabled: boolean;
  };
  getDiagnostics(at?: number): AmbientDiagnostics;
  clearCooldownsAndState(): void;
}

function loadCooldowns(storage: StorageLike): AmbientCooldownMap {
  const raw = storage.getItem(AMBIENT_COOLDOWNS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: AmbientCooldownMap = {};
    for (const cat of AMBIENT_SIGNAL_CATEGORIES) {
      const val = parsed[cat];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) out[cat] = val;
    }
    return out;
  } catch {
    return {};
  }
}

function computeRemaining(
  cooldowns: AmbientCooldownMap,
  now: number,
): Record<AmbientSignalCategory, number> {
  const out = {} as Record<AmbientSignalCategory, number>;
  for (const cat of AMBIENT_SIGNAL_CATEGORIES) {
    const until = cooldowns[cat] ?? 0;
    out[cat] = Math.max(0, until - now);
  }
  return out;
}

export function createAmbientProactiveBridge(
  opts: AmbientProactiveBridgeOptions,
): AmbientProactiveBridge {
  const nowFn = opts.now ?? (() => Date.now());
  let cooldowns: AmbientCooldownMap = loadCooldowns(opts.storage);
  let lastFirewall: AmbientFirewallResult | null = null;
  let evaluatedAtMs: number | null = null;
  let activeCue: { text: string; expiresAt: number } | null = null;
  let queuedCueCount = 0;

  const persistCooldowns = () => {
    opts.storage.setItem(AMBIENT_COOLDOWNS_KEY, JSON.stringify(cooldowns));
  };

  const evaluateSnapshot = (snapshot: AmbientSnapshot): AmbientFirewallResult => {
    const now = nowFn();
    const res = evaluateAmbientFirewall(snapshot, cooldowns, now);
    cooldowns = { ...res.updatedCooldowns };
    persistCooldowns();
    lastFirewall = res;
    evaluatedAtMs = now;

    if (res.suppressProactive) {
      activeCue = null;
    } else if (res.cue && res.category) {
      const accepted = opts.pushSensoryThought(
        res.cue,
        `ambient-${res.category}`,
        AMBIENT_CUE_TTL_MS,
      );
      if (accepted) queuedCueCount += 1;
      activeCue = { text: res.cue, expiresAt: now + AMBIENT_CUE_TTL_MS };
    }
    opts.onChange?.();
    return res;
  };

  return {
    evaluateSnapshot,
    async refreshAndEvaluate(refreshOpts = {}) {
      const snapshot = await opts.collector.collect({ force: Boolean(refreshOpts.force) });
      const firewall = evaluateSnapshot(snapshot);
      return { snapshot, firewall };
    },
    getProactiveSilence: () => {
      const latest = opts.collector.getState().latestSnapshot;
      const systemDnd = Boolean(latest?.base.dndActive);
      const calendarBusy = Boolean(
        latest?.calendar.available &&
          (latest.calendar.busyNow === true || latest.calendar.busyWithin30m === true),
      );
      return { systemDnd, calendarBusy };
    },
    getBackgroundSyncPatch: () => {
      const now = nowFn();
      const st = opts.collector.getState();
      const silence = st.latestSnapshot?.base.dndActive ||
        (st.latestSnapshot?.calendar.available &&
          (st.latestSnapshot.calendar.busyNow === true ||
            st.latestSnapshot.calendar.busyWithin30m === true));
      const freshHint =
        !silence && activeCue && activeCue.expiresAt > now ? activeCue.text : '';
      return {
        curiosityHint: freshHint,
        calendarBusy: Boolean(
          st.latestSnapshot?.calendar.available &&
            (st.latestSnapshot.calendar.busyNow === true ||
              st.latestSnapshot.calendar.busyWithin30m === true),
        ),
        calendarEnabled: st.config.calendarEnabled,
      };
    },
    getDiagnostics: (at = nowFn()) => {
      const st = opts.collector.getState();
      return {
        isNative: st.isNative,
        config: st.config,
        permissions: st.permissions,
        latestSnapshot: st.latestSnapshot,
        lastFirewall,
        evaluatedAtMs,
        queuedCueCount,
        cooldownRemainingMs: computeRemaining(cooldowns, at),
      };
    },
    clearCooldownsAndState: () => {
      cooldowns = {};
      lastFirewall = null;
      evaluatedAtMs = null;
      activeCue = null;
      queuedCueCount = 0;
      opts.storage.removeItem(AMBIENT_COOLDOWNS_KEY);
      opts.onChange?.();
    },
  };
}
