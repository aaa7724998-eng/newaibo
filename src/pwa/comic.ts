import { actionOf, condenseActions, type ActionCue } from './actions.js';
import { armsSvg, CUE_ART, reachesUp } from './cue-art.js';
import { backdropSvg, balloonSvg, markSvg, voiceOf } from './effects.js';
import { castFaces, type Face } from './faces.js';
import { hamsterMood, hamsterSvg } from './hamster.js';
import type { ActName } from './performer.js';
import type { PwaChatTurn } from './storage.js';

/** Turns the conversation into manga panels. Words are never dropped, only laid out. */

const BALLOON_MAX_CHARS = 18;
const MAX_PANELS_PER_REPLY = 3;
/** Beyond this her listener gets the whole strip for words. */
const HAMSTER_MAX_CHARS = 26;
const COLUMN_MAX_CHARS = 7;
/** These faces come with lettering of their own, where a balloon would sit. */
const DRAWN_WORDS: readonly Face[] = ['objection', 'sad'];
/** The lowest a balloon panel gets, and how far down her mouth reaches in it, in px. */
const MIN_PANEL = 204;
const FACE_BOTTOM = 222;
const PANEL_BEAT_MS = 600;
const NARRATION_GAP_MS = 3 * 60 * 60_000;
const SLANTS = [26, 10, 24, 14] as const;
const GUTTER = 12;

export type Panel =
  | { kind: 'narration'; text: string }
  | { kind: 'hers'; text: string; face: Face; balloon: boolean; note: string; cue?: ActionCue }
  | { kind: 'mine'; text: string; hamster: boolean }
  | { kind: 'thinking' };

/** One to three beats per reply; whatever is left over stays together in the last one. */
export function splitReply(reply: string): string[] {
  const sentences = reply
    .split(/\n+/)
    .flatMap((line) => line.trim().match(/[^。！？!?～~…]+[。！？!?～~…」』）)]*|[。！？!?～~…]+/g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const beats: string[] = [];
  for (const sentence of sentences) {
    const last = beats[beats.length - 1];
    const short = last !== undefined && (last.length < 5 || sentence.length < 5);
    if (short && last.length + sentence.length <= BALLOON_MAX_CHARS) beats[beats.length - 1] = last + sentence;
    else beats.push(sentence);
  }
  if (beats.length <= MAX_PANELS_PER_REPLY) return beats;
  return [...beats.slice(0, MAX_PANELS_PER_REPLY - 1), beats.slice(MAX_PANELS_PER_REPLY - 1).join('')];
}

/** Vertical balloons suit short Chinese lines; long or Latin-heavy text reads better sideways. */
export function fitsBalloon(text: string): boolean {
  return text.length <= BALLOON_MAX_CHARS && !/[A-Za-z0-9]{3,}/.test(text);
}

export function balloonColumns(text: string): string[] {
  const chunk = (s: string): string[] => {
    const chars = [...s];
    const size = Math.ceil(chars.length / Math.ceil(chars.length / COLUMN_MAX_CHARS));
    const out: string[] = [];
    for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
    return out;
  };
  const clean = text.replace(/。$/, '');
  const byPhrase = (clean.match(/[^，、,]+[，、,]?/g) ?? [clean]).flatMap(chunk);
  return byPhrase.length <= 3 ? byPhrase : chunk(clean);
}

const DIGITS = ['十二', '一', '兩', '三', '四', '五', '六', '七', '八', '九', '十', '十一'];

function clockWords(d: Date): string {
  const h = d.getHours();
  const m = d.getMinutes();
  const period = h < 5 ? '凌晨' : h < 9 ? '早上' : h < 11 ? '上午' : h < 14 ? '中午' : h < 17 ? '下午' : h < 19 ? '傍晚' : '晚上';
  if (m >= 50) return `${period}快${DIGITS[(h + 1) % 12]}點`;
  return `${period}${DIGITS[h % 12]}點${m < 5 ? '' : m >= 25 && m < 40 ? '半' : '多'}`;
}

/** The narrator's box: where we are in time, and how long it has been. */
export function narrate(at: number, previousAt: number | null, now: number): string {
  const d = new Date(at);
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const day = now - at > 6 * 86_400_000
    ? `${d.getMonth() + 1} 月 ${d.getDate()} 日`
    : `週${'日一二三四五六'[d.getDay()]}`;
  const days = previousAt === null ? 0 : Math.round((midnight(at) - midnight(previousAt)) / 86_400_000);
  const lead = days <= 0 ? '' : days === 1 ? '隔天，' : `${days} 天後，`;
  return `${lead}${day}${clockWords(d)}。`;
}

/** Long stage directions and cues we can draw leave the words; a cue without a picture stays readable. */
function staged(reply: string): { cue?: ActionCue; beats: string[] } {
  const text = condenseActions(reply);
  const cue = actionOf(text);
  if (!cue || !CUE_ART[cue]) return { beats: splitReply(text) };
  const beats = splitReply(text.slice(cue.length + 2));
  return { cue, beats: beats.length ? beats : [''] };
}

export function buildPanels(turns: readonly PwaChatTurn[], opts: { now: number; thinking?: boolean; from?: number }): Panel[] {
  const scenes = turns.map((turn) => (turn.role === 'assistant' ? staged(turn.content) : { beats: [] }));
  const beats = scenes.map((scene) => scene.beats);
  const given = new Map<number, Face>();
  let line = 0;
  for (const { cue, beats: lines } of scenes) {
    const art = cue && CUE_ART[cue];
    if (art) given.set(line, art.face);
    line += lines.length;
  }
  const faces = castFaces(beats.flat(), given);
  const from = opts.from ?? 0; // Faces depend on earlier ones, so cast everything and draw the tail.
  const panels: Panel[] = [];
  let previousAt: number | null = null;
  for (const [index, turn] of turns.entries()) {
    if (index < from) {
      faces.splice(0, beats[index].length);
      continue;
    }
    const at = Date.parse(turn.timestamp);
    if (Number.isFinite(at)) {
      if (previousAt === null || at - previousAt >= NARRATION_GAP_MS) {
        panels.push({ kind: 'narration', text: narrate(at, previousAt, opts.now) });
      }
      previousAt = at;
    }
    if (turn.role === 'user') {
      panels.push({ kind: 'mine', text: turn.content, hamster: turn.content.length <= HAMSTER_MAX_CHARS });
      continue;
    }
    beats[index].forEach((text, i) => {
      const face = faces.shift() ?? 'calm';
      panels.push({
        kind: 'hers', text, face, balloon: fitsBalloon(text) && !DRAWN_WORDS.includes(face),
        note: i === 0 && turn.proactive ? '她先開口了' : '',
        ...(i === 0 && scenes[index].cue ? { cue: scenes[index].cue } : {}),
      });
    });
  }
  if (opts.thinking) panels.push({ kind: 'thinking' });
  return panels;
}

export interface ComicPageOptions {
  scroller: HTMLElement;
  /** The one live canvas. It sits in her newest panel; older panels keep a still. */
  stage: HTMLElement;
  pageSize?: number;
}

/** When her newest line starts being said and for how long, in ms. */
export interface Speech { delay: number; duration: number; act?: ActName }

export interface ComicPage {
  /** Returns the speech to act out when her newest panel has just appeared. */
  render: (turns: readonly PwaChatTurn[], opts: { thinking: boolean; emptyText: string }) => Speech | null;
  liveFace: () => Face;
  liveSlot: () => HTMLElement | null;
}

export function createComicPage({ scroller, stage, pageSize = 40 }: ComicPageOptions): ComicPage {
  const doc = scroller.ownerDocument;
  let shown = pageSize;
  let slot: HTMLElement | null = null;
  let slotFace: Face = 'calm';
  let lastCount = -1;
  let lastArgs: Parameters<ComicPage['render']> | null = null;

  const el = (tag: string, className: string, text = ''): HTMLElement => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  const cast = (face: Face): HTMLElement => {
    const box = el('div', 'cast');
    const img = doc.createElement('img');
    img.src = `./faces/${face}.webp`;
    img.alt = '';
    box.appendChild(img);
    return box;
  };

  /** Lets her say the line at the pace her mouth moves. */
  const typeOut = (strip: HTMLElement, delay: number): Speech => {
    const p = strip.querySelector('.balloon p, .caption');
    const chars = [...(p?.textContent ?? '')];
    const pace = Math.min(75, 3600 / Math.max(1, chars.length));
    // One wrapper, because the balloon is a flex box and would split loose characters into columns.
    const line = el('span', '');
    line.append(...chars.map((ch, i) => {
      if (ch === '\n') return doc.createTextNode(ch);
      const span = el('span', 'said-char', ch);
      span.style.animationDelay = `${Math.round(delay + i * pace)}ms`;
      return span;
    }));
    p?.replaceChildren(line);
    return { delay, duration: Math.round(chars.length * pace) };
  };

  const drawHers = (strip: HTMLElement, panel: Extract<Panel, { kind: 'hers' }>, slant: number): HTMLElement => {
    strip.classList.add(`is-${panel.face}`, panel.balloon ? 'has-balloon' : 'has-caption');
    const art = el('div', 'art');
    const box = cast(panel.face);
    const tone = el('div', 'tone');
    const backdrop = backdropSvg(panel.face);
    if (backdrop) tone.innerHTML = backdrop;
    tone.classList.toggle('plain', !backdrop);
    art.append(tone, box);
    if (!panel.note) art.insertAdjacentHTML('beforeend', markSvg(panel.face));
    strip.appendChild(art);
    const scene = panel.cue && CUE_ART[panel.cue];
    if (scene) {
      strip.classList.toggle('is-near', Boolean(scene.near));
      art.setAttribute('role', 'img');
      art.setAttribute('aria-label', panel.cue ?? '');
      if (scene.arms && reachesUp(scene)) art.insertAdjacentHTML('beforebegin', armsSvg(scene.arms));
      else if (scene.arms) (scene.arms === 'cheek' ? box : strip).insertAdjacentHTML('beforeend', armsSvg(scene.arms));
      if (scene.sound) {
        art.querySelector('.mark')?.remove();
        strip.appendChild(el('span', `sound${reachesUp(scene) ? ' beside-arm' : ''}`, scene.sound)).setAttribute('aria-hidden', 'true');
      }
    }
    if (!panel.text) strip.classList.add('is-silent');
    else if (panel.balloon) {
      const cols = balloonColumns(panel.text);
      const height = Math.max(96, Math.max(...cols.map((c) => [...c].length)) * 23 + 48);
      const balloon = el('div', 'balloon');
      balloon.style.width = `${cols.length * 29 + 36}px`;
      balloon.style.height = `${height}px`;
      const voice = voiceOf(panel.text, panel.face);
      balloon.classList.add(`says-${voice}`);
      balloon.innerHTML = balloonSvg(voice);
      balloon.appendChild(el('p', '', cols.join('\n')));
      const panelHeight = Math.max(MIN_PANEL, height + slant + 24);
      strip.style.minHeight = `${panelHeight}px`;
      // Low panels move the camera down, so her eyes and mouth are never cut off.
      box.style.setProperty('--tilt', `${Math.min(0, Math.round(panelHeight - slant * 0.7 - FACE_BOTTOM))}px`);
      strip.appendChild(balloon);
    } else {
      strip.appendChild(el('p', 'caption', panel.text));
    }
    if (panel.note) strip.appendChild(el('span', 'note', panel.note));
    return box;
  };

  const drawMine = (strip: HTMLElement, panel: Extract<Panel, { kind: 'mine' }>) => {
    if (panel.hamster) {
      const pal = el('div', 'pal');
      pal.innerHTML = hamsterSvg(hamsterMood(panel.text));
      strip.append(pal, el('div', 'gutter'));
      strip.classList.add('has-pal');
    }
    strip.appendChild(el('p', 'said', panel.text));
  };

  // The keyboard or a taller composer must not push her newest panel out of sight.
  let height = 0;
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      const atEnd = scroller.scrollTop + Math.max(height, scroller.clientHeight) >= scroller.scrollHeight - 40;
      height = scroller.clientHeight;
      if (atEnd) scroller.scrollTop = scroller.scrollHeight;
    }).observe(scroller);
  }

  const render: ComicPage['render'] = (turns, opts) => {
    lastArgs = [turns, opts];
    const list = buildPanels(turns, { now: Date.now(), thinking: opts.thinking, from: Math.max(0, turns.length - shown) });
    if (turns.length === 0) list.unshift({ kind: 'hers', text: opts.emptyText, face: 'calm', balloon: false, note: '' });
    const nodes: HTMLElement[] = [];
    if (turns.length > shown) {
      const more = el('button', 'older', '往前翻') as HTMLButtonElement;
      more.type = 'button';
      more.addEventListener('click', () => {
        const fromEnd = scroller.scrollHeight - scroller.scrollTop;
        shown += pageSize;
        if (lastArgs) render(...lastArgs);
        scroller.scrollTop = scroller.scrollHeight - fromEnd;
      });
      nodes.push(more);
    }

    slot = null;
    slotFace = 'calm';
    let speech: Speech | null = null;
    let up = 0;
    let fresh = 0;
    const firstNew = lastCount < 0 ? list.length : Math.min(lastCount, list.length - (opts.thinking ? 1 : 0));
    list.forEach((panel, i) => {
      if (panel.kind === 'narration') {
        nodes.push(el('p', 'narration', panel.text));
        up = 0;
        return;
      }
      const down = SLANTS[i % SLANTS.length];
      const strip = el('div', `strip ${panel.kind}`);
      strip.style.setProperty('--up', `${up}px`);
      strip.style.setProperty('--down', `${down}px`);
      strip.style.marginTop = `${GUTTER - up}px`;
      strip.append(el('div', 'ink'), el('div', 'paper'));
      if (panel.kind === 'hers') {
        slot = drawHers(strip, panel, down);
        slotFace = panel.face;
        speech = i >= firstNew && !list.slice(i + 1).some((p) => p.kind === 'hers') ? { ...typeOut(strip, fresh * PANEL_BEAT_MS + 240), act: panel.cue && CUE_ART[panel.cue]?.act } : null;
        if (reachesUp(panel.cue && CUE_ART[panel.cue])) nodes[nodes.length - 1]?.classList.add('is-touched');
      } else if (panel.kind === 'mine') drawMine(strip, panel);
      else {
        const dots = el('p', 'dots', '……');
        dots.setAttribute('aria-label', 'Aibo 正在想');
        strip.appendChild(dots);
      }
      if (i >= firstNew) {
        strip.classList.add('is-new');
        strip.style.animationDelay = `${fresh * PANEL_BEAT_MS}ms`;
        fresh += panel.kind === 'hers' ? 1 : 0;
      }
      nodes.push(strip);
      up = down;
    });
    lastCount = list.length - (opts.thinking ? 1 : 0);

    const stageWasHere = scroller.contains(stage);
    scroller.replaceChildren(...nodes);
    if (stageWasHere && slot) (slot as HTMLElement).appendChild(stage);
    scroller.scrollTop = scroller.scrollHeight;
    return speech;
  };

  return { render, liveFace: () => slotFace, liveSlot: () => slot };
}
