#!/usr/bin/env tsx
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createCompanionEngineWithOptions } from '../core/chat.js';
import { loadLocalEnv, resolveChatConfig } from '../core/llm.js';
import { loadNotebookFile, saveNotebookFile } from '../core/notebook.js';
import type { TurnTrace } from '../core/types.js';

const REPO_ROOT = process.cwd();
const NOTEBOOK_PATH = path.join(REPO_ROOT, 'data', 'notebook.md');

function printXray(trace: TurnTrace | null): void {
  if (!trace) {
    console.log('[xray] 還沒有任何對話紀錄。');
    return;
  }
  console.log('\n────────── X-Ray Trace ──────────');
  console.log(
    `turn=${trace.turnIndex} model=${trace.model} latency=${trace.latencyMs}ms systemChars=${trace.systemPromptChars}/1200 notebookChars=${trace.notebookAfter.length}/450`,
  );
  console.log('\n[systemPrompt]');
  console.log(trace.systemPrompt);
  if (trace.notebookDiff.updated) {
    console.log('\n[notebook diff — updated]');
    console.log('--- before ---\n' + trace.notebookDiff.before);
    console.log('+++ after +++\n' + trace.notebookDiff.after);
  }
  console.log('─────────────────────────────────\n');
}

async function main(): Promise<void> {
  loadLocalEnv(REPO_ROOT);
  const config = resolveChatConfig();
  const initialNotebook = loadNotebookFile(NOTEBOOK_PATH);
  const session = createCompanionEngineWithOptions({
    initialNotebook,
    llmConfig: config,
    clock: () => Date.now(),
  });

  const rl = readline.createInterface({ input, output });
  let lastTrace: TurnTrace | null = null;

  console.log(`newaibo CLI 已啟動（模型：${config.model}）`);
  console.log('指令：/xray 看上一輪透視｜/notebook 看活筆記本｜/flush 立即整理筆記｜/quit 離開\n');

  try {
    while (true) {
      const line = (await rl.question('你 > ')).trim();
      if (!line) continue;

      if (line === '/quit' || line === '/exit') {
        const diff = await session.flushNotebook();
        saveNotebookFile(NOTEBOOK_PATH, session.getNotebook());
        console.log(diff.updated ? '[notebook] 已整理並存檔至 data/notebook.md。' : '[notebook] 無須更新，已離開。');
        break;
      }

      if (line === '/xray') {
        printXray(lastTrace);
        continue;
      }

      if (line === '/notebook') {
        const nb = session.getNotebook();
        console.log(`\n[data/notebook.md] (${nb.length}/450 字)\n${nb}\n`);
        continue;
      }

      if (line === '/flush') {
        const diff = await session.flushNotebook();
        saveNotebookFile(NOTEBOOK_PATH, session.getNotebook());
        console.log(
          diff.updated
            ? `\n[flush] 活筆記本已更新（${diff.after.length}/450 字）：\n${diff.after}\n`
            : `[flush] 活筆記本無變更（${diff.reason ?? 'unchanged'}）。`,
        );
        continue;
      }

      const result = await session.reply(line);
      lastTrace = result.trace;
      if (result.trace.notebookDiff.updated) {
        saveNotebookFile(NOTEBOOK_PATH, session.getNotebook());
      }
      console.log(`Aibo > ${result.reply}\n`);
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('[cli] ERROR:', err instanceof Error ? err.message : err);
  process.exit(1);
});
