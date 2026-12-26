import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { DEFAULT_NOTEBOOK } from '../src/core/notebook.js';
import { SILENCE_TOKEN } from '../src/core/prompt.js';
import {
  createPwaProactiveController,
  type PwaLifecycleTarget,
} from '../src/pwa/proactive.js';
import {
  loadHistory,
  loadProactiveStorage,
  saveHistory,
  type PwaChatTurn,
  type StorageLike,
} from '../src/pwa/storage.js';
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

function makeFakeLifecycle(initialVisible = true, initialOnline = true) {
  let visible = initialVisible;
  let online = initialOnline;
  const visCbs = new Set<(v: boolean) => void>();
  const focusCbs = new Set<() => void>();
  const onlineCbs = new Set<() => void>();

  const target: PwaLifecycleTarget = {
    isVisible: () => visible,
    isOnline: () => online,
    onVisibilityChange: (cb) => { visCbs.add(cb); return () => visCbs.delete(cb); },
    onFocus: (cb) => { focusCbs.add(cb); return () => focusCbs.delete(cb); },
    onOnline: (cb) => { onlineCbs.add(cb); return () => onlineCbs.delete(cb); },
  };

  return {
    target,
    setVisible(next: boolean) {
      visible = next;
      for (const cb of visCbs) cb(next);
    },
    setOnline(next: boolean) {
      online = next;
      if (next) for (const cb of onlineCbs) cb();
    },
    fireFocus() {
      for (const cb of focusCbs) cb();
    },
  };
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
  await readChunk();
  return {
    ac,
    async waitForData(predicate: (text: string) => boolean, timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(buf)) {
        if (Date.now() > deadline) throw new Error(`SSE timeout; buffer=${buf}`);
        await Promise.race([readChunk(), new Promise((r) => setTimeout(r, 30))]);
      }
      return buf;
    },
    getBuffer: () => buf,
  };
}

describe('Phase 1 E2E: Web SSE proactive lifecycle', () => {
  it('crosses quiet hours -> triggers -> replays missed event via Last-Event-ID -> tracks silent cooldown & status', async () => {
    let now = makeLocalTime(23, 30, 22);
    let replySeq = 0;
    let returnSilent = false;
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

    activeServer = createWebServer({
      persistNotebook: false,
      autoStartScheduler: false,
      keepAliveMs: 60_000,
      modelName: 'mock-lifecycle',
      now: () => now,
      random: () => 0,
      proactive: {
        enabled: true,
        idleThresholdMs: 30 * 60_000,
        cooldownMs: 30 * 60_000,
        silentCooldownMs: 10 * 60_000,
        jitterMs: 0,
        maxUnansweredStreak: 3, unansweredWaitMs: [],
        quietHours: { enabled: true, startHour: 23, endHour: 8, timeZone: localTz },
      },
      engineFactory: ({ initialNotebook }) =>
        createCompanionEngineWithOptions({
          initialNotebook,
          llmConfig: { apiKey: 'test', model: 'mock-lifecycle' },
          caller: async () => {
            if (returnSilent) return SILENCE_TOKEN;
            replySeq += 1;
            return `早安主動問候 #${replySeq}`;
          },
        }),
    });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    // Client 1 connects inside quiet hours and receives initial SSE status frame
    const sse1 = await openSse(`${base}/api/events`);
    await sse1.waitForData((t) => t.includes('event: status'));

    // Tick inside quiet hours -> skipped with detailed message + nextTriggerEstimateAt at 08:00 next day
    const quietTick = (await (await fetch(`${base}/api/proactive/tick`, { method: 'POST' })).json()) as {
      outcome: { status: string; reason: string; detail: string };
      status: { lastTickAt: number; lastSkipReason: string; lastSkipDetail: string; nextTriggerEstimateAt: number };
    };
    expect(quietTick.outcome.status).toBe('skipped');
    expect(quietTick.outcome.reason).toBe('quiet-hours');
    expect(quietTick.status.lastTickAt).toBe(now);
    expect(quietTick.status.lastSkipDetail).toContain('23:00–08:00');
    expect(quietTick.status.nextTriggerEstimateAt).toBe(makeLocalTime(8, 0, 23));

    // Update config via POST /api/proactive/config and confirm SSE status push
    const cfgRes = await fetch(`${base}/api/proactive/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quietHours: { enabled: true, startHour: 23, endHour: 7 } }),
    });
    expect(cfgRes.status).toBe(200);
    await sse1.waitForData((t) => t.includes('"endHour":7'));

    // Advance clock past quiet hours (08:05 next morning) -> triggers event #1
    now = makeLocalTime(8, 5, 23);
    const tick1 = (await (await fetch(`${base}/api/proactive/tick`, { method: 'POST' })).json()) as {
      outcome: { status: string; event: { eventId: number } };
    };
    expect(tick1.outcome).toMatchObject({ status: 'sent', event: { eventId: 1 } });
    await sse1.waitForData((t) => t.includes('id: 1') && t.includes('早安主動問候 #1'));

    // Client 1 disconnects while Client 2 stays connected and receives event #2
    sse1.ac.abort();
    const sse2 = await openSse(`${base}/api/events`, 1);
    now = makeLocalTime(8, 40, 23);
    const tick2 = (await (await fetch(`${base}/api/proactive/tick`, { method: 'POST' })).json()) as {
      outcome: { status: string; event: { eventId: number } };
    };
    expect(tick2.outcome).toMatchObject({ status: 'sent', event: { eventId: 2 } });
    await sse2.waitForData((t) => t.includes('id: 2'));

    // Client 1 reconnects with Last-Event-ID: 1 -> catches up event #2 ONLY (not #1)
    const sse1Catchup = await openSse(`${base}/api/events`, 1);
    const catchupBuf = await sse1Catchup.waitForData((t) => t.includes('id: 2') && t.includes('早安主動問候 #2'));
    expect(catchupBuf).not.toContain('id: 1');

    // [[SILENT]] uses shorter silentCooldownMs (10m instead of 30m) and records lastSilentAt
    now = makeLocalTime(9, 15, 23);
    returnSilent = true;
    const silentTick = (await (await fetch(`${base}/api/proactive/tick`, { method: 'POST' })).json()) as {
      outcome: { status: string };
      status: { lastSilentAt: string | null; nextAllowedAt: number; lastTrigger: { silent: boolean } };
    };
    expect(silentTick.outcome.status).toBe('silent');
    expect(silentTick.status.lastSilentAt).toBe(new Date(now).toISOString());
    expect(silentTick.status.lastTrigger.silent).toBe(true);
    expect(silentTick.status.nextAllowedAt).toBe(now + 10 * 60_000);

    const finalStatus = (await (await fetch(`${base}/api/proactive/status`)).json()) as {
      lastTickAt: number;
      lastSilentAt: string | null;
      quietHours: { enabled: boolean; startHour: number; endHour: number; timeZone: string };
    };
    expect(finalStatus.lastTickAt).toBe(now);
    expect(finalStatus.lastSilentAt).toBe(new Date(now).toISOString());
    expect(finalStatus.quietHours.timeZone).toBe(localTz);
  });
});

describe('Phase 1 E2E: PWA Proactive Controller lifecycle', () => {
  it('handles foreground idle, background wall-clock catch-up on visibilitychange, persistence across reload, and quiet-hours toggle', async () => {
    let now = makeLocalTime(14, 0, 22);
    const storage = makeMemoryStorage();
    const fakeLife = makeFakeLifecycle(true, true);
    let history: PwaChatTurn[] = [];
    let statusUpdates = 0;
    let seq = 0;

    const makeSession = () =>
      createCompanionEngineWithOptions({
        initialNotebook: DEFAULT_NOTEBOOK,
        llmConfig: { apiKey: 'test', model: 'pwa-mock' },
        caller: async () => {
          seq += 1;
          return `PWA 主動訊息 #${seq}`;
        },
      });

    const session = makeSession();
    const ctrl1 = createPwaProactiveController({
      storage,
      lifecycle: fakeLife.target,
      getSession: () => session,
      getHistory: () => history,
      hasApiKey: () => true,
      isUserInFlight: () => false,
      getEpoch: () => 0,
      now: () => now,
      random: () => 0,
      configOverrides: { idleThresholdMs: 45 * 60_000, cooldownMs: 30 * 60_000, jitterMs: 0, maxUnansweredStreak: 1, unansweredWaitMs: [] },
      onProactiveTurn: (ev) => {
        history.push(ev.turn);
        saveHistory(storage, history);
      },
      onStatusChange: () => { statusUpdates += 1; },
    });

    // Not idle yet
    expect(await ctrl1.tickOnce()).toMatchObject({ status: 'skipped', reason: 'no-trigger' });

    // Switch to background (hidden), advance wall clock 60 minutes, return to foreground (visible) -> catch-up trigger!
    fakeLife.setVisible(false);
    now += 60 * 60_000;
    fakeLife.setVisible(true);
    await new Promise((r) => setTimeout(r, 20));

    expect(history).toHaveLength(1);
    expect(history[0].content).toBe('PWA 主動訊息 #1');
    expect(history[0].proactive?.source).toBe('idle');
    expect(loadHistory(storage)).toHaveLength(1);
    expect(statusUpdates).toBeGreaterThan(0);

    // Persistence across page reload: new controller reads same storage
    ctrl1.dispose();
    const persisted = loadProactiveStorage(storage, now);
    expect(persisted.unansweredStreak).toBe(1);
    expect(persisted.lastActivityAt).toBe(now);
    expect(persisted.nextAllowedAt).toBe(now + 30 * 60_000);

    const ctrl2 = createPwaProactiveController({
      storage,
      lifecycle: fakeLife.target,
      getSession: () => session,
      getHistory: () => history,
      hasApiKey: () => true,
      isUserInFlight: () => false,
      getEpoch: () => 0,
      now: () => now,
      random: () => 0,
      configOverrides: { idleThresholdMs: 45 * 60_000, cooldownMs: 30 * 60_000, jitterMs: 0, maxUnansweredStreak: 1, unansweredWaitMs: [] },
      onProactiveTurn: (ev) => {
        history.push(ev.turn);
        saveHistory(storage, history);
      },
    });
    expect(ctrl2.getStatus().unansweredStreak).toBe(1);
    expect(await ctrl2.tickOnce()).toMatchObject({ status: 'skipped', reason: 'unanswered-streak' });

    // User replies -> resets streak; move into quiet hours (23:30) -> blocked until toggled off
    ctrl2.notifyUserActivity(now);
    expect(ctrl2.getStatus().unansweredStreak).toBe(0);
    now = makeLocalTime(23, 30, 22);
    expect(await ctrl2.tickOnce()).toMatchObject({ status: 'skipped', reason: 'quiet-hours' });

    // One-click disable quiet hours -> next wake tick fires immediately
    ctrl2.updateConfig({ quietHours: { enabled: false } });
    expect(await ctrl2.tickOnce()).toMatchObject({ status: 'sent' });
    expect(history).toHaveLength(2);
    expect(history[1].content).toBe('PWA 主動訊息 #2');

    // Offline blocks triggering cleanly, then online event triggers catch-up
    ctrl2.notifyUserActivity(now);
    now += 60 * 60_000;
    fakeLife.setOnline(false);
    expect(await ctrl2.tickOnce()).toMatchObject({ status: 'skipped', reason: 'no-active-sse' });
    fakeLife.setOnline(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(history).toHaveLength(3);

    ctrl2.dispose();
  });
});
