import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { createWebServer } from '../src/web/server.js';

let activeServer: ReturnType<typeof createWebServer> | null = null;

afterEach(async () => {
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = null;
  }
});

async function startTestServer() {
  let refineCount = 0;
  activeServer = createWebServer({
    persistNotebook: false,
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
  const { port } = activeServer.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe('web X-Ray server', () => {
  it('serves HTML, state, chat, flush, reset, and rejects empty chat message', async () => {
    const base = await startTestServer();

    const htmlRes = await fetch(`${base}/`);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('Glass-Box');

    const badRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '   ' }),
    });
    expect(badRes.status).toBe(400);

    const chatRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '好累喔' }),
    });
    expect(chatRes.status).toBe(200);
    const chatData = (await chatRes.json()) as {
      reply: string;
      trace: { systemPromptChars: number; turnIndex: number };
    };
    expect(chatData.reply).toBe('收到，Aibo 在這裡。');
    expect(chatData.trace.turnIndex).toBe(1);
    expect(chatData.trace.systemPromptChars).toBeGreaterThan(0);

    const stateRes = await fetch(`${base}/api/state`);
    const state = (await stateRes.json()) as { history: unknown[]; model: string };
    expect(state.history).toHaveLength(2);
    expect(state.model).toBe('stub-model');

    const flushRes = await fetch(`${base}/api/flush`, { method: 'POST' });
    const flushData = (await flushRes.json()) as { diff: { updated: boolean }; notebook: string };
    expect(flushData.diff.updated).toBe(true);
    expect(flushData.notebook).toContain('更新第1次');

    const resetRes = await fetch(`${base}/api/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetNotebook: false }),
    });
    const resetData = (await resetRes.json()) as { history: unknown[]; notebook: string };
    expect(resetData.history).toHaveLength(0);
    expect(resetData.notebook).toContain('更新第1次');
  });
});
