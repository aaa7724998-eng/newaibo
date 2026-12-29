import type { AmbientSnapshot } from '../ambient/types.js';
import { dueCare, type Care } from './cares.js';
import { recallMoments, type DiaryEntry } from './diary.js';
import { describeSpecialDays, overlap, saidBefore, selectFacts, type LastingFact } from './facts.js';

const SNAPSHOT_FRESH_MS = 3 * 3_600_000;

/** Turns opted-in sensor layers into a feeling, never a reading: no numbers, places or titles. */
export function describeCare(snapshot: AmbientSnapshot | null, now: number): string {
  if (!snapshot || now - snapshot.capturedAtMs > SNAPSHOT_FRESH_MS) return '';
  const { health, weather } = snapshot;
  const notes: string[] = [];
  const sleep = health.available ? health.sleepDurationMin : null;
  if (typeof sleep === 'number' && sleep > 0 && sleep < 330) notes.push('對方昨晚睡得偏少，語氣放輕一點');
  if (health.available && (health.todaySteps ?? 0) >= 10_000) notes.push('對方今天走了很多路');
  // A forecast is a guess about a whole area; she should hold it as one.
  if (weather.available && weather.isRaining) notes.push('氣象預報猜附近可能有雨，實際情況以對方說的為準');
  return notes.length ? `你隱約知道：${notes.slice(0, 2).join('，')}。` : '';
}

/** Phrases in three or more of her last eight replies: pet jokes wear out when they come every time. */
export function wornPhrases(said: string[]): string[] {
  const lines = said.slice(-8).map((t) => t.replace(/[\s\p{P}\p{S}]/gu, ''));
  const found: string[] = [];
  for (let n = 8; n >= 4; n -= 1) {
    const seen = new Map<string, number>();
    for (const line of lines) {
      for (const x of new Set(Array.from({ length: Math.max(0, line.length - n + 1) }, (_, i) => line.slice(i, i + n)))) {
        seen.set(x, (seen.get(x) ?? 0) + 1);
      }
    }
    for (const [x, times] of seen) if (times >= 3 && !found.some((f) => overlap(f, x) >= 0.3)) found.push(x);
  }
  return found.slice(0, 3);
}

export interface LifeContextInput {
  facts: LastingFact[];
  diary: DiaryEntry[];
  cares: Care[];
  snapshot: AmbientSnapshot | null;
  userText: string;
  /** Her own recent lines, still visible in the conversation. */
  said?: string[];
  now: number;
}

/** Everything she carries into this one turn, most important first. */
export function buildLifeContext(input: LifeContextInput): string {
  // What she just talked about is already in front of her; handing it over again makes her harp on it.
  const fresh = (text: string) => !saidBefore(text, input.said ?? []);
  const facts = input.facts.filter((f) => f.who !== '我' || fresh(f.value));
  const moments = recallMoments(input.diary, input.userText).filter(fresh);
  const worn = wornPhrases(input.said ?? []);
  const care = dueCare(input.cares, input.now);
  return [
    ...describeSpecialDays(input.facts, input.now).slice(0, 2),
    selectFacts(facts, input.userText, input.now),
    moments.length ? `你們一起經歷過：${moments.join('；')}` : '',
    care && care.offeredAt === undefined ? `你心裡惦記著（聊到剛好時再提）：${care.text}` : '',
    describeCare(input.snapshot, input.now),
    worn.length ? `這幾句你最近常講：${worn.map((w) => `「${w}」`).join('')}，這次換個新鮮的說法。` : '',
  ].filter(Boolean).join('\n');
}
