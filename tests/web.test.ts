import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import type { CuriosityThought } from '../src/proactive/types.js';
import { createWebServer } from '../src/web/server.js';

let activeServer: ReturnType<typeof createWebServer> | null = null;
const abortControllers: AbortController[] = [];

afterEach(async () => {
  for (const ac of abortControllers.splice(0)) ac.abort();
  if (activeServer) {
    activeServer.closeAllConnections?.();
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = null;
  }
});

function makeLocalTime(hour: number, minute = 0): number {
  return new Date(2026, 11, 22, hour, minute, 0, 0).getTime();
}

async function openSse(url: string, lastEventId?: number) {
  const ac = new AbortController();
  abortControllers.push(ac);
  const headers: Record<string, string> = {};
  if (typeof lastEventId === 'number') headers['Last-Event-ID'] = String(lastEventId);
  const res = await fetch(url, { signal: ac.signal, headers });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const readChunk = async () => {
    const { value, done } = await reader.read();
    if (done) return '';
    buf += decoder.decode(value, { stream: true });
    return buf;
  };
  await readChunk(); // consume ': connected'
  return {
    ac,
    async waitForData(predicate: (text: string) => boolean, timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(buf)) {
        if (Date.now() > deadline) throw new Error(`SSE timeout; buffer=${buf}`);
        await Promise.race([readChunk(), new Promise((r) => setTimeout(r, 50))]);
      }
      return buf;
    },
    getBuffer: () => buf,
  };
}

describe('web X-Ray server & SSE proactive push', () => {
  it('serves HTML, state, chat, flush, reset, and rejects empty chat message', async () => {
    let refineCount = 0;
    activeServer = createWebServer({
      persistNotebook: false,
      autoStartScheduler: false,
      modelName: 'stub-model',
      engineFactory: ({ initialNotebook }) =>
        createCompanionEngineWithOptions({
          initialNotebook,
          llmConfig: { apiKey: 'test-key', model: 'stub-model' },
          caller: async (_cfg, messages) => {
            if (messages[0].content.includes('你在整理自己腦海裡')) {
              refineCount += 1;
              return `## 對這人的印象\n更新第${refineCount}次`;
            }
            return '收到，Aibo 在這裡。';
          },
        }),
    });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('Glass-Box');
    expect(html).toContain('主動發話與 SSE 狀態');
    expect(html).toContain("new EventSource('/api/events')");
    expect(html).toContain('/api/proactive/config');
    expect(html).toContain('btnProactiveTick');

    expect(
      (await fetch(`${base}/api/proactive/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quietHours: { startHour: 99 } }),
      })).status,
    ).toBe(400);

    expect(
      (await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '   ' }) })).status,
    ).toBe(400);

    const chatData = (await (
      await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '好累喔' }) })
    ).json()) as { reply: string; trace: { systemPromptChars: number; turnIndex: number } };
    expect(chatData.reply).toBe('收到，Aibo 在這裡。');
    expect(chatData.trace.turnIndex).toBe(1);

    const state = (await (await fetch(`${base}/api/state`)).json()) as { history: unknown[]; model: string };
    expect(state.history).toHaveLength(2);
    expect(state.model).toBe('stub-model');

    const flushData = (await (await fetch(`${base}/api/flush`, { method: 'POST' })).json()) as { diff: { updated: boolean }; notebook: string };
    expect(flushData.diff.updated).toBe(true);
    expect(flushData.notebook).toContain('更新第1次');

    const resetData = (await (await fetch(`${base}/api/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetNotebook: false }) })).json()) as { history: unknown[]; notebook: string };
    expect(resetData.history).toHaveLength(0);
    expect(resetData.notebook).toContain('更新第1次');
  });

  it('pushes proactive SSE events, skips at 0 tokens with no client, deduplicates replay, and blocks chat race', async () => {
    let now = makeLocalTime(14, 0);
    let llmCalls = 0;
    let delayMs = 0;
    let thought: CuriosityThought | null = { id: 'cur-1', text: '雨天熱玄米茶最療癒', createdAt: now };

    activeServer = createWebServer({
      persistNotebook: false,
      autoStartScheduler: false,
      modelName: 'stub-model',
      now: () => now,
      random: () => 0,
      proactive: {
        enabled: true,
        idleThresholdMs: 10 * 60_000,
        cooldownMs: 5 * 60_000,
        jitterMs: 0,
        maxUnansweredStreak: 2, unansweredWaitMs: [],
        quietHours: { startHour: 23, endHour: 8 },
      },
      curiositySource: {
        peekFresh: () => thought,
        markConsumed: () => { thought = null; },
      },
      engineFactory: ({ initialNotebook }) =>
        createCompanionEngineWithOptions({
          initialNotebook,
          llmConfig: { apiKey: 'test-key', model: 'stub-model' },
          caller: async (_cfg, messages) => {
            llmCalls += 1;
            if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
            const last = messages[messages.length - 1]?.content ?? '';
            return last.startsWith('（剛才安靜了') ? '剛想到雨天配熱玄米茶超讚' : '我在呢，你說';
          },
        }),
    });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    // No SSE client -> 0 LLM calls
    const noClientTick = (await (await fetch(`${base}/api/proactive/tick`, { method: 'POST' })).json()) as { outcome: { status: string; reason: string } };
    expect(noClientTick.outcome).toMatchObject({ status: 'skipped', reason: 'no-active-sse' });
    expect(llmCalls).toBe(0);

    // Connect SSE and push event #1 (curiosity)
    const sse1 = await openSse(`${base}/api/events`);
    const tick1 = (await (await fetch(`${base}/api/proactive/tick`, { method: 'POST' })).json()) as { outcome: { status: string; event: { eventId: number } } };
    expect(tick1.outcome.status).toBe('sent');
    expect(tick1.outcome.event.eventId).toBe(1);
    const frame1 = await sse1.waitForData((t) => t.includes('event: proactive') && t.includes('id: 1'));
    expect(frame1).toContain('curiosity');
    expect(frame1).toContain('雨天熱玄米茶最療癒');
    sse1.ac.abort();

    // Reconnect with Last-Event-ID: 1 -> must NOT replay event #1
    const sse2 = await openSse(`${base}/api/events`, 1);
    now += 15 * 60_000;
    const tick2 = (await (await fetch(`${base}/api/proactive/tick`, { method: 'POST' })).json()) as { outcome: { status: string; event: { eventId: number } } };
    expect(tick2.outcome.event.eventId).toBe(2);
    const frame2 = await sse2.waitForData((t) => t.includes('id: 2'));
    expect(frame2).not.toContain('id: 1');

    // Race test: start slow proactive tick while user sends /api/chat -> proactive discarded
    const stateAfter2 = (await (await fetch(`${base}/api/state`)).json()) as { history: Array<{ proactive?: { source: string } }> };
    expect(stateAfter2.history[0].proactive?.source).toBe('curiosity');

    now += 15 * 60_000;
    await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '我回來啦' }) });
    now += 20 * 60_000;
    delayMs = 120;
    const tickPromise = fetch(`${base}/api/proactive/tick`, { method: 'POST' }).then((r) => r.json()) as Promise<{ outcome: { status: string; reason?: string } }>;
    await new Promise((r) => setTimeout(r, 20));
    await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '順便問一下' }) });
    const raceResult = await tickPromise;
    expect(raceResult.outcome).toMatchObject({ status: 'discarded', reason: 'race-activity' });
    expect(sse2.getBuffer()).not.toContain('id: 3');
  });
});
