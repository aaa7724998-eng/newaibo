import type { AmbientSnapshot } from './types.js';

export type AmbientSignalCategory = 'weather' | 'late-night' | 'sleep' | 'steps' | 'battery';
export type AmbientSilenceReason = 'system-dnd' | 'calendar-busy';
export type AmbientCooldownMap = Partial<Record<AmbientSignalCategory, number>>;

export const AMBIENT_SIGNAL_CATEGORIES: readonly AmbientSignalCategory[] = [
  'weather',
  'late-night',
  'sleep',
  'steps',
  'battery',
];

export const MAX_FIREWALL_CUE_CHARS = 36;

export const CATEGORY_COOLDOWN_MS: Record<AmbientSignalCategory, number> = {
  weather: 5 * 3_600_000,
  'late-night': 8 * 3_600_000,
  sleep: 8 * 3_600_000,
  steps: 6 * 3_600_000,
  battery: 4 * 3_600_000,
};

export interface AmbientFirewallResult {
  suppressProactive: boolean;
  silenceReason: AmbientSilenceReason | null;
  cue: string | null;
  category: AmbientSignalCategory | null;
  triggerDetail: string | null;
  skippedByCooldown: AmbientSignalCategory[];
  cooldownRemainingMs: Record<AmbientSignalCategory, number>;
  updatedCooldowns: AmbientCooldownMap;
}

interface CandidateCue {
  category: AmbientSignalCategory;
  text: string;
  detail: string;
}

export function sanitizeFirewallCue(raw: string): string {
  return raw
    .replace(/\[OS][\s\S]*?\[\/OS]/gi, '')
    .replace(/\[\/?OS]/gi, '')
    .replace(/[{}[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FIREWALL_CUE_CHARS);
}

function buildRemainingMap(
  cooldowns: AmbientCooldownMap,
  now: number,
): Record<AmbientSignalCategory, number> {
  const out = {} as Record<AmbientSignalCategory, number>;
  for (const cat of AMBIENT_SIGNAL_CATEGORIES) {
    const until = cooldowns[cat];
    out[cat] = typeof until === 'number' && Number.isFinite(until) ? Math.max(0, until - now) : 0;
  }
  return out;
}

function collectCandidates(snapshot: AmbientSnapshot): CandidateCue[] {
  const candidates: CandidateCue[] = [];
  const { base, weather, health } = snapshot;

  if (weather.available) {
    if (weather.isRaining || weather.rainSoon) {
      candidates.push({
        category: 'weather',
        text: '外頭好像快下雨了，出門記得帶把傘喔。',
        detail: weather.isRaining ? '降雨中' : '近期降雨機率高',
      });
    } else if (typeof weather.tempDelta6hC === 'number' && weather.tempDelta6hC <= -5) {
      candidates.push({
        category: 'weather',
        text: '感覺等一下會變涼，出門多帶件外套吧。',
        detail: '未來幾小時明顯降溫',
      });
    } else if (typeof weather.tempDelta6hC === 'number' && weather.tempDelta6hC >= 6) {
      candidates.push({
        category: 'weather',
        text: '今天感覺變熱不少，記得多喝點水。',
        detail: '未來幾小時明顯升溫',
      });
    }
  }

  if (base.screenInteractive) {
    const d = new Date(base.timestampMs);
    const mins = d.getHours() * 60 + d.getMinutes();
    if (mins >= 90 && mins <= 270) {
      candidates.push({
        category: 'late-night',
        text: '這麼晚了還在滑手機喔，累了就早點睡吧。',
        detail: '深夜仍亮屏使用中',
      });
    }
  }

  if (
    health.available &&
    typeof health.sleepDurationMin === 'number' &&
    health.sleepDurationMin > 0 &&
    health.sleepDurationMin < 330
  ) {
    candidates.push({
      category: 'sleep',
      text: '昨晚好像沒睡太多，今天有空記得偷瞇一下。',
      detail: '睡眠時長偏短',
    });
  }

  if (health.available && typeof health.todaySteps === 'number' && health.todaySteps >= 10_000) {
    candidates.push({
      category: 'steps',
      text: '今天走了好多路的感覺，回家記得讓腳放鬆一下。',
      detail: '當日活動量達高門檻',
    });
  }

  if (
    typeof base.batteryPercent === 'number' &&
    base.batteryPercent > 0 &&
    base.batteryPercent < 15 &&
    base.isCharging === false
  ) {
    candidates.push({
      category: 'battery',
      text: '手機快沒電了耶，有空先插一下線吧。',
      detail: '低電量且未充電',
    });
  }

  return candidates;
}

/**
 * Pure 0-token Anti-Robot Context Firewall.
 * - Enforces hard silence for system DND and busy calendar slots.
 * - Returns null cue during steady/normal states (anti-broadcaster).
 * - Emits at most 1 natural Taiwanese cue (<= 36 chars) per category cooldown window.
 * - Never includes raw coordinates, exact sensor lists, JSON blobs, or [OS] tags.
 */
export function evaluateAmbientFirewall(
  snapshot: AmbientSnapshot,
  cooldowns: AmbientCooldownMap = {},
  now: number = snapshot.capturedAtMs,
): AmbientFirewallResult {
  const updatedCooldowns: AmbientCooldownMap = { ...cooldowns };

  if (snapshot.base.dndActive) {
    return {
      suppressProactive: true,
      silenceReason: 'system-dnd',
      cue: null,
      category: null,
      triggerDetail: '系統勿擾模式（DND）啟用中',
      skippedByCooldown: [],
      cooldownRemainingMs: buildRemainingMap(updatedCooldowns, now),
      updatedCooldowns,
    };
  }

  if (
    snapshot.calendar.available &&
    (snapshot.calendar.busyNow === true || snapshot.calendar.busyWithin30m === true)
  ) {
    return {
      suppressProactive: true,
      silenceReason: 'calendar-busy',
      cue: null,
      category: null,
      triggerDetail: snapshot.calendar.busyNow ? '目前行事曆為忙碌時段' : '30 分鐘內即將進入忙碌時段',
      skippedByCooldown: [],
      cooldownRemainingMs: buildRemainingMap(updatedCooldowns, now),
      updatedCooldowns,
    };
  }

  const skippedByCooldown: AmbientSignalCategory[] = [];
  for (const candidate of collectCandidates(snapshot)) {
    const until = updatedCooldowns[candidate.category] ?? 0;
    if (until > now) {
      skippedByCooldown.push(candidate.category);
      continue;
    }
    const cleanCue = sanitizeFirewallCue(candidate.text);
    if (!cleanCue) continue;
    updatedCooldowns[candidate.category] = now + CATEGORY_COOLDOWN_MS[candidate.category];
    return {
      suppressProactive: false,
      silenceReason: null,
      cue: cleanCue,
      category: candidate.category,
      triggerDetail: candidate.detail,
      skippedByCooldown,
      cooldownRemainingMs: buildRemainingMap(updatedCooldowns, now),
      updatedCooldowns,
    };
  }

  return {
    suppressProactive: false,
    silenceReason: null,
    cue: null,
    category: null,
    triggerDetail: skippedByCooldown.length > 0 ? '符合門檻但仍在冷卻窗內' : '無顯著變化',
    skippedByCooldown,
    cooldownRemainingMs: buildRemainingMap(updatedCooldowns, now),
    updatedCooldowns,
  };
}
