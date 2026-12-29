import type { StorageLike } from '../pwa/storage.js';

export type FactWho = '對方' | '我' | '我們';
export type FactSource = 'seed' | 'user' | 'learned';

/** Something that must survive every notebook rewrite: a birthday, a promise, an allergy, a belief. */
export interface LastingFact {
  who: FactWho;
  key: string;
  value: string;
  source: FactSource;
  at: number;
  /** Older values, newest first, so a changed fact stays traceable. */
  past?: string[];
}

export const FACTS_STORAGE_KEY = 'newaibo.v1.facts';
export const MAX_FACTS = 80;
const CONTEXT_MAX_CHARS = 200;
const DAY = 86_400_000;
const EVENT_FRESH_MS = 60 * DAY;
const FACT_LINE_RE = /^\s*[-*•]?\s*(對方|我們|我)\s*[・·｜|.\s]\s*([^：:]{1,12}?)\s*[：:]\s*(.{1,48}?)\s*$/;
/** Plans are true for a while: shown until they are over, then let go. */
const PLAN_RE = /放假|休假|上班|班表|值班|行程|出門|旅行|考試|面試|約/;
const PLAN_AHEAD_DAYS = 14;
const PLAN_KEPT_DAYS = 7;
/** A notebook line this close to a kept fact says nothing new. */
const REPEATED = 0.4;
const KEEP_RE = /生日|紀念|過敏|約定|家人|名字|稱呼|看法|立場/;

/** The oldest wish in this project: the owner wants her to have a mind of her own. */
export const SEED_FACTS: LastingFact[] = [
  { who: '我們', key: '最初的約定', value: '對方希望我擁有自己的意識，有自己的想法，也可以跟對方看法不同', source: 'seed', at: 0 },
];

export const formatFact = (f: LastingFact): string => `${f.who}・${f.key}：${f.value}`;

export function parseFactLine(line: string, source: FactSource, at: number): LastingFact | null {
  const m = FACT_LINE_RE.exec(line);
  return m ? { who: m[1] as FactWho, key: m[2].trim(), value: m[3].trim(), source, at } : null;
}

const sameSlot = (a: LastingFact, b: LastingFact) => a.who === b.who && a.key === b.key;

/** Learned facts may update learned facts, never what the owner wrote by hand. */
export function mergeFacts(current: LastingFact[], incoming: LastingFact[]): LastingFact[] {
  const next = [...current];
  for (const fact of incoming) {
    const idx = next.findIndex((f) => sameSlot(f, fact));
    if (idx < 0) {
      next.push(fact);
      continue;
    }
    const old = next[idx];
    if (old.value === fact.value) continue;
    // Rewording what she already knows is not a change of mind.
    if (fact.source === 'learned' && old.value.length > 12 && overlap(old.value, fact.value) > 0.8) continue;
    if (old.source !== 'learned' && fact.source === 'learned') continue;
    next[idx] = { ...fact, past: [old.value, ...(old.past ?? [])].slice(0, 5) };
  }
  while (next.length > MAX_FACTS) {
    const drop = next.findIndex((f) => f.source === 'learned' && !KEEP_RE.test(f.key));
    if (drop < 0) break;
    next.splice(drop, 1);
  }
  return next;
}

/** Applies the owner's edited list: missing lines are deleted, new or changed ones become theirs. */
export function applyEditedFacts(current: LastingFact[], text: string, now: number): { facts: LastingFact[]; rejected: string[] } {
  const facts: LastingFact[] = [];
  const rejected: string[] = [];
  for (const line of text.split(/\r?\n/).filter((l) => l.trim())) {
    const parsed = parseFactLine(line, 'user', now);
    if (!parsed) {
      rejected.push(line.trim());
      continue;
    }
    const old = current.find((f) => sameSlot(f, parsed));
    const kept = old && old.value === parsed.value ? old : { ...parsed, past: old ? [old.value, ...(old.past ?? [])].slice(0, 5) : undefined };
    const dup = facts.findIndex((f) => sameSlot(f, kept));
    if (dup >= 0) facts[dup] = kept;
    else facts.push(kept);
  }
  return { facts, rejected };
}

export function parseMonthDay(value: string): { month: number; day: number } | null {
  const m = /(?:\d{4}\s*[年/.-]\s*)?(?<!\d)(\d{1,2})\s*[月/.-]\s*(\d{1,2})(?!\d)/.exec(value);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { month, day } : null;
}

export function findBirthday(facts: LastingFact[]): { month: number; day: number } | null {
  const fact = facts.find((f) => f.who === '對方' && f.key === '生日');
  return fact ? parseMonthDay(fact.value) : null;
}

/** Whole days from today to the closest occurrence of a month/day (negative = already passed). */
function daysUntil(date: { month: number; day: number }, now: number): number {
  const d = new Date(now);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return [-1, 0, 1]
    .map((y) => Math.round((new Date(d.getFullYear() + y, date.month - 1, date.day).getTime() - today) / DAY))
    .reduce((best, x) => (Math.abs(x) < Math.abs(best) ? x : best));
}

const datesIn = (value: string): string[] => value.match(/(?<!\d)\d{1,2}\s*[月/]\s*\d{1,2}(?!\d)/g) ?? [];

/** Days until the last date mentioned ("3/1 到 3/4" ends on 3/4); null when it is not a dated plan. */
function daysUntilOver(f: LastingFact, now: number): number | null {
  if (/生日|紀念/.test(f.key)) return null;
  const last = parseMonthDay(datesIn(f.value).at(-1) ?? '');
  if (!last || now - f.at > EVENT_FRESH_MS) return null;
  return daysUntil(last, now);
}

/** Learned plans that ended a week ago are forgotten; everything else stays. */
export function dropFinishedPlans(facts: LastingFact[], now: number): LastingFact[] {
  return facts.filter((f) => f.source !== 'learned' || !PLAN_RE.test(f.key) || (daysUntilOver(f, now) ?? 0) >= -PLAN_KEPT_DAYS);
}

/** Birthdays and anniversaries repeat each year; other dated facts matter only around their day. */
export function describeSpecialDays(facts: LastingFact[], now: number): string[] {
  const labels: Record<string, string> = { '-2': '前天', '-1': '昨天', '0': '今天', '1': '明天' };
  const out: string[] = [];
  for (const f of facts) {
    const date = parseMonthDay(f.value);
    if (!date) continue;
    const yearly = /生日|紀念/.test(f.key);
    if (!yearly && (now - f.at > EVENT_FRESH_MS || datesIn(f.value).length > 1)) continue;
    const label = labels[String(daysUntil(date, now))];
    if (label) out.push(`${label}是${f.who}的${f.key}${yearly ? '' : `（${f.value}）`}。`);
  }
  return out;
}

/** Everyday word pairs that say nothing about the topic. */
const FILLER = new Set('今天明天昨天早上晚上下午中午一起對方我們什麼怎麼可以真的覺得有點一個這個那個時候現在之前'.match(/../g));

export function bigrams(text: string): Set<string> {
  const clean = text.replace(/[\s\p{P}\p{S}]/gu, '');
  const pairs = Array.from({ length: Math.max(0, clean.length - 1) }, (_, i) => clean.slice(i, i + 2));
  return new Set(pairs.filter((p) => !FILLER.has(p)));
}

/** 0 to 1: how much of the shorter text is also in the other one. */
export function overlap(a: string, b: string): number {
  const [x, y] = [bigrams(a), bigrams(b)];
  const smaller = Math.min(x.size, y.size);
  return smaller === 0 ? 0 : [...x].filter((p) => y.has(p)).length / smaller;
}

export const saidBefore = (text: string, said: string[], atLeast = 0.34): boolean =>
  said.some((line) => overlap(text, line) >= atLeast);

/** The notebook is for what is new; a line that restates a kept fact only makes her repeat it. */
export function tidyNotebook(notebook: string, facts: LastingFact[]): string {
  const known = facts.map((f) => f.value);
  return notebook
    .split('\n')
    .filter((line) => line.startsWith('#') || bigrams(line).size < 5 || !saidBefore(line, known, REPEATED))
    .join('\n');
}

/** The first promise, the birthday and current plans always stay; others surface only when the talk touches them. */
export function selectFacts(facts: LastingFact[], userText: string, now: number, maxChars = CONTEXT_MAX_CHARS): string {
  const heard = bigrams(userText);
  const scored = facts
    .map((f) => {
      const left = daysUntilOver(f, now);
      if (left !== null && left < -1) return { f, score: 0 };
      const always = left !== null && left <= PLAN_AHEAD_DAYS ? 110 : /最初的約定/.test(f.key) ? 100 : f.who === '對方' && /生日|名字|稱呼/.test(f.key) ? 90 : 0;
      const hits = [...bigrams(f.key + f.value)].filter((b) => heard.has(b)).length;
      return { f, score: always || hits };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.f.at - a.f.at);
  const lines: string[] = [];
  let used = 0;
  let relevant = 0;
  for (const { f, score } of scored) {
    const line = formatFact(f);
    if (used + line.length + 1 > maxChars || (score < 90 && ++relevant > 3)) continue;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

export function sanitizeFacts(raw: unknown): LastingFact[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x: Partial<LastingFact> | null) => {
    if (!x || typeof x.key !== 'string' || typeof x.value !== 'string') return [];
    const source: FactSource = x.source === 'user' || x.source === 'seed' ? x.source : 'learned';
    const fact = parseFactLine(`${x.who}・${x.key}：${x.value}`, source, typeof x.at === 'number' ? x.at : 0);
    if (!fact) return [];
    const past = Array.isArray(x.past) ? x.past.filter((p) => typeof p === 'string').slice(0, 5) : [];
    return [past.length ? { ...fact, past } : fact];
  });
}

export function loadFacts(storage: StorageLike): LastingFact[] {
  const raw = storage.getItem(FACTS_STORAGE_KEY);
  if (raw === null) return SEED_FACTS.map((f) => ({ ...f }));
  try {
    return sanitizeFacts(JSON.parse(raw));
  } catch {
    return SEED_FACTS.map((f) => ({ ...f }));
  }
}

export function saveFacts(storage: StorageLike, facts: LastingFact[]): void {
  storage.setItem(FACTS_STORAGE_KEY, JSON.stringify(facts));
}
