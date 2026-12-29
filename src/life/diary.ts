import type { LlmCaller } from '../core/llm.js';
import type { ChatTurn, LlmRoleConfig } from '../core/types.js';
import type { StorageLike } from '../pwa/storage.js';
import { bigrams } from './facts.js';

export interface DiaryEntry {
  /** Local date the entry is about, YYYY-MM-DD. */
  date: string;
  text: string;
  /** One thing left on her mind; becomes a care (src/life/cares.ts). */
  thought: string;
  /** Things the two of you did or shared that day. Undefined until that day has been looked at. */
  moments?: string[];
  createdAt: number;
}

export const DIARY_STORAGE_KEY = 'newaibo.v1.diary';
export const MAX_DIARY_ENTRIES = 365;
const BACKFILL_DAYS = 3;
const MAX_TURNS = 40;
const THOUGHT_RE = /^\s*[-*]*\s*惦記\**\s*[：:]\s*(.+)$/gm;
const MOMENT_RE = /^\s*[-*]*\s*一起\**\s*[：:]\s*(.+)$/gm;
const NOTHING_RE = /^[（(]?(無|沒有|沒什麼|略|省略)[）)。]?$/;
const MOMENT_RULE = '「一起：」記下當天兩人之間真的發生了的片段：一起吃了什麼、做了什麼、誰對誰做了什麼溫柔或好笑的事。之後才要做的計畫和約定另外保存，這裡只寫已經發生的。每行一件，最多兩行，30 字內，用「我」和「對方」寫清楚誰做了什麼，只取材自當天對話';

const pick = (raw: string, re: RegExp, max: number): string[] =>
  [...raw.matchAll(re)].map((m) => m[1].trim().slice(0, max)).filter((t) => t && !NOTHING_RE.test(t));

const talkOf = (history: ChatTurn[], date: string): string[] => history
  .filter((t) => dateKey(Date.parse(t.timestamp)) === date)
  .slice(-MAX_TURNS)
  .map((t) => `${t.role === 'user' ? '對方' : '我'}：${t.content.slice(0, 140)}`);

export function dateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Days that are over, since you met, within the last three, still without an entry (oldest first). */
export function missingDiaryDates(entries: DiaryEntry[], history: ChatTurn[], now: number): string[] {
  const first = [...history.map((t) => dateKey(Date.parse(t.timestamp))), ...entries.map((e) => e.date)].sort()[0];
  if (!first) return [];
  const d = new Date(now);
  return Array.from({ length: BACKFILL_DAYS }, (_, i) =>
    dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (BACKFILL_DAYS - i)).getTime()),
  ).filter((key) => key >= first && !entries.some((e) => e.date === key));
}

export interface DiaryInput {
  date: string;
  persona: string;
  notebook: string;
  history: ChatTurn[];
  entries: DiaryEntry[];
  /** Matters she already has on her mind or recently raised. */
  cares?: string[];
  llmConfig: LlmRoleConfig;
  caller: LlmCaller;
  now: number;
}

export async function writeDiaryEntry(input: DiaryInput): Promise<DiaryEntry> {
  const talk = talkOf(input.history, input.date);
  const recent = input.entries.slice(-3).map((e) => `${e.date}：${e.text.slice(0, 90)}`);
  const system = [
    input.persona,
    '',
    '現在是你獨處寫私人小日記的時間。',
    '- 用第一人稱寫 60 到 150 字，寫你自己的感受、念頭與看法，像寫給自己看的隨手字。',
    '- 兩人之間的事、天氣和外面的狀況，只取材自當天對話裡真的出現過的內容。',
    '- 沒聊天的日子就寫獨處的心情或正在想的一件事，平淡也很好。',
    '- 選跟前幾篇不同的切入點與開頭；若對某件事的看法有了變化，寫下為什麼。',
    '- 日記寫完後另起一行寫「惦記：」：一件你之後想關心或想問對方的新鮮事，像寫給自己的備忘，30 字內。有明確日子就寫成「惦記：1/1 18:00｜問連假過得如何」。想不到新的就寫「惦記：無」。',
    `- 再另起一行。${MOMENT_RULE}；沒有就省略。`,
    `- 日子一律寫成 月/日。${input.date} 已經過完，現在是 ${dateKey(input.now)}。`,
  ].join('\n');
  const user = [
    `日期：${input.date}`,
    '', '當天的對話', talk.length ? talk.join('\n') : '（這天沒有聊天）',
    '', '你的活筆記本', input.notebook,
    '', '已經惦記著或最近說過的事（這次換一件）', input.cares?.length ? input.cares.join('\n') : '（沒有）',
    '', '前幾篇日記', recent.length ? recent.join('\n') : '（這是第一篇）',
  ].join('\n');
  const raw = await input.caller({ ...input.llmConfig, temperature: 0.9 }, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]);
  const thought = pick(raw, THOUGHT_RE, 60)[0] ?? '';
  const moments = talk.length ? pick(raw, MOMENT_RE, 40).slice(0, 2) : [];
  const text = raw.replace(THOUGHT_RE, '').replace(MOMENT_RE, '').replace(/```\w*/g, '').trim().slice(0, 400);
  if (!text) throw new Error('Diary came back empty.');
  return { date: input.date, text, thought, moments, createdAt: input.now };
}

/** Older pages were written before moments existed; the days still in the conversation can be recovered. */
export function entriesWithoutMoments(entries: DiaryEntry[], history: ChatTurn[]): DiaryEntry[] {
  return entries.filter((e) => e.moments === undefined && talkOf(history, e.date).length > 0);
}

export async function findMoments(input: Pick<DiaryInput, 'date' | 'history' | 'llmConfig' | 'caller'>): Promise<string[]> {
  const raw = await input.caller({ ...input.llmConfig, temperature: 0.3 }, [
    { role: 'system', content: `你是 Aibo，正在回想和對方共度的一天。${MOMENT_RULE}。只輸出這幾行；沒有就輸出「一起：無」。` },
    { role: 'user', content: talkOf(input.history, input.date).join('\n') },
  ]);
  return pick(raw, MOMENT_RE, 40).slice(0, 2);
}

const labelled = (e: DiaryEntry, moment: string) => `${Number(e.date.slice(5, 7))}/${Number(e.date.slice(8))} ${moment}`;

/** Shared moments surface only when the talk touches them, like remembering does. */
export function recallMoments(entries: DiaryEntry[], userText: string): string[] {
  const heard = bigrams(userText);
  return entries
    .flatMap((e) => (e.moments ?? []).map((m) => ({
      line: labelled(e, m), date: e.date, hits: [...bigrams(m)].filter((b) => heard.has(b)).length,
    })))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.date.localeCompare(a.date))
    .slice(0, 2)
    .map((x) => x.line);
}

export function latestMoment(entries: DiaryEntry[]): string {
  const entry = [...entries].reverse().find((e) => e.moments?.length);
  return entry ? labelled(entry, entry.moments![0]) : '';
}

export function addDiaryEntry(entries: DiaryEntry[], entry: DiaryEntry): DiaryEntry[] {
  return [...entries.filter((e) => e.date !== entry.date), entry]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_DIARY_ENTRIES);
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

export function loadDiary(storage: StorageLike): DiaryEntry[] {
  try {
    return sanitizeDiary(JSON.parse(storage.getItem(DIARY_STORAGE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveDiary(storage: StorageLike, entries: DiaryEntry[]): void {
  storage.setItem(DIARY_STORAGE_KEY, JSON.stringify(entries));
}
