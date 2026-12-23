export type ParticleKind = 'heart' | 'sparkle' | 'ripple' | 'snack';

export interface ParticleSpawnOptions {
  xPct: number;
  yPct: number;
  kind: ParticleKind;
  symbol?: string;
  count?: number;
}

export interface ParticleLayerOptions {
  host: HTMLElement;
  doc?: Document;
  maxParticles?: number;
  lifetimeMs?: number;
}

export interface ParticleLayer {
  spawn: (opts: ParticleSpawnOptions) => void;
  getActiveCount: () => number;
  clear: () => void;
  destroy: () => void;
}

const DEFAULT_SYMBOLS: Record<ParticleKind, string> = {
  heart: '♥',
  sparkle: '✦',
  ripple: '',
  snack: '🍵',
};

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(8, Math.min(92, value));
}

export function createParticleLayer(options: ParticleLayerOptions): ParticleLayer {
  const {
    host,
    maxParticles = 24,
    lifetimeMs = 1200,
  } = options;
  const doc = options.doc ?? document;

  const active = new Set<{ el: HTMLElement; timer: ReturnType<typeof setTimeout> }>();
  let destroyed = false;

  const removeEntry = (entry: { el: HTMLElement; timer: ReturnType<typeof setTimeout> }) => {
    clearTimeout(entry.timer);
    if (!active.delete(entry)) return;
    entry.el.remove?.();
  };

  const clear = () => {
    for (const entry of Array.from(active)) removeEntry(entry);
  };

  const spawn = (opts: ParticleSpawnOptions) => {
    if (destroyed) return;
    const count = Math.max(1, Math.min(4, Math.floor(opts.count ?? 1)));
    const baseX = clampPct(opts.xPct);
    const baseY = clampPct(opts.yPct);
    const symbol = opts.symbol ?? DEFAULT_SYMBOLS[opts.kind];

    for (let i = 0; i < count; i += 1) {
      if (active.size >= maxParticles) {
        const oldest = active.values().next().value;
        if (oldest) removeEntry(oldest);
      }

      const el = doc.createElement('span');
      el.className = `stage-particle is-${opts.kind}`;
      el.setAttribute?.('aria-hidden', 'true');
      const offsetX = count > 1 ? (i - (count - 1) / 2) * 5.5 : 0;
      const offsetY = count > 1 ? -Math.abs(i % 2) * 3 : 0;
      const driftPx = count > 1 ? (i - (count - 1) / 2) * 18 : 0;
      const x = clampPct(baseX + offsetX);
      const y = clampPct(baseY + offsetY);
      el.style.left = `${x}%`;
      el.style.top = `${y}%`;
      el.style.setProperty?.('--drift-x', `${driftPx}px`);
      if (opts.kind !== 'ripple') {
        el.textContent = symbol;
      }
      if (i > 0 && el.style) {
        el.style.animationDelay = `${i * 75}ms`;
      }
      host.appendChild(el);

      const entry = {
        el,
        timer: setTimeout(() => removeEntry(entry), lifetimeMs + i * 80),
      };
      active.add(entry);
    }
  };

  return {
    spawn,
    getActiveCount: () => active.size,
    clear,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      clear();
      host.innerHTML = '';
    },
  };
}
