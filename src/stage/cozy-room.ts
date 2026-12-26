export const ROOM_ATMOSPHERES = ['morning', 'day', 'dusk', 'night'] as const;

export type RoomAtmosphere = (typeof ROOM_ATMOSPHERES)[number];

export const ROOM_ATMOSPHERE_LABELS: Record<RoomAtmosphere, string> = {
  morning: '晨光',
  day: '午後',
  dusk: '黃昏',
  night: '深夜',
};

export function parseRoomAtmosphere(raw: string | null | undefined): RoomAtmosphere | null {
  if (!raw) return null;
  const val = raw.trim().toLowerCase();
  return (ROOM_ATMOSPHERES as readonly string[]).includes(val) ? (val as RoomAtmosphere) : null;
}

export function resolveRoomAtmosphere(dateOrHour: Date | number = new Date()): RoomAtmosphere {
  const rawHour = typeof dateOrHour === 'number' ? dateOrHour : dateOrHour.getHours();
  const h = ((Math.floor(rawHour) % 24) + 24) % 24;
  if (h >= 5 && h < 10) return 'morning';
  if (h >= 10 && h < 17) return 'day';
  if (h >= 17 && h < 20) return 'dusk';
  return 'night';
}

interface SkyPalette {
  top: string;
  mid: string;
  bot: string;
  hillBack: string;
  hillFront: string;
}

const SKY_PALETTES: Record<RoomAtmosphere, SkyPalette> = {
  morning: { top: '#ffd7a8', mid: '#ffecd2', bot: '#fff6e8', hillBack: '#b7ccb5', hillFront: '#9bb89a' },
  day: { top: '#9ed0f5', mid: '#cfe9fb', bot: '#eef7fc', hillBack: '#b3cbb4', hillFront: '#94b596' },
  dusk: { top: '#e4866e', mid: '#f6b38b', bot: '#fde2be', hillBack: '#c88777', hillFront: '#ae7268' },
  night: { top: '#141e33', mid: '#223250', bot: '#31425d', hillBack: '#1a2538', hillFront: '#131c2b' },
};

export function renderCozyRoomMarkup(atmosphere: RoomAtmosphere, paused = false): string {
  const pal = SKY_PALETTES[atmosphere];
  const isNight = atmosphere === 'night';
  const isDusk = atmosphere === 'dusk';
  const isMorning = atmosphere === 'morning';
  const sunX = isDusk ? 186 : isMorning ? 82 : 174;
  const sunY = isDusk ? 128 : isMorning ? 76 : 62;
  const sunR = isDusk ? 26 : 22;
  const haloR = isDusk ? 44 : 38;

  const celestial = isNight
    ? `<g class="win-celestial">
        <circle cx="182" cy="64" r="18" fill="#fae7b4" opacity="0.92" />
        <circle cx="190" cy="59" r="16" fill="${pal.top}" />
        <circle cx="72" cy="48" r="1.9" fill="#fff5d6" class="win-star s1" />
        <circle cx="114" cy="36" r="1.5" fill="#fff5d6" class="win-star s2" />
        <circle cx="144" cy="72" r="1.4" fill="#fff5d6" class="win-star s3" />
        <circle cx="88" cy="84" r="1.2" fill="#fff5d6" class="win-star s2" />
        <circle cx="212" cy="92" r="1.6" fill="#fff5d6" class="win-star s1" />
      </g>`
    : `<g class="win-celestial">
        <circle cx="${sunX}" cy="${sunY}" r="${sunR}" fill="${isDusk ? '#ffd29d' : '#fff6d6'}" opacity="0.9" />
        <circle cx="${sunX}" cy="${sunY}" r="${haloR}" fill="${isDusk ? '#ffbe82' : '#fff2c2'}" opacity="0.3" />
      </g>`;

  const clouds = isNight
    ? ''
    : `<g class="win-clouds" opacity="0.72">
        <ellipse cx="78" cy="108" rx="34" ry="12" fill="#ffffff" />
        <ellipse cx="96" cy="103" rx="22" ry="11" fill="#ffffff" />
        <ellipse cx="184" cy="88" rx="30" ry="10" fill="#ffffff" />
        <ellipse cx="168" cy="92" rx="20" ry="9" fill="#ffffff" />
      </g>`;

  const pausedCls = paused ? ' is-paused' : '';
  return `<div class="cozy-room-backdrop is-${atmosphere}${pausedCls}" aria-hidden="true">
  <div class="room-wall-upper"></div>
  <div class="room-wall-wainscot"></div>
  <div class="room-floor-wood"></div>
  <div class="room-night-lamp"></div>
  <div class="room-window-frame">
    <svg viewBox="0 0 260 220" class="room-window-svg" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id="sky-${atmosphere}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${pal.top}" />
          <stop offset="58%" stop-color="${pal.mid}" />
          <stop offset="100%" stop-color="${pal.bot}" />
        </linearGradient>
        <clipPath id="window-arch-clip">
          <path d="M 22 204 L 22 96 A 108 90 0 0 1 238 96 L 238 204 Z" />
        </clipPath>
      </defs>
      <path d="M 14 208 L 14 96 A 116 98 0 0 1 246 96 L 246 208 Z" class="win-casing" />
      <g clip-path="url(#window-arch-clip)">
        <rect x="20" y="6" width="220" height="202" fill="url(#sky-${atmosphere})" />
        ${celestial}
        ${clouds}
        <path d="M 18 206 Q 76 164 142 182 T 242 170 L 242 206 Z" fill="${pal.hillBack}" opacity="0.52" />
        <path d="M 18 206 Q 94 176 168 190 T 244 184 L 244 206 Z" fill="${pal.hillFront}" opacity="0.62" />
      </g>
      <line x1="130" y1="16" x2="130" y2="204" class="win-mullion" stroke-width="5" />
      <line x1="22" y1="118" x2="238" y2="118" class="win-mullion" stroke-width="5" />
      <rect x="6" y="200" width="248" height="12" rx="6" class="win-sill" />
      <g transform="translate(34, 174)">
        <path d="M 4 14 L 22 14 L 19 27 L 7 27 Z" fill="#d97d60" />
        <rect x="2" y="11" width="22" height="4" rx="2" fill="#e48f73" />
        <path d="M 13 12 Q 4 2 8 -3 Q 15 1 13 12 Z" fill="#6f9b74" />
        <path d="M 13 12 Q 22 0 19 -5 Q 12 0 13 12 Z" fill="#82ae86" />
        <path d="M 13 12 Q 13 0 13 -7" stroke="#5b8660" stroke-width="1.5" fill="none" />
      </g>
      <g transform="translate(198, 183)">
        <rect x="0" y="4" width="16" height="13" rx="3.5" fill="#fffaf2" stroke="#d9c8b4" stroke-width="1.2" />
        <path d="M 16 7 C 21 7, 21 14, 16 14" fill="none" stroke="#d9c8b4" stroke-width="1.8" />
        <path d="M 5 1 Q 7 -3 5 -6" fill="none" stroke="rgba(255,255,255,0.68)" stroke-width="1.2" stroke-linecap="round" class="mug-steam" />
        <path d="M 11 1 Q 13 -3 11 -6" fill="none" stroke="rgba(255,255,255,0.58)" stroke-width="1.2" stroke-linecap="round" class="mug-steam s2" />
      </g>
    </svg>
    <div class="room-sunbeams"></div>
  </div>
  <div class="room-woven-rug"></div>
</div>`;
}

export interface CozyRoomControllerOptions {
  host: HTMLElement;
  doc?: Document;
  now?: () => Date;
  checkIntervalMs?: number;
  initialOverride?: RoomAtmosphere | null;
  onAtmosphereChange?: (atmosphere: RoomAtmosphere) => void;
  renderMarkup?: (atmosphere: RoomAtmosphere, paused: boolean) => string;
}

export interface CozyRoomController {
  mount: () => void;
  refresh: () => RoomAtmosphere;
  setOverride: (atmosphere: RoomAtmosphere | null) => RoomAtmosphere;
  getAtmosphere: () => RoomAtmosphere;
  isPaused: () => boolean;
  destroy: () => void;
}

export function createCozyRoomController(options: CozyRoomControllerOptions): CozyRoomController {
  const {
    host,
    now = () => new Date(),
    checkIntervalMs = 60_000,
    onAtmosphereChange,
    renderMarkup = renderCozyRoomMarkup,
  } = options;
  const doc = options.doc ?? document;

  let override: RoomAtmosphere | null = options.initialOverride ?? null;
  let current: RoomAtmosphere = override ?? resolveRoomAtmosphere(now());
  let paused = Boolean(doc.hidden);
  let timer: ReturnType<typeof setInterval> | null = null;
  let mounted = false;

  const syncPausedClass = () => {
    const el = host.querySelector?.('.cozy-room-backdrop') as HTMLElement | null;
    if (el) el.classList.toggle('is-paused', paused);
  };

  const applyBodyAtmosphere = () => {
    if (doc.body?.dataset) {
      doc.body.dataset.roomAtmosphere = current;
    }
  };

  const render = () => {
    host.innerHTML = renderMarkup(current, paused);
    applyBodyAtmosphere();
  };

  const onVisibilityChange = () => {
    paused = Boolean(doc.hidden);
    syncPausedClass();
  };

  const refresh = (): RoomAtmosphere => {
    const next = override ?? resolveRoomAtmosphere(now());
    if (next !== current) {
      current = next;
      if (mounted) {
        render();
        onAtmosphereChange?.(current);
      }
    }
    return current;
  };

  const setOverride = (atmosphere: RoomAtmosphere | null): RoomAtmosphere => {
    override = atmosphere;
    const next = override ?? resolveRoomAtmosphere(now());
    if (next !== current || mounted) {
      current = next;
      if (mounted) {
        render();
        onAtmosphereChange?.(current);
      }
    }
    return current;
  };

  const mount = () => {
    if (mounted) return;
    mounted = true;
    paused = Boolean(doc.hidden);
    current = override ?? resolveRoomAtmosphere(now());
    render();
    onAtmosphereChange?.(current);
    doc.addEventListener('visibilitychange', onVisibilityChange);
    if (checkIntervalMs > 0) {
      timer = setInterval(() => {
        if (!paused) refresh();
      }, checkIntervalMs);
    }
  };

  const destroy = () => {
    if (!mounted) return;
    mounted = false;
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    host.innerHTML = '';
  };

  return {
    mount,
    refresh,
    setOverride,
    getAtmosphere: () => current,
    isPaused: () => paused,
    destroy,
  };
}
