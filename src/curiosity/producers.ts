import { resolveDefaultTimeZone } from '../proactive/gate.js';
import { DEFAULT_STIMULUS_TTL_MS, normalizeFingerprint } from './queue.js';
import type { CuriosityFeedConfig, StimulusContext, StimulusItem, StimulusProducer } from './types.js';

export const DEFAULT_FEED_CONFIG: CuriosityFeedConfig = {
  enabled: false, urls: [], timeoutMs: 4_000, maxItemsPerFeed: 3, ttlMs: DEFAULT_STIMULUS_TTL_MS,
};

function getLocalClock(now: number, timeZone?: string): { hour: number; weekday: number; month: number; dateKey: string } {
  const tz = timeZone || resolveDefaultTimeZone();
  const d = new Date(now);
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return { hour: Number(get('hour')) || d.getHours(), weekday: wdMap[get('weekday')] ?? d.getDay(), month: Number(get('month')) || d.getMonth() + 1, dateKey: `${get('year')}-${get('month')}-${get('day')}` };
  } catch {
    return { hour: d.getHours(), weekday: d.getDay(), month: d.getMonth() + 1, dateKey: d.toISOString().slice(0, 10) };
  }
}

const NOTEBOOK_CLUES: Array<{ tag: string; re: RegExp; prompt: (m: string) => string }> = [
  { tag: 'nb-drink', re: /(玄米茶|烏龍|咖啡|拿鐵|奶茶|綠茶|紅茶|熱茶)/, prompt: (m) => `剛想到最近常提到${m}，突然好奇不同泡法或天氣搭起來哪種最對味` },
  { tag: 'nb-food', re: /(拉麵|滷味|鹹酥雞|飯糰|便當|早餐|宵夜|火鍋|甜點)/, prompt: (m) => `突然嘴饞想到${m}，覺得這種時候講到吃的特別容易分心` },
  { tag: 'nb-music', re: /(樂團|吉他|歌單|獨立音樂|聽歌|旋律|唱片)/, prompt: (m) => `耳朵裡好像又浮出之前聊過的${m}節奏，配現在的時段意外很合` },
  { tag: 'nb-work', re: /(熬夜|報告|加班|趕東西|會議|專案|上班)/, prompt: (m) => `忽然想到之前提到${m}的日常，不知道最近步調有沒有輕鬆一點` },
  { tag: 'nb-place', re: /(超商|台北|台中|高雄|台南|咖啡廳|公園|書店)/, prompt: (m) => `剛閃過一個跟${m}有關的日常小畫面，覺得每個人在那裡的習慣都不太一樣` },
];

export function createEndogenousProducer(opts: { ttlMs?: number } = {}): StimulusProducer {
  const ttlMs = opts.ttlMs ?? DEFAULT_STIMULUS_TTL_MS;
  return {
    name: 'endogenous',
    kind: 'endogenous',
    async produce(ctx: StimulusContext): Promise<StimulusItem[]> {
      const clock = getLocalClock(ctx.now, ctx.timeZone);
      const season = [12, 1, 2].includes(clock.month) ? '冷一點的天氣' : [6, 7, 8].includes(clock.month) ? '悶熱的天氣' : '微涼的換季';
      const isWeekend = clock.weekday === 0 || clock.weekday === 6;
      const slot = clock.hour < 11 ? 'morning' : clock.hour < 17 ? 'afternoon' : 'evening';
      const items: StimulusItem[] = [];
      const push = (topicTag: string, text: string) => {
        const fp = normalizeFingerprint(text);
        items.push({ id: `endo-${topicTag}-${clock.dateKey}-${fp.slice(0, 8)}`, text, topicTag, fingerprint: fp, sourceKind: 'endogenous', createdAt: ctx.now, expiresAt: ctx.now + ttlMs });
      };
      for (const clue of NOTEBOOK_CLUES) {
        const match = ctx.notebook.match(clue.re);
        if (match) push(clue.tag, clue.prompt(match[1]));
      }
      if (slot === 'morning') push(`time-morning-${isWeekend ? 'wknd' : 'wkdy'}`, isWeekend ? `假日的早上特別適合慢吞吞發呆，配${season}感覺連時間都變慢了` : `剛開始的一天遇到${season}，好奇你今天的第一件小事是什麼`);
      else if (slot === 'afternoon') push(`time-afternoon-${isWeekend ? 'wknd' : 'wkdy'}`, isWeekend ? `週末下午通常是最容易突然想吃點小東西的時候` : `下午這段時間腦袋很容易飄走，突然想到一個生活裡的小習慣很有趣`);
      else push(`time-evening-${isWeekend ? 'wknd' : 'wkdy'}`, isWeekend ? `週末晚上的氣氛總讓人捨不得太早把這一天切掉` : `${season}的晚上蠻適合放空一下，剛才突然想到平常睡前都怎麼切換心情`);
      return items.slice(0, 4);
    },
  };
}

const ENTITY_MAP: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
export function cleanFeedText(raw: string, maxLen = 90, singleSentence = true): string {
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1');
  const decoded = unwrapped.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/gi, (m) => ENTITY_MAP[m.toLowerCase()] ?? m).replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
  const stripped = decoded.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const text = singleSentence ? (stripped.split(/(?<=[。！？])|(?<=[.!?])\s+/)[0]?.trim() || stripped) : stripped;
  return text.length > maxLen ? `${text.slice(0, maxLen).trim()}…` : text;
}

const extractTag = (block: string, tag: string): string => block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))?.[1] ?? '';

export function parseFeedXml(xml: string, maxItems = 3): Array<{ title: string; summary: string }> {
  const results: Array<{ title: string; summary: string }> = [];
  const itemMatches = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];
  for (const block of itemMatches) {
    const title = cleanFeedText(extractTag(block, 'title'), 64, false);
    const summaryRaw = extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content');
    const summary = cleanFeedText(summaryRaw, 80, true);
    if (!title && !summary) continue;
    results.push({ title, summary });
    if (results.length >= maxItems) break;
  }
  return results;
}

export interface PublicFeedProducerOptions {
  getConfig: () => CuriosityFeedConfig;
  fetchFn?: typeof fetch;
}

export function createPublicFeedProducer(opts: PublicFeedProducerOptions): StimulusProducer {
  const fetchImpl = opts.fetchFn ?? ((input, init) => fetch(input, init));
  return {
    name: 'public-feed',
    kind: 'feed',
    async produce(ctx: StimulusContext): Promise<StimulusItem[]> {
      const cfg = opts.getConfig();
      if (!cfg.enabled || cfg.urls.length === 0) return [];
      const out: StimulusItem[] = [];
      for (const rawUrl of cfg.urls) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(rawUrl);
          if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') continue;
        } catch { continue; }
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), Math.max(200, cfg.timeoutMs));
        try {
          const res = await fetchImpl(parsedUrl.toString(), { signal: ac.signal, headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' } });
          if (!res.ok) continue;
          const xml = await res.text();
          for (const entry of parseFeedXml(xml, Math.max(1, cfg.maxItemsPerFeed))) {
            const text = entry.title ? `剛瞄到一個有意思的小消息：「${entry.title}」` : entry.summary;
            const fp = normalizeFingerprint(text);
            const topicTag = `feed-${parsedUrl.hostname.replace(/^www\./, '')}-${fp.slice(0, 6)}`;
            out.push({ id: `feed-${ctx.now}-${out.length}-${fp.slice(0, 8)}`, text, topicTag, fingerprint: fp, sourceKind: 'feed', createdAt: ctx.now, expiresAt: ctx.now + cfg.ttlMs });
          }
        } catch { /* silent graceful degradation: offline, CORS, timeout, or bad XML */ }
        finally { clearTimeout(timer); }
      }
      return out;
    },
  };
}
