import type { RoomAtmosphere } from './cozy-room.js';
import type { TouchZone } from './interactions.js';

export const AFFECT_EMOTIONS = [
  'happy',
  'relaxed',
  'curious',
  'shy',
  'tender',
  'surprised',
  'teasing',
  'sleepy',
  'neutral',
] as const;

export type AffectEmotion = (typeof AFFECT_EMOTIONS)[number];

export const AFFECT_LABELS: Record<AffectEmotion, string> = {
  happy: '開心',
  relaxed: '放鬆',
  curious: '好奇',
  shy: '害羞',
  tender: '溫柔',
  surprised: '驚訝',
  teasing: '打趣',
  sleepy: '睏倦',
  neutral: '平靜',
};

export interface AffectInput {
  replyText?: string;
  isProactive?: boolean;
  proactiveSource?: string;
  interactionKind?: TouchZone | 'feed' | null;
  interactionStreak?: number;
  atmosphere?: RoomAtmosphere;
  hour?: number;
}

export interface AffectInference {
  emotion: AffectEmotion;
  intensity: number;
  reasons: string[];
}

const TEXT_RULES: ReadonlyArray<{ emotion: Exclude<AffectEmotion, 'neutral'>; weight: number; label: string; regex: RegExp }> = [
  { emotion: 'surprised', weight: 0.78, label: '語氣：驚訝感', regex: /哇|蛤|真的假的|嚇|竟然|天啊|不會吧|？！|!{2,}/ },
  { emotion: 'happy', weight: 0.72, label: '語氣：愉悅開心', regex: /開心|太棒|超讚|好耶|幸福|哈哈|笑死|好期待|超喜歡|太好了|耶！/ },
  { emotion: 'teasing', weight: 0.68, label: '語氣：俏皮打趣', regex: /哼|才沒有|誰說的|少來|欠揍|騙人|嘴硬|被我抓到|笑你|笨蛋|傻瓜/ },
  { emotion: 'shy', weight: 0.7, label: '語氣：害羞靦腆', regex: /害羞|臉紅|討厭啦|融化|不要這樣|哪有|別這樣|唔…/ },
  { emotion: 'tender', weight: 0.66, label: '語氣：溫柔安撫', regex: /辛苦了|抱抱|陪你|別太累|照顧自己|安心|溫暖|沒關係|我在|慢慢來|拍拍/ },
  { emotion: 'curious', weight: 0.62, label: '語氣：好奇追問', regex: /好奇|怎麼樣|為什麼|真的嗎|然後呢|後來呢|哪裡|什麼時候|[？?]$/ },
  { emotion: 'sleepy', weight: 0.68, label: '語氣：睏意晚安', regex: /好睏|想睡|打哈欠|晚安|早點睡|熬夜|累了|眼皮/ },
  { emotion: 'relaxed', weight: 0.56, label: '語氣：舒緩放鬆', regex: /悠閒|發呆|剛剛好|舒服|玄米茶|拿鐵|陽光|放空|慢慢|療癒/ },
];

export function inferAffect(input: AffectInput): AffectInference {
  const scores = new Map<Exclude<AffectEmotion, 'neutral'>, number>();
  const reasonsByEmotion = new Map<Exclude<AffectEmotion, 'neutral'>, string[]>();

  const add = (emotion: Exclude<AffectEmotion, 'neutral'>, delta: number, reason: string) => {
    scores.set(emotion, (scores.get(emotion) ?? 0) + delta);
    const list = reasonsByEmotion.get(emotion) ?? [];
    list.push(reason);
    reasonsByEmotion.set(emotion, list);
  };

  const streak = input.interactionStreak ?? 1;
  if (input.interactionKind === 'head-pat') {
    if (streak >= 3) {
      add('shy', 0.85, `互動：連摸頭 x${streak}`);
      add('tender', 0.6, `互動：連摸頭 x${streak}`);
    } else {
      add('tender', 0.78, '互動：輕摸頭');
    }
  } else if (input.interactionKind === 'cheek-poke') {
    add('shy', 0.72, '互動：戳臉頰');
    add('teasing', 0.55, '互動：戳臉頰');
  } else if (input.interactionKind === 'feed') {
    add('happy', 0.75, '互動：餵食點心');
    add('relaxed', 0.45, '互動：餵食點心');
  } else if (input.interactionKind === 'gentle-tap') {
    add('relaxed', 0.55, '互動：輕點陪伴');
  }

  const text = (input.replyText ?? '').trim();
  if (text) {
    const hasAccent = /[！!～]/.test(text);
    const boost = hasAccent ? 0.14 : 0;
    for (const rule of TEXT_RULES) {
      if (rule.regex.test(text)) {
        add(rule.emotion, rule.weight + boost, rule.label);
      }
    }
  }

  if (input.isProactive || input.proactiveSource) {
    if (input.proactiveSource === 'curiosity') add('curious', 0.38, '主動：新鮮念頭');
    else if (input.proactiveSource === 'unfinished') add('tender', 0.32, '主動：未完話題');
    else if (input.proactiveSource === 'idle') add('relaxed', 0.28, '主動：靜默問候');
  }

  const h = input.hour;
  const isLateNight = input.atmosphere === 'night' || (typeof h === 'number' && (h >= 23 || h < 5));
  if (isLateNight) add('sleepy', 0.35, '時段：深夜氛圍');
  else if (input.atmosphere === 'dusk') add('relaxed', 0.2, '時段：黃昏氛圍');
  else if (input.atmosphere === 'morning') add('happy', 0.18, '時段：晨光氛圍');

  let best: Exclude<AffectEmotion, 'neutral'> | null = null;
  let bestScore = 0;
  for (const [emotion, score] of scores) {
    if (score > bestScore) {
      best = emotion;
      bestScore = score;
    }
  }

  if (!best || bestScore < 0.25) {
    return { emotion: 'neutral', intensity: 0, reasons: ['待機預設'] };
  }

  return {
    emotion: best,
    intensity: Math.round(Math.min(1, bestScore) * 100) / 100,
    reasons: reasonsByEmotion.get(best) ?? ['待機預設'],
  };
}
