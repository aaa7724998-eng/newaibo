import { createFrameGovernor, type FrameCapPreference } from './frame-governor.js';
import type {
  Live2DController, Live2DControllerOptions, Live2DExpressionId,
  Live2DModelLike, PixiAppLike, PixiWindow, StageStatus, TickerHook,
} from './types.js';

export { EXPRESSION_IDS, FACE_PARAM_IDS } from './types.js';
export type { FaceParamId, FrameCapPreference, FrameGovernorSnapshot, Live2DController, Live2DControllerOptions, Live2DExpressionId, StageStatus, TickerHook } from './types.js';

export function detectWebGLSupport(doc: Document = document): boolean {
  try {
    const canvas = doc.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return false;
    (gl as WebGLRenderingContext).getExtension?.('WEBGL_lose_context')?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}

function loseCanvasWebGL(canvas: HTMLCanvasElement | undefined): void {
  if (!canvas) return;
  try {
    const gl = (canvas.getContext('webgl2') || canvas.getContext('webgl')) as WebGLRenderingContext | null;
    gl?.getExtension?.('WEBGL_lose_context')?.loseContext?.();
  } catch { /* ignore context loss errors */ }
}

function renderFallbackImage(host: HTMLElement, doc: Document, url: string): void {
  host.innerHTML = '';
  const img = doc.createElement('img');
  img.src = url;
  img.alt = 'Aibo';
  img.className = 'aibo-fallback-img';
  img.style.cssText = 'max-width:100%;max-height:100%;object-fit:contain;';
  host.appendChild(img);
}

export function createLive2DController(options: Live2DControllerOptions): Live2DController {
  const {
    host,
    modelUrl = './models/ug/ugofficial.model3.json',
    fallbackImageUrl = './models/ug/icon.png',
    maxDpr = 1.5,
    runtimeWaitMs = 4200,
    runtimePollMs = 120,
    idleFps = 28,
    activeWindowMs = 4000,
    frameCapPreference = 'auto',
    onStatusChange,
    onModel,
  } = options;
  const win: PixiWindow = options.win ?? (window as unknown as PixiWindow);
  const doc: Document = options.doc ?? document;

  let status: StageStatus = 'loading';
  let activeExpression: Live2DExpressionId = 'default';
  let pixiApp: PixiAppLike | null = null;
  let model: Live2DModelLike | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let tickerHook: TickerHook | null = null;
  let beforeModelUpdateBound = false;
  let visibilityBound = false;
  let destroyed = false;
  let paused = false;
  let mountPromise: Promise<StageStatus> | null = null;
  const paramOverrides = new Map<string, number>();

  const applyTickerCap = (targetMaxFps: number, tier: string) => {
    if (pixiApp?.ticker && tier !== 'background') pixiApp.ticker.maxFPS = targetMaxFps;
  };
  const governor = createFrameGovernor({
    idleFps,
    activeWindowMs,
    preference: frameCapPreference,
    onTierChange: (snap) => applyTickerCap(snap.targetMaxFps, snap.tier),
  });

  const setStatus = (next: StageStatus) => {
    if (status !== next) { status = next; onStatusChange?.(next); }
  };

  const applyOverrides = () => {
    const core = model?.internalModel?.coreModel;
    if (!core || paramOverrides.size === 0) return;
    for (const [id, value] of paramOverrides) core.setParameterValueById(id, value);
  };

  const onTicker = () => {
    if (!destroyed && !paused && !doc.hidden) tickerHook?.(pixiApp?.ticker?.deltaMS ?? 16.67);
  };

  const fit = () => {
    if (!pixiApp || !model || destroyed) return;
    const rect = host.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    pixiApp.renderer.resize(rect.width, rect.height);
    const baseW = model.internalModel?.originalWidth || model.width || 2048;
    const baseH = model.internalModel?.originalHeight || model.height || 2048;
    model.scale.set(Math.min(rect.width / baseW, rect.height / baseH) * 0.98);
    model.x = rect.width / 2;
    model.y = rect.height * 0.5;
  };

  const pause = () => { paused = true; governor.setBackground(true); pixiApp?.stop?.(); pixiApp?.ticker?.stop?.(); };
  const resume = () => {
    if (destroyed || doc.hidden) return;
    paused = false; pixiApp?.start?.(); pixiApp?.ticker?.start?.(); governor.setBackground(false); fit();
  };
  const onVisibilityChange = () => (doc.hidden ? pause() : resume());

  const waitForRuntime = async () => {
    const deadline = Date.now() + runtimeWaitMs;
    while (!destroyed) {
      if (win.PIXI?.live2d?.Live2DModel) return win.PIXI;
      if (Date.now() >= deadline) return null;
      await new Promise((r) => setTimeout(r, runtimePollMs));
    }
    return null;
  };

  const resetExpression = () => {
    activeExpression = 'default';
    governor.boost();
    const em = model?.internalModel?.motionManager?.expressionManager;
    if (!em) return;
    em.resetExpression?.();
    if ('defaultExpression' in em) em.currentExpression = em.defaultExpression;
    em.reserveExpressionIndex = -1;
  };

  const setExpression = async (name: Live2DExpressionId): Promise<boolean> => {
    if (!model || destroyed) return false;
    governor.boost();
    if (name === 'default') { resetExpression(); return true; }
    try {
      const ok = await model.expression(name);
      if (ok !== false) { activeExpression = name; return true; }
      return false;
    } catch { return false; }
  };

  const destroyPixi = () => {
    const canvas = pixiApp?.view;
    if (model && beforeModelUpdateBound) {
      model.internalModel?.off?.('beforeModelUpdate', applyOverrides);
      model.internalModel?.removeListener?.('beforeModelUpdate', applyOverrides);
      beforeModelUpdateBound = false;
    }
    pixiApp?.ticker?.remove?.(onTicker);
    pixiApp?.ticker?.stop?.();
    try { model?.destroy(); } catch { /* ignore */ }
    model = null;
    loseCanvasWebGL(canvas);
    try { pixiApp?.destroy(true, true); } catch { /* ignore */ }
    pixiApp = null;
  };

  const fallback = () => { renderFallbackImage(host, doc, fallbackImageUrl); setStatus('fallback'); return status; };

  const mount = async (): Promise<StageStatus> => {
    if (destroyed) return 'destroyed';
    if (mountPromise) return mountPromise;
    mountPromise = (async () => {
      if (!detectWebGLSupport(doc)) return fallback();
      const PIXI = await waitForRuntime();
      if (!PIXI?.live2d || destroyed) return destroyed ? 'destroyed' : fallback();
      try {
        const rect = host.getBoundingClientRect();
        pixiApp = new PIXI.Application({
          autoStart: !doc.hidden,
          backgroundAlpha: 0,
          antialias: true,
          powerPreference: 'high-performance',
          resolution: Math.min(win.devicePixelRatio || 1, maxDpr),
          autoDensity: true,
          width: Math.max(220, Math.round(rect.width)),
          height: Math.max(220, Math.round(rect.height)),
        });
        host.innerHTML = '';
        host.appendChild(pixiApp.view);
        const loaded = await PIXI.live2d.Live2DModel.from(modelUrl, { autoInteract: false });
        if (destroyed) { loaded.destroy(); destroyPixi(); return 'destroyed'; }
        model = loaded;
        onModel?.(loaded);
        model.anchor.set(0.5, 0.5);
        pixiApp.stage.addChild(model);
        if (model.internalModel?.on) {
          model.internalModel.on('beforeModelUpdate', applyOverrides);
          beforeModelUpdateBound = true;
        }
        pixiApp.ticker?.add?.(onTicker);
        fit();
        const RO = win.ResizeObserver ?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
        if (RO) { resizeObserver = new RO(() => { if (!paused && !doc.hidden) fit(); }); resizeObserver.observe(host); }
        doc.addEventListener('visibilitychange', onVisibilityChange);
        visibilityBound = true;
        if (doc.hidden) pause(); else { paused = false; governor.boost(); const s = governor.getSnapshot(); applyTickerCap(s.targetMaxFps, s.tier); }
        setStatus('ready');
        return status;
      } catch {
        destroyPixi();
        return destroyed ? 'destroyed' : fallback();
      }
    })();
    return mountPromise;
  };

  return {
    mount,
    getStatus: () => status,
    getActiveExpression: () => activeExpression,
    setExpression,
    resetExpression,
    setParameter: (id, value) => {
      paramOverrides.set(id, value);
      governor.boost();
      model?.internalModel?.coreModel?.setParameterValueById(id, value);
    },
    setParameters: (params, quiet = false) => {
      if (!quiet) governor.boost();
      for (const [id, value] of Object.entries(params)) {
        paramOverrides.set(id, value);
        model?.internalModel?.coreModel?.setParameterValueById(id, value);
      }
    },
    clearParameter: (id) => { paramOverrides.delete(id); },
    clearParameters: () => { paramOverrides.clear(); },
    getParameter: (id) => model?.internalModel?.coreModel?.getParameterValueById?.(id) ?? paramOverrides.get(id) ?? null,
    getParameterOverrides: () => Object.fromEntries(paramOverrides.entries()),
    setTickerHook: (hook) => { tickerHook = hook; },
    notifyActivity: (ms) => governor.boost(ms),
    setFrameCapPreference: (pref: FrameCapPreference) => governor.setPreference(pref),
    getFrameSnapshot: () => governor.getSnapshot(),
    fit, pause, resume,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      governor.destroy();
      if (visibilityBound) { doc.removeEventListener('visibilitychange', onVisibilityChange); visibilityBound = false; }
      resizeObserver?.disconnect(); resizeObserver = null;
      tickerHook = null; paramOverrides.clear();
      destroyPixi(); host.innerHTML = ''; setStatus('destroyed');
    },
  };
}
