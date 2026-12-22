import { DEFAULT_BASE_URL, DEFAULT_CHAT_MODEL } from '../core/llm.js';
import { DEFAULT_NOTEBOOK, sanitizeNotebook } from '../core/notebook.js';
import type { ChatTurn, NotebookDiff, TurnTrace } from '../core/types.js';

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export interface PwaSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  reasoningEffort: ReasoningEffort;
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
  history: ChatTurn[];
}

export const STORAGE_KEYS = {
  settings: 'newaibo.v1.settings',
  notebook: 'newaibo.v1.notebook',
  history: 'newaibo.v1.history',
  lastTrace: 'newaibo.v1.lastTrace',
  lastDiff: 'newaibo.v1.lastDiff',
} as const;

export const MAX_STORED_HISTORY = 120;

const VALID_EFFORTS = new Set<string>(['none', 'low', 'medium', 'high']);

export function defaultSettings(): PwaSettings {
  return {
    apiKey: '',
    baseUrl: DEFAULT_BASE_URL,
    model: DEFAULT_CHAT_MODEL,
    reasoningEffort: 'none',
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

function sanitizeHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<ChatTurn>;
    if ((obj.role !== 'user' && obj.role !== 'assistant') || typeof obj.content !== 'string') {
      continue;
    }
    const content = obj.content.trim();
    if (!content) continue;
    out.push({
      role: obj.role,
      content,
      timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : new Date().toISOString(),
    });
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
  const model =
    typeof parsed.model === 'string' && parsed.model.trim()
      ? parsed.model.trim()
      : defaults.model;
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

export function loadHistory(storage: StorageLike): ChatTurn[] {
  return sanitizeHistory(safeJsonParse<unknown>(storage.getItem(STORAGE_KEYS.history)));
}

export function saveHistory(storage: StorageLike, history: ChatTurn[]): void {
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
export function exportBackupJson(data: { notebook: string; history: ChatTurn[] }): string {
  const payload: PwaBackupPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    notebook: sanitizeNotebook(data.notebook),
    history: sanitizeHistory(data.history),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseBackupJson(raw: string): { notebook: string; history: ChatTurn[] } {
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
  };
}
