import type { LlmCaller } from '../core/llm.js';
import type { ChatTurn, LlmRoleConfig } from '../core/types.js';
import type { StorageLike } from '../pwa/storage.js';

export interface DiaryEntry {
  /** Local date the entry is about, YYYY-MM-DD. */
  date: string;
  text: string;
  /** One thing left on her mind; becomes a real reason to reach out. */
  thought: string;
  createdAt: number;
}

export const DIARY_STORAGE_KEY = 'newaibo.v1.diary';
export const MAX_DIARY_ENTRIES = 365;
const BACKFILL_DAYS = 3;
const MAX_TURNS = 40;
const THOUGHT_RE = /^\s*(?:\*\*)?惦記(?:\*\*)?\s*[：:]\s*(.+)$/m;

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
  llmConfig: LlmRoleConfig;
  caller: LlmCaller;
  now: number;
}

export async function writeDiaryEntry(input: DiaryInput): Promise<DiaryEntry> {
  const talk = input.history
    .filter((t) => dateKey(Date.parse(t.timestamp)) === input.date)
    .slice(-MAX_TURNS)
    .map((t) => `${t.role === 'user' ? '對方' : '我'}：${t.content.slice(0, 140)}`);
  const recent = input.entries.slice(-3).map((e) => `${e.date}：${e.text.slice(0, 90)}`);
  const system = [
    input.persona,
    '',
    '現在是你獨處寫私人小日記的時間。',
    '- 用第一人稱寫 60 到 150 字，寫你自己的感受、念頭與看法，像寫給自己看的隨手字。',
    '- 提到兩人之間的事，只取材自當天對話裡真的出現過的內容。',
    '- 沒聊天的日子就寫獨處的心情或正在想的一件事，平淡也很好。',
    '- 選跟前幾篇不同的切入點與開頭；若對某件事的看法有了變化，寫下為什麼。',
    '- 最後另起一行寫「惦記：」加上 30 字內、你之後真的想跟對方說或問的一件事。',
  ].join('\n');
  const user = [
    `日期：${input.date}`,
    '', '當天的對話', talk.length ? talk.join('\n') : '（這天沒有聊天）',
    '', '你的活筆記本', input.notebook,
    '', '前幾篇日記', recent.length ? recent.join('\n') : '（這是第一篇）',
  ].join('\n');
  const raw = await input.caller({ ...input.llmConfig, temperature: 0.9 }, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]);
  const thought = THOUGHT_RE.exec(raw)?.[1].trim().slice(0, 40) ?? '';
  const text = raw.replace(new RegExp(THOUGHT_RE.source, 'gm'), '').replace(/```\w*/g, '').trim().slice(0, 400);
  if (!text) throw new Error('Diary came back empty.');
  return { date: input.date, text, thought, createdAt: input.now };
}

export function addDiaryEntry(entries: DiaryEntry[], entry: DiaryEntry): DiaryEntry[] {
  return [...entries.filter((e) => e.date !== entry.date), entry]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_DIARY_ENTRIES);
}

/** Yesterday's diary is still on her mind today; older pages rest. */
export function freshThought(entries: DiaryEntry[], now: number): string {
  const d = new Date(now);
  const yesterday = dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).getTime());
  return entries.find((e) => e.date === yesterday)?.thought ?? '';
}

export function sanitizeDiary(raw: unknown): DiaryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is DiaryEntry => Boolean(e) && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && typeof e.text === 'string')
    .map((e) => ({
      date: e.date,
      text: e.text,
      thought: typeof e.thought === 'string' ? e.thought : '',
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
