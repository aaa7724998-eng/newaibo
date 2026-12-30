import { DEFAULT_BASE_URL, DEFAULT_CHAT_MODEL } from '../core/llm.js';
import { DEFAULT_NOTEBOOK, sanitizeNotebook } from '../core/notebook.js';
import type { ChatTurn, NotebookDiff, TurnTrace } from '../core/types.js';
import { CARES_STORAGE_KEY, MAX_CARES, type Care } from '../life/cares.js';
import { DIARY_STORAGE_KEY, MAX_DIARY_ENTRIES, type DiaryEntry } from '../life/diary.js';
import { HER_DAYS_KEY, type HerDay } from '../life/her-day.js';
import { FACTS_STORAGE_KEY, parseFactLine, SEED_FACTS, type FactSource, type LastingFact } from '../life/facts.js';
import { DEFAULT_PROACTIVE_CONFIG, normalizeHour, resolveDefaultTimeZone, PROACTIVE_PACES, type ProactivePace } from '../proactive/gate.js';
import type { ProactiveMetadata, ProactivePersistedRuntime } from '../proactive/types.js';

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';
export type FrameCapPreference = 'auto' | '60';

export interface PwaDevicePrefs {
  frameCap: FrameCapPreference;
  hapticsEnabled: boolean;
}

export interface PwaSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  reasoningEffort: ReasoningEffort;
}

export type PwaChatTurn = ChatTurn & { proactive?: ProactiveMetadata };

export interface PwaProactiveStorageData extends ProactivePersistedRuntime {
  enabled: boolean;
  pace: ProactivePace;
  idleThresholdMs: number;
  allowSilence: boolean;
  quietHours: {
    enabled: boolean;
    startHour: number;
    endHour: number;
    timeZone: string;
  };
  lastProactive: ProactiveMetadata | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PwaBackupPayload {
  version: 1;
  exportedAt: string;
  notebook: string;
  history: PwaChatTurn[];
  facts?: LastingFact[];
  diary?: DiaryEntry[];
  cares?: Care[];
}

export const STORAGE_KEYS = {
  settings: 'newaibo.v1.settings',
  notebook: 'newaibo.v1.notebook',
  history: 'newaibo.v1.history',
  lastTrace: 'newaibo.v1.lastTrace',
  lastDiff: 'newaibo.v1.lastDiff',
  proactive: 'newaibo.v1.proactive',
  devicePrefs: 'newaibo.v1.devicePrefs',
} as const;

export const MAX_STORED_HISTORY = 200;

const VALID_EFFORTS = new Set<string>(['none', 'low', 'medium', 'high']);
const VALID_PROACTIVE_SOURCES = new Set<string>(['idle', 'curiosity', 'unfinished']);

export function defaultSettings(): PwaSettings {
  return {
    apiKey: '',
    baseUrl: DEFAULT_BASE_URL,
    model: DEFAULT_CHAT_MODEL,
    reasoningEffort: 'none',
  };
}

export function defaultDevicePrefs(): PwaDevicePrefs {
  return {
    frameCap: 'auto',
    hapticsEnabled: true,
  };
}

export function loadDevicePrefs(storage: StorageLike): PwaDevicePrefs {
  const defaults = defaultDevicePrefs();
  const parsed = safeJsonParse<Partial<PwaDevicePrefs>>(storage.getItem(STORAGE_KEYS.devicePrefs));
  if (!parsed || typeof parsed !== 'object') return defaults;
  return {
    frameCap: parsed.frameCap === '60' ? '60' : 'auto',
    hapticsEnabled: typeof parsed.hapticsEnabled === 'boolean' ? parsed.hapticsEnabled : true,
  };
}

export function saveDevicePrefs(storage: StorageLike, prefs: PwaDevicePrefs): void {
  storage.setItem(
    STORAGE_KEYS.devicePrefs,
    JSON.stringify({
      frameCap: prefs.frameCap === '60' ? '60' : 'auto',
      hapticsEnabled: Boolean(prefs.hapticsEnabled),
    }),
  );
}

export function defaultProactiveStorageData(now = Date.now()): PwaProactiveStorageData {
  return {
    enabled: DEFAULT_PROACTIVE_CONFIG.enabled,
    pace: 'often',
    idleThresholdMs: DEFAULT_PROACTIVE_CONFIG.idleThresholdMs,
    allowSilence: DEFAULT_PROACTIVE_CONFIG.allowSilence,
    quietHours: {
      enabled: DEFAULT_PROACTIVE_CONFIG.quietHours.enabled !== false,
      startHour: DEFAULT_PROACTIVE_CONFIG.quietHours.startHour,
      endHour: DEFAULT_PROACTIVE_CONFIG.quietHours.endHour,
      timeZone: DEFAULT_PROACTIVE_CONFIG.quietHours.timeZone || resolveDefaultTimeZone(),
    },
    lastActivityAt: now,
    unansweredStreak: 0,
    nextAllowedAt: 0,
    lastTickAt: null,
    lastSilentAt: null,
    lastProactive: null,
  };
}

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sanitizeProactiveMeta(raw: unknown): ProactiveMetadata | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Partial<ProactiveMetadata>;
  if (typeof obj.eventId !== 'number' || !VALID_PROACTIVE_SOURCES.has(String(obj.source))) {
    return undefined;
  }
  return {
    eventId: obj.eventId,
    source: obj.source!,
    reason: typeof obj.reason === 'string' ? obj.reason : '',
    idleMinutes: typeof obj.idleMinutes === 'number' && Number.isFinite(obj.idleMinutes) ? obj.idleMinutes : 0,
    curiosityId: typeof obj.curiosityId === 'string' ? obj.curiosityId : undefined,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
  };
}

function sanitizeHistory(raw: unknown): PwaChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: PwaChatTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<PwaChatTurn>;
    if ((obj.role !== 'user' && obj.role !== 'assistant') || typeof obj.content !== 'string') {
      continue;
    }
    const content = obj.content.trim();
    if (!content) continue;
    const proactive = obj.role === 'assistant' ? sanitizeProactiveMeta(obj.proactive) : undefined;
    const turn: PwaChatTurn = {
      role: obj.role,
      content,
      timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : new Date().toISOString(),
    };
    if (proactive) turn.proactive = proactive;
    out.push(turn);
  }
  return out.slice(-MAX_STORED_HISTORY);
}

export function loadSettings(storage: StorageLike): PwaSettings {
  const defaults = defaultSettings();
  const parsed = safeJsonParse<Partial<PwaSettings>>(storage.getItem(STORAGE_KEYS.settings));
  if (!parsed || typeof parsed !== 'object') return defaults;

  const baseUrl =
    typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
      ? parsed.baseUrl.trim().replace(/\/+$/, '')
      : defaults.baseUrl;
  const savedModel = typeof parsed.model === 'string' ? parsed.model.trim() : '';
  // The former default was retired by Google on 2026-12-01.
  const model = !savedModel || savedModel === 'gemini-2.5-flash' ? defaults.model : savedModel;
  const reasoningEffort =
    typeof parsed.reasoningEffort === 'string' && VALID_EFFORTS.has(parsed.reasoningEffort)
      ? (parsed.reasoningEffort as ReasoningEffort)
      : defaults.reasoningEffort;

  return {
    apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
    baseUrl,
    model,
    reasoningEffort,
  };
}

export function saveSettings(storage: StorageLike, settings: PwaSettings): void {
  storage.setItem(
    STORAGE_KEYS.settings,
    JSON.stringify({
      apiKey: settings.apiKey.trim(),
      baseUrl: settings.baseUrl.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL,
      model: settings.model.trim() || DEFAULT_CHAT_MODEL,
      reasoningEffort: VALID_EFFORTS.has(settings.reasoningEffort)
        ? settings.reasoningEffort
        : 'none',
    }),
  );
}

export function loadProactiveStorage(storage: StorageLike, now = Date.now()): PwaProactiveStorageData {
  const defaults = defaultProactiveStorageData(now);
  const parsed = safeJsonParse<Partial<PwaProactiveStorageData>>(storage.getItem(STORAGE_KEYS.proactive));
  if (!parsed || typeof parsed !== 'object') return defaults;
  const q = parsed.quietHours && typeof parsed.quietHours === 'object' ? parsed.quietHours : undefined;
  return {
    enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
    pace: parsed.pace && parsed.pace in PROACTIVE_PACES ? parsed.pace : defaults.pace,
    idleThresholdMs:
      typeof parsed.idleThresholdMs === 'number' && Number.isFinite(parsed.idleThresholdMs) && parsed.idleThresholdMs >= 0
        ? parsed.idleThresholdMs
        : defaults.idleThresholdMs,
    allowSilence: typeof parsed.allowSilence === 'boolean' ? parsed.allowSilence : defaults.allowSilence,
    quietHours: {
      enabled: typeof q?.enabled === 'boolean' ? q.enabled : defaults.quietHours.enabled,
      startHour: typeof q?.startHour === 'number' && Number.isFinite(q.startHour) ? normalizeHour(q.startHour) : defaults.quietHours.startHour,
      endHour: typeof q?.endHour === 'number' && Number.isFinite(q.endHour) ? normalizeHour(q.endHour) : defaults.quietHours.endHour,
      timeZone: typeof q?.timeZone === 'string' && q.timeZone.trim() ? q.timeZone.trim() : defaults.quietHours.timeZone,
    },
    lastActivityAt:
      typeof parsed.lastActivityAt === 'number' && Number.isFinite(parsed.lastActivityAt)
        ? parsed.lastActivityAt
        : defaults.lastActivityAt,
    unansweredStreak:
      typeof parsed.unansweredStreak === 'number' && Number.isFinite(parsed.unansweredStreak) && parsed.unansweredStreak >= 0
        ? Math.trunc(parsed.unansweredStreak)
        : 0,
    nextAllowedAt:
      typeof parsed.nextAllowedAt === 'number' && Number.isFinite(parsed.nextAllowedAt) && parsed.nextAllowedAt >= 0
        ? parsed.nextAllowedAt
        : 0,
    lastTickAt: typeof parsed.lastTickAt === 'number' && Number.isFinite(parsed.lastTickAt) ? parsed.lastTickAt : null,
    lastSilentAt: typeof parsed.lastSilentAt === 'string' ? parsed.lastSilentAt : null,
    lastProactive: sanitizeProactiveMeta(parsed.lastProactive) ?? null,
  };
}

export function saveProactiveStorage(storage: StorageLike, data: PwaProactiveStorageData): void {
  storage.setItem(STORAGE_KEYS.proactive, JSON.stringify(data));
}

export function loadNotebook(storage: StorageLike): string {
  const raw = storage.getItem(STORAGE_KEYS.notebook);
  if (!raw || !raw.trim()) return DEFAULT_NOTEBOOK;
  return sanitizeNotebook(raw);
}

export function saveNotebook(storage: StorageLike, notebook: string): string {
  const clean = sanitizeNotebook(notebook);
  storage.setItem(STORAGE_KEYS.notebook, clean);
  return clean;
}

export function loadHistory(storage: StorageLike): PwaChatTurn[] {
  return sanitizeHistory(safeJsonParse<unknown>(storage.getItem(STORAGE_KEYS.history)));
}

export function saveHistory(storage: StorageLike, history: PwaChatTurn[]): void {
  storage.setItem(STORAGE_KEYS.history, JSON.stringify(history.slice(-MAX_STORED_HISTORY)));
}

export function loadLastTrace(storage: StorageLike): TurnTrace | null {
  return safeJsonParse<TurnTrace>(storage.getItem(STORAGE_KEYS.lastTrace));
}

export function saveLastTrace(storage: StorageLike, trace: TurnTrace | null): void {
  if (!trace) {
    storage.removeItem(STORAGE_KEYS.lastTrace);
    return;
  }
  storage.setItem(STORAGE_KEYS.lastTrace, JSON.stringify(trace));
}

export function loadLastDiff(storage: StorageLike): NotebookDiff | null {
  return safeJsonParse<NotebookDiff>(storage.getItem(STORAGE_KEYS.lastDiff));
}

export function saveLastDiff(storage: StorageLike, diff: NotebookDiff | null): void {
  if (!diff) {
    storage.removeItem(STORAGE_KEYS.lastDiff);
    return;
  }
  storage.setItem(STORAGE_KEYS.lastDiff, JSON.stringify(diff));
}

/**
 * Exports notebook and conversation history as JSON.
 * Strictly omits API key and connection settings so backups are safe to share or archive.
 */
export function exportBackupJson(data: Pick<PwaBackupPayload, 'notebook' | 'history' | 'facts' | 'diary' | 'cares'>): string {
  const payload: PwaBackupPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    notebook: sanitizeNotebook(data.notebook),
    history: sanitizeHistory(data.history),
    ...(data.facts ? { facts: sanitizeFacts(data.facts) } : {}),
    ...(data.diary ? { diary: sanitizeDiary(data.diary) } : {}),
    ...(data.cares ? { cares: sanitizeCares(data.cares) } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseBackupJson(raw: string): Pick<PwaBackupPayload, 'notebook' | 'history' | 'facts' | 'diary' | 'cares'> {
  const parsed = JSON.parse(raw) as Partial<PwaBackupPayload>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('備份格式不正確：預期為 JSON 物件。');
  }
  if (typeof parsed.notebook !== 'string') {
    throw new Error('備份格式不正確：缺少 notebook 欄位。');
  }
  return {
    notebook: sanitizeNotebook(parsed.notebook),
    history: sanitizeHistory(parsed.history),
    ...(parsed.facts ? { facts: sanitizeFacts(parsed.facts) } : {}),
    ...(parsed.diary ? { diary: sanitizeDiary(parsed.diary) } : {}),
    ...(parsed.cares ? { cares: sanitizeCares(parsed.cares) } : {}),
  };
}

export function sanitizeCares(raw: unknown): Care[] {
  if (!Array.isArray(raw)) return [];
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  return raw
    .filter((c): c is Care => Boolean(c) && typeof c.id === 'string' && typeof c.text === 'string' && num(c.dueAt) && num(c.createdAt))
    .map((c) => ({
      id: c.id, text: c.text.slice(0, 60), dueAt: c.dueAt, createdAt: c.createdAt,
      ...(num(c.offeredAt) ? { offeredAt: c.offeredAt } : {}),
      ...(num(c.doneAt) ? { doneAt: c.doneAt } : {}),
    }))
    .slice(-MAX_CARES);
}

export function sanitizeDiary(raw: unknown): DiaryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is DiaryEntry => Boolean(e) && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && typeof e.text === 'string')
    .map((e) => ({
      date: e.date,
      text: e.text,
      thought: typeof e.thought === 'string' ? e.thought : '',
      ...(Array.isArray(e.moments) ? { moments: e.moments.filter((m) => typeof m === 'string').slice(0, 2) } : {}),
      createdAt: typeof e.createdAt === 'number' ? e.createdAt : 0,
    }))
    .slice(-MAX_DIARY_ENTRIES);
}

export function sanitizeFacts(raw: unknown): LastingFact[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x: Partial<LastingFact> | null) => {
    if (!x || typeof x.key !== 'string' || typeof x.value !== 'string') return [];
    const source: FactSource = x.source === 'user' || x.source === 'seed' ? x.source : 'learned';
    const fact = parseFactLine(`${x.who}・${x.key}：${x.value}`, source, typeof x.at === 'number' ? x.at : 0);
    if (!fact) return [];
    const past = Array.isArray(x.past) ? x.past.filter((p) => typeof p === 'string').slice(0, 5) : [];
    return [past.length ? { ...fact, past } : fact];
  });
}

export const sanitizeHerDays = (raw: unknown): HerDay[] => (Array.isArray(raw) ? raw : [])
  .filter((d): d is HerDay => typeof d?.date === 'string' && Boolean(d.parts) && Object.values(d.parts).every((p) => typeof p === 'string'))
  .slice(-3);

function loadList<T>(storage: StorageLike, key: string, sanitize: (raw: unknown) => T[], fallback: T[] = []): T[] {
  try {
    const raw = storage.getItem(key);
    return raw === null ? fallback : sanitize(JSON.parse(raw));
  } catch {
    return fallback;
  }
}

export const loadFacts = (storage: StorageLike): LastingFact[] =>
  loadList(storage, FACTS_STORAGE_KEY, sanitizeFacts, SEED_FACTS.map((f) => ({ ...f })));
export const loadDiary = (storage: StorageLike): DiaryEntry[] => loadList(storage, DIARY_STORAGE_KEY, sanitizeDiary);
export const loadCares = (storage: StorageLike): Care[] => loadList(storage, CARES_STORAGE_KEY, sanitizeCares);

export const loadHerDays = (storage: StorageLike): HerDay[] => loadList(storage, HER_DAYS_KEY, sanitizeHerDays);

export const saveHerDays = (storage: StorageLike, days: HerDay[]): void => storage.setItem(HER_DAYS_KEY, JSON.stringify(days));
export const saveFacts = (storage: StorageLike, facts: LastingFact[]): void => storage.setItem(FACTS_STORAGE_KEY, JSON.stringify(facts));
export const saveDiary = (storage: StorageLike, diary: DiaryEntry[]): void => storage.setItem(DIARY_STORAGE_KEY, JSON.stringify(diary));
export const saveCares = (storage: StorageLike, cares: Care[]): void => storage.setItem(CARES_STORAGE_KEY, JSON.stringify(cares));
