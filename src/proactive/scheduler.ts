import type { ChatTurn, CompanionSession } from '../core/types.js';
import { computeNextCooldownAt, DEFAULT_PROACTIVE_CONFIG, evaluateProactiveGate } from './gate.js';
import type {
  CuriositySource, GateSkipReason, IncidentRecord, IncidentRecorder,
  ProactiveConfig, ProactiveSseEvent, ProactiveStateSnapshot, TickOutcome,
} from './types.js';

export function createMemoryIncidentRecorder(maxEntries = 30): IncidentRecorder {
  const entries: IncidentRecord[] = [];
  return {
    record(entry) { entries.push(entry); if (entries.length > maxEntries) entries.shift(); },
    list: () => [...entries],
  };
}

export function createNullCuriositySource(): CuriositySource {
  return { peekFresh: () => null };
}

export interface ProactiveSchedulerOptions {
  config?: Partial<ProactiveConfig>;
  getSession: () => CompanionSession;
  getHistory: () => ChatTurn[];
  getActiveSseClients: () => number;
  isUserInFlight: () => boolean;
  getEpoch: () => number;
  onProactiveMessage: (event: Omit<ProactiveSseEvent, 'eventId'>) => ProactiveSseEvent;
  curiositySource?: CuriositySource;
  incidentRecorder?: IncidentRecorder;
  now?: () => number;
  random?: () => number;
}

export interface ProactiveScheduler {
  start(): void; stop(): void; tickOnce(): Promise<TickOutcome>;
  notifyUserActivity(at?: number): void; reset(at?: number): void; getStatus(): ProactiveStateSnapshot;
}

export function createProactiveScheduler(opts: ProactiveSchedulerOptions): ProactiveScheduler {
  const config: ProactiveConfig = {
    ...DEFAULT_PROACTIVE_CONFIG, ...opts.config,
    quietHours: { ...DEFAULT_PROACTIVE_CONFIG.quietHours, ...opts.config?.quietHours },
  };
  const nowFn = opts.now ?? (() => Date.now());
  const randomFn = opts.random ?? Math.random;
  const curiosity = opts.curiositySource ?? createNullCuriositySource();
  const incidents = opts.incidentRecorder ?? createMemoryIncidentRecorder();

  let running = false, ticking = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextTickAt: number | null = null;
  let unansweredStreak = 0, nextAllowedAt = 0, consecutiveFailures = 0, currentBackoffMs = 0;
  let lastActivityAt = nowFn();
  let lastSkipReason: GateSkipReason | null = null;
  let lastTrigger: ProactiveStateSnapshot['lastTrigger'] = null;

  const clearTimer = () => { if (timer) clearTimeout(timer); timer = null; nextTickAt = null; };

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
      const decision = evaluateProactiveGate({
        now, config, activeSseClients: opts.getActiveSseClients(), userInFlight: opts.isUserInFlight(),
        unansweredStreak, nextAllowedAt, lastActivityAt, history: opts.getHistory(),
        curiosityThought: curiosity.peekFresh(now),
      });
      if (!decision.allowed) {
        lastSkipReason = decision.skipReason;
        return { status: 'skipped', reason: decision.skipReason, detail: decision.detail };
      }
      const session = opts.getSession();
      if (!session.initiateFromIdle) return { status: 'discarded', reason: 'no-initiator' };

      const startEpoch = opts.getEpoch();
      const res = await session.initiateFromIdle({
        idleMinutes: decision.idleMinutes, hint: decision.hint,
        source: decision.source, reason: decision.reason, allowSilence: true,
      });
      const finishedAt = nowFn();
      consecutiveFailures = 0;
      currentBackoffMs = 0;

      if (opts.getEpoch() !== startEpoch || opts.isUserInFlight()) return { status: 'discarded', reason: 'race-activity' };
      if (opts.getActiveSseClients() <= 0) return { status: 'discarded', reason: 'no-active-sse' };

      nextAllowedAt = computeNextCooldownAt(finishedAt, config.cooldownMs, config.jitterMs, randomFn);
      lastSkipReason = null;
      const createdAt = new Date(finishedAt).toISOString();
      if (res.silent) {
        lastTrigger = { source: decision.source, reason: decision.reason, at: createdAt, silent: true };
        return { status: 'silent', source: decision.source, reason: decision.reason };
      }
      if (decision.curiosityId) curiosity.markConsumed?.(decision.curiosityId, finishedAt);
      unansweredStreak += 1;
      lastActivityAt = finishedAt;
      lastTrigger = { source: decision.source, reason: decision.reason, at: createdAt, silent: false };
      const event = opts.onProactiveMessage({
        turn: {
          role: 'assistant', content: res.reply, timestamp: createdAt,
          proactive: { eventId: 0, source: decision.source, reason: decision.reason, idleMinutes: decision.idleMinutes, curiosityId: decision.curiosityId, createdAt },
        },
        trace: res.trace, notebook: session.getNotebook(),
      });
      return { status: 'sent', event };
    } catch (err) {
      consecutiveFailures += 1;
      currentBackoffMs = Math.min(config.backoffBaseMs * 2 ** (consecutiveFailures - 1), config.backoffMaxMs);
      const message = err instanceof Error ? err.message : String(err);
      incidents.record({
        timestamp: new Date(nowFn()).toISOString(), source: 'proactive-scheduler',
        message, consecutiveFailures, nextBackoffMs: currentBackoffMs,
      });
      return { status: 'error', message, backoffMs: currentBackoffMs };
    } finally {
      ticking = false;
    }
  }

  return {
    start() { if (!running && config.enabled) { running = true; scheduleNext(config.tickIntervalMs); } },
    stop() { running = false; clearTimer(); },
    tickOnce,
    notifyUserActivity(at = nowFn()) { unansweredStreak = 0; lastActivityAt = at; },
    reset(at = nowFn()) {
      unansweredStreak = 0; lastActivityAt = at; nextAllowedAt = 0;
      lastSkipReason = null; lastTrigger = null; consecutiveFailures = 0; currentBackoffMs = 0;
    },
    getStatus: () => ({
      enabled: config.enabled, running, activeSseClients: opts.getActiveSseClients(),
      unansweredStreak, maxUnansweredStreak: config.maxUnansweredStreak, nextAllowedAt, nextTickAt,
      lastActivityAt, lastSkipReason, lastTrigger, consecutiveFailures, currentBackoffMs,
      incidents: incidents.list ? incidents.list() : [],
    }),
  };
}
