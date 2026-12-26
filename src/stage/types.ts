import type { FrameCapPreference, FrameGovernorSnapshot } from './frame-governor.js';

export const EXPRESSION_IDS = [
  '1desk',
  '2mic',
  '3clever',
  '4OAO',
  '5QAQ',
  '6i gi a ri',
  '7keyboard',
  '8punch',
  '9',
] as const;

export type Live2DExpressionId = 'default' | (typeof EXPRESSION_IDS)[number];

export const FACE_PARAM_IDS = [
  'ParamCheek',
  'ParamEyeLSmile',
  'ParamEyeRSmile',
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'ParamMouthForm',
  'ParamMouthOpenY',
  'ParamBrowLY',
  'ParamBrowRY',
  'ParamBrowLAngle',
  'ParamBrowRAngle',
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamEyeBallX',
  'ParamEyeBallY',
] as const;

export type FaceParamId = (typeof FACE_PARAM_IDS)[number];

export type StageStatus = 'loading' | 'ready' | 'fallback' | 'destroyed';

export interface CoreModelLike {
  setParameterValueById: (id: string, value: number) => void;
  getParameterValueById?: (id: string) => number;
}

export interface ExpressionManagerLike {
  defaultExpression?: unknown;
  currentExpression?: unknown;
  reserveExpressionIndex?: number;
  resetExpression?: () => void;
  restoreExpression?: () => void;
  setExpression?: (name: string | number) => Promise<boolean> | boolean;
}

export interface InternalModelLike {
  originalWidth?: number;
  originalHeight?: number;
  coreModel?: CoreModelLike;
  motionManager?: {
    expressionManager?: ExpressionManagerLike;
  };
  on?: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
  removeListener?: (event: string, listener: () => void) => void;
}

export interface Live2DModelLike {
  anchor: { set: (x: number, y: number) => void };
  scale: { set: (s: number) => void };
  x: number;
  y: number;
  width: number;
  height: number;
  expression: (name?: string) => Promise<boolean> | boolean | void;
  internalModel?: InternalModelLike;
  destroy: () => void;
}

export type { FrameCapPreference, FrameGovernorSnapshot };

export interface PixiTickerLike {
  deltaMS?: number;
  maxFPS?: number;
  start: () => void;
  stop: () => void;
  add?: (fn: (delta: number) => void) => void;
  remove?: (fn: (delta: number) => void) => void;
}

export interface PixiAppLike {
  view: HTMLCanvasElement;
  stage: { addChild: (child: unknown) => void };
  renderer: { resize: (w: number, h: number) => void };
  ticker?: PixiTickerLike;
  start?: () => void;
  stop?: () => void;
  destroy: (removeView?: boolean, stageOptions?: boolean) => void;
}

export interface PixiWindow {
  devicePixelRatio?: number;
  PIXI?: {
    Application: new (opts: Record<string, unknown>) => PixiAppLike;
    live2d?: {
      Live2DModel: {
        from: (url: string, opts?: Record<string, unknown>) => Promise<Live2DModelLike>;
      };
    };
  };
  ResizeObserver?: typeof ResizeObserver;
}

export interface Live2DControllerOptions {
  host: HTMLElement;
  modelUrl?: string;
  fallbackImageUrl?: string;
  maxDpr?: number;
  runtimeWaitMs?: number;
  runtimePollMs?: number;
  idleFps?: number;
  activeWindowMs?: number;
  frameCapPreference?: FrameCapPreference;
  win?: PixiWindow;
  doc?: Document;
  /** The freshly loaded model, before its first frame. */
  onModel?: (model: Live2DModelLike) => void;
  onStatusChange?: (status: StageStatus) => void;
}

export type TickerHook = (deltaMs: number) => void;

export interface Live2DController {
  mount: () => Promise<StageStatus>;
  getStatus: () => StageStatus;
  getActiveExpression: () => Live2DExpressionId;
  setExpression: (name: Live2DExpressionId) => Promise<boolean>;
  resetExpression: () => void;
  setParameter: (id: string, value: number) => void;
  /** `quiet` writes leave the frame rate alone, so a per-frame caller can still go idle. */
  setParameters: (params: Record<string, number>, quiet?: boolean) => void;
  clearParameter: (id: string) => void;
  clearParameters: () => void;
  getParameter: (id: string) => number | null;
  getParameterOverrides: () => Record<string, number>;
  setTickerHook: (hook: TickerHook | null) => void;
  notifyActivity: (durationMs?: number) => void;
  setFrameCapPreference: (pref: FrameCapPreference) => void;
  getFrameSnapshot: () => FrameGovernorSnapshot;
  fit: () => void;
  pause: () => void;
  resume: () => void;
  destroy: () => void;
}
