import type { ChatTurn, CompanionSession } from '../core/types.js';
import { unansweredCooldownMs, computeNextCooldownAt, computeNextTriggerEstimateAt, DEFAULT_PROACTIVE_CONFIG, evaluateProactiveGate, normalizeHour, resolveDefaultTimeZone } from './gate.js';
import type {
  CuriositySource, GateSkipReason, IncidentRecord, IncidentRecorder,
  ProactiveConfig, ProactiveConfigPatch, ProactivePersistedRuntime,
  ProactiveSseEvent, ProactiveStateSnapshot, TickOutcome,
} from './types.js';

export function createMemoryIncidentRecorder(maxEntries = 30): IncidentRecorder {
  const entries: IncidentRecord[] = [];
  return {
    record(entry) { entries.push(entry); if (entries.length > maxEntries) entries.shift(); },
    list: () => [...entries],
  };
}
export function createNullCuriositySource(): CuriositySource { return { peekFresh: () => null }; }

export interface ProactiveSchedulerOptions {
  config?: ProactiveConfigPatch;
  initialState?: ProactivePersistedRuntime;
  getSession: () => CompanionSession;
  getHistory: () => ChatTurn[];
  getActiveSseClients: () => number;
  isUserInFlight: () => boolean;
  getEpoch: () => number;
  onProactiveMessage: (event: Omit<ProactiveSseEvent, 'eventId'>) => ProactiveSseEvent;
  onStatusChange?: (status: ProactiveStateSnapshot) => void;
  curiositySource?: CuriositySource;
  incidentRecorder?: IncidentRecorder;
  getAmbientSilence?: () => { calendarBusy?: boolean };
  now?: () => number;
  random?: () => number;
}

export interface ProactiveScheduler {
  start(): void; stop(): void; tickOnce(): Promise<TickOutcome>;
  notifyUserActivity(at?: number): void; noteBackgroundMessages(count: number, at: number): void; reset(at?: number): void;
  updateConfig(patch: ProactiveConfigPatch): ProactiveStateSnapshot;
  getStatus(): ProactiveStateSnapshot;
}

export function createProactiveScheduler(opts: ProactiveSchedulerOptions): ProactiveScheduler {
  const config: ProactiveConfig = {
    ...DEFAULT_PROACTIVE_CONFIG, ...opts.config,
    quietHours: {
      ...DEFAULT_PROACTIVE_CONFIG.quietHours, ...opts.config?.quietHours,
      enabled: opts.config?.quietHours?.enabled ?? DEFAULT_PROACTIVE_CONFIG.quietHours.enabled ?? true,
      timeZone: opts.config?.quietHours?.timeZone || resolveDefaultTimeZone(),
    },
  };
  const nowFn = opts.now ?? (() => Date.now());
  const randomFn = opts.random ?? Math.random;
  const curiosity = opts.curiositySource ?? createNullCuriositySource();
  const incidents = opts.incidentRecorder ?? createMemoryIncidentRecorder();

  let running = false, ticking = false, timer: ReturnType<typeof setTimeout> | null = null;
  let nextTickAt: number | null = null, consecutiveFailures = 0, currentBackoffMs = 0;
  let unansweredStreak = Math.max(0, opts.initialState?.unansweredStreak ?? 0);
  let nextAllowedAt = Math.max(0, opts.initialState?.nextAllowedAt ?? 0);
  let lastActivityAt = opts.initialState?.lastActivityAt ?? nowFn();
  let lastTickAt: number | null = opts.initialState?.lastTickAt ?? null;
  let lastSilentAt: string | null = opts.initialState?.lastSilentAt ?? null;
  let lastSkipReason: GateSkipReason | null = null, lastSkipDetail: string | null = null;
  let lastTrigger: ProactiveStateSnapshot['lastTrigger'] = null;

  const clearTimer = () => { if (timer) clearTimeout(timer); timer = null; nextTickAt = null; };
  const makeGateInput = (now: number) => ({
    now, config, activeSseClients: opts.getActiveSseClients(), userInFlight: opts.isUserInFlight(),
    unansweredStreak, nextAllowedAt, lastActivityAt, history: opts.getHistory(), curiosityThought: curiosity.peekFresh(now),
    ...(opts.getAmbientSilence?.() ?? {}),
  });
  function getStatus(): ProactiveStateSnapshot {
    const now = nowFn();
    return {
      enabled: config.enabled, running, activeSseClients: opts.getActiveSseClients(),
      unansweredStreak, maxUnansweredStreak: config.maxUnansweredStreak,
      nextAllowedAt, nextTickAt, nextTriggerEstimateAt: computeNextTriggerEstimateAt(makeGateInput(now)),
      lastActivityAt, lastTickAt, lastSkipReason, lastSkipDetail,
      quietHours: { enabled: config.quietHours.enabled !== false, startHour: normalizeHour(config.quietHours.startHour), endHour: normalizeHour(config.quietHours.endHour), timeZone: config.quietHours.timeZone || resolveDefaultTimeZone() },
      idleThresholdMs: config.idleThresholdMs, silentCooldownMs: config.silentCooldownMs,
      allowSilence: config.allowSilence, lastSilentAt, lastTrigger,
      consecutiveFailures, currentBackoffMs, incidents: incidents.list ? incidents.list() : [],
    };
  }
  const emitStatus = () => { opts.onStatusChange?.(getStatus()); };

  function recordSent(count: number, at: number): void {
    unansweredStreak += count; lastActivityAt = Math.max(lastActivityAt, at);
    nextAllowedAt = computeNextCooldownAt(at, unansweredCooldownMs(unansweredStreak, config), config.jitterMs, randomFn);
  }

  function scheduleNext(delayMs: number): void {
    clearTimer();
    if (!running || !config.enabled) return;
    const safeDelay = Math.max(20, delayMs);
    nextTickAt = nowFn() + safeDelay;
    timer = setTimeout(async () => {
      timer = null;
      const outcome = await tickOnce();
      if (running) scheduleNext(outcome.status === 'error' ? outcome.backoffMs : config.tickIntervalMs);
    }, safeDelay);
    timer.unref?.();
  }

  async function tickOnce(): Promise<TickOutcome> {
    if (ticking) return { status: 'skipped', reason: 'user-in-flight', detail: '上一輪排程檢查仍在執行' };
    ticking = true;
    try {
      const now = nowFn();
      lastTickAt = now;
      const decision = evaluateProactiveGate(makeGateInput(now));
      if (!decision.allowed) {
        lastSkipReason = decision.skipReason; lastSkipDetail = decision.detail;
        return { status: 'skipped', reason: decision.skipReason, detail: decision.detail };
      }
      const session = opts.getSession();
      if (!session.initiateFromIdle) return { status: 'discarded', reason: 'no-initiator' };
      const startEpoch = opts.getEpoch();
      // Having held back once since you last talked, she speaks up the next time.
      const allowSilence = config.allowSilence && !(lastSilentAt && Date.parse(lastSilentAt) > lastActivityAt);
      const res = await session.initiateFromIdle({ idleMinutes: decision.idleMinutes, hint: decision.hint, source: decision.source, reason: decision.reason, allowSilence });
      const finishedAt = nowFn();
      consecutiveFailures = 0; currentBackoffMs = 0;
      if (opts.getEpoch() !== startEpoch || opts.isUserInFlight()) return { status: 'discarded', reason: 'race-activity' };
      if (opts.getActiveSseClients() <= 0) return { status: 'discarded', reason: 'no-active-sse' };
      lastSkipReason = null; lastSkipDetail = null;
      const createdAt = new Date(finishedAt).toISOString();
      if (res.silent) {
        const silentBase = Math.min(config.cooldownMs, config.silentCooldownMs);
        nextAllowedAt = computeNextCooldownAt(finishedAt, silentBase, Math.min(config.jitterMs, Math.round(silentBase * 0.5)), randomFn);
        lastSilentAt = createdAt; lastTrigger = { source: decision.source, reason: decision.reason, at: createdAt, silent: true };
        return { status: 'silent', source: decision.source, reason: decision.reason };
      }
      if (decision.curiosityId) curiosity.markConsumed?.(decision.curiosityId, finishedAt);
      recordSent(1, finishedAt);
      lastTrigger = { source: decision.source, reason: decision.reason, at: createdAt, silent: false };
      const event = opts.onProactiveMessage({
        turn: { role: 'assistant', content: res.reply, timestamp: createdAt, proactive: { eventId: 0, source: decision.source, reason: decision.reason, idleMinutes: decision.idleMinutes, curiosityId: decision.curiosityId, createdAt } },
        trace: res.trace, notebook: session.getNotebook(),
      });
      return { status: 'sent', event };
    } catch (err) {
      consecutiveFailures += 1;
      currentBackoffMs = Math.min(config.backoffBaseMs * 2 ** (consecutiveFailures - 1), config.backoffMaxMs);
      const message = err instanceof Error ? err.message : String(err);
      incidents.record({ timestamp: new Date(nowFn()).toISOString(), source: 'proactive-scheduler', message, consecutiveFailures, nextBackoffMs: currentBackoffMs });
      return { status: 'error', message, backoffMs: currentBackoffMs };
    } finally { ticking = false; emitStatus(); }
  }

  return {
    start() { if (!running && config.enabled) { running = true; scheduleNext(config.tickIntervalMs); emitStatus(); } },
    stop() { running = false; clearTimer(); emitStatus(); },
    tickOnce,
    notifyUserActivity(at = nowFn()) {
      if (unansweredStreak > 0) nextAllowedAt = Math.min(nextAllowedAt, at + config.cooldownMs);
      unansweredStreak = 0; lastActivityAt = at; emitStatus();
    },
    noteBackgroundMessages(count, at) { if (count > 0) { recordSent(count, at); emitStatus(); } },
    reset(at = nowFn()) {
      unansweredStreak = 0; lastActivityAt = at; nextAllowedAt = 0; lastTickAt = null;
      lastSkipReason = null; lastSkipDetail = null; lastSilentAt = null; lastTrigger = null;
      consecutiveFailures = 0; currentBackoffMs = 0; emitStatus();
    },
    updateConfig(patch: ProactiveConfigPatch) {
      const { quietHours, ...rest } = patch;
      Object.assign(config, rest);
      if (rest.unansweredWaitMs) nextAllowedAt = Math.min(nextAllowedAt, lastActivityAt + unansweredCooldownMs(unansweredStreak, config) + config.jitterMs);
      if (quietHours) {
        config.quietHours = {
          ...config.quietHours, ...quietHours,
          enabled: quietHours.enabled ?? config.quietHours.enabled,
          startHour: quietHours.startHour !== undefined ? normalizeHour(quietHours.startHour) : config.quietHours.startHour,
          endHour: quietHours.endHour !== undefined ? normalizeHour(quietHours.endHour) : config.quietHours.endHour,
          timeZone: quietHours.timeZone || config.quietHours.timeZone || resolveDefaultTimeZone(),
        };
      }
      if (!config.enabled) { running = false; clearTimer(); } else { running = true; scheduleNext(config.tickIntervalMs); }
      const snap = getStatus();
      opts.onStatusChange?.(snap);
      return snap;
    },
    getStatus,
  };
}
