import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanionEngine } from '../core/chat.js';
import { loadLocalEnv, resolveChatConfig } from '../core/llm.js';
import { DEFAULT_NOTEBOOK, loadNotebookFile, saveNotebookFile } from '../core/notebook.js';
import type {
  ChatTurn,
  CompanionEngineFactory,
  NotebookDiff,
  TurnTrace,
} from '../core/types.js';

const WEB_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(WEB_DIR, '../..');

export interface WebServerOptions {
  port?: number;
  engineFactory?: CompanionEngineFactory;
  notebookPath?: string;
  persistNotebook?: boolean;
  modelName?: string;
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

export function createWebServer(opts: WebServerOptions = {}) {
  const engineFactory = opts.engineFactory ?? createCompanionEngine;
  const notebookPath = opts.notebookPath ?? path.join(REPO_ROOT, 'data', 'notebook.md');
  const persistNotebook = opts.persistNotebook ?? true;
  const htmlPath = path.join(WEB_DIR, 'index.html');

  const initialNb = persistNotebook ? loadNotebookFile(notebookPath) : DEFAULT_NOTEBOOK;
  let session = engineFactory({ initialNotebook: initialNb });
  let history: ChatTurn[] = [];
  let lastTrace: TurnTrace | null = null;
  let lastNotebookDiff: NotebookDiff | null = null;
  const modelName = opts.modelName ?? resolveChatConfig().model;

  const persistIfEnabled = () => {
    if (persistNotebook) {
      saveNotebookFile(notebookPath, session.getNotebook());
    }
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const method = req.method || 'GET';

    try {
      if (method === 'GET' && urlPath === '/') {
        const html = fs.readFileSync(htmlPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (method === 'GET' && urlPath === '/api/state') {
        sendJson(res, 200, {
          history,
          notebook: session.getNotebook(),
          lastTrace,
          lastNotebookDiff,
          model: modelName,
        });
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

        history.push({ role: 'user', content: message, timestamp: new Date().toISOString() });
        const result = await session.reply(message);
        history.push({
          role: 'assistant',
          content: result.reply,
          timestamp: new Date().toISOString(),
        });
        lastTrace = result.trace;
        if (result.trace.notebookDiff.updated) {
          lastNotebookDiff = result.trace.notebookDiff;
          persistIfEnabled();
        }

        sendJson(res, 200, {
          reply: result.reply,
          trace: result.trace,
          notebook: session.getNotebook(),
        });
        return;
      }

      if (method === 'POST' && urlPath === '/api/flush') {
        const diff = await session.flushNotebook();
        lastNotebookDiff = diff;
        persistIfEnabled();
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
        session = engineFactory({ initialNotebook: nextNb });
        history = [];
        lastTrace = null;
        lastNotebookDiff = null;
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
