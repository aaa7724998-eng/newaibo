import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPages } from '../scripts/build-pages.mjs';
import {
  ROOM_ATMOSPHERES,
  createCozyRoomController,
  parseRoomAtmosphere,
  renderCozyRoomMarkup,
  resolveRoomAtmosphere,
} from '../src/stage/cozy-room.js';
import { createWebServer } from '../src/web/server.js';

const tempDirs: string[] = [];
let activeServer: ReturnType<typeof createWebServer> | null = null;

afterEach(async () => {
  vi.useRealTimers();
  if (activeServer) {
    activeServer.closeAllConnections?.();
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = null;
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeFakeRoomEnv(initialHidden = false) {
  const listeners = new Map<string, Set<() => void>>();
  let paused = initialHidden;
  const classList = {
    toggle: (cls: string, force?: boolean) => {
      if (cls === 'is-paused') paused = force ?? !paused;
      return paused;
    },
    contains: (cls: string) => cls === 'is-paused' && paused,
  };
  const host = {
    innerHTML: '',
    querySelector: (sel: string) => (sel === '.cozy-room-backdrop' ? { classList } : null),
  };
  const doc = {
    hidden: initialHidden,
    body: { dataset: {} as Record<string, string> },
    addEventListener: (event: string, fn: () => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    removeEventListener: (event: string, fn: () => void) => {
      listeners.get(event)?.delete(fn);
    },
    dispatch: (event: string) => {
      for (const fn of listeners.get(event) ?? []) fn();
    },
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
  };
  return { host, doc, isBackdropPaused: () => paused };
}

describe('Cozy Room backdrop & atmospheres', () => {
  it('resolves all four time-of-day atmospheres accurately across boundary hours', () => {
    expect(resolveRoomAtmosphere(0)).toBe('night');
    expect(resolveRoomAtmosphere(4)).toBe('night');
    expect(resolveRoomAtmosphere(5)).toBe('morning');
    expect(resolveRoomAtmosphere(9)).toBe('morning');
    expect(resolveRoomAtmosphere(10)).toBe('day');
    expect(resolveRoomAtmosphere(16)).toBe('day');
    expect(resolveRoomAtmosphere(17)).toBe('dusk');
    expect(resolveRoomAtmosphere(19)).toBe('dusk');
    expect(resolveRoomAtmosphere(20)).toBe('night');
    expect(resolveRoomAtmosphere(23)).toBe('night');
    expect(resolveRoomAtmosphere(new Date(2026, 11, 22, 18, 30))).toBe('dusk');
    expect(parseRoomAtmosphere('DUSK')).toBe('dusk');
    expect(parseRoomAtmosphere('rain')).toBeNull();
  });

  it('renders lightweight offline SVG architectural elements for all atmospheres', () => {
    for (const atm of ROOM_ATMOSPHERES) {
      const html = renderCozyRoomMarkup(atm, atm === 'night');
      expect(html).toContain(`is-${atm}`);
      expect(html).toContain('room-wall-upper');
      expect(html).toContain('room-wall-wainscot');
      expect(html).toContain('room-floor-wood');
      expect(html).toContain('room-window-svg');
      expect(html).toContain('mug-steam');
      expect(html).toContain('room-woven-rug');
      expect(html).toContain('room-sunbeams');
      expect(html).not.toContain('http://');
      expect(html).not.toContain('https://');
      if (atm === 'night') {
        expect(html).toContain('is-paused');
        expect(html).toContain('win-star');
      } else {
        expect(html).toContain('win-clouds');
      }
    }
  });

  it('syncs visibilitychange is-paused, auto-refreshes atmosphere by time, respects override, and cleans up', () => {
    vi.useFakeTimers();
    let hour = 8;
    const { host, doc, isBackdropPaused } = makeFakeRoomEnv(false);
    const changes: string[] = [];

    const room = createCozyRoomController({
      host: host as unknown as HTMLElement,
      doc: doc as unknown as Document,
      now: () => new Date(2026, 11, 22, hour, 0),
      checkIntervalMs: 1000,
      onAtmosphereChange: (a) => changes.push(a),
    });

    room.mount();
    expect(room.getAtmosphere()).toBe('morning');
    expect(doc.body.dataset.roomAtmosphere).toBe('morning');
    expect(host.innerHTML).toContain('is-morning');
    expect(changes).toEqual(['morning']);

    // Time moves to afternoon -> interval updates automatically
    hour = 14;
    vi.advanceTimersByTime(1000);
    expect(room.getAtmosphere()).toBe('day');
    expect(doc.body.dataset.roomAtmosphere).toBe('day');
    expect(host.innerHTML).toContain('is-day');

    // Tab hidden -> adds is-paused and stops auto-refresh while hidden
    doc.hidden = true;
    doc.dispatch('visibilitychange');
    expect(room.isPaused()).toBe(true);
    expect(isBackdropPaused()).toBe(true);

    // Tab visible again -> removes is-paused
    doc.hidden = false;
    doc.dispatch('visibilitychange');
    expect(room.isPaused()).toBe(false);
    expect(isBackdropPaused()).toBe(false);

    // Override forces night regardless of clock
    room.setOverride('night');
    expect(room.getAtmosphere()).toBe('night');
    expect(room.refresh()).toBe('night');
    expect(host.innerHTML).toContain('is-night');

    room.setOverride(null);
    expect(room.getAtmosphere()).toBe('day');

    room.destroy();
    expect(doc.listenerCount('visibilitychange')).toBe(0);
    expect(host.innerHTML).toBe('');
  });
});

describe('Cozy Room server routes and PWA build', () => {
  it('serves /stage/cozy-room.css, /stage/cozy-room.js, and /icon.svg', async () => {
    activeServer = createWebServer({ persistNotebook: false, autoStartScheduler: false });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    const cssRes = await fetch(`${base}/stage/cozy-room.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toContain('text/css');
    expect(await cssRes.text()).toContain('.cozy-room-backdrop.is-paused');

    const jsRes = await fetch(`${base}/stage/cozy-room.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('javascript');
    expect(await jsRes.text()).toContain('createCozyRoomController');

    const iconRes = await fetch(`${base}/icon.svg`);
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get('content-type')).toContain('image/svg+xml');
  });

  it('bundles Cozy Room CSS/JS and Live2D refs cleanly in buildPages', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newaibo-pages-room-'));
    tempDirs.push(outDir);
    const res = await buildPages(outDir);

    expect(res.assetFiles).toContain('stage/cozy-room.css');
    expect(fs.existsSync(path.join(outDir, 'stage', 'cozy-room.css'))).toBe(true);

    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('./stage/cozy-room.css');
    expect(html).toContain('./vendor/pixi.min.js');
    expect(html).toContain('./vendor/live2dcubismcore.min.js');
    expect(html).toContain('./vendor/cubism4.min.js');
    expect(html).toContain('roomBackdropHost');
    expect(html).toContain('roomLatestOverlay');

    const appJs = fs.readFileSync(path.join(outDir, 'app.js'), 'utf8');
    expect(appJs).toContain('cozy-room-backdrop');
    expect(appJs).toContain('Live2DModel');

    const sw = fs.readFileSync(path.join(outDir, 'sw.js'), 'utf8');
    expect(sw).toContain('./stage/cozy-room.css');
  });
});
