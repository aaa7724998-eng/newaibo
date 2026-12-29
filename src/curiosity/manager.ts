import { createPublicFeedProducer, DEFAULT_FEED_CONFIG } from './producers.js';
import { createCuriosityQueue, createMemoryCuriosityStore, normalizeFingerprint } from './queue.js';
import type {
  CuriosityFeedConfig,
  CuriosityManager,
  CuriositySourceKind,
  CuriosityStatusSnapshot,
  CuriosityStore,
  StimulusProducer,
} from './types.js';

export const DEFAULT_MIN_REFRESH_INTERVAL_MS = 15 * 60_000;

export interface CuriosityManagerOptions {
  store?: CuriosityStore;
  getNotebook: () => string;
  getTimeZone?: () => string | undefined;
  feedConfig?: Partial<CuriosityFeedConfig>;
  feedProducer?: StimulusProducer;
  fetchFn?: typeof fetch;
  topicCooldownMs?: number;
  minRefreshIntervalMs?: number;
  maxItems?: number;
  now?: () => number;
}

export function createCuriosityManager(opts: CuriosityManagerOptions): CuriosityManager {
  const nowFn = opts.now ?? (() => Date.now());
  const minRefreshIntervalMs = Math.max(0, opts.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_INTERVAL_MS);
  const feedConfig: CuriosityFeedConfig = {
    ...DEFAULT_FEED_CONFIG,
    ...opts.feedConfig,
    urls: opts.feedConfig?.urls ? [...opts.feedConfig.urls] : [...DEFAULT_FEED_CONFIG.urls],
  };

  const queue = createCuriosityQueue({
    store: opts.store ?? createMemoryCuriosityStore(),
    maxItems: opts.maxItems,
    topicCooldownMs: opts.topicCooldownMs,
  });
  const feedProducer = opts.feedProducer ?? createPublicFeedProducer({ getConfig: () => feedConfig, fetchFn: opts.fetchFn });

  let lastRefreshAt: number | null = null;
  let lastRefreshSource: CuriositySourceKind | 'none' = 'none';
  let lastError: string | null = null;
  let inFlight: Promise<CuriosityStatusSnapshot> | null = null;

  function getStatus(now = nowFn()): CuriosityStatusSnapshot {
    const stats = queue.getStats(now);
    return {
      ...stats,
      feedEnabled: feedConfig.enabled && feedConfig.urls.length > 0,
      lastRefreshAt,
      lastRefreshSource,
      lastError,
    };
  }

  async function doRefresh(now: number): Promise<CuriosityStatusSnapshot> {
    const ctx = { now, notebook: opts.getNotebook(), timeZone: opts.getTimeZone?.() };
    lastError = null;
    lastRefreshSource = 'none';

    if (feedConfig.enabled && feedConfig.urls.length > 0) {
      try {
        const feedItems = await feedProducer.produce(ctx);
        if (queue.enqueue(feedItems, now) > 0) lastRefreshSource = 'feed';
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    lastRefreshAt = nowFn();
    return getStatus(lastRefreshAt);
  }

  return {
    peekFresh: (now) => queue.peekFresh(now),
    markConsumed: (id, now) => queue.markConsumed?.(id, now),
    getStatus,
    pushSensoryThought(text: string, topicTag: string, ttlMs = 10 * 60_000): boolean {
      const clean = text.trim();
      const tag = topicTag.trim();
      if (!clean || !tag || /\[OS\]/i.test(clean)) return false;
      const now = nowFn();
      const clampedTtl = Math.max(60_000, Math.min(ttlMs, 30 * 60_000));
      return (
        queue.enqueue(
          [
            {
              id: `sensory-${now}-${tag}`,
              text: clean,
              topicTag: tag,
              fingerprint: normalizeFingerprint(clean),
              sourceKind: 'endogenous',
              createdAt: now,
              expiresAt: now + clampedTtl,
            },
          ],
          now,
        ) > 0
      );
    },
    updateFeedConfig(patch: Partial<CuriosityFeedConfig>): CuriosityStatusSnapshot {
      if (patch.enabled !== undefined) feedConfig.enabled = patch.enabled;
      if (patch.urls !== undefined) feedConfig.urls = [...patch.urls];
      if (patch.timeoutMs !== undefined) feedConfig.timeoutMs = patch.timeoutMs;
      if (patch.maxItemsPerFeed !== undefined) feedConfig.maxItemsPerFeed = patch.maxItemsPerFeed;
      if (patch.ttlMs !== undefined) feedConfig.ttlMs = patch.ttlMs;
      return getStatus();
    },
    async refresh(force = false): Promise<CuriosityStatusSnapshot> {
      const now = nowFn();
      if (!force && lastRefreshAt !== null && now - lastRefreshAt < minRefreshIntervalMs) {
        return getStatus(now);
      }
      if (inFlight) return inFlight;
      inFlight = doRefresh(now).finally(() => { inFlight = null; });
      return inFlight;
    },
  };
}
