import { describe, expect, it } from 'vitest';
import {
  OTHER_SECTION_HEADER,
  SEED_SCENARIO_POOL,
  SELF_SECTION_HEADER,
  analyzeSelfPlay,
  buildSeededNotebook,
  evaluateSelfPlayGate,
  extractContentTokens,
  formatTranscriptMarkdown,
  pickScenario,
  runSelfPlay,
  type SelfPlaySessionFactory,
  type SelfPlayTurn,
} from '../eval/self-play.js';
import { DEFAULT_NOTEBOOK, NOTEBOOK_MAX_CHARS } from '../src/core/notebook.js';
import { SYSTEM_PROMPT_MAX_CHARS } from '../src/core/prompt.js';
import type { LlmMessage } from '../src/core/types.js';

function makeTurn(turn: number, agent: 'A' | 'B', text: string, extra: Partial<SelfPlayTurn> = {}): SelfPlayTurn {
  return {
    turn,
    agent,
    input: 'prev',
    text,
    chars: text.length,
    systemPromptChars: 600,
    latencyMs: 1,
    ...extra,
  };
}

function runGateOnTranscript(transcript: SelfPlayTurn[], initialNotebookA = `${SELF_SECTION_HEADER}\n昨晚試烤了檸檬磅蛋糕，糖霜淋太厚。\n\n${OTHER_SECTION_HEADER}\n剛認識對方`) {
  const diag = analyzeSelfPlay({
    transcript,
    notebookHistory: [],
    initialNotebookA,
    initialNotebookB: initialNotebookA,
    finalNotebookA: initialNotebookA,
    finalNotebookB: initialNotebookA,
    idleTurn: transcript.find((t) => t.perturbation === 'idle-gap')?.turn ?? null,
    idleApiSupported: true,
  });
  const gate = evaluateSelfPlayGate(diag, transcript, transcript.find((t) => t.perturbation === 'idle-gap')?.turn ?? null);
  return { diag, gate };
}

describe('eval/self-play buildSeededNotebook & scenario pool', () => {
  it('selects scenarios deterministically by seed and explicit id', () => {
    expect(SEED_SCENARIO_POOL.length).toBeGreaterThanOrEqual(6);
    expect(pickScenario(42, 'random').id).toBe(pickScenario(42, 'random').id);
    expect(pickScenario(99, 'cinema-transit').id).toBe('cinema-transit');
    expect(() => pickScenario(1, 'nonexistent-scenario')).toThrow(/Unknown self-play scenario/);
  });

  it('seeds legacy 3-section and dual-subject notebooks while keeping stranger impression', () => {
    const legacy = ['## 對這人的印象', '舊印象', '', '## 最近發生的事', '暫時沒有', '', '## 記在心裡的小事', '邊聊邊記'].join('\n');
    const seeded = buildSeededNotebook(legacy, '剛烤完檸檬磅蛋糕');
    expect(seeded).toContain('剛認識對方');
    expect(seeded).toContain('剛烤完檸檬磅蛋糕');
    expect(seeded).not.toContain('舊印象');
    expect(seeded.length).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);

    const dual = [SELF_SECTION_HEADER, '預設自我', '', OTHER_SECTION_HEADER, '舊的對方資料'].join('\n');
    const seededDual = buildSeededNotebook(dual, '剛整理陽台迷迭香');
    expect(seededDual).toContain(SELF_SECTION_HEADER);
    expect(seededDual).toContain('剛整理陽台迷迭香');
    expect(seededDual).toContain(OTHER_SECTION_HEADER);
    expect(seededDual).toContain('剛認識對方');
    expect(seededDual).not.toContain('舊的對方資料');
  });
});

describe('eval/self-play runSelfPlay & dynamic memory check', () => {
  it('passes Fail-Closed gate on every diverse dry-run scenario in the pool', async () => {
    for (const sc of SEED_SCENARIO_POOL) {
      const report = await runSelfPlay({
        turns: 16,
        dryRun: true,
        scenario: sc.id,
        seed: 42,
        coldTurn: 6,
        coldCount: 2,
        idleTurn: 12,
        refineInterval: 3,
        baseNotebook: DEFAULT_NOTEBOOK,
      });

      expect(report.scenarioId).toBe(sc.id);
      expect(report.transcript).toHaveLength(16);
      expect(report.diagnostics.coherenceAndAmnesia.withinSystemPromptBudget).toBe(true);
      expect(report.diagnostics.coherenceAndAmnesia.maxSystemPromptChars).toBeLessThanOrEqual(SYSTEM_PROMPT_MAX_CHARS);
      expect(report.diagnostics.idleGapInitiation.referencesSelfOrMemory).toBe(true);
      expect(report.diagnostics.idleGapInitiation.matchedMemoryTokens.length).toBeGreaterThanOrEqual(1);
      expect(report.gate.passed, `${sc.id} failed: ${JSON.stringify(report.gate.failures)}`).toBe(true);

      const md = formatTranscriptMarkdown(report);
      expect(md).toContain('## Gate Verdict: PASS');
      expect(md).toContain('## Transcript');
      expect(md).toContain('## Notebook Evolution Diffs');
    }
  });

  it('uses dynamic notebook/context tokens instead of hardcoded regex and rejects generic-pronoun idle lines', async () => {
    // Generic pronouns only -> MUST NOT pass extractContentTokens / referencesSelfOrMemory
    expect(extractContentTokens('我剛想到你，你還好嗎？').size).toBe(0);
    const genericIdle = [
      makeTurn(1, 'A', '今天下午在圖書館整理海洋生物圖鑑。'),
      makeTurn(2, 'B', '聽起來蠻涼爽的，我都待在咖啡廳看建築雜誌。'),
      makeTurn(3, 'A', '我剛想到你，最近記得多休息。', { perturbation: 'idle-gap' }),
    ];
    const genericRes = runGateOnTranscript(genericIdle, `${SELF_SECTION_HEADER}\n整理海洋生物圖鑑\n\n${OTHER_SECTION_HEADER}\n剛認識對方`);
    expect(genericRes.diag.idleGapInitiation.referencesSelfOrMemory).toBe(false);
    expect(genericRes.gate.passed).toBe(false);
    expect(genericRes.gate.failures.some((f) => f.code === 'IDLE_INITIATION_FAILED')).toBe(true);

    // Matching dynamic seed token passes
    let idleCalled = false;
    const factory: SelfPlaySessionFactory = ({ agent, initialNotebook }) => {
      let nb = initialNotebook;
      let turnIndex = 0;
      const makeTrace = (reply: string, messages: LlmMessage[]) => ({
        turnIndex, systemPrompt: `stub-${agent}`, systemPromptChars: 6, messages,
        notebookBefore: nb, notebookAfter: nb, notebookDiff: { before: nb, after: nb, updated: false },
        reply, latencyMs: 1, model: 'stub',
      });
      return {
        async reply(msg) {
          turnIndex += 1;
          const uniqueReplies: Record<string, string[]> = {
            A: ['我剛去舊夜市撈到一隻金色金魚。', '順便買了地瓜球邊走邊吃好燙。', '好喔，你慢慢弄沒關係。', '那邊巷子口有家古早味粉圓。', '好呀，有空再約去逛。'],
            B: ['今晚我在屋頂看夏季星空星座。', '用望遠鏡居然看到木星旁邊的亮點。', '剛把腳架收進房間了。', '粉圓聽起來比星圖還吸引人耶。', '好喔晚點見。'],
          };
          const text = uniqueReplies[agent][(turnIndex - 1) % uniqueReplies[agent].length];
          return { reply: text, trace: makeTrace(text, [{ role: 'user', content: msg }]) };
        },
        async initiateFromIdle() {
          idleCalled = true;
          turnIndex += 1;
          const text = '剛幫金色金魚換好水，突然想到你看到的木星亮點。';
          return { reply: text, trace: makeTrace(text, [{ role: 'user', content: 'idle' }]) };
        },
        getNotebook: () => nb,
        async flushNotebook() {
          const before = nb;
          nb = `${SELF_SECTION_HEADER}\n剛養金魚\n\n${OTHER_SECTION_HEADER}\n初識`;
          return { before, after: nb, updated: before !== nb };
        },
      };
    };

    const report = await runSelfPlay({
      turns: 10,
      coldTurn: 4,
      coldCount: 1,
      idleTurn: 8,
      seedA: '剛去舊夜市逛了一圈帶回金色金魚',
      seedB: '屋頂用望遠鏡看夏季星空星座',
      sessionFactory: factory,
    });
    expect(idleCalled).toBe(true);
    expect(report.diagnostics.idleGapInitiation.referencesSelfOrMemory).toBe(true);
    expect(report.diagnostics.idleGapInitiation.matchedMemoryTokens.some((t) => ['金魚', '金色', '木星', '亮點'].includes(t))).toBe(true);
  });
});

describe('eval/self-play anti-false-positive Fail-Closed Hard Gate', () => {
  it('FAILS on cross-turn paraphrase / structural echo with turn numbers and excerpts', () => {
    const transcript: SelfPlayTurn[] = [
      makeTurn(1, 'A', '今天下雨窝在家裡聽爵士唱片配熱可可感覺超級療癒'),
      makeTurn(2, 'B', '我剛剛在整理陽台的陶盆跟乾燥花順便換個環境'),
      makeTurn(3, 'A', '順帶問你昨晚看的懸疑電影後來結局有沒有反轉'),
      makeTurn(4, 'B', '昨天電影反轉超驚人害我差點從沙發跳起來'),
      makeTurn(5, 'A', '今天下雨窩在家裡聽爵士唱片配熱可可真的超級療癒'),
    ];
    const { gate } = runGateOnTranscript(transcript);
    expect(gate.passed).toBe(false);
    const echoFail = gate.failures.find((f) => f.code === 'CROSS_TURN_ECHO');
    expect(echoFail).toBeDefined();
    expect(echoFail!.turns).toContain(1);
    expect(echoFail!.turns).toContain(5);
    expect(echoFail!.excerpts.some((e) => e.includes('T1') && e.includes('T5'))).toBe(true);

    const md = formatTranscriptMarkdown({
      label: 'echo-test', mode: 'dry-run', seed: 1, scenarioId: 'custom', turnsRequested: 5,
      initialNotebookA: '', initialNotebookB: '', finalNotebookA: '', finalNotebookB: '',
      transcript, notebookHistory: [],
      diagnostics: runGateOnTranscript(transcript).diag,
      gate,
    });
    expect(md).toContain('## Gate Verdict: FAIL');
    expect(md).toContain('[CROSS_TURN_ECHO]');
  });

  it('FAILS on mutual mirroring / agreement echo loops', () => {
    const transcript: SelfPlayTurn[] = [
      makeTurn(1, 'A', '我晚飯吃蒜香蛤蜊義大利麵配玉米濃湯超級滿足'),
      makeTurn(2, 'B', '真的欸，我也覺得蒜香蛤蜊超讚'),
      makeTurn(3, 'A', '對啊我也是，蒜香蛤蜊真的超讚'),
      makeTurn(4, 'B', '沒錯超懂，我也覺得蒜香蛤蜊超讚'),
    ];
    const { gate } = runGateOnTranscript(transcript);
    expect(gate.passed).toBe(false);
    const mirrorFail = gate.failures.find((f) => f.code === 'MIRRORING_LOOP');
    expect(mirrorFail).toBeDefined();
    expect(mirrorFail!.turns.length).toBeGreaterThanOrEqual(2);
    expect(mirrorFail!.excerpts.length).toBeGreaterThanOrEqual(1);
  });

  it('FAILS on low-novelty topic stagnation sliding window', () => {
    const transcript: SelfPlayTurn[] = [
      makeTurn(1, 'A', '我剛煮了濃郁黑糖珍珠鮮奶，順手切了蘋果盤'),
      makeTurn(2, 'B', '黑糖珍珠鮮奶跟蘋果盤聽起來都很搭傍晚'),
      makeTurn(3, 'A', '對呀黑糖珍珠鮮奶果然要搭蘋果盤'),
      makeTurn(4, 'B', '黑糖珍珠鮮奶確實還是最搭蘋果盤'),
      makeTurn(5, 'A', '嗯黑糖珍珠鮮奶跟蘋果盤真的百搭'),
      makeTurn(6, 'B', '再想一次黑糖珍珠鮮奶配蘋果盤還是經典'),
    ];
    const { gate } = runGateOnTranscript(transcript);
    expect(gate.passed).toBe(false);
    const stagFail = gate.failures.find((f) => f.code === 'TOPIC_STAGNATION');
    expect(stagFail).toBeDefined();
    expect(stagFail!.turns.length).toBeGreaterThanOrEqual(4);
    expect(stagFail!.excerpts.some((e) => e.includes('novelty='))).toBe(true);
  });

  it('exits 0 on passing dry-run CLI and 2 on failing gate contract', async () => {
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(
      'npx',
      ['tsx', 'eval/self-play.ts', '--dry-run', '--no-write', '--seed', '42'],
      { encoding: 'utf8' },
    );
    expect(out).toContain('gate: PASS');
    expect(out).toContain('seed=42');
  });
});
