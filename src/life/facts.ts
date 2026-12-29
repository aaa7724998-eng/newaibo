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
    const old = next[idx];
    if (!old) next.push(fact);
    if (!old || old.value === fact.value) continue;
    // Rewording what she already knows is not a change of mind.
    if (fact.source === 'learned' && old.value.length > 12 && overlap(old.value, fact.value) > 0.8) continue;
    if (old.source !== 'learned' && fact.source === 'learned') continue;
    next[idx] = { ...fact, past: [old.value, ...(old.past ?? [])].slice(0, 5) };
  }
  for (let i = 0; next.length > MAX_FACTS && i < next.length;) {
    if (next[i].source === 'learned' && !KEEP_RE.test(next[i].key)) next.splice(i, 1);
    else i += 1;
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
  const [month, day] = [Number(m[1]), Number(m[2])];
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { month, day } : null;
}

export function findBirthday(facts: LastingFact[]): { month: number; day: number } | null {
  return parseMonthDay(facts.find((f) => f.who === '對方' && f.key === '生日')?.value ?? '');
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
  const out: string[] = [];
  for (const f of facts) {
    const date = parseMonthDay(f.value);
    if (!date) continue;
    const yearly = /生日|紀念/.test(f.key);
    if (!yearly && (now - f.at > EVENT_FRESH_MS || datesIn(f.value).length > 1)) continue;
    const label = ['前天', '昨天', '今天', '明天'][daysUntil(date, now) + 2];
    if (label) out.push(`${label}是${f.who}的${f.key}${yearly ? '' : `（${f.value}）`}。`);
  }
  return out;
}

/** Working or off today, spelled out so she never has to compare dates herself; empty when unknown. */
export function describeToday(facts: LastingFact[], now: number): string {
  for (const f of facts.filter(isShiftFact)) {
    const [first, last] = [datesIn(f.value)[0], datesIn(f.value).at(-1)!].map((d) => daysUntil(parseMonthDay(d) ?? { month: 0, day: 0 }, now));
    const count = last > first ? `（第 ${1 - first} 天，共 ${last - first + 1} 天）` : '';
    if (first > 0 || last < 0) continue;
    if (f.key.includes('假')) return `今天對方放假${count}。`;
    const off = facts.find((x) => isShiftFact(x) && x.key === '下次放假')?.value;
    return `今天對方在上班${count}，還沒放假${off ? `，${off}才開始放` : ''}。`;
  }
  return '';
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

const COUNT = '(\\d{1,2}|[一二兩三四五六七八九十])\\s*天';
const WORK_RE = new RegExp(`(?<![早晚網線加])(?:上|值)班?要?\\s*${COUNT}`);
/** Questions, wishes and other times say nothing certain about the plan. */
const UNSURE_RE = /[嗎？?]|如果|要是|不用|沒有?放|沒有?排|取消|上次|之前|昨天|記得|什麼時候|哪天|希望|想要|還要|還有|剩/;

/** Is this fact her working out the owner's shifts? Those dates are counted in code, never guessed. */
export const isShiftFact = (f: LastingFact): boolean => f.who === '對方' && /班|假/.test(f.key) && datesIn(f.value).length > 0;

/** "這次上四天" said on 3/1 means working 3/1 to 3/4 and off from 3/5. */
export function readShift(text: string, at: number): { facts: LastingFact[]; offAt: number | null; days: number } | null {
  if (UNSURE_RE.test(text)) return null;
  const d = new Date(at);
  const day = (offset: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
  const show = (offset: number) => `${day(offset).getMonth() + 1}/${day(offset).getDate()}（週${'日一二三四五六'[day(offset).getDay()]}）`;
  const fact = (key: string, value: string): LastingFact => ({ who: '對方', key, value, source: 'learned', at });
  const count = (m: RegExpExecArray | null) => (m ? Number(m[1]) || '零一二三四五六七八九十'.indexOf(m[1].replace('兩', '二')) : 0);
  const word = ['今天', '明天', '後天'].findIndex((w) => text.includes(w));
  const start = Math.max(0, word);
  const work = count(WORK_RE.exec(text));
  if (work > 0) {
    const off = start + work;
    const span = work > 1 ? `${show(start)} 到 ${show(off - 1)}` : show(start);
    return { facts: [fact('這次上班', span), fact('下次放假', show(off))], offAt: day(off).setHours(10), days: work };
  }
  if (word < 0 || !/[放休排].{0,4}假|休息.{0,2}天/.test(text)) return null;
  const off = count(new RegExp(COUNT).exec(text));
  const span = off > 1 ? `${show(start)} 到 ${show(start + off - 1)}` : show(start);
  const back = off > 0 ? [fact('下次上班', show(start + off))] : [];
  return { facts: [fact(start > 0 ? '下次放假' : '這次放假', span), ...back], offAt: start > 0 ? day(start).setHours(10) : null, days: 0 };
}

/** A newly heard shift replaces the previous one; what the owner wrote stands until it is over. */
export function applyShift(facts: LastingFact[], shift: LastingFact[], now: number): LastingFact[] {
  const kept = facts.filter((f) => !isShiftFact(f) || (f.source === 'user' && (daysUntilOver(f, now) ?? -1) >= 0));
  return [...kept, ...shift.filter((f) => !kept.some((k) => sameSlot(k, f)))];
}
