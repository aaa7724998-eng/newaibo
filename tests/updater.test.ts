import { describe, expect, it } from 'vitest';
import { createUpdater, describeUpdate, type AiboUpdateNativePlugin } from '../src/native/updater.js';

const info = { current: '0.4.12', latest: '0.4.13', available: true, sizeMb: 11 };

describe('updating from inside the app', () => {
  it('does nothing on the web', async () => {
    const web = createUpdater(false);
    expect(await web.check()).toBeNull();
    expect(await web.install(() => {})).toBe('failed');
  });

  it('reports progress, stops listening afterwards, and survives failures', async () => {
    let removed = 0;
    const seen: number[] = [];
    let report: (p: { percent: number }) => void = () => {};
    const plugin: AiboUpdateNativePlugin = {
      check: async () => info,
      install: async () => { report({ percent: 40 }); return { status: 'installing' }; },
      addListener: async (_e, cb) => { report = cb; return { remove: async () => { removed += 1; } }; },
    };
    expect(await createUpdater(true, plugin).install((p) => seen.push(p))).toBe('installing');
    expect([seen, removed]).toEqual([[40], 1]);
    const broken = { ...plugin, check: async () => { throw new Error('x'); }, install: async () => { throw new Error('x'); } };
    expect(await createUpdater(true, broken).check()).toBeNull();
    expect(await createUpdater(true, broken).install(() => {})).toBe('failed');
    expect(removed).toBe(2);
  });

  it('says plainly where things stand', () => {
    expect(describeUpdate(info)).toContain('有新版本 v0.4.13');
    expect(describeUpdate({ ...info, latest: '0.4.12', available: false })).toBe('已經是最新的 v0.4.12。');
    expect(describeUpdate({ ...info, latest: '', available: false })).toContain('查不到');
    expect(describeUpdate(null)).toContain('查不到');
  });
});
