import fs from 'node:fs';
import path from 'node:path';
import type { CuriositySource, CuriosityThought } from '../proactive/types.js';
import type { StorageLike } from '../pwa/storage.js';
import type { CuriosityQueueState, CuriositySourceKind, CuriosityStore, StimulusItem } from './types.js';

export const DEFAULT_TOPIC_COOLDOWN_MS = 72 * 60 * 60_000;
export const DEFAULT_STIMULUS_TTL_MS = 24 * 60 * 60_000;
export const DEFAULT_QUEUE_MAX_ITEMS = 20;
export const DEFAULT_CURIOSITY_STORAGE_KEY = 'newaibo.v1.curiosity';

export function normalizeFingerprint(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 80);
}

const emptyState = (): CuriosityQueueState => ({ items: [], consumedFingerprints: {}, topicCooldowns: {} });

function sanitizeState(raw: unknown): CuriosityQueueState {
  if (!raw || typeof raw !== 'object') return emptyState();
  const obj = raw as Partial<CuriosityQueueState>;
  const items = Array.isArray(obj.items)
    ? obj.items.filter((x): x is StimulusItem => Boolean(x && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.topicTag === 'string' && typeof x.fingerprint === 'string' && (x.sourceKind === 'endogenous' || x.sourceKind === 'feed') && typeof x.createdAt === 'number' && typeof x.expiresAt === 'number'))
    : [];
  const consumedFingerprints = obj.consumedFingerprints && typeof obj.consumedFingerprints === 'object' ? { ...obj.consumedFingerprints } : {};
  const topicCooldowns = obj.topicCooldowns && typeof obj.topicCooldowns === 'object' ? { ...obj.topicCooldowns } : {};
  return { items, consumedFingerprints, topicCooldowns };
}

export function createMemoryCuriosityStore(): CuriosityStore {
  let state: CuriosityQueueState | null = null;
  return { load: () => (state ? structuredClone(state) : null), save: (next) => { state = structuredClone(next); } };
}

export function createStorageCuriosityStore(storage: StorageLike, key = DEFAULT_CURIOSITY_STORAGE_KEY): CuriosityStore {
  return {
    load() {
      const raw = storage.getItem(key);
      if (!raw) return null;
      try { return sanitizeState(JSON.parse(raw)); } catch { return null; }
    },
    save(state) { storage.setItem(key, JSON.stringify(state)); },
  };
}

export function createFileCuriosityStore(filePath: string): CuriosityStore {
  return {
    load() {
      if (!fs.existsSync(filePath)) return null;
      try { return sanitizeState(JSON.parse(fs.readFileSync(filePath, 'utf8'))); } catch { return null; }
    },
    save(state) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
    },
  };
}

export interface CuriosityQueueOptions {
  store?: CuriosityStore;
  maxItems?: number;
  topicCooldownMs?: number;
  fingerprintRetentionMs?: number;
}

export interface CuriosityQueue extends CuriositySource {
  enqueue(candidates: StimulusItem[], now: number): number;
  prune(now: number): number;
  list(now: number): StimulusItem[];
  getStats(now: number): { queueSize: number; nextSourceKind: CuriositySourceKind | null; nextTopicTag: string | null; coolingTopicsCount: number };
}

export function createCuriosityQueue(opts: CuriosityQueueOptions = {}): CuriosityQueue {
  const store = opts.store ?? createMemoryCuriosityStore();
  const maxItems = Math.max(1, opts.maxItems ?? DEFAULT_QUEUE_MAX_ITEMS);
  const topicCooldownMs = Math.max(0, opts.topicCooldownMs ?? DEFAULT_TOPIC_COOLDOWN_MS);
  const fpRetentionMs = Math.max(topicCooldownMs, opts.fingerprintRetentionMs ?? 7 * 24 * 60 * 60_000);
  let state: CuriosityQueueState = sanitizeState(store.load());

  const persist = () => store.save(state);

  function prune(now: number): number {
    const before = state.items.length;
    state.items = state.items.filter((it) => it.expiresAt > now && it.text.trim().length > 0);
    for (const [tag, until] of Object.entries(state.topicCooldowns)) {
      if (until <= now) delete state.topicCooldowns[tag];
    }
    for (const [fp, at] of Object.entries(state.consumedFingerprints)) {
      if (now - at >= fpRetentionMs) delete state.consumedFingerprints[fp];
    }
    const removed = before - state.items.length;
    if (removed > 0) persist();
    return removed;
  }

  function isEligible(item: StimulusItem, now: number): boolean {
    if (item.expiresAt <= now || !item.text.trim()) return false;
    const fp = item.fingerprint || normalizeFingerprint(item.text);
    if (!fp || state.consumedFingerprints[fp] !== undefined) return false;
    const coolUntil = state.topicCooldowns[item.topicTag];
    return !(coolUntil && coolUntil > now);
  }

  function enqueue(candidates: StimulusItem[], now: number): number {
    prune(now);
    const seenFp = new Set(state.items.map((it) => it.fingerprint));
    let added = 0;
    for (const raw of candidates) {
      const fp = raw.fingerprint || normalizeFingerprint(raw.text);
      const item: StimulusItem = { ...raw, text: raw.text.trim(), fingerprint: fp };
      if (!isEligible(item, now) || seenFp.has(fp)) continue;
      seenFp.add(fp);
      state.items.push(item);
      added += 1;
    }
    // Prefer feed items slightly when fresh, then newest first
    state.items.sort((a, b) => (a.sourceKind === b.sourceKind ? b.createdAt - a.createdAt : a.sourceKind === 'feed' ? -1 : 1));
    if (state.items.length > maxItems) state.items = state.items.slice(0, maxItems);
    if (added > 0) persist();
    return added;
  }

  function pickFirst(now: number): StimulusItem | null {
    prune(now);
    return state.items.find((it) => isEligible(it, now)) ?? null;
  }

  return {
    enqueue,
    prune,
    list: (now) => { prune(now); return [...state.items]; },
    peekFresh(now: number): CuriosityThought | null {
      const item = pickFirst(now);
      if (!item) return null;
      return { id: item.id, text: item.text, createdAt: item.createdAt, expiresAt: item.expiresAt };
    },
    markConsumed(id: string, now: number): void {
      const idx = state.items.findIndex((it) => it.id === id);
      if (idx === -1) return;
      const [item] = state.items.splice(idx, 1);
      state.consumedFingerprints[item.fingerprint] = now;
      if (topicCooldownMs > 0) state.topicCooldowns[item.topicTag] = now + topicCooldownMs;
      persist();
    },
    getStats(now: number) {
      const next = pickFirst(now);
      const coolingTopicsCount = Object.values(state.topicCooldowns).filter((u) => u > now).length;
      return {
        queueSize: state.items.length,
        nextSourceKind: next?.sourceKind ?? null,
        nextTopicTag: next?.topicTag ?? null,
        coolingTopicsCount,
      };
    },
  };
}
