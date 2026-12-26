import type { ChatTurn, ProactiveTriggerSource, TurnTrace } from '../core/types.js';

export interface QuietHoursConfig { enabled?: boolean; startHour: number; endHour: number; timeZone?: string; }

export interface ProactiveConfig {
  enabled: boolean; tickIntervalMs: number; idleThresholdMs: number;
  cooldownMs: number; silentCooldownMs: number; jitterMs: number;
  maxUnansweredStreak: number; unansweredWaitMs: number[]; allowSilence: boolean; quietHours: QuietHoursConfig;
  backoffBaseMs: number; backoffMaxMs: number; unfinishedWindowMs: number;
}

export type ProactiveConfigPatch = Partial<Omit<ProactiveConfig, 'quietHours'>> & {
  quietHours?: Partial<QuietHoursConfig>;
};

export interface ProactivePersistedRuntime {
  lastActivityAt?: number; unansweredStreak?: number; nextAllowedAt?: number;
  lastTickAt?: number | null; lastSilentAt?: string | null;
}

export interface CuriosityThought { id: string; text: string; createdAt: number; expiresAt?: number; }

/** Decoupled adapter compatible with src/curiosity/. */
export interface CuriositySource {
  peekFresh(now: number): CuriosityThought | null;
  markConsumed?(id: string, now: number): void;
}

export interface IncidentRecord {
  timestamp: string; source: 'proactive-scheduler'; message: string;
  consecutiveFailures: number; nextBackoffMs: number;
}

export interface IncidentRecorder {
  record(entry: IncidentRecord): void;
  list?(): IncidentRecord[];
}

export interface ProactiveMetadata {
  eventId: number; source: ProactiveTriggerSource; reason: string;
  idleMinutes: number; curiosityId?: string; createdAt: string;
}

export type GateSkipReason =
  | 'disabled' | 'no-active-sse' | 'user-in-flight' | 'system-dnd' | 'calendar-busy'
  | 'quiet-hours' | 'unanswered-streak' | 'cooldown' | 'no-trigger';

export type GateDecision =
  | { allowed: false; skipReason: GateSkipReason; detail: string }
  | { allowed: true; source: ProactiveTriggerSource; reason: string; hint?: string; idleMinutes: number; curiosityId?: string };

export interface GateInput {
  now: number; config: ProactiveConfig; activeSseClients: number; userInFlight: boolean;
  unansweredStreak: number; nextAllowedAt: number; lastActivityAt: number;
  history: ChatTurn[]; curiosityThought: CuriosityThought | null;
  systemDnd?: boolean; calendarBusy?: boolean;
}

export interface ProactiveStateSnapshot {
  enabled: boolean; running: boolean; activeSseClients: number;
  unansweredStreak: number; maxUnansweredStreak: number;
  nextAllowedAt: number; nextTickAt: number | null; nextTriggerEstimateAt: number | null;
  lastActivityAt: number; lastTickAt: number | null;
  lastSkipReason: GateSkipReason | null; lastSkipDetail: string | null;
  quietHours: { enabled: boolean; startHour: number; endHour: number; timeZone: string };
  idleThresholdMs: number; silentCooldownMs: number; allowSilence: boolean;
  lastSilentAt: string | null;
  lastTrigger: { source: ProactiveTriggerSource; reason: string; at: string; silent: boolean } | null;
  consecutiveFailures: number; currentBackoffMs: number; incidents: IncidentRecord[];
}

export interface ProactiveSseEvent {
  eventId: number; turn: ChatTurn & { proactive: ProactiveMetadata };
  trace: TurnTrace; notebook: string;
}

export type TickOutcome =
  | { status: 'skipped'; reason: GateSkipReason; detail: string }
  | { status: 'silent'; source: ProactiveTriggerSource; reason: string }
  | { status: 'discarded'; reason: 'race-activity' | 'no-active-sse' | 'no-initiator' }
  | { status: 'sent'; event: ProactiveSseEvent }
  | { status: 'error'; message: string; backoffMs: number };
