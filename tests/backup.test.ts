import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTEBOOK } from '../src/core/notebook.js';
import { hasMemories, shouldRestore, type Memories } from '../src/life/backup.js';
import { SEED_FACTS } from '../src/life/facts.js';
import { createNativeBridge } from '../src/native/bridge.js';

const blank: Memories = { notebook: DEFAULT_NOTEBOOK, history: [], facts: [...SEED_FACTS], diary: [] };
const storage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('automatic backup', () => {
  it('never treats an untouched Aibo as something worth saving', () => {
    expect(hasMemories(blank)).toBe(false);
    expect(hasMemories({ ...blank, history: [{ content: '嗨' }] })).toBe(true);
    expect(hasMemories({ ...blank, facts: [{ who: '對方', key: '生日', value: '5/20', source: 'user', at: 0 }] })).toBe(true);
  });

  it('restores only on a fresh install, never over existing memories or a deliberate reset', () => {
    const fresh = storage();
    expect(shouldRestore(fresh, blank)).toBe(true);
    expect(shouldRestore(fresh, blank)).toBe(false);
    expect(shouldRestore(storage(), { ...blank, history: [{ content: '嗨' }] })).toBe(false);
  });

  it('goes through the phone, and reports failure instead of pretending', async () => {
    let saved = '';
    const android = { isNativePlatform: () => true, getPlatform: () => 'android' };
    const ok = createNativeBridge({ ...android, backupPlugin: {
      save: async ({ json, date }) => { saved = json; return { privateSaved: true, location: `Documents/Aibo/${date}` }; },
      load: async () => ({ json: saved }),
    } });
    expect(await ok.saveBackup('{"a":1}', '2026-12-26')).toEqual({ privateSaved: true, location: 'Documents/Aibo/2026-12-26' });
    expect(await ok.loadBackup()).toBe('{"a":1}');
    const broken = createNativeBridge({ ...android, backupPlugin: {
      save: async () => { throw new Error('disk full'); }, load: async () => { throw new Error('x'); },
    } });
    expect(await broken.saveBackup('{}', '2026-12-26')).toEqual({ privateSaved: false, location: '' });
    expect(await broken.loadBackup()).toBe('');
    expect(await createNativeBridge({ isNativePlatform: () => false, getPlatform: () => 'web' }).loadBackup()).toBe('');
  });
});
