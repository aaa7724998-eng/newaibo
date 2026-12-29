import type { StorageLike } from '../pwa/storage.js';
import { overlap } from './facts.js';

/** One thing on her mind: what it is, and from when it feels right to bring it up. */
export interface Care {
  id: string;
  text: string;
  dueAt: number;
  createdAt: number;
  /** She had it in mind during a chat and let it pass; from then on only a quiet moment brings it up. */
  offeredAt?: number;
  doneAt?: number;
}

export const CARES_STORAGE_KEY = 'newaibo.v1.cares';
export const CARE_VALID_MS = 48 * 3_600_000;
const DAY = 86_400_000;
const HORIZON_MS = 31 * DAY;
const MEMORY_MS = 14 * DAY;
const MAX_CARES = 40;
/** Two phrasings of the same matter share at least this much. */
const SAME_MATTER = 0.34;
/** When it was in her mind for this very reply, a looser echo already means she raised it. */
const ECHOED = 0.2;
const PERIOD_HOURS: Record<string, number> = { 早上: 9, 上午: 10, 中午: 12, 下午: 15, 傍晚: 18, 晚上: 20 };
const CARE_RE = /^\s*[-*•]?\s*(\d{1,2})\s*[/月]\s*(\d{1,2})日?\s*(?:(\d{1,2})[:：](\d{2})|(早上|上午|中午|下午|傍晚|晚上))?\s*[｜|：:、，,\s]\s*(.{2,60}?)\s*$/;

/** Reads "- 1/1 18:00｜問期末考順不順利"; anything in the past or too far away is ignored. */
export function parseCareLine(line: string, now: number): Care | null {
  const m = CARE_RE.exec(line);
  if (!m) return null;
  const [month, day] = [Number(m[1]), Number(m[2])];
  const hour = m[3] ? Number(m[3]) : (PERIOD_HOURS[m[5]] ?? 10);
  const minute = m[4] ? Number(m[4]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const today = new Date(now).setHours(0, 0, 0, 0);
  const year = new Date(now).getFullYear();
  const dueAt = [year, year + 1]
    .map((y) => new Date(y, month - 1, day, hour, minute).getTime())
    .find((t) => t >= today);
  if (dueAt === undefined || dueAt - now > HORIZON_MS) return null;
  return newCare(m[6], Math.max(dueAt, now), now);
}

export function newCare(text: string, dueAt: number, now: number): Care {
  const clean = text.trim().slice(0, 60);
  return { id: `care-${now}-${Array.from(clean).slice(0, 6).join('')}`, text: clean, dueAt, createdAt: now };
}

/** A matter already on the list is only rescheduled, and one she recently raised is let go. */
export function addCares(current: Care[], incoming: Care[], now: number): Care[] {
  let next = current.filter((c) => now - Math.max(c.dueAt, c.doneAt ?? 0) < MEMORY_MS);
  for (const care of incoming) {
    const same = next.find((c) => overlap(c.text, care.text) >= SAME_MATTER);
    if (!same) next = [...next, care];
    else if (same.doneAt === undefined && same.dueAt > now) {
      next = next.map((c) => (c === same ? { ...c, text: care.text, dueAt: care.dueAt } : c));
    }
  }
  return next.slice(-MAX_CARES);
}

const isOpen = (c: Care, now: number) => c.doneAt === undefined && now < c.dueAt + CARE_VALID_MS;

/** What she would bring up right now, if anything. */
export function dueCare(cares: Care[], now: number): Care | null {
  return cares.filter((c) => isOpen(c, now) && c.dueAt <= now).sort((a, b) => b.dueAt - a.dueAt)[0] ?? null;
}

export function openCares(cares: Care[], now: number): Care[] {
  return cares.filter((c) => isOpen(c, now)).sort((a, b) => a.dueAt - b.dueAt);
}

export function markDone(cares: Care[], id: string, now: number): Care[] {
  return cares.map((c) => (c.id === id && c.doneAt === undefined ? { ...c, doneAt: now } : c));
}

/** After she spoke: whatever she just raised is crossed off, so she does not say it again. */
export function settleAfterReply(cares: Care[], reply: string, now: number): Care[] {
  const inMind = dueCare(cares, now);
  return cares.map((c) => {
    if (!isOpen(c, now) || c.dueAt > now) return c;
    const wasInMind = c === inMind && c.offeredAt === undefined;
    if (overlap(c.text, reply) >= (wasInMind ? ECHOED : SAME_MATTER)) return { ...c, doneAt: now };
    return wasInMind ? { ...c, offeredAt: now } : c;
  });
}

export function formatCare(care: Care): string {
  const d = new Date(care.dueAt);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}｜${care.text}`;
}

export function sanitizeCares(raw: unknown): Care[] {
  if (!Array.isArray(raw)) return [];
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  return raw
    .filter((c): c is Care => Boolean(c) && typeof c.id === 'string' && typeof c.text === 'string' && num(c.dueAt) && num(c.createdAt))
    .map((c) => ({
      id: c.id, text: c.text.slice(0, 60), dueAt: c.dueAt, createdAt: c.createdAt,
      ...(num(c.offeredAt) ? { offeredAt: c.offeredAt } : {}),
      ...(num(c.doneAt) ? { doneAt: c.doneAt } : {}),
    }))
    .slice(-MAX_CARES);
}

export function loadCares(storage: StorageLike): Care[] {
  try {
    return sanitizeCares(JSON.parse(storage.getItem(CARES_STORAGE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveCares(storage: StorageLike, cares: Care[]): void {
  storage.setItem(CARES_STORAGE_KEY, JSON.stringify(cares));
}
