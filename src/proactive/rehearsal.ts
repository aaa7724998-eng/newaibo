import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanionEngineWithOptions } from '../core/chat.js';
import { callChatCompletion, loadLocalEnv, resolveChatConfig, type LlmCaller } from '../core/llm.js';
import type { LlmMessage, LlmRoleConfig, ProactiveTriggerSource } from '../core/types.js';

export const PUSH_CLICHE_PATTERNS = [
  '嗨～在忙嗎', '在忙嗎？', '好久不見', '你還在嗎',
  '哈囉！最近好嗎', '記得多喝水', '溫馨提醒', '有什麼我可以幫你',
];

export interface RehearsalCase {
  source: ProactiveTriggerSource;
  notebook: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  idleMinutes: number;
  hint?: string;
}

export interface RehearsalSample {
  source: ProactiveTriggerSource; reply: string; silent: boolean; natural: boolean;
  cliches: string[]; systemPromptChars: number; systemPrompt: string; messages: LlmMessage[];
}

export function assessProactiveNaturalness(text: string): { natural: boolean; cliches: string[] } {
  const cliches = PUSH_CLICHE_PATTERNS.filter((p) => text.includes(p));
  return { natural: cliches.length === 0 && text.trim().length > 0, cliches };
}

export const DEFAULT_REHEARSAL_CASES: RehearsalCase[] = [
  {
    source: 'idle',
    notebook: '## 我自己的近況與念頭\n最近愛上熱玄米茶，雨天喜歡窩角落聽獨立樂團。\n\n## 關於對方與我們的默契\n熟絡一陣子了，對方常熬夜趕東西，喜歡喝微糖烏龍。',
    history: [
      { role: 'user', content: '昨天終於把報告交掉了' },
      { role: 'assistant', content: '終於解脫啦，今晚該好好癱著了' },
    ],
    idleMinutes: 95,
  },
  {
    source: 'curiosity',
    notebook: '## 我自己的近況與念頭\n剛整理完腦袋裡的冷知識清單，特別喜歡跟生活有關的奇怪小問題。\n\n## 關於對方與我們的默契\n偶爾會一起聊奇怪的日常觀察。',
    history: [
      { role: 'user', content: '剛去超商買了飯糰' },
      { role: 'assistant', content: '欸你是不是每次都挑同一款口味啊' },
    ],
    idleMinutes: 35,
    hint: '為什麼超商的三角飯糰拆開來海苔永遠比較脆，自己包的一下就軟掉？',
  },
  {
    source: 'unfinished',
    notebook: '## 我自己的近況與念頭\n最近晚上容易嘴饞，總覺得宵夜鹹酥雞很有魔力。\n\n## 關於對方與我們的默契\n對方剛搬回台中，還在摸索附近好吃的店。',
    history: [
      { role: 'user', content: '晚餐還沒決定要吃拉麵還是滷味，等下再想' },
      { role: 'assistant', content: '那你先慢慢想，我也剛好在猶豫今晚要聽什麼歌' },
    ],
    idleMinutes: 25,
    hint: '晚餐還沒決定要吃拉麵還是滷味，等下再想',
  },
];

export async function runProactiveRehearsal(opts: {
  cases?: RehearsalCase[]; caller?: LlmCaller; llmConfig?: Partial<LlmRoleConfig>; allowSilence?: boolean;
} = {}): Promise<RehearsalSample[]> {
  const caller = opts.caller ?? callChatCompletion;
  const samples: RehearsalSample[] = [];
  for (const c of opts.cases ?? DEFAULT_REHEARSAL_CASES) {
    const seededCaller: LlmCaller = async (cfg, msgs) => {
      const last = msgs[msgs.length - 1]?.content ?? '';
      if (!last.startsWith('（剛才安靜了')) {
        const idx = c.history.findIndex((t) => t.role === 'user' && t.content === last);
        if (idx >= 0 && c.history[idx + 1]?.role === 'assistant') return c.history[idx + 1].content;
      }
      return caller(cfg, msgs);
    };
    const seeded = createCompanionEngineWithOptions({
      initialNotebook: c.notebook, llmConfig: opts.llmConfig, refineInterval: 99, caller: seededCaller,
    });
    for (const h of c.history) if (h.role === 'user') await seeded.reply(h.content);
    const res = await seeded.initiateFromIdle!({
      source: c.source, idleMinutes: c.idleMinutes, hint: c.hint, allowSilence: opts.allowSilence ?? false,
    });
    const check = res.silent ? { natural: true, cliches: [] } : assessProactiveNaturalness(res.reply);
    samples.push({
      source: c.source, reply: res.reply, silent: Boolean(res.silent),
      natural: check.natural, cliches: check.cliches,
      systemPromptChars: res.trace.systemPromptChars, systemPrompt: res.trace.systemPrompt, messages: res.trace.messages,
    });
  }
  return samples;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  loadLocalEnv(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
  const cfg = resolveChatConfig();
  runProactiveRehearsal({ llmConfig: cfg })
    .then((samples) => console.log(JSON.stringify({ model: cfg.model, samples }, null, 2)))
    .catch((err) => { console.error('[proactive:rehearse] FAIL:', err instanceof Error ? err.message : err); process.exit(1); });
}
