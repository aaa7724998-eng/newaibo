import type { AmbientSnapshot } from '../ambient/types.js';
import type { ChatTurn } from '../core/types.js';
import { dueCare, type Care } from './cares.js';
import { dateKey, recallMoments, type DiaryEntry } from './diary.js';
import { describeSpecialDays, describeToday, overlap, saidBefore, selectFacts, type LastingFact } from './facts.js';
import { describeHerDay, type HerDay } from './her-day.js';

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

const plain = (text: string): string => text.replace(/[\s\p{P}\p{S}]/gu, '');
const pieces = (text: string, n: number): string[] =>
  [...new Set(Array.from({ length: Math.max(0, text.length - n + 1) }, (_, i) => text.slice(i, i + n)))];

/** Phrases in three or more of her last eight replies: pet jokes wear out when they come every time. */
export function wornPhrases(said: string[]): string[] {
  const lines = said.slice(-8).map(plain);
  const found: string[] = [];
  for (let n = 8; n >= 4; n -= 1) {
    for (const x of new Set(lines.flatMap((line) => pieces(line, n)))) {
      if (!/放假|上班/.test(x) && lines.filter((l) => l.includes(x)).length >= 3 && !found.some((f) => overlap(f, x) >= 0.3)) found.push(x);
    }
  }
  return found.slice(0, 3);
}

/** A wish of hers that she raised three times lately has been heard; it can wait until its day. */
export function restingWishes(facts: LastingFact[], said: string[]): string[] {
  const lines = said.slice(-20);
  const found: string[] = [];
  for (const x of facts.filter((f) => f.who === '我').flatMap((f) => pieces(f.value.replace(/[\p{P}\s]/gu, '|'), 3))) {
    if (/[|班假我你]|對方|下次/.test(x) || found.some((f) => overlap(f, x) > 0)) continue;
    if (lines.filter((l) => l.includes(x)).length >= 3) found.push(x);
  }
  return found.slice(0, 2);
}

const ORIGIN_RE = /哪裡?(查|聽|看|學|知道|來的)|怎麼會?知道|誰(說|講|跟你|告訴)|聽誰|查到/;
const SMALL_TALK_RE = /哪裡?|查到?|聽說?|看到?|學到?|怎麼|會|知道|誰|告訴|真的|好吃|好喝|喜歡|覺得|這個|那個|這件|那件|[你我他她的是很嗎啊呢吧了在有說講跟都也到來事]/g;

/** Asked where she got something from, she can look up who really brought it up first. */
export function traceOrigin(question: string, history: ChatTurn[]): string {
  if (!ORIGIN_RE.test(question)) return '';
  if (/放假|休假|上班|值班/.test(question)) return '班表和放假日是對方親口跟你說的，你照著算出日期。';
  const earlier = history.filter((t) => t.content !== question);
  for (const word of question.replace(SMALL_TALK_RE, ' ').split(/[\s\p{P}]+/u).filter((w) => w.length >= 2)) {
    const first = earlier.find((t) => t.content.includes(word));
    if (!first) continue;
    const d = new Date(first.timestamp);
    const day = `${d.getMonth() + 1}/${d.getDate()}`;
    return first.role === 'user'
      ? `「${word}」是對方在 ${day} 先跟你說的。`
      : `「${word}」是你自己在 ${day} 先提起的。那是你腦中的印象，你沒有上網的功能，真假還沒確認過，照實告訴對方。`;
  }
  return '這件事的來源你說不準；你沒有上網的功能，就照實說是自己的印象。';
}

export interface LifeContextInput {
  facts: LastingFact[];
  diary: DiaryEntry[];
  cares: Care[];
  snapshot: AmbientSnapshot | null;
  userText: string;
  /** Her own recent lines, still visible in the conversation. */
  said?: string[];
  history?: ChatTurn[];
  herDays?: HerDay[];
  now: number;
}

/** Everything she carries into this one turn, most important first. */
export function buildLifeContext(input: LifeContextInput): string {
  // What she just talked about is already in front of her; handing it over again makes her harp on it.
  const fresh = (text: string) => !saidBefore(text, input.said ?? []);
  const facts = input.facts.filter((f) => f.who !== '我' || fresh(f.value));
  const moments = recallMoments(input.diary, input.userText).filter(fresh);
  const hers = describeHerDay(input.herDays ?? [], input.facts, input.userText, dateKey(input.now), new Date(input.now).getHours());
  const today = describeToday(input.facts, input.now);
  const special = describeSpecialDays(input.facts, input.now).filter((x) => !today || !/^今天.*[班假]/.test(x));
  const resting = today.startsWith('今天對方放假') ? [] : restingWishes(input.facts, input.said ?? []);
  const quiet = resting.some((w) => input.userText.includes(w)) ? [] : resting;
  const worn = wornPhrases(input.said ?? []).filter((w) => !resting.some((x) => w.includes(x)));
  const care = dueCare(input.cares, input.now);
  return [
    today,
    hers,
    traceOrigin(input.userText, input.history ?? []),
    ...special.slice(0, 2),
    selectFacts(facts.filter((f) => !hers.includes(f.value)), input.userText, input.now),
    moments.length ? `你們一起經歷過：${moments.join('；')}` : '',
    care && care.offeredAt === undefined ? `你心裡惦記著（聊到剛好時再提）：${care.text}` : '',
    describeCare(input.snapshot, input.now),
    quiet.length ? `${quiet.map((w) => `「${w}」`).join('')}的事對方已經聽到了，先放在心裡，這次聊別的。` : '',
    worn.length ? `這幾句你最近常講：${worn.map((w) => `「${w}」`).join('')}，這次換個新鮮的說法。` : '',
  ].filter(Boolean).join('\n');
}
