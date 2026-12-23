import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCuriosityManager } from '../src/curiosity/manager.js';
import { createMemoryCuriosityStore } from '../src/curiosity/queue.js';
import {
  DAILY_TREATS,
  classifyTouchZone,
  createStageInteractions,
  type SensoryThoughtPayload,
} from '../src/stage/interactions.js';
import type { Live2DController } from '../src/stage/live2d-controller.js';
import { createParticleLayer } from '../src/stage/particles.js';
import { createWebServer } from '../src/web/server.js';

let activeServer: ReturnType<typeof createWebServer> | null = null;

afterEach(async () => {
  vi.useRealTimers();
  if (activeServer) {
    activeServer.closeAllConnections?.();
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = null;
  }
});

function makeFakeLive2D(): Live2DController & { overrides: Map<string, number>; hook: { fn: ((dt: number) => void) | null } } {
  const overrides = new Map<string, number>();
  const hook: { fn: ((dt: number) => void) | null } = { fn: null };
  return {
    overrides,
    hook,
    mount: async () => 'ready',
    getStatus: () => 'ready',
    getActiveExpression: () => 'default',
    setExpression: async () => true,
    resetExpression: () => {},
    setParameter: (id, val) => { overrides.set(id, val); },
    setParameters: (map) => { for (const [k, v] of Object.entries(map)) overrides.set(k, v); },
    clearParameter: (id) => { overrides.delete(id); },
    clearParameters: () => { overrides.clear(); },
    getParameter: (id) => overrides.get(id) ?? null,
    getParameterOverrides: () => Object.fromEntries(overrides.entries()),
    setTickerHook: (fn) => { hook.fn = fn; },
    notifyActivity: () => {},
    setFrameCapPreference: () => {},
    getFrameSnapshot: () => ({ tier: 'idle', preference: 'auto', targetMaxFps: 28, activeUntil: null }),
    fit: () => {},
    pause: () => {},
    resume: () => {},
    destroy: () => {},
  };
}

function makeFakeHost() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const children: Array<Record<string, unknown>> = [];
  return {
    children,
    innerHTML: '',
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener: (ev: string, fn: (e: unknown) => void) => {
      listeners.get(ev)?.delete(fn);
    },
    appendChild: (el: Record<string, unknown>) => { children.push(el); return el; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 500 }),
    dispatch: (ev: string, payload: unknown) => {
      for (const fn of listeners.get(ev) ?? []) fn(payload);
    },
    listenerCount: (ev: string) => listeners.get(ev)?.size ?? 0,
  };
}

function makeFakeDoc() {
  const created: Array<Record<string, unknown>> = [];
  return {
    created,
    createElement: (tag: string) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        style: { left: '', top: '', animationDelay: '', setProperty: () => {} },
        setAttribute: () => {},
        remove: vi.fn(),
      };
      created.push(el);
      return el;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

describe('Phase 3 tactile interactions, particles, and sensory bridge', () => {
  it('classifies touch zones accurately across head-pat, cheek-poke, and gentle-tap', () => {
    expect(classifyTouchZone(0.5, 0.2)).toBe('head-pat');
    expect(classifyTouchZone(0.5, 0.42)).toBe('cheek-poke');
    expect(classifyTouchZone(0.1, 0.2)).toBe('gentle-tap');
    expect(classifyTouchZone(0.5, 0.72)).toBe('gentle-tap');
  });

  it('tracks pat streak, throttles sensory thoughts by cooldown, emits zero [OS], and expires short TTL in CuriosityManager', () => {
    let now = 1_000_000;
    const live2d = makeFakeLive2D();
    const host = makeFakeHost();
    const doc = makeFakeDoc();
    const particles = createParticleLayer({ host: host as unknown as HTMLElement, doc: doc as unknown as Document, lifetimeMs: 5000 });
    const manager = createCuriosityManager({
      store: createMemoryCuriosityStore(),
      getNotebook: () => '',
      now: () => now,
      topicCooldownMs: 0,
    });
    const whispers: string[] = [];
    const thoughts: SensoryThoughtPayload[] = [];

    const interactions = createStageInteractions({
      host: host as unknown as HTMLElement,
      live2d,
      particles,
      doc: doc as unknown as Document,
      now: () => now,
      sensoryCooldownMs: 60_000,
      sensoryTtlMs: 10 * 60_000,
      onInteraction: (ev) => whispers.push(ev.whisper),
      onSensoryThought: (t) => {
        thoughts.push(t);
        manager.pushSensoryThought(t.text, t.topicTag, t.ttlMs);
      },
    });

    // 5 rapid head pats -> streak reaches 5, only 1 sensory thought emitted
    for (let i = 0; i < 5; i += 1) {
      now += 400;
      interactions.triggerZone('head-pat', 50, 22);
    }
    expect(interactions.getState().patStreak).toBe(5);
    expect(whispers[2]).toContain('融化');
    expect(whispers.every((w) => !/\[OS\]/i.test(w))).toBe(true);
    expect(thoughts).toHaveLength(1);
    expect(manager.getStatus(now).queueSize).toBe(1);
    expect(manager.peekFresh(now)?.text).toContain('頭');

    // After 61s cooldown, another head-pat emits a fresh sensory thought
    now += 61_000;
    interactions.triggerZone('head-pat', 50, 22);
    expect(thoughts).toHaveLength(2);

    // After 10m TTL elapses, sensory thoughts expire cleanly
    now += 11 * 60_000;
    expect(manager.peekFresh(now)).toBeNull();

    interactions.destroy();
    particles.destroy();
    expect(host.listenerCount('pointerdown')).toBe(0);
  });

  it('feeds daily treats with snack/heart particles, zero [OS], and smooth gaze/motion decay', () => {
    const live2d = makeFakeLive2D();
    const host = makeFakeHost();
    const doc = makeFakeDoc();
    const particles = createParticleLayer({ host: host as unknown as HTMLElement, doc: doc as unknown as Document, lifetimeMs: 5000 });
    const interactions = createStageInteractions({
      host: host as unknown as HTMLElement,
      live2d,
      particles,
      doc: doc as unknown as Document,
      attachTicker: false,
    });

    for (const treat of DAILY_TREATS) {
      const ev = interactions.feed(treat.id);
      expect(ev?.kind).toBe('feed');
      expect(ev?.treat?.id).toBe(treat.id);
      expect(ev?.whisper).not.toMatch(/\[OS\]/i);
      expect(ev?.sensoryThought?.text).not.toMatch(/\[OS\]/i);
    }

    interactions.setGazeTarget(0.8, -0.5);
    interactions.tick(50);
    expect(live2d.overrides.get('ParamAngleX')).toBeGreaterThan(0);
    expect(live2d.overrides.has('ParamEyeLOpen')).toBe(true);

    // Advance past 1800ms feed motion -> transient eye/mouth overrides cleared
    for (let i = 0; i < 25; i += 1) interactions.tick(100);
    expect(interactions.getState().activeMotion).toBeNull();
    expect(live2d.overrides.has('ParamEyeLOpen')).toBe(false);
    expect(live2d.overrides.has('ParamMouthOpenY')).toBe(false);

    interactions.destroy();
    particles.destroy();
  });

  it('enforces maxParticles cap and auto-removes particles after lifetimeMs', () => {
    vi.useFakeTimers();
    const host = makeFakeHost();
    const doc = makeFakeDoc();
    const layer = createParticleLayer({
      host: host as unknown as HTMLElement,
      doc: doc as unknown as Document,
      maxParticles: 4,
      lifetimeMs: 500,
    });

    layer.spawn({ xPct: 50, yPct: 50, kind: 'heart', count: 3 });
    layer.spawn({ xPct: 60, yPct: 40, kind: 'sparkle', count: 3 });
    expect(layer.getActiveCount()).toBe(4);

    vi.advanceTimersByTime(1000);
    expect(layer.getActiveCount()).toBe(0);
    layer.destroy();
  });

  it('serves Phase 3 stage bundles and POST /api/curiosity/sensory while rejecting [OS] tags', async () => {
    activeServer = createWebServer({ persistNotebook: false, autoStartScheduler: false });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    const pRes = await fetch(`${base}/stage/particles.js`);
    expect(pRes.status).toBe(200);
    expect(await pRes.text()).toContain('createParticleLayer');

    const iRes = await fetch(`${base}/stage/interactions.js`);
    expect(iRes.status).toBe(200);
    expect(await iRes.text()).toContain('createStageInteractions');

    const badRes = await fetch(`${base}/api/curiosity/sensory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '[OS] 被摸頭了', topicTag: 'touch-pat' }),
    });
    expect(badRes.status).toBe(400);

    const okRes = await fetch(`${base}/api/curiosity/sensory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '剛喝了暖呼呼的熱玄米茶', topicTag: 'treat-genmaicha', ttlMs: 600_000 }),
    });
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as { accepted: boolean; curiosityStatus: { queueSize: number } };
    expect(data.accepted).toBe(true);
    expect(data.curiosityStatus.queueSize).toBeGreaterThanOrEqual(1);
  });
});
