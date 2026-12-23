import type { CuriositySource } from '../proactive/types.js';

export type CuriositySourceKind = 'endogenous' | 'feed';

export interface StimulusItem {
  id: string;
  text: string;
  topicTag: string;
  fingerprint: string;
  sourceKind: CuriositySourceKind;
  createdAt: number;
  expiresAt: number;
}

export interface StimulusContext {
  now: number;
  notebook: string;
  timeZone?: string;
}

export interface StimulusProducer {
  name: string;
  kind: CuriositySourceKind;
  produce(ctx: StimulusContext): Promise<StimulusItem[]>;
}

export interface CuriosityQueueState {
  items: StimulusItem[];
  consumedFingerprints: Record<string, number>;
  topicCooldowns: Record<string, number>;
}

export interface CuriosityStore {
  load(): CuriosityQueueState | null;
  save(state: CuriosityQueueState): void;
}

export interface CuriosityFeedConfig {
  enabled: boolean;
  urls: string[];
  timeoutMs: number;
  maxItemsPerFeed: number;
  ttlMs: number;
}

export interface CuriosityStatusSnapshot {
  queueSize: number;
  nextSourceKind: CuriositySourceKind | null;
  nextTopicTag: string | null;
  coolingTopicsCount: number;
  feedEnabled: boolean;
  lastRefreshAt: number | null;
  lastRefreshSource: CuriositySourceKind | 'none';
  lastError: string | null;
}

export interface CuriosityManager extends CuriositySource {
  refresh(force?: boolean): Promise<CuriosityStatusSnapshot>;
  updateFeedConfig(patch: Partial<CuriosityFeedConfig>): CuriosityStatusSnapshot;
  pushSensoryThought(text: string, topicTag: string, ttlMs?: number): boolean;
  getStatus(now?: number): CuriosityStatusSnapshot;
}
