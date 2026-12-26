import type { RoomAtmosphere } from '../stage/cozy-room.js';
import type { ActName } from './performer.js';

/** Her gaming room: one 390 x 760 ink drawing. Walls and floor run past both edges for wide screens. */

const INK = '#17151a';

interface Outside { top: string; bottom: string; far: string; near: string; windows: string; sun: string }

const OUTSIDE: Record<RoomAtmosphere, Outside> = {
  morning: { top: '#9fd4ee', bottom: '#fff0cf', far: '#b9d3d8', near: '#f2c4a6', windows: '', sun: '<circle cx="62" cy="116" r="15" fill="#fff6d0"/>' },
  day: { top: '#7fc4ea', bottom: '#d9f0ee', far: '#a9cbd6', near: '#f2b8a6', windows: '', sun: '<circle cx="128" cy="106" r="15" fill="#fff3b8"/>' },
  dusk: { top: '#ff9f8c', bottom: '#ffd9a0', far: '#d98a9b', near: '#8b6bb0', windows: '#ffe9a3', sun: '<circle cx="122" cy="152" r="17" fill="#ffe9a3"/>' },
  night: { top: '#1d1f45', bottom: '#5a4a8c', far: '#2b2c57', near: '#3a3566', windows: '#ffd873', sun: '<circle cx="124" cy="108" r="11" fill="#fff1c4"/>' },
};

const ink = (shapes: string, width = 3) =>
  `<g stroke="${INK}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round">${shapes}</g>`;

function terrazzo(): string {
  const colors = ['#c9b6e8', '#ff8fb8', '#4f4488', '#f7cf52', '#8ccdb8'];
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let chips = '';
  for (let i = 0; i < 360; i += 1) {
    const y = 566 + next() * 300;
    const x = -500 + next() * 1390;
    const s = (2 + next() * 4) * (0.6 + (y - 560) / 240);
    chips += `<path d="M${x.toFixed(0)} ${y.toFixed(0)}l${(s * 1.6).toFixed(1)} ${(-s * 0.5).toFixed(1)}l${(s * 0.5).toFixed(1)} ${(s * 0.9).toFixed(1)}l${(-s * 1.4).toFixed(1)} ${(s * 0.4).toFixed(1)}Z" fill="${colors[i % colors.length]}"/>`;
  }
  return `<rect x="-3000" y="560" width="6390" height="900" fill="#8d7fae"/>${chips}<path d="M-3000 560H3390" stroke="${INK}" stroke-width="3"/>`;
}

function windowView(o: Outside): string {
  const lights = o.windows
    ? [[38, 182], [56, 182], [68, 174], [106, 176], [124, 176]].map(([x, y]) => `<rect x="${x}" y="${y}" width="9" height="12" fill="${o.windows}"/>`).join('')
    : '';
  const bars = [56, 81, 107, 132].map((x) => `M${x} 82V204`).join('');
  const petals = [43, 68, 94, 120, 145].map((x) =>
    [[0, -6], [0, 6], [-6, 0], [6, 0]].map(([dx, dy]) => `<circle cx="${x + dx}" cy="${126 + dy}" r="4"/>`).join('')).join('');
  return `<defs><clipPath id="gr-win"><rect x="30" y="82" width="128" height="122"/></clipPath>
<linearGradient id="gr-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${o.top}"/><stop offset="1" stop-color="${o.bottom}"/></linearGradient></defs>
<g clip-path="url(#gr-win)"><rect x="30" y="82" width="128" height="122" fill="url(#gr-sky)"/>${o.sun}
<path d="M30 160h22v-14h20v20h26v-26h22v18h40v50H30Z" fill="${o.far}"/>
${ink(`<g fill="${o.near}"><path d="M24 174h62v40H24Z"/><path d="M46 174v-8M66 174v-8"/><rect x="42" y="146" width="28" height="21" rx="4"/><path d="M39 146q17 -11 34 0Z"/><path d="M98 170l30 -13 34 10v44H98Z"/></g>`, 2.5)}${lights}
<g fill="none" stroke="#fff" stroke-width="3"><path d="${bars}M30 108H158M30 144H158"/>${petals}</g></g>
<rect x="30" y="82" width="128" height="122" fill="none" stroke="${INK}" stroke-width="16"/><rect x="30" y="82" width="128" height="122" fill="none" stroke="#4f9d8b" stroke-width="10"/>
${ink('<path d="M14 212h160v13H14Z" fill="#4f9d8b"/>')}`;
}

const FURNITURE = `${ink(`<rect x="214" y="150" width="162" height="12" fill="#e8c7a0"/><path d="M232 162v14M358 162v14"/>
${[[44, '#f7cf52'], [40, '#fff'], [48, '#ff8fb8'], [42, '#8ccdb8'], [46, '#fff'], [40, '#7fa7ee'], [44, '#f7cf52'], [38, '#fff']].map(([h, c], i) => `<rect x="${222 + i * 12}" y="${150 - Number(h)}" width="12" height="${h}" fill="${c}"/>`).join('')}
<path d="M330 150v-14h24v14Z" fill="#8a6a5a"/><path d="M342 136q-20 -4 -18 -26q18 2 18 26q-2 -26 20 -32q4 24 -20 32" fill="#6fb56a"/>`)}
<path d="M84 340v34M56 374h56M308 340v34M280 374h56" stroke="${INK}" stroke-width="9" stroke-linecap="round"/>
${ink('<rect x="12" y="226" width="172" height="118" rx="7" fill="#2a2440"/><rect x="22" y="236" width="152" height="94" fill="#8fd3f4"/><rect x="206" y="226" width="172" height="118" rx="7" fill="#2a2440"/><rect x="216" y="236" width="152" height="94" fill="#fff"/>')}
<path d="M22 306h152v24H22Z" fill="#6fb56a"/><path d="M58 286h36v10H58ZM118 268h40v10h-40Z" fill="#e89a5a"/><circle cx="142" cy="250" r="8" fill="#fff3b8"/><path d="M34 252h26v8H34Z" fill="#fff"/><path class="gr-hop" d="M68 270h14v16H68Z" fill="#ff8fb8"/>
<path d="M298 286l64 -5v44h-70Z" fill="${INK}"/><path d="M226 247h90l-20 26l-70 5Z" fill="#ffc4d8"/><g fill="none" stroke="${INK}" stroke-width="2.5"><path d="M222 242h140v32l-140 10ZM222 292l66 -5l-6 38h-60Z"/><ellipse cx="342" cy="258" rx="12" ry="11"/></g>
${ink('<rect x="-3000" y="372" width="6390" height="16" fill="#e8c7a0"/>')}<path d="M16 388v172M374 388v172" stroke="${INK}" stroke-width="13"/><path d="M16 388v172M374 388v172" stroke="#e8c7a0" stroke-width="7"/>
<path d="M26 393H364" stroke="#ff8fb8" stroke-width="5"/><path d="M26 396H364L340 440H50Z" fill="#ff8fb8" opacity=".22"/>`;

const FLOOR_THINGS = `<ellipse cx="194" cy="668" rx="176" ry="42" fill="#ffc4d8" stroke="${INK}" stroke-width="3"/><ellipse cx="194" cy="668" rx="150" ry="31" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="9 8"/>
${ink(`<rect x="318" y="462" width="60" height="132" rx="7" fill="#fff"/><rect x="325" y="470" width="46" height="116" rx="4" fill="#4a4370"/><circle cx="348" cy="496" r="18" fill="#2a2440"/><circle cx="348" cy="536" r="18" fill="#2a2440"/>
<path d="M24 566l6 54h30l6 -54Z" fill="#e9c9a0"/><path d="M26 580l4 40h30l4 -40Z" fill="#c98f5e"/><path d="M20 566h50v-8H20Z" fill="#fff"/>`)}
<g fill="none" stroke-width="5"><circle cx="348" cy="496" r="11" stroke="#ff8fb8"/><circle cx="348" cy="536" r="11" stroke="#8ee6d8"/><path d="M334 572h28" stroke="#f7cf52" stroke-width="4" stroke-linecap="round"/></g>
<path d="M48 556l8 -28" stroke="${INK}" stroke-width="9" stroke-linecap="round"/><path d="M48 556l8 -28" stroke="#ff8fb8" stroke-width="4"/>
${[[36, 613], [45, 614], [54, 613], [40, 605], [50, 605]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.6" fill="${INK}"/>`).join('')}`;

export function renderGamingRoomMarkup(atmosphere: RoomAtmosphere, paused = false): string {
  return `<div class="cozy-room-backdrop gaming-room is-${atmosphere}${paused ? ' is-paused' : ''}" aria-hidden="true">
<svg viewBox="0 0 390 760" class="gaming-room-svg">
<rect x="-3000" y="-900" width="6390" height="1480" fill="#7466b8"/><rect x="-3000" y="372" width="6390" height="190" fill="#4f4488"/>
<path d="M0 34H390V66Q195 120 0 66Z" fill="#a785cf" opacity=".6"/><rect x="-3000" y="-900" width="6390" height="928" fill="#5e52a0"/><path d="M-3000 34H3390" stroke="${INK}" stroke-width="13"/><path d="M-3000 34H3390" stroke="#ff8fb8" stroke-width="7"/>
${windowView(OUTSIDE[atmosphere])}${FURNITURE}${terrazzo()}${FLOOR_THINGS}</svg></div>`;
}

export interface RoomSpot {
  id: string;
  label: string;
  /** x, y, width, height in room units. */
  box: readonly [number, number, number, number];
  act: ActName;
  /** What she says once you have done it three times in a row. */
  fedUp?: string;
  lines: readonly string[] | Record<RoomAtmosphere, readonly string[]>;
}

export const ROOM_SPOTS: readonly RoomSpot[] = [
  {
    id: 'window', label: '看窗外', box: [22, 74, 144, 150], act: 'lookOut',
    lines: {
      morning: ['早上的光斜斜的，剛好照到我的螢幕。', '這個時間外面好安靜。'],
      day: ['那個水塔看久了滿可愛的。', '鐵窗的影子會慢慢跑，我有在看。'],
      dusk: ['欸，你看天空，粉紅色的。', '隔壁開始亮燈了。'],
      night: ['外面只剩幾盞燈還亮著。', '晚上的水塔看起來像怪獸。'],
    },
  },
  { id: 'shelf', label: '翻書架', box: [214, 96, 162, 72], act: 'guardShelf', lines: ['第三集不要動，我看到一半。', '可以借你，但要還。', '那盆是活的，我有澆水。'] },
  { id: 'game', label: '看她在打什麼', box: [12, 226, 172, 78], act: 'play', lines: ['等一下，這關快過了。', '剛剛那個不算，我手滑。', '你要不要幫我跳這一段？'] },
  { id: 'comic', label: '看另一個螢幕', box: [206, 226, 172, 78], act: 'watchComic', lines: ['在看我們剛剛聊的。', '你那格畫得滿帥的耶。'] },
  { id: 'hamster', label: '戳倉鼠', box: [268, 466, 48, 66], act: 'startled', fedUp: '就說不要戳了！', lines: ['牠在喝茶，不要戳牠。', '牠看起來很老，其實跑超快。'] },
  { id: 'pc', label: '看主機', box: [320, 536, 62, 62], act: 'lookDown', lines: ['風扇很吵，但是很亮。', '冬天腳放旁邊超暖。'] },
  { id: 'tea', label: '拿她的珍奶', box: [14, 520, 58, 104], act: 'refuse', fedUp: '你再拿一次試試看。', lines: ['那是我的，放下。', '好啦，一口。就一口。', '微糖少冰，珍珠要多。'] },
];

export const ROOM_HELLO: Record<RoomAtmosphere, readonly string[]> = {
  morning: ['你也起來了喔。', '進來啊，門沒鎖。'],
  day: ['欸，你怎麼跑進來了。', '椅子只有一張，你站著。'],
  dusk: ['你來得剛好，我正要開下一場。', '進來啊，地上那包不要踩到。'],
  night: ['小聲一點，隔壁在睡。', '你也還沒睡喔。'],
};

export function pickLine(lines: readonly string[], previous: string): string {
  const at = lines.indexOf(previous);
  return lines[(at + 1) % lines.length];
}

export function spotLines(spot: RoomSpot, atmosphere: RoomAtmosphere): readonly string[] {
  return Array.isArray(spot.lines) ? spot.lines : (spot.lines as Record<RoomAtmosphere, readonly string[]>)[atmosphere];
}
