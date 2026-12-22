import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { DEFAULT_NOTEBOOK } from '../src/core/notebook.js';
import { createCuriosityManager } from '../src/curiosity/manager.js';
import {
  cleanFeedText,
  createEndogenousProducer,
  createPublicFeedProducer,
  parseFeedXml,
} from '../src/curiosity/producers.js';
import {
  createCuriosityQueue,
  createFileCuriosityStore,
  createStorageCuriosityStore,
  normalizeFingerprint,
} from '../src/curiosity/queue.js';
import type { StimulusItem } from '../src/curiosity/types.js';
import { createProactiveScheduler } from '../src/proactive/scheduler.js';
import type { ProactiveSseEvent } from '../src/proactive/types.js';
import type { StorageLike } from '../src/pwa/storage.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeLocalTime(hour: number, minute = 0, day = 22): number {
  return new Date(2026, 11, day, hour, minute, 0, 0).getTime();
}

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('curiosity queue: TTL, fingerprint dedup, topicTag cooldown & persistence', () => {
  it('expires stale items, deduplicates fingerprints, cools down topicTags for 72h, and persists to StorageLike and file', () => {
    const baseNow = makeLocalTime(14, 0, 22);
    const storage = makeMemoryStorage();
    const queue = createCuriosityQueue({
      store: createStorageCuriosityStore(storage),
      maxItems: 5,
      topicCooldownMs: 72 * 60 * 60_000,
    });

    const mk = (id: string, text: string, topicTag: string, ttlMs: number): StimulusItem => ({
      id,
      text,
      topicTag,
      fingerprint: normalizeFingerprint(text),
      sourceKind: 'endogenous',
      createdAt: baseNow,
      expiresAt: baseNow + ttlMs,
    });

    const added = queue.enqueue(
      [
        mk('expired', '已經過期的小念頭', 'old-topic', -1000),
        mk('a1', '剛泡了熱玄米茶，覺得好香。', 'nb-drink', 3_600_000),
        mk('a1-dup', '剛泡了熱玄米茶覺得好香', 'nb-drink-2', 3_600_000), // same fingerprint!
        mk('b1', '傍晚想去散步一下', 'nb-walk', 3_600_000),
      ],
      baseNow,
    );
    expect(added).toBe(2);

    // Reload from same StorageLike
    const reloaded = createCuriosityQueue({ store: createStorageCuriosityStore(storage) });
    const first = reloaded.peekFresh(baseNow);
    expect(first?.id).toBe('a1');

    // Consume a1 -> puts nb-drink on 72h cooldown & remembers fingerprint
    reloaded.markConsumed!('a1', baseNow);
    expect(reloaded.getStats(baseNow).coolingTopicsCount).toBe(1);

    // Attempt to re-enqueue another item with same topicTag within 72h -> rejected
    const addedCooldown = reloaded.enqueue(
      [mk('a2', '另一杯完全不同的烏龍茶念頭', 'nb-drink', 3_600_000)],
      baseNow + 24 * 60 * 60_000,
    );
    expect(addedCooldown).toBe(0);

    // After 72h + 1s, same topicTag is allowed again
    const later = baseNow + 72 * 60 * 60_000 + 1000;
    const addedAfter = reloaded.enqueue(
      [{ ...mk('a3', '三天後想到不同的茶', 'nb-drink', 3_600_000), createdAt: later, expiresAt: later + 3_600_000 }],
      later,
    );
    expect(addedAfter).toBe(1);

    // File store round-trip
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-cur-'));
    tempDirs.push(dir);
    const fileStore = createFileCuriosityStore(path.join(dir, 'curiosity.json'));
    const fq = createCuriosityQueue({ store: fileStore });
    expect(fq.enqueue([mk('f1', '寫進檔案的小靈感', 'file-tag', 3_600_000)], baseNow)).toBe(1);
    const fq2 = createCuriosityQueue({ store: fileStore });
    expect(fq2.peekFresh(baseNow)?.id).toBe('f1');
  });
});

describe('curiosity producers & graceful fallback', () => {
  it('generates endogenous items from notebook + clock with zero network calls', async () => {
    const producer = createEndogenousProducer();
    const items = await producer.produce({
      now: makeLocalTime(19, 30, 22),
      notebook: '## 我自己的近況與念頭\n最近常喝熱玄米茶，晚上喜歡聽獨立樂團。\n',
      timeZone: 'Asia/Taipei',
    });
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.every((it) => it.sourceKind === 'endogenous' && it.text.length > 0)).toBe(true);
    expect(items.some((it) => it.topicTag === 'nb-drink' || it.topicTag === 'nb-music')).toBe(true);
  });

  it('parses RSS 2.0 & Atom XML, strips HTML, decodes entities, and degrades cleanly on timeout/error', async () => {
    const rss = `
      <rss><channel>
        <item>
          <title><![CDATA[<b>為什麼</b>貓咪喜歡鑽紙箱？ &amp; 科學解釋]]></title>
          <description>&lt;p&gt;原來跟安全感有關。第二句略過。&lt;/p&gt;</description>
        </item>
      </channel></rss>
    `;
    const parsedRss = parseFeedXml(rss, 3);
    expect(parsedRss).toHaveLength(1);
    expect(parsedRss[0].title).toBe('為什麼 貓咪喜歡鑽紙箱？ & 科學解釋');
    expect(parsedRss[0].summary).toBe('原來跟安全感有關。');
    expect(cleanFeedText('<p>Hello &quot;World&quot;</p>')).toBe('Hello "World"');

    const atom = `<feed><entry><title>今日天文小知識</title><summary>冬季大三角超亮</summary></entry></feed>`;
    expect(parseFeedXml(atom, 3)).toEqual([{ title: '今日天文小知識', summary: '冬季大三角超亮' }]);

    const failingFeed = createPublicFeedProducer({
      getConfig: () => ({ enabled: true, urls: ['https://example.invalid/rss.xml'], timeoutMs: 250, maxItemsPerFeed: 2, ttlMs: 3_600_000 }),
      fetchFn: async () => { throw new Error('network down / CORS blocked'); },
    });
    expect(await failingFeed.produce({ now: Date.now(), notebook: DEFAULT_NOTEBOOK })).toEqual([]);

    // Manager gracefully falls back to endogenous when feed fails
    const now = makeLocalTime(14, 0, 22);
    const mgr = createCuriosityManager({
      getNotebook: () => '## 我自己的近況與念頭\n今天有點想吃拉麵',
      feedConfig: { enabled: true, urls: ['https://example.invalid/rss.xml'], timeoutMs: 250 },
      fetchFn: async () => { throw new Error('timeout'); },
      now: () => now,
    });
    const status = await mgr.refresh(true);
    expect(status.queueSize).toBeGreaterThan(0);
    expect(status.nextSourceKind).toBe('endogenous');
    expect(status.lastRefreshSource).toBe('endogenous');
  });

  it('triggers proactive source="curiosity" via scheduler and keeps foreground session.reply() at 1 LLM call with 0 tools', async () => {
    let now = makeLocalTime(14, 0, 22);
    let replyCalls = 0;
    const seenPayloads: unknown[] = [];

    const rssFetch: typeof fetch = async () =>
      new Response(
        `<rss><channel><item><title>超商三角飯糰海苔保脆秘密</title><description>薄膜隔開濕氣</description></item></channel></rss>`,
        { status: 200, headers: { 'Content-Type': 'application/rss+xml' } },
      );

    const manager = createCuriosityManager({
      getNotebook: () => DEFAULT_NOTEBOOK,
      feedConfig: { enabled: true, urls: ['https://feeds.example.com/curiosity.xml'], timeoutMs: 1000 },
      fetchFn: rssFetch,
      now: () => now,
    });
    await manager.refresh(true);
    expect(manager.getStatus(now).nextSourceKind).toBe('feed');

    const session = createCompanionEngineWithOptions({
      initialNotebook: DEFAULT_NOTEBOOK,
      llmConfig: { apiKey: 'test', model: 'mock' },
      refineInterval: 99,
      caller: async (_cfg, msgs) => {
        replyCalls += 1;
        seenPayloads.push(msgs);
        const last = msgs[msgs.length - 1]?.content ?? '';
        return last.startsWith('（剛才安靜了') ? '欸剛瞄到飯糰海苔保脆的冷知識，滿酷的！' : '嗯嗯我在呢';
      },
    });

    // Foreground chat invariant: strictly 1 LLM call, zero tool schema injected
    const reply = await session.reply('嗨，今天還不錯');
    expect(replyCalls).toBe(1);
    expect(reply.trace.messages.every((m) => !('tools' in (m as object)))).toBe(true);
    expect(reply.trace.systemPrompt).not.toContain('function_call');
    expect(reply.trace.systemPromptChars).toBeLessThanOrEqual(1200);

    // Proactive scheduler consumes curiosity item & records source='curiosity'
    const sent: ProactiveSseEvent[] = [];
    const scheduler = createProactiveScheduler({
      config: { idleThresholdMs: 60 * 60_000, cooldownMs: 10 * 60_000, jitterMs: 0 },
      curiositySource: manager,
      getSession: () => session,
      getHistory: () => [],
      getActiveSseClients: () => 1,
      isUserInFlight: () => false,
      getEpoch: () => 0,
      now: () => now,
      onProactiveMessage: (p) => {
        const ev = { ...p, eventId: sent.length + 1 };
        sent.push(ev);
        return ev;
      },
    });

    const outcome = await scheduler.tickOnce();
    expect(outcome.status).toBe('sent');
    expect(sent[0].turn.proactive.source).toBe('curiosity');
    expect(sent[0].turn.proactive.curiosityId).toBeTruthy();
    expect(manager.getStatus(now).coolingTopicsCount).toBe(1);
  });
});
