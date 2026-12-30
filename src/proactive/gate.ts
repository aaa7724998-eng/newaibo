import type { ChatTurn } from '../core/types.js';
import type { GateDecision, GateInput, ProactiveConfig, QuietHoursConfig } from './types.js';

export function resolveDefaultTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
  catch { return 'UTC'; }
}

const HOUR = 3_600_000;
/** How eager she is, chosen by the owner: the silence before she writes, and the wait after each unanswered message. */
export const PROACTIVE_PACES = {
  sometimes: { idleThresholdMs: 4 * HOUR, unansweredWaitMs: [0, 20 * HOUR, 72 * HOUR], maxUnansweredStreak: 3 },
  often: { idleThresholdMs: 2 * HOUR, unansweredWaitMs: [0, 3 * HOUR, 6 * HOUR, 20 * HOUR], maxUnansweredStreak: 5 },
  clingy: { idleThresholdMs: HOUR, unansweredWaitMs: [0, 1.5 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR], maxUnansweredStreak: 8 },
} satisfies Record<string, Partial<ProactiveConfig>>;
export type ProactivePace = keyof typeof PROACTIVE_PACES;

/** With nothing on her mind she waits for a long silence; an actual reason (curiosity) needs no wait here. */
export const DEFAULT_PROACTIVE_CONFIG: ProactiveConfig = {
  ...PROACTIVE_PACES.often, enabled: true, tickIntervalMs: 60_000,
  cooldownMs: 30 * 60_000, silentCooldownMs: 10 * 60_000, jitterMs: 10 * 60_000,
  allowSilence: true,
  quietHours: { enabled: true, startHour: 23, endHour: 8, timeZone: resolveDefaultTimeZone() },
  backoffBaseMs: 2_000, backoffMaxMs: 300_000, unfinishedWindowMs: 10 * 60_000,
};

/** Wait after the Nth unanswered message: she keeps reaching out, but ever more gently. */
export const unansweredCooldownMs = (streak: number, config: ProactiveConfig): number =>
  Math.max(config.cooldownMs, config.unansweredWaitMs[Math.min(streak, config.unansweredWaitMs.length - 1)] ?? 0);

const OPEN_THREAD_RE = /([？?]|等等|等一下|晚點|等下|待會|回頭|明天|晚上|下次|再說|還沒想好|先忙|先去|想到再)/;
export const normalizeHour = (h: number): number => ((Math.trunc(h) % 24) + 24) % 24;
const pad2 = (n: number): string => String(n).padStart(2, '0');

function getHourInTimeZone(now: number, timeZone?: string): number {
  const date = new Date(now);
  if (!timeZone) return date.getHours();
  try { return Number(new Intl.DateTimeFormat('en-US', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(date)); }
  catch { return date.getHours(); }
}

export function isWithinQuietHours(now: number, quiet: QuietHoursConfig): boolean {
  if (quiet.enabled === false) return false;
  const start = normalizeHour(quiet.startHour), end = normalizeHour(quiet.endHour);
  if (start === end) return false;
  const hour = getHourInTimeZone(now, quiet.timeZone);
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function formatQuietHours(quiet: QuietHoursConfig): string {
  const tz = quiet.timeZone || resolveDefaultTimeZone();
  return quiet.enabled === false ? `已關閉（${tz}）` : `${pad2(normalizeHour(quiet.startHour))}:00–${pad2(normalizeHour(quiet.endHour))}:00 ${tz}`;
}

export function computeNextCooldownAt(now: number, cooldownMs: number, jitterMs: number, random: () => number = Math.random): number {
  const offset = Math.round(Math.max(0, Math.min(1, random())) * Math.max(0, jitterMs));
  return now + Math.max(0, cooldownMs) + offset;
}

function findOpenThread(history: ChatTurn[]): string | null {
  for (const turn of history.slice(-4).reverse()) {
    const text = turn.content.trim().replace(/\s+/g, ' ');
    if (text.length >= 4 && OPEN_THREAD_RE.test(text)) return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  }
  return null;
}

export function detectUnfinishedThread(history: ChatTurn[], idleMs: number, unfinishedWindowMs: number): string | null {
  return history.length === 0 || idleMs < unfinishedWindowMs ? null : findOpenThread(history);
}

/** Layer 1 pure 0-token hard gate: denies before touching any LLM. */
export function evaluateProactiveGate(input: GateInput): GateDecision {
  const { config, now } = input;
  const deny = (skipReason: Extract<GateDecision, { allowed: false }>['skipReason'], detail: string): GateDecision => ({ allowed: false, skipReason, detail });
  if (!config.enabled) return deny('disabled', '主動發話排程未啟用');
  if (input.activeSseClients <= 0) return deny('no-active-sse', '目前無活躍前景連線（0 Token）');
  if (input.userInFlight) return deny('user-in-flight', '使用者正在傳送訊息');
  if (input.calendarBusy) return deny('calendar-busy', '行事曆顯示忙碌中，強制靜默');
  if (isWithinQuietHours(now, config.quietHours)) return deny('quiet-hours', `目前為免打擾時段（${formatQuietHours(config.quietHours)}）`);
  if (input.unansweredStreak >= config.maxUnansweredStreak) return deny('unanswered-streak', `已達連續未讀上限（${input.unansweredStreak}/${config.maxUnansweredStreak}）`);
  if (now < input.nextAllowedAt) return deny('cooldown', `冷卻抖動尚未到期（剩餘 ${Math.ceil((input.nextAllowedAt - now) / 1000)} 秒）`);
  const idleMs = Math.max(0, now - input.lastActivityAt);
  const idleMinutes = Math.round(idleMs / 60_000);
  const thought = input.curiosityThought;
  if (thought && (!thought.expiresAt || thought.expiresAt > now) && thought.text.trim()) {
    const hint = thought.text.trim();
    return { allowed: true, source: 'curiosity', reason: `心裡想著的事：${hint.slice(0, 48)}`, hint, idleMinutes, curiosityId: thought.id };
  }
  const thread = detectUnfinishedThread(input.history, idleMs, config.unfinishedWindowMs);
  if (thread) return { allowed: true, source: 'unfinished', reason: `延續先前留白：${thread}`, hint: thread, idleMinutes };
  if (idleMs >= config.idleThresholdMs) return { allowed: true, source: 'idle', reason: `靜默間隔達約 ${Math.max(1, idleMinutes)} 分鐘`, idleMinutes };
  return deny('no-trigger', `尚無觸發點（已靜默 ${Math.floor(idleMs / 60_000)} 分鐘 / 門檻 ${Math.round(config.idleThresholdMs / 60_000)} 分鐘）`);
}

export function computeNextTriggerEstimateAt(input: GateInput): number | null {
  const { config, now, lastActivityAt, nextAllowedAt, unansweredStreak, curiosityThought, history } = input;
  if (!config.enabled || unansweredStreak >= config.maxUnansweredStreak) return null;
  const hasFresh = Boolean(curiosityThought && (!curiosityThought.expiresAt || curiosityThought.expiresAt > now) && curiosityThought.text.trim());
  const triggerAt = hasFresh ? now : findOpenThread(history) ? lastActivityAt + Math.min(config.unfinishedWindowMs, config.idleThresholdMs) : lastActivityAt + config.idleThresholdMs;
  let candidate = Math.max(now, nextAllowedAt, triggerAt);
  if (isWithinQuietHours(candidate, config.quietHours)) {
    const d = new Date(candidate);
    d.setMinutes(0, 0, 0);
    candidate = d.getTime() + 3_600_000;
    for (let i = 0; i < 24 && isWithinQuietHours(candidate, config.quietHours); i += 1) candidate += 3_600_000;
  }
  return candidate;
}
