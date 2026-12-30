import { DEFAULT_NOTEBOOK } from '../core/notebook.js';
import type { StorageLike } from './storage.js';
import type { DiaryEntry } from '../life/diary.js';
import type { LastingFact } from '../life/facts.js';

export interface Memories {
  notebook: string;
  history: Array<{ content: string }>;
  facts: LastingFact[];
  diary: DiaryEntry[];
}

const INSTALLED_KEY = 'newaibo.v1.installed';

/** An untouched Aibo is never backed up, so a blank start cannot overwrite real memories. */
export function hasMemories(m: Memories): boolean {
  return m.history.length > 0
    || m.diary.length > 0
    || m.facts.some((f) => f.source !== 'seed')
    || m.notebook.trim() !== DEFAULT_NOTEBOOK.trim();
}

/** True once per installation, and only when there is nothing here to lose. */
export function shouldRestore(storage: StorageLike, current: Memories): boolean {
  const fresh = storage.getItem(INSTALLED_KEY) === null;
  storage.setItem(INSTALLED_KEY, '1');
  return fresh && !hasMemories(current);
}
