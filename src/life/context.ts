import type { AmbientSnapshot } from '../ambient/types.js';
import { freshThought, type DiaryEntry } from './diary.js';
import { describeSpecialDays, selectFacts, type LastingFact } from './facts.js';

const SNAPSHOT_FRESH_MS = 3 * 3_600_000;

/** Turns opted-in sensor layers into a feeling, never a reading: no numbers, places or titles. */
export function describeCare(snapshot: AmbientSnapshot | null, now: number): string {
  if (!snapshot || now - snapshot.capturedAtMs > SNAPSHOT_FRESH_MS) return '';
  const { health, weather } = snapshot;
  const notes: string[] = [];
  const sleep = health.available ? health.sleepDurationMin : null;
  if (typeof sleep === 'number' && sleep > 0 && sleep < 330) notes.push('對方昨晚睡得偏少，語氣放輕一點');
  if (health.available && (health.todaySteps ?? 0) >= 10_000) notes.push('對方今天走了很多路');
  if (weather.available && weather.isRaining) notes.push('外面正在下雨');
  return notes.length ? `你隱約感覺到：${notes.slice(0, 2).join('，')}。` : '';
}

export interface LifeContextInput {
  facts: LastingFact[];
  diary: DiaryEntry[];
  snapshot: AmbientSnapshot | null;
  userText: string;
  now: number;
}

/** Everything she carries into this one turn, most important first. */
export function buildLifeContext(input: LifeContextInput): string {
  const thought = freshThought(input.diary, input.now);
  return [
    ...describeSpecialDays(input.facts, input.now).slice(0, 2),
    selectFacts(input.facts, input.userText),
    describeCare(input.snapshot, input.now),
    thought ? `你昨天的日記裡惦記著：${thought}` : '',
  ].filter(Boolean).join('\n');
}
