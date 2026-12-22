import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NOTEBOOK_MAX_CHARS } from '../src/core/notebook.js';
import {
  exportBackupJson,
  loadHistory,
  loadNotebook,
  loadSettings,
  parseBackupJson,
  saveHistory,
  saveNotebook,
  saveSettings,
  type StorageLike,
} from '../src/pwa/storage.js';
import { buildPages } from '../scripts/build-pages.mjs';
import { checkSecretsInText } from '../scripts/guard.mjs';

const tempDirs: string[] = [];

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('PWA storage and backup', () => {
  it('round-trips settings, notebook, and history cleanly', () => {
    const store = makeMemoryStorage();
    saveSettings(store, {
      apiKey: 'test-only-placeholder',
      baseUrl: 'https://example.com/v1/',
      model: 'custom-model',
      reasoningEffort: 'low',
    });
    expect(loadSettings(store)).toEqual({
      apiKey: 'test-only-placeholder',
      baseUrl: 'https://example.com/v1',
      model: 'custom-model',
      reasoningEffort: 'low',
    });

    saveNotebook(store, '## 對這人的印象\n愛喝無糖茶。');
    expect(loadNotebook(store)).toContain('愛喝無糖茶');

    saveHistory(store, [{ role: 'user', content: '嗨', timestamp: '2026-12-22T00:00:00Z' }]);
    expect(loadHistory(store)).toHaveLength(1);
    expect(loadHistory(store)[0].content).toBe('嗨');
  });

  it('exportBackupJson strictly omits API keys and parseBackupJson sanitizes notebook', () => {
    const json = exportBackupJson({
      notebook: '## 對這人的印象\n住台中',
      history: [{ role: 'user', content: '早安', timestamp: '2026-12-22T00:00:00Z' }],
    });
    expect(json).not.toContain('apiKey');
    expect(json).not.toContain('baseUrl');

    const dirtyRaw = JSON.stringify({
      version: 1,
      notebook: `2026-12-22T01:02:03Z [2026-12-22] ${'筆記內容。'.repeat(120)}`,
      history: [
        { role: 'user', content: '你好', timestamp: '2026-12-22T00:00:00Z' },
        { role: 'invalid', content: 'bad' },
      ],
    });
    const parsed = parseBackupJson(dirtyRaw);
    expect(parsed.notebook.length).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);
    expect(parsed.notebook).not.toContain('2026-12-22T');
    expect(parsed.notebook).not.toContain('[2026-12-22]');
    expect(parsed.history).toHaveLength(1);
    expect(parsed.history[0].content).toBe('你好');
  });
});

describe('GitHub Pages static PWA build', () => {
  it('bundles shared src/core engine without node builtins or secrets', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-pages-'));
    tempDirs.push(outDir);

    const res = await buildPages(outDir);
    expect(res.files).toEqual([
      'app.js',
      'index.html',
      'manifest.webmanifest',
      'sw.js',
      'icon.svg',
    ]);
    for (const file of res.files) {
      expect(fs.existsSync(path.join(outDir, file))).toBe(true);
    }

    const bundle = fs.readFileSync(path.join(outDir, 'app.js'), 'utf8');
    // Confirms src/core/persona.ts was genuinely bundled into browser app.js
    expect(bundle).toContain('Aibo');
    expect(bundle).not.toContain('from"node:fs"');
    expect(bundle).not.toContain('from"node:path"');
    expect(bundle).not.toContain('require("node:fs")');
    expect(bundle).not.toContain('require("node:path")');
    expect(checkSecretsInText(bundle, 'dist-pages/app.js').ok).toBe(true);

    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('./manifest.webmanifest');
    expect(html).toContain('./app.js');
    expect(checkSecretsInText(html, 'dist-pages/index.html').ok).toBe(true);

    const sw = fs.readFileSync(path.join(outDir, 'sw.js'), 'utf8');
    expect(sw).not.toContain('__BUILD_HASH__');
    expect(sw).toMatch(/newaibo-shell-[0-9a-f]{8}/);
    expect(sw).toContain("cache: 'no-cache'");
  });
});
