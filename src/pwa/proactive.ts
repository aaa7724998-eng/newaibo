import type { CompanionSession } from '../core/types.js';
import { createCuriosityManager } from '../curiosity/manager.js';
import { createStorageCuriosityStore } from '../curiosity/queue.js';
import type { CuriosityManager, CuriosityStatusSnapshot } from '../curiosity/types.js';
import { DEFAULT_PROACTIVE_CONFIG, PROACTIVE_PACES, unansweredCooldownMs, type ProactivePace } from '../proactive/gate.js';
import { createProactiveScheduler } from '../proactive/scheduler.js';
import type {
  CuriositySource,
  IncidentRecorder,
  ProactiveConfigPatch,
  ProactiveMetadata,
  ProactiveSseEvent,
  ProactiveStateSnapshot,
  TickOutcome,
} from '../proactive/types.js';
import {
  loadProactiveStorage,
  saveProactiveStorage,
  type PwaChatTurn,
  type StorageLike,
} from './storage.js';

export interface PwaLifecycleTarget {
  isVisible(): boolean;
  isOnline(): boolean;
  onVisibilityChange(cb: (visible: boolean) => void): () => void;
  onFocus(cb: () => void): () => void;
  onOnline(cb: () => void): () => void;
}

export function createBrowserLifecycleTarget(): PwaLifecycleTarget {
  const isVisible = () =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible';
  const isOnline = () =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  return {
    isVisible,
    isOnline,
    onVisibilityChange(cb) {
      if (typeof document === 'undefined') return () => {};
      const handler = () => cb(isVisible());
      document.addEventListener('visibilitychange', handler);
      return () => document.removeEventListener('visibilitychange', handler);
    },
    onFocus(cb) {
      if (typeof window === 'undefined') return () => {};
      window.addEventListener('focus', cb);
      return () => window.removeEventListener('focus', cb);
    },
    onOnline(cb) {
      if (typeof window === 'undefined') return () => {};
      window.addEventListener('online', cb);
      return () => window.removeEventListener('online', cb);
    },
  };
}

export interface PwaProactiveControllerOptions {
  storage: StorageLike;
  getSession: () => CompanionSession;
  getHistory: () => PwaChatTurn[];
  hasApiKey: () => boolean;
  isUserInFlight: () => boolean;
  getEpoch: () => number;
  onProactiveTurn: (event: ProactiveSseEvent) => void;
  onStatusChange?: (status: ProactiveStateSnapshot) => void;
  curiositySource?: CuriositySource;
  /** What is on her mind; always comes before passing stimuli such as being petted. */
  cares?: CuriositySource;
  incidentRecorder?: IncidentRecorder;
  getAmbientSilence?: () => { calendarBusy?: boolean };
  lifecycle?: PwaLifecycleTarget;
  configOverrides?: ProactiveConfigPatch;
  now?: () => number;
  random?: () => number;
}

export interface PwaProactiveController {
  start(): void;
  stop(): void;
  tickOnce(): Promise<TickOutcome>;
  wakeAndCheck(): Promise<TickOutcome>;
  refreshCuriosity(force?: boolean): Promise<CuriosityStatusSnapshot | null>;
  pushSensoryThought(text: string, topicTag: string, ttlMs?: number): boolean;
  getCuriosityStatus(): CuriosityStatusSnapshot | null;
  notifyUserActivity(at?: number): void;
  noteBackgroundMessages(count: number, at: number): void;
  reset(at?: number): void;
  updateConfig(patch: ProactiveConfigPatch): ProactiveStateSnapshot;
  getPace(): ProactivePace;
  setPace(pace: ProactivePace): void;
  getStatus(): ProactiveStateSnapshot;
  getLastProactive(): ProactiveMetadata | null;
  dispose(): void;
}

export function createPwaProactiveController(
  opts: PwaProactiveControllerOptions,
): PwaProactiveController {
  const nowFn = opts.now ?? (() => Date.now());
  const lifecycle = opts.lifecycle ?? createBrowserLifecycleTarget();
  const persisted = loadProactiveStorage(opts.storage, nowFn());
  let pace = persisted.pace;
  // A wait set at a slower pace is shortened to the current one.
  const waiting = { ...DEFAULT_PROACTIVE_CONFIG, ...PROACTIVE_PACES[pace], ...opts.configOverrides, quietHours: persisted.quietHours };
  const longestWait = (persisted.lastActivityAt ?? 0) + unansweredCooldownMs(persisted.unansweredStreak ?? 0, waiting) + waiting.jitterMs;
  let lastProactive: ProactiveMetadata | null = persisted.lastProactive;
  let nextEventId = Math.max(
    lastProactive?.eventId ?? 0,
    ...opts.getHistory().map((t) => t.proactive?.eventId ?? 0),
  );

  let curiosityManager: CuriosityManager | null = null;
  const activeCuriosity: CuriositySource = opts.curiositySource ?? (curiosityManager = createCuriosityManager({
    store: createStorageCuriosityStore(opts.storage),
    getNotebook: () => opts.getSession().getNotebook(),
    getTimeZone: () => persisted.quietHours.timeZone,
    now: nowFn,
  }));

  const mind: CuriositySource = {
    peekFresh: (now) => opts.cares?.peekFresh(now) ?? activeCuriosity.peekFresh(now),
    markConsumed: (id, now) => {
      opts.cares?.markConsumed?.(id, now);
      activeCuriosity.markConsumed?.(id, now);
    },
  };

  const persistStatus = (status: ProactiveStateSnapshot) => {
    saveProactiveStorage(opts.storage, {
      enabled: status.enabled,
      pace,
      idleThresholdMs: status.idleThresholdMs,
      allowSilence: status.allowSilence,
      quietHours: status.quietHours,
      lastActivityAt: status.lastActivityAt,
      unansweredStreak: status.unansweredStreak,
      nextAllowedAt: status.nextAllowedAt,
      lastTickAt: status.lastTickAt,
      lastSilentAt: status.lastSilentAt,
      lastProactive,
    });
  };

  const scheduler = createProactiveScheduler({
    config: {
      enabled: persisted.enabled,
      ...PROACTIVE_PACES[pace],
      allowSilence: persisted.allowSilence,
      quietHours: persisted.quietHours,
      ...opts.configOverrides,
    },
    initialState: {
      lastActivityAt: persisted.lastActivityAt,
      unansweredStreak: persisted.unansweredStreak,
      nextAllowedAt: Math.min(persisted.nextAllowedAt ?? 0, longestWait),
      lastTickAt: persisted.lastTickAt,
      lastSilentAt: persisted.lastSilentAt,
    },
    curiositySource: mind,
    incidentRecorder: opts.incidentRecorder,
    getAmbientSilence: opts.getAmbientSilence,
    now: nowFn,
    random: opts.random,
    getSession: opts.getSession,
    getHistory: opts.getHistory,
    getActiveSseClients: () => (opts.hasApiKey() && lifecycle.isOnline() && lifecycle.isVisible() ? 1 : 0),
    isUserInFlight: opts.isUserInFlight,
    getEpoch: opts.getEpoch,
    onStatusChange: (status) => {
      persistStatus(status);
      opts.onStatusChange?.(status);
    },
    onProactiveMessage: (payload) => {
      nextEventId += 1;
      const meta: ProactiveMetadata = { ...payload.turn.proactive, eventId: nextEventId };
      const event: ProactiveSseEvent = {
        eventId: nextEventId,
        turn: { ...payload.turn, proactive: meta },
        trace: payload.trace,
        notebook: payload.notebook,
      };
      lastProactive = meta;
      opts.onProactiveTurn(event);
      return event;
    },
  });

  const refreshCuriosity = async (force = false) => {
    if (!curiosityManager) return null;
    const snap = await curiosityManager.refresh(force);
    opts.onStatusChange?.(scheduler.getStatus());
    return snap;
  };
  const wakeAndCheck = async () => {
    if (curiosityManager) void refreshCuriosity(false);
    return scheduler.tickOnce();
  };
  const unsubs: Array<() => void> = [
    lifecycle.onVisibilityChange((visible) => {
      if (visible) void wakeAndCheck();
      else opts.onStatusChange?.(scheduler.getStatus());
    }),
    lifecycle.onFocus(() => {
      void wakeAndCheck();
    }),
    lifecycle.onOnline(() => {
      void wakeAndCheck();
    }),
  ];

  return {
    start: () => {
      if (curiosityManager) void refreshCuriosity(false);
      scheduler.start();
    },
    stop: () => scheduler.stop(),
    tickOnce: () => scheduler.tickOnce(),
    wakeAndCheck,
    refreshCuriosity,
    pushSensoryThought: (text, topicTag, ttlMs) => {
      if (!curiosityManager) return false;
      const accepted = curiosityManager.pushSensoryThought(text, topicTag, ttlMs);
      if (accepted) opts.onStatusChange?.(scheduler.getStatus());
      return accepted;
    },
    getCuriosityStatus: () => (curiosityManager ? curiosityManager.getStatus(nowFn()) : null),
    notifyUserActivity: (at) => scheduler.notifyUserActivity(at),
    noteBackgroundMessages: (count, at) => scheduler.noteBackgroundMessages(count, at),
    reset: (at) => {
      lastProactive = null;
      scheduler.reset(at);
    },
    getPace: () => pace,
    setPace: (next) => {
      pace = next;
      scheduler.updateConfig(PROACTIVE_PACES[next]);
    },
    updateConfig: (patch) => scheduler.updateConfig(patch),
    getStatus: () => scheduler.getStatus(),
    getLastProactive: () => lastProactive,
    dispose() {
      scheduler.stop();
      while (unsubs.length > 0) unsubs.pop()!();
    },
  };
}
