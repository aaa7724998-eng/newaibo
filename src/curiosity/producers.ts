import { DEFAULT_STIMULUS_TTL_MS, normalizeFingerprint } from './queue.js';
import type { CuriosityFeedConfig, StimulusContext, StimulusItem, StimulusProducer } from './types.js';

export const DEFAULT_FEED_CONFIG: CuriosityFeedConfig = {
  enabled: false, urls: [], timeoutMs: 4_000, maxItemsPerFeed: 3, ttlMs: DEFAULT_STIMULUS_TTL_MS,
};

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
