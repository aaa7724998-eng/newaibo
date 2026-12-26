import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { createCompanionEngineWithOptions } from '../core/chat.js';
import { loadLocalEnv, resolveChatConfig } from '../core/llm.js';
import { DEFAULT_NOTEBOOK, loadNotebookFile, saveNotebookFile } from '../core/notebook.js';
import type { ChatTurn, CompanionEngineFactory, NotebookDiff, TurnTrace } from '../core/types.js';
import { createCuriosityManager } from '../curiosity/manager.js';
import { createFileCuriosityStore, createMemoryCuriosityStore } from '../curiosity/queue.js';
import type { CuriosityFeedConfig, CuriosityManager } from '../curiosity/types.js';
import { createProactiveScheduler } from '../proactive/scheduler.js';
import type {
  CuriositySource,
  IncidentRecorder,
  ProactiveConfigPatch,
  ProactiveMetadata,
  ProactiveSseEvent,
  ProactiveStateSnapshot,
} from '../proactive/types.js';

const WEB_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(WEB_DIR, '../..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const STAGE_DIR = path.join(REPO_ROOT, 'src', 'stage');
const MAX_SSE_BUFFER = 50;

const MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.moc3': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

function servePublicAsset(reqPath: string, method: string, res: ServerResponse): boolean {
  if (!reqPath.startsWith('/vendor/') && !reqPath.startsWith('/models/')) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(reqPath);
  } catch {
    sendJson(res, 400, { error: 'Malformed URI encoding.' });
    return true;
  }
  if (decoded.includes('\0')) {
    sendJson(res, 400, { error: 'Invalid path.' });
    return true;
  }
  const rel = decoded.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, rel);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden.' });
    return true;
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    sendJson(res, 404, { error: 'Asset not found.' });
    return true;
  }
  if (!stat.isFile()) {
    sendJson(res, 404, { error: 'Asset not found.' });
    return true;
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(resolved).pipe(res);
  return true;
}

const stageBundleCache = new Map<string, string>();
async function bundleStageModule(entryFile: string): Promise<string> {
  const cached = stageBundleCache.get(entryFile);
  if (cached) return cached;
  const result = await esbuild.build({
    entryPoints: [path.join(STAGE_DIR, entryFile)],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    charset: 'utf8',
    write: false,
  });
  const code = result.outputFiles[0]?.text ?? '';
  stageBundleCache.set(entryFile, code);
  return code;
}

export type WebChatTurn = ChatTurn & { proactive?: ProactiveMetadata };

export interface WebServerOptions {
  port?: number;
  engineFactory?: CompanionEngineFactory;
  notebookPath?: string;
  persistNotebook?: boolean;
  modelName?: string;
  proactive?: ProactiveConfigPatch;
  curiositySource?: CuriositySource;
  curiosityFeed?: Partial<CuriosityFeedConfig>;
  curiosityPath?: string;
  incidentRecorder?: IncidentRecorder;
  autoStartScheduler?: boolean;
  keepAliveMs?: number;
  now?: () => number;
  random?: () => number;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function formatSseFrame(eventId: number, eventName: string, data: unknown): string {
  return `id: ${eventId}\nevent: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

function parseLastEventId(req: IncomingMessage, searchParams: URLSearchParams): number {
  const headerRaw = req.headers['last-event-id'];
  const headerVal = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;
  const raw = headerVal ?? searchParams.get('lastEventId') ?? '';
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function createWebServer(opts: WebServerOptions = {}) {
  const engineFactory = opts.engineFactory
    ?? ((o) => createCompanionEngineWithOptions({ ...o, clock: () => Date.now() }));
  const notebookPath = opts.notebookPath ?? path.join(REPO_ROOT, 'data', 'notebook.md');
  const persistNotebook = opts.persistNotebook ?? true;
  const htmlPath = path.join(WEB_DIR, 'index.html');
  const nowFn = opts.now ?? (() => Date.now());

  const initialNb = persistNotebook ? loadNotebookFile(notebookPath) : DEFAULT_NOTEBOOK;
  let session = engineFactory({ initialNotebook: initialNb });
  let history: WebChatTurn[] = [];
  let lastTrace: TurnTrace | null = null;
  let lastNotebookDiff: NotebookDiff | null = null;
  let lastProactive: ProactiveMetadata | null = null;
  let inFlightChatCount = 0;
  let activityEpoch = 0;
  let nextEventId = 0;
  let eventBuffer: ProactiveSseEvent[] = [];
  const sseClients = new Set<ServerResponse>();
  const modelName = opts.modelName ?? resolveChatConfig().model;

  const persistIfEnabled = () => {
    if (persistNotebook) {
      saveNotebookFile(notebookPath, session.getNotebook());
    }
  };

  const broadcastSse = (event: ProactiveSseEvent) => {
    const frame = formatSseFrame(event.eventId, 'proactive', event);
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(frame);
      }
    }
  };

  const curiosityPath = opts.curiosityPath ?? path.join(REPO_ROOT, 'data', 'curiosity.json');
  let curiosityManager: CuriosityManager | null = null;
  const activeCuriositySource: CuriositySource = opts.curiositySource ?? (curiosityManager = createCuriosityManager({
    store: persistNotebook ? createFileCuriosityStore(curiosityPath) : createMemoryCuriosityStore(),
    getNotebook: () => session.getNotebook(),
    getTimeZone: () => opts.proactive?.quietHours?.timeZone,
    feedConfig: opts.curiosityFeed,
    now: nowFn,
  }));
  const getCuriosityStatus = () => (curiosityManager ? curiosityManager.getStatus(nowFn()) : null);
  const attachCuriosity = (status: ProactiveStateSnapshot) => ({ ...status, curiosityStatus: getCuriosityStatus() });

  const formatStatusFrame = (status: ProactiveStateSnapshot) =>
    `event: status\ndata: ${JSON.stringify(attachCuriosity(status))}\n\n`;

  const broadcastSseStatus = (status: ProactiveStateSnapshot) => {
    if (sseClients.size === 0) return;
    const frame = formatStatusFrame(status);
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(frame);
      }
    }
  };

  const scheduler = createProactiveScheduler({
    config: opts.proactive,
    curiositySource: activeCuriositySource,
    incidentRecorder: opts.incidentRecorder,
    now: nowFn,
    random: opts.random,
    getSession: () => session,
    getHistory: () => history,
    getActiveSseClients: () => sseClients.size,
    isUserInFlight: () => inFlightChatCount > 0,
    getEpoch: () => activityEpoch,
    onStatusChange: (status) => broadcastSseStatus(status),
    onProactiveMessage: (payload) => {
      nextEventId += 1;
      const meta: ProactiveMetadata = { ...payload.turn.proactive, eventId: nextEventId };
      const turn: ChatTurn & { proactive: ProactiveMetadata } = { ...payload.turn, proactive: meta };
      const event: ProactiveSseEvent = {
        eventId: nextEventId,
        turn,
        trace: payload.trace,
        notebook: payload.notebook,
      };
      history.push(turn);
      lastTrace = payload.trace;
      lastProactive = meta;
      if (payload.trace.notebookDiff.updated) {
        lastNotebookDiff = payload.trace.notebookDiff;
        persistIfEnabled();
        if (curiosityManager) void curiosityManager.refresh(false).then(() => broadcastSseStatus(scheduler.getStatus()));
      }
      eventBuffer.push(event);
      if (eventBuffer.length > MAX_SSE_BUFFER) {
        eventBuffer.shift();
      }
      broadcastSse(event);
      return event;
    },
  });

  if (curiosityManager && (opts.autoStartScheduler ?? opts.proactive?.enabled !== false)) {
    void curiosityManager.refresh(false).then(() => broadcastSseStatus(scheduler.getStatus()));
  }

  const keepAliveTimer = setInterval(() => {
    const statusFrame = formatStatusFrame(scheduler.getStatus());
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(': keep-alive\n\n');
        client.write(statusFrame);
      }
    }
  }, opts.keepAliveMs ?? 25_000);
  keepAliveTimer.unref?.();

  const shouldAutoStart = opts.autoStartScheduler ?? opts.proactive?.enabled !== false;
  if (shouldAutoStart) scheduler.start();

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const urlPath = parsedUrl.pathname;
    const method = req.method || 'GET';

    try {
      if (method === 'GET' && urlPath === '/') {
        const html = fs.readFileSync(htmlPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (method === 'GET' && urlPath === '/audit-expressions.html') {
        const auditPath = path.join(WEB_DIR, 'audit-expressions.html');
        if (!fs.existsSync(auditPath)) {
          sendJson(res, 404, { error: 'Audit page not found.' });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(auditPath, 'utf8'));
        return;
      }

      if (method === 'GET' && urlPath === '/icon.svg') {
        const iconPath = path.join(REPO_ROOT, 'src', 'pwa', 'icon.svg');
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
        res.end(fs.readFileSync(iconPath));
        return;
      }

      if (method === 'GET' && urlPath === '/stage/cozy-room.css') {
        const cssPath = path.join(STAGE_DIR, 'cozy-room.css');
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(fs.readFileSync(cssPath, 'utf8'));
        return;
      }

      if (method === 'GET' && urlPath === '/stage/cozy-room.js') {
        const code = await bundleStageModule('cozy-room.ts');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(code);
        return;
      }

      if (method === 'GET' && urlPath === '/stage/live2d-controller.js') {
        const code = await bundleStageModule('live2d-controller.ts');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(code);
        return;
      }

      if (method === 'GET' && urlPath === '/stage/particles.js') {
        const code = await bundleStageModule('particles.ts');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(code);
        return;
      }

      if (method === 'GET' && urlPath === '/stage/interactions.js') {
        const code = await bundleStageModule('interactions.ts');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(code);
        return;
      }

      if (method === 'GET' && urlPath === '/stage/affect.js') {
        const code = await bundleStageModule('affect.ts');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(code);
        return;
      }

      if (method === 'GET' && urlPath === '/stage/expression-blender.js') {
        const code = await bundleStageModule('expression-blender.ts');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(code);
        return;
      }

      if ((method === 'GET' || method === 'HEAD') && servePublicAsset(urlPath, method, res)) {
        return;
      }

      if (method === 'GET' && urlPath === '/api/events') {
        const lastEventId = parseLastEventId(req, parsedUrl.searchParams);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        res.write(formatStatusFrame(scheduler.getStatus()));
        for (const ev of eventBuffer) {
          if (ev.eventId > lastEventId && !res.writableEnded) {
            res.write(formatSseFrame(ev.eventId, 'proactive', ev));
          }
        }
        const cleanup = () => {
          sseClients.delete(res);
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
        return;
      }

      if (method === 'GET' && urlPath === '/api/state') {
        sendJson(res, 200, {
          history,
          notebook: session.getNotebook(),
          lastTrace,
          lastNotebookDiff,
          lastProactive,
          proactiveStatus: attachCuriosity(scheduler.getStatus()),
          curiosityStatus: getCuriosityStatus(),
          model: modelName,
        });
        return;
      }

      if (method === 'GET' && urlPath === '/api/proactive/status') {
        sendJson(res, 200, attachCuriosity(scheduler.getStatus()));
        return;
      }

      if (method === 'POST' && urlPath === '/api/curiosity/refresh') {
        const curiosityStatus = curiosityManager ? await curiosityManager.refresh(true) : null;
        broadcastSseStatus(scheduler.getStatus());
        sendJson(res, 200, { curiosityStatus, status: attachCuriosity(scheduler.getStatus()) });
        return;
      }

      if (method === 'POST' && urlPath === '/api/curiosity/sensory') {
        let body: { text?: unknown; topicTag?: unknown; ttlMs?: unknown };
        try {
          body = await readJsonBody<{ text?: unknown; topicTag?: unknown; ttlMs?: unknown }>(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body.' });
          return;
        }
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        const topicTag = typeof body.topicTag === 'string' ? body.topicTag.trim() : '';
        if (!text || !topicTag) {
          sendJson(res, 400, { error: 'Fields "text" and "topicTag" must be non-empty strings.' });
          return;
        }
        if (/\[OS\]/i.test(text)) {
          sendJson(res, 400, { error: 'Sensory thoughts must not contain [OS] tags.' });
          return;
        }
        const ttlMs = typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) ? body.ttlMs : undefined;
        const accepted = curiosityManager ? curiosityManager.pushSensoryThought(text, topicTag, ttlMs) : false;
        if (accepted) broadcastSseStatus(scheduler.getStatus());
        sendJson(res, 200, { accepted, curiosityStatus: getCuriosityStatus() });
        return;
      }

      if (method === 'POST' && urlPath === '/api/proactive/config') {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody<Record<string, unknown>>(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body.' });
          return;
        }
        const patch: ProactiveConfigPatch = {};
        if (body.enabled !== undefined) {
          if (typeof body.enabled !== 'boolean') {
            sendJson(res, 400, { error: 'Field "enabled" must be a boolean.' });
            return;
          }
          patch.enabled = body.enabled;
        }
        if (body.allowSilence !== undefined) {
          if (typeof body.allowSilence !== 'boolean') {
            sendJson(res, 400, { error: 'Field "allowSilence" must be a boolean.' });
            return;
          }
          patch.allowSilence = body.allowSilence;
        }
        if (body.idleThresholdMs !== undefined) {
          if (typeof body.idleThresholdMs !== 'number' || !Number.isFinite(body.idleThresholdMs) || body.idleThresholdMs < 0) {
            sendJson(res, 400, { error: 'Field "idleThresholdMs" must be a non-negative number.' });
            return;
          }
          patch.idleThresholdMs = body.idleThresholdMs;
        }
        if (body.quietHours !== undefined) {
          if (!body.quietHours || typeof body.quietHours !== 'object' || Array.isArray(body.quietHours)) {
            sendJson(res, 400, { error: 'Field "quietHours" must be an object.' });
            return;
          }
          const q = body.quietHours as Record<string, unknown>;
          const qPatch: NonNullable<ProactiveConfigPatch['quietHours']> = {};
          if (q.enabled !== undefined) {
            if (typeof q.enabled !== 'boolean') {
              sendJson(res, 400, { error: 'quietHours.enabled must be a boolean.' });
              return;
            }
            qPatch.enabled = q.enabled;
          }
          if (q.startHour !== undefined) {
            if (typeof q.startHour !== 'number' || !Number.isInteger(q.startHour) || q.startHour < 0 || q.startHour > 23) {
              sendJson(res, 400, { error: 'quietHours.startHour must be an integer 0..23.' });
              return;
            }
            qPatch.startHour = q.startHour;
          }
          if (q.endHour !== undefined) {
            if (typeof q.endHour !== 'number' || !Number.isInteger(q.endHour) || q.endHour < 0 || q.endHour > 23) {
              sendJson(res, 400, { error: 'quietHours.endHour must be an integer 0..23.' });
              return;
            }
            qPatch.endHour = q.endHour;
          }
          if (q.timeZone !== undefined) {
            if (typeof q.timeZone !== 'string' || !q.timeZone.trim()) {
              sendJson(res, 400, { error: 'quietHours.timeZone must be a non-empty string.' });
              return;
            }
            qPatch.timeZone = q.timeZone.trim();
          }
          patch.quietHours = qPatch;
        }
        const status = scheduler.updateConfig(patch);
        sendJson(res, 200, { status: attachCuriosity(status) });
        return;
      }

      if (method === 'POST' && urlPath === '/api/proactive/tick') {
        const outcome = await scheduler.tickOnce();
        sendJson(res, 200, { outcome, status: attachCuriosity(scheduler.getStatus()) });
        return;
      }

      if (method === 'POST' && urlPath === '/api/chat') {
        let body: { message?: unknown };
        try {
          body = await readJsonBody<{ message?: unknown }>(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body.' });
          return;
        }
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!message) {
          sendJson(res, 400, { error: 'Field "message" must be a non-empty string.' });
          return;
        }

        inFlightChatCount += 1;
        activityEpoch += 1;
        scheduler.notifyUserActivity(nowFn());
        try {
          history.push({ role: 'user', content: message, timestamp: new Date(nowFn()).toISOString() });
          const result = await session.reply(message);
          history.push({
            role: 'assistant',
            content: result.reply,
            timestamp: new Date(nowFn()).toISOString(),
          });
          lastTrace = result.trace;
          lastProactive = null;
          if (result.trace.notebookDiff.updated) {
            lastNotebookDiff = result.trace.notebookDiff;
            persistIfEnabled();
            if (curiosityManager) void curiosityManager.refresh(false).then(() => broadcastSseStatus(scheduler.getStatus()));
          }
          sendJson(res, 200, {
            reply: result.reply,
            trace: result.trace,
            notebook: session.getNotebook(),
          });
        } finally {
          inFlightChatCount = Math.max(0, inFlightChatCount - 1);
          scheduler.notifyUserActivity(nowFn());
        }
        return;
      }

      if (method === 'POST' && urlPath === '/api/flush') {
        const diff = await session.flushNotebook();
        lastNotebookDiff = diff;
        persistIfEnabled();
        if (curiosityManager) void curiosityManager.refresh(false).then(() => broadcastSseStatus(scheduler.getStatus()));
        sendJson(res, 200, { diff, notebook: session.getNotebook() });
        return;
      }

      if (method === 'POST' && urlPath === '/api/reset') {
        let body: { resetNotebook?: boolean } = {};
        try {
          body = await readJsonBody<{ resetNotebook?: boolean }>(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body.' });
          return;
        }
        const nextNb = body.resetNotebook ? DEFAULT_NOTEBOOK : session.getNotebook();
        activityEpoch += 1;
        session = engineFactory({ initialNotebook: nextNb });
        history = [];
        lastTrace = null;
        lastNotebookDiff = null;
        lastProactive = null;
        eventBuffer = [];
        scheduler.reset(nowFn());
        if (body.resetNotebook) {
          persistIfEnabled();
        }
        sendJson(res, 200, { history, notebook: session.getNotebook() });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.on('close', () => {
    scheduler.stop();
    clearInterval(keepAliveTimer);
    for (const client of sseClients) {
      if (!client.writableEnded) client.end();
    }
    sseClients.clear();
  });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  loadLocalEnv(REPO_ROOT);
  const port = Number(process.env.PORT || '3030');
  const server = createWebServer({ port });
  server.listen(port, () => {
    console.log(`[newaibo web] X-Ray UI listening at http://localhost:${port}`);
  });
}
