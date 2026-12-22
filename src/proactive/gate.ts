import type { ChatTurn } from '../core/types.js';
import type { GateDecision, GateInput, ProactiveConfig, QuietHoursConfig } from './types.js';

export const DEFAULT_PROACTIVE_CONFIG: ProactiveConfig = {
  enabled: true,
  tickIntervalMs: 60_000,
  idleThresholdMs: 45 * 60_000,
  cooldownMs: 30 * 60_000,
  jitterMs: 10 * 60_000,
  maxUnansweredStreak: 1,
  quietHours: { startHour: 23, endHour: 8 },
  backoffBaseMs: 2_000,
  backoffMaxMs: 300_000,
  unfinishedWindowMs: 10 * 60_000,
};

const OPEN_THREAD_RE = /([？?]|等等|等一下|晚點|等下|待會|回頭|明天|晚上|下次|再說|還沒想好|先忙|先去|想到再)/;

function getHourInTimeZone(now: number, timeZone?: string): number {
  const date = new Date(now);
  if (!timeZone) return date.getHours();
  try {
    return Number(new Intl.DateTimeFormat('en-US', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(date));
  } catch {
    return date.getHours();
  }
}

export function isWithinQuietHours(now: number, quiet: QuietHoursConfig): boolean {
  const start = ((quiet.startHour % 24) + 24) % 24;
  const end = ((quiet.endHour % 24) + 24) % 24;
  if (start === end) return false;
  const hour = getHourInTimeZone(now, quiet.timeZone);
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function computeNextCooldownAt(
  now: number,
  cooldownMs: number,
  jitterMs: number,
  random: () => number = Math.random,
): number {
  const offset = Math.round(Math.max(0, Math.min(1, random())) * Math.max(0, jitterMs));
  return now + Math.max(0, cooldownMs) + offset;
}

export function detectUnfinishedThread(
  history: ChatTurn[],
  idleMs: number,
  unfinishedWindowMs: number,
): string | null {
  if (history.length === 0 || idleMs < unfinishedWindowMs) return null;
  for (const turn of history.slice(-4).reverse()) {
    const text = turn.content.trim().replace(/\s+/g, ' ');
    if (text.length >= 4 && OPEN_THREAD_RE.test(text)) {
      return text.length > 60 ? `${text.slice(0, 60)}…` : text;
    }
  }
  return null;
}

/** Layer 1 pure 0-token hard gate: denies before touching any LLM. */
export function evaluateProactiveGate(input: GateInput): GateDecision {
  const { config, now } = input;
  const deny = (skipReason: Extract<GateDecision, { allowed: false }>['skipReason'], detail: string): GateDecision =>
    ({ allowed: false, skipReason, detail });
  if (!config.enabled) return deny('disabled', '主動發話排程未啟用');
  if (input.activeSseClients <= 0) return deny('no-active-sse', '目前無活躍 SSE 連線（0 Token）');
  if (input.userInFlight) return deny('user-in-flight', '使用者正在傳送訊息');
  if (isWithinQuietHours(now, config.quietHours)) return deny('quiet-hours', '目前為免打擾時段（Quiet Hours）');
  if (input.unansweredStreak >= config.maxUnansweredStreak) {
    return deny('unanswered-streak', `已達連續未讀上限（${input.unansweredStreak}/${config.maxUnansweredStreak}）`);
  }
  if (now < input.nextAllowedAt) {
    return deny('cooldown', `冷卻抖動尚未到期（剩餘 ${Math.ceil((input.nextAllowedAt - now) / 1000)} 秒）`);
  }

  const idleMs = Math.max(0, now - input.lastActivityAt);
  const idleMinutes = Math.round(idleMs / 60_000);
  const thought = input.curiosityThought;
  if (thought && (!thought.expiresAt || thought.expiresAt > now) && thought.text.trim()) {
    const hint = thought.text.trim();
    return { allowed: true, source: 'curiosity', reason: `剛萌生的新鮮念頭：${hint.slice(0, 48)}`, hint, idleMinutes, curiosityId: thought.id };
  }
  const thread = detectUnfinishedThread(input.history, idleMs, config.unfinishedWindowMs);
  if (thread) return { allowed: true, source: 'unfinished', reason: `延續先前留白：${thread}`, hint: thread, idleMinutes };
  if (idleMs >= config.idleThresholdMs) {
    return { allowed: true, source: 'idle', reason: `靜默間隔達約 ${Math.max(1, idleMinutes)} 分鐘`, idleMinutes };
  }
  return deny('no-trigger', '尚無合適的主動發話觸發點');
}
