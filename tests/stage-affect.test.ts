import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPages } from '../scripts/build-pages.mjs';
import { AFFECT_EMOTIONS, inferAffect } from '../src/stage/affect.js';
import {
  AFFECT_PARAM_RECIPES,
  EXCLUDED_PROP_EXPRESSIONS,
  createExpressionBlender,
  resolveApprovedExp3,
} from '../src/stage/expression-blender.js';
import type { Live2DController, Live2DExpressionId } from '../src/stage/types.js';
import { createWebServer } from '../src/web/server.js';

const tempDirs: string[] = [];
let activeServer: ReturnType<typeof createWebServer> | null = null;

afterEach(async () => {
  if (activeServer) {
    activeServer.closeAllConnections?.();
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = null;
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeFakeLive2D() {
  const overrides = new Map<string, number>();
  const setExpression = vi.fn(async (_name: Live2DExpressionId) => true);
  const resetExpression = vi.fn();
  const ctrl: Live2DController = {
    mount: async () => 'ready',
    getStatus: () => 'ready',
    getActiveExpression: () => 'default',
    setExpression,
    resetExpression,
    setParameter: (id, val) => { overrides.set(id, val); },
    setParameters: (map) => { for (const [k, v] of Object.entries(map)) overrides.set(k, v); },
    clearParameter: (id) => { overrides.delete(id); },
    clearParameters: () => { overrides.clear(); },
    getParameter: (id) => overrides.get(id) ?? null,
    getParameterOverrides: () => Object.fromEntries(overrides.entries()),
    setTickerHook: () => {},
    notifyActivity: () => {},
    setFrameCapPreference: () => {},
    getFrameSnapshot: () => ({ tier: 'idle', preference: 'auto', targetMaxFps: 28, activeUntil: null }),
    fit: () => {},
    pause: () => {},
    resume: () => {},
    destroy: () => {},
  };
  return { ctrl, overrides, setExpression, resetExpression };
}

describe('Phase 4 zero-LLM affect inference & dual-layer expression blender', () => {
  it('deterministically infers all 9 emotions from speech, interactions, proactive source, and atmosphere', () => {
    expect(inferAffect({ replyText: '太棒了，超開心！' }).emotion).toBe('happy');
    expect(inferAffect({ replyText: '喝杯玄米茶好舒服好悠閒' }).emotion).toBe('relaxed');
    expect(inferAffect({ replyText: '然後呢？後來怎麼樣了？' }).emotion).toBe('curious');
    expect(inferAffect({ interactionKind: 'head-pat', interactionStreak: 3 }).emotion).toBe('shy');
    expect(inferAffect({ interactionKind: 'head-pat', interactionStreak: 1 }).emotion).toBe('tender');
    expect(inferAffect({ replyText: '哇真的假的？！嚇我一跳！' }).emotion).toBe('surprised');
    expect(inferAffect({ replyText: '哼，才沒有咧，嘴硬被我抓到了' }).emotion).toBe('teasing');
    expect(inferAffect({ atmosphere: 'night', hour: 23 }).emotion).toBe('sleepy');
    expect(inferAffect({ replyText: '好喔。', atmosphere: 'day' }).emotion).toBe('neutral');
    expect(inferAffect({ isProactive: true, proactiveSource: 'curiosity', atmosphere: 'day' }).emotion).toBe('curious');
  });

  it('strictly excludes prop and unapproved .exp3.json expressions across all emotions and intensities', () => {
    const forbidden = new Set<string>([...EXCLUDED_PROP_EXPRESSIONS, '5QAQ', '6i gi a ri', '8punch']);
    for (const emotion of AFFECT_EMOTIONS) {
      for (let i = 0; i <= 10; i += 1) {
        const res = resolveApprovedExp3(emotion, i / 10);
        if (res !== null) {
          expect(forbidden.has(res), `forbidden exp3 triggered for ${emotion}@${i / 10}: ${res}`).toBe(false);
          expect(['3clever', '4OAO']).toContain(res);
        }
      }
    }
    expect(resolveApprovedExp3('happy', 0.9)).toBe('3clever');
    expect(resolveApprovedExp3('happy', 0.6)).toBeNull();
    expect(resolveApprovedExp3('surprised', 0.9)).toBe('4OAO');
    expect(resolveApprovedExp3('sleepy', 1)).toBeNull();
  });

  it('protects the :3 cat mouth shape on every recipe that opens the mouth', () => {
    for (const [emotion, recipe] of Object.entries(AFFECT_PARAM_RECIPES)) {
      if ((recipe.ParamMouthOpenY ?? 0) > 0) {
        expect(
          recipe.ParamMouthForm ?? 0,
          `${emotion} opens mouth without ParamMouthForm >= 0.4`,
        ).toBeGreaterThanOrEqual(0.4);
      }
    }
  });

  it('lerps smoothly, holds approved exp3, auto-resets after Hold+Decay, and respects deferWrite', () => {
    let now = 10_000;
    const { ctrl, overrides, setExpression, resetExpression } = makeFakeLive2D();
    const blender = createExpressionBlender({
      live2d: ctrl,
      now: () => now,
      holdMs: 1000,
      expHoldMs: 600,
      decayMs: 400,
      expSwitchCooldownMs: 500,
    });

    // High-intensity happy -> triggers 3clever and transitions cleanly back to idle/default
    const snap1 = blender.applyAffect({ emotion: 'happy', intensity: 0.9, reasons: ['測試開心'] });
    expect(snap1.activeExp3).toBe('3clever');
    expect(setExpression).toHaveBeenCalledWith('3clever');
    expect(blender.getSnapshot().phase).toBe('holding');

    blender.tick(100);
    expect(overrides.get('ParamMouthForm')).toBeGreaterThan(0);

    // deferWrite advances timers without mutating overrides during tactile motion
    const mouthBefore = overrides.get('ParamMouthForm');
    blender.tick(200, { deferWrite: true });
    expect(overrides.get('ParamMouthForm')).toBe(mouthBefore);

    // Finish hold (600ms total; dt clamped at 250ms per tick) -> resets exp3 and enters decaying
    blender.tick(200);
    blender.tick(200);
    expect(resetExpression).toHaveBeenCalledTimes(1);
    expect(blender.getSnapshot().phase).toBe('decaying');
    expect(blender.getSnapshot().activeExp3).toBeNull();

    // Finish decay (400ms) -> clears managed params and returns to idle
    blender.tick(250);
    blender.tick(250);
    expect(blender.getSnapshot().phase).toBe('idle');
    expect(blender.getSnapshot().emotion).toBe('neutral');
    expect(overrides.size).toBe(0);

    // High-intensity surprised -> 4OAO after cooldown
    now += 1000;
    blender.applyAffect({ emotion: 'surprised', intensity: 0.9, reasons: ['測試驚訝'] });
    expect(setExpression).toHaveBeenLastCalledWith('4OAO');

    blender.destroy();
    expect(resetExpression).toHaveBeenCalledTimes(2);
    expect(overrides.size).toBe(0);
  });

  it('serves /stage/affect.js and /stage/expression-blender.js and bundles X-Ray affect card in buildPages', async () => {
    activeServer = createWebServer({ persistNotebook: false, autoStartScheduler: false });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    const aRes = await fetch(`${base}/stage/affect.js`);
    expect(aRes.status).toBe(200);
    expect(await aRes.text()).toContain('inferAffect');

    const bRes = await fetch(`${base}/stage/expression-blender.js`);
    expect(bRes.status).toBe(200);
    expect(await bRes.text()).toContain('createExpressionBlender');

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-pages-affect-'));
    tempDirs.push(outDir);
    await buildPages(outDir);
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('xAffect');
    expect(html).toContain('affectPreviewBtns');
    const appJs = fs.readFileSync(path.join(outDir, 'app.js'), 'utf8');
    // The PWA acts through src/pwa/performer.ts; the blender stays with the local web page.
    expect(appJs).toContain('objection');
    expect(appJs).toContain('loop.motion3.json');
  });
});
