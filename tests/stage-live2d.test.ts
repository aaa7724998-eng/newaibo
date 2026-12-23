import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPages } from '../scripts/build-pages.mjs';
import {
  EXPRESSION_IDS,
  createLive2DController,
  detectWebGLSupport,
} from '../src/stage/live2d-controller.js';
import type { PixiWindow } from '../src/stage/types.js';
import { createWebServer } from '../src/web/server.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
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

interface FakeEl {
  tagName: string;
  src?: string;
  alt?: string;
  className?: string;
  style: { cssText: string; maxWidth?: string; maxHeight?: string; objectFit?: string };
  innerHTML: string;
  children: FakeEl[];
  appendChild: (child: FakeEl) => FakeEl;
  getBoundingClientRect: () => { width: number; height: number };
}

function makeFakeDoc(options: { webgl?: boolean } = {}) {
  const listeners = new Map<string, Set<() => void>>();
  const loseContext = vi.fn();
  const doc = {
    hidden: false,
    createElement: (tag: string): FakeEl | Record<string, unknown> => {
      if (tag === 'canvas') {
        return {
          getContext: (kind: string) => {
            if (!options.webgl) return null;
            if (kind === 'webgl2' || kind === 'webgl') {
              return { getExtension: () => ({ loseContext }) };
            }
            return null;
          },
        };
      }
      const el: FakeEl = {
        tagName: tag.toUpperCase(),
        style: { cssText: '' },
        innerHTML: '',
        children: [],
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        getBoundingClientRect: () => ({ width: 480, height: 520 }),
      };
      return el;
    },
    addEventListener: (event: string, fn: () => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    removeEventListener: (event: string, fn: () => void) => {
      listeners.get(event)?.delete(fn);
    },
    dispatch(event: string) {
      for (const fn of listeners.get(event) ?? []) fn();
    },
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    loseContext,
  };
  return doc;
}

function makeFakeHost(): FakeEl {
  return {
    tagName: 'DIV',
    style: { cssText: '' },
    innerHTML: '',
    children: [],
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    getBoundingClientRect: () => ({ width: 480, height: 520 }),
  };
}

function makeFakePixiHarness(options: { dpr?: number } = {}) {
  const appOptions: Record<string, unknown>[] = [];
  const resize = vi.fn();
  const tickerStart = vi.fn();
  const tickerStop = vi.fn();
  const tickerCallbacks = new Set<(delta: number) => void>();
  const appStart = vi.fn();
  const appStop = vi.fn();
  const appDestroy = vi.fn();
  const modelDestroy = vi.fn();
  const loseContext = vi.fn();
  const expressionCalls: string[] = [];
  const params = new Map<string, number>();
  const internalListeners = new Map<string, Set<() => void>>();
  const defaultExpression = { kind: 'default' };
  const expressionManager = {
    defaultExpression,
    currentExpression: defaultExpression as unknown,
    reserveExpressionIndex: -1,
    resetExpression: vi.fn(),
  };

  const fakeCanvas = {
    getContext: () => ({ getExtension: () => ({ loseContext }) }),
  } as unknown as HTMLCanvasElement;

  const fakeModel = {
    anchor: { set: vi.fn() },
    scale: { set: vi.fn() },
    x: 0,
    y: 0,
    width: 2048,
    height: 2048,
    expression: vi.fn(async (name?: string) => {
      if (name) expressionCalls.push(name);
      expressionManager.currentExpression = { name };
      return true;
    }),
    internalModel: {
      originalWidth: 2048,
      originalHeight: 2048,
      coreModel: {
        setParameterValueById: (id: string, val: number) => params.set(id, val),
        getParameterValueById: (id: string) => params.get(id) ?? 0,
      },
      motionManager: { expressionManager },
      on: (event: string, fn: () => void) => {
        if (!internalListeners.has(event)) internalListeners.set(event, new Set());
        internalListeners.get(event)!.add(fn);
      },
      off: (event: string, fn: () => void) => {
        internalListeners.get(event)?.delete(fn);
      },
    },
    destroy: modelDestroy,
  };

  const roDisconnect = vi.fn();
  const roObserve = vi.fn();
  class FakeResizeObserver {
    observe = roObserve;
    disconnect = roDisconnect;
    unobserve = vi.fn();
    constructor(public cb: () => void) {}
  }

  const win: PixiWindow = {
    devicePixelRatio: options.dpr ?? 3,
    ResizeObserver: FakeResizeObserver as unknown as typeof ResizeObserver,
    PIXI: {
      Application: class {
        view = fakeCanvas;
        stage = { addChild: vi.fn() };
        renderer = { resize };
        ticker = {
          deltaMS: 16.67,
          start: tickerStart,
          stop: tickerStop,
          add: (fn: (delta: number) => void) => tickerCallbacks.add(fn),
          remove: (fn: (delta: number) => void) => tickerCallbacks.delete(fn),
        };
        start = appStart;
        stop = appStop;
        destroy = appDestroy;
        constructor(opts: Record<string, unknown>) {
          appOptions.push(opts);
        }
      },
      live2d: {
        Live2DModel: {
          from: vi.fn(async () => fakeModel),
        },
      },
    },
  };

  return {
    win,
    appOptions,
    resize,
    tickerStart,
    tickerStop,
    tickerCallbacks,
    appStart,
    appStop,
    appDestroy,
    modelDestroy,
    loseContext,
    expressionCalls,
    params,
    internalListeners,
    expressionManager,
    defaultExpression,
    roDisconnect,
    roObserve,
    emitBeforeModelUpdate: () => {
      for (const fn of internalListeners.get('beforeModelUpdate') ?? []) fn();
    },
    emitTick: () => {
      for (const fn of tickerCallbacks) fn(1);
    },
  };
}

describe('Live2D assets, static routing, and PWA bundle', () => {
  it('contains all 3 vendor scripts and every file referenced by ugofficial.model3.json', () => {
    for (const vendor of ['pixi.min.js', 'live2dcubismcore.min.js', 'cubism4.min.js']) {
      const full = path.join(PUBLIC_DIR, 'vendor', vendor);
      expect(fs.existsSync(full), `missing ${full}`).toBe(true);
      expect(fs.statSync(full).size).toBeGreaterThan(10_000);
    }

    const modelDir = path.join(PUBLIC_DIR, 'models', 'ug');
    const modelJson = JSON.parse(
      fs.readFileSync(path.join(modelDir, 'ugofficial.model3.json'), 'utf8'),
    ) as {
      FileReferences: {
        Moc: string;
        Textures: string[];
        Physics: string;
        DisplayInfo: string;
        Expressions: Array<{ Name: string; File: string }>;
        Motions: Record<string, Array<{ File: string }>>;
      };
    };

    const refs = modelJson.FileReferences;
    expect(fs.existsSync(path.join(modelDir, refs.Moc))).toBe(true);
    expect(fs.existsSync(path.join(modelDir, refs.Physics))).toBe(true);
    expect(fs.existsSync(path.join(modelDir, refs.DisplayInfo))).toBe(true);
    expect(fs.existsSync(path.join(modelDir, 'icon.png'))).toBe(true);
    for (const tex of refs.Textures) {
      expect(fs.existsSync(path.join(modelDir, tex))).toBe(true);
    }
    expect(refs.Expressions.map((e) => e.Name)).toEqual([...EXPRESSION_IDS]);
    for (const exp of refs.Expressions) {
      const expPath = path.join(modelDir, exp.File);
      expect(fs.existsSync(expPath), `missing ${exp.File}`).toBe(true);
      const parsed = JSON.parse(fs.readFileSync(expPath, 'utf8')) as { Type?: string };
      expect(parsed.Type).toBe('Live2D Expression');
    }
    for (const list of Object.values(refs.Motions)) {
      for (const m of list) {
        expect(fs.existsSync(path.join(modelDir, m.File))).toBe(true);
      }
    }
  });

  it('serves vendor/models (including space filename), audit page, and rejects traversal/malformed URIs', async () => {
    activeServer = createWebServer({ persistNotebook: false, autoStartScheduler: false });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    const spaceRes = await fetch(`${base}/models/ug/6i%20gi%20a%20ri.exp3.json`);
    expect(spaceRes.status).toBe(200);
    expect(spaceRes.headers.get('content-type')).toContain('application/json');
    const spaceJson = (await spaceRes.json()) as { Type: string };
    expect(spaceJson.Type).toBe('Live2D Expression');

    const vendorRes = await fetch(`${base}/vendor/pixi.min.js`);
    expect(vendorRes.status).toBe(200);
    expect(vendorRes.headers.get('content-type')).toContain('javascript');

    const mocRes = await fetch(`${base}/models/ug/UGOfficial.moc3`);
    expect(mocRes.status).toBe(200);
    expect(mocRes.headers.get('content-type')).toBe('application/octet-stream');

    const auditRes = await fetch(`${base}/audit-expressions.html`);
    expect(auditRes.status).toBe(200);
    expect(await auditRes.text()).toContain('Live2D Expression Visual Audit');

    const stageRes = await fetch(`${base}/stage/live2d-controller.js`);
    expect(stageRes.status).toBe(200);
    expect(await stageRes.text()).toContain('createLive2DController');

    const travRes = await fetch(`${base}/models/%2e%2e/%2e%2e/package.json`);
    expect([403, 404]).toContain(travRes.status);

    const badUriRes = await fetch(`${base}/models/%E0%A4%A`);
    expect(badUriRes.status).toBe(400);
  });

  it('copies vendor and model assets including space filename into buildPages output', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-pages-stage-'));
    tempDirs.push(outDir);
    const res = await buildPages(outDir);
    expect(res.assetFiles).toContain('vendor/pixi.min.js');
    expect(res.assetFiles).toContain('vendor/live2dcubismcore.min.js');
    expect(res.assetFiles).toContain('vendor/cubism4.min.js');
    expect(res.assetFiles).toContain('models/ug/6i gi a ri.exp3.json');
    expect(fs.existsSync(path.join(outDir, 'models', 'ug', '6i gi a ri.exp3.json'))).toBe(true);
    const sw = fs.readFileSync(path.join(outDir, 'sw.js'), 'utf8');
    expect(sw).not.toContain('__BUILD_HASH__');
    expect(sw).toContain('./models/ug/icon.png');
  });
});

describe('createLive2DController lifecycle', () => {
  it('falls back to icon.png when WebGL is unavailable', async () => {
    const host = makeFakeHost();
    const doc = makeFakeDoc({ webgl: false });
    expect(detectWebGLSupport(doc as unknown as Document)).toBe(false);

    const ctrl = createLive2DController({
      host: host as unknown as HTMLElement,
      doc: doc as unknown as Document,
      win: {},
    });
    const st = await ctrl.mount();
    expect(st).toBe('fallback');
    expect(host.children).toHaveLength(1);
    expect(host.children[0].tagName).toBe('IMG');
    expect(host.children[0].src).toBe('./models/ug/icon.png');
  });

  it('falls back when runtime is unavailable after timeout', async () => {
    const host = makeFakeHost();
    const doc = makeFakeDoc({ webgl: true });
    const ctrl = createLive2DController({
      host: host as unknown as HTMLElement,
      doc: doc as unknown as Document,
      win: {},
      runtimeWaitMs: 30,
      runtimePollMs: 10,
    });
    expect(await ctrl.mount()).toBe('fallback');
    expect(doc.loseContext).toHaveBeenCalledTimes(1);
  });

  it('caps DPR at 1.5, binds single ticker & beforeModelUpdate overrides, resets expressions, pauses on hidden, and destroys cleanly', async () => {
    const host = makeFakeHost();
    const doc = makeFakeDoc({ webgl: true });
    const harness = makeFakePixiHarness({ dpr: 3 });

    const ctrl = createLive2DController({
      host: host as unknown as HTMLElement,
      doc: doc as unknown as Document,
      win: harness.win,
    });
    expect(await ctrl.mount()).toBe('ready');
    expect(harness.appOptions[0].resolution).toBe(1.5);
    expect(harness.tickerCallbacks.size).toBe(1);
    expect(harness.roObserve).toHaveBeenCalledTimes(1);

    const tickSpy = vi.fn();
    ctrl.setTickerHook(tickSpy);
    harness.emitTick();
    expect(tickSpy).toHaveBeenCalledTimes(1);

    ctrl.setParameter('ParamCheek', 0.8);
    ctrl.setParameters({ ParamMouthForm: 0.6, ParamAngleZ: -10 });
    harness.params.set('ParamCheek', 0);
    harness.emitBeforeModelUpdate();
    expect(ctrl.getParameter('ParamCheek')).toBe(0.8);
    expect(ctrl.getParameter('ParamMouthForm')).toBe(0.6);
    ctrl.clearParameter('ParamAngleZ');
    expect(ctrl.getParameterOverrides()).toEqual({ ParamCheek: 0.8, ParamMouthForm: 0.6 });
    ctrl.clearParameters();
    expect(ctrl.getParameterOverrides()).toEqual({});

    expect(await ctrl.setExpression('6i gi a ri')).toBe(true);
    expect(ctrl.getActiveExpression()).toBe('6i gi a ri');
    expect(harness.expressionCalls).toEqual(['6i gi a ri']);

    expect(await ctrl.setExpression('default')).toBe(true);
    expect(ctrl.getActiveExpression()).toBe('default');
    expect(harness.expressionManager.resetExpression).toHaveBeenCalledTimes(1);
    expect(harness.expressionManager.currentExpression).toBe(harness.defaultExpression);

    doc.hidden = true;
    doc.dispatch('visibilitychange');
    expect(harness.appStop).toHaveBeenCalled();
    expect(harness.tickerStop).toHaveBeenCalled();
    harness.emitTick();
    expect(tickSpy).toHaveBeenCalledTimes(1);

    doc.hidden = false;
    doc.dispatch('visibilitychange');
    expect(harness.appStart).toHaveBeenCalled();
    expect(harness.tickerStart).toHaveBeenCalled();

    ctrl.destroy();
    expect(ctrl.getStatus()).toBe('destroyed');
    expect(doc.listenerCount('visibilitychange')).toBe(0);
    expect(harness.roDisconnect).toHaveBeenCalledTimes(1);
    expect(harness.tickerCallbacks.size).toBe(0);
    expect(harness.internalListeners.get('beforeModelUpdate')?.size ?? 0).toBe(0);
    expect(harness.loseContext).toHaveBeenCalledTimes(1);
    expect(harness.modelDestroy).toHaveBeenCalledTimes(1);
    expect(harness.appDestroy).toHaveBeenCalledTimes(1);
    expect(host.innerHTML).toBe('');
  });
});
