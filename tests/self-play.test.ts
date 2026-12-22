import { describe, expect, it } from 'vitest';
import {
  OTHER_SECTION_HEADER,
  SELF_SECTION_HEADER,
  buildSeededNotebook,
  formatTranscriptMarkdown,
  runSelfPlay,
  type SelfPlaySessionFactory,
} from '../eval/self-play.js';
import { DEFAULT_NOTEBOOK, NOTEBOOK_MAX_CHARS } from '../src/core/notebook.js';
import { SYSTEM_PROMPT_MAX_CHARS } from '../src/core/prompt.js';
import type { LlmMessage } from '../src/core/types.js';

describe('eval/self-play buildSeededNotebook', () => {
  it('seeds legacy 3-section notebook while keeping stranger impression', () => {
    const legacy = [
      '## 對這人的印象',
      '舊印象',
      '',
      '## 最近發生的事',
      '暫時沒有',
      '',
      '## 記在心裡的小事',
      '邊聊邊記',
    ].join('\n');

    const seeded = buildSeededNotebook(legacy, '剛泡完熱玄米茶');
    expect(seeded).toContain('剛認識對方');
    expect(seeded).toContain('剛泡完熱玄米茶');
    expect(seeded).not.toContain('舊印象');
    expect(seeded.length).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);
  });

  it('seeds dual-subject notebook in Self section while keeping Other at Day 0', () => {
    const dual = [
      SELF_SECTION_HEADER,
      '預設自我',
      '',
      OTHER_SECTION_HEADER,
      '舊的對方資料',
    ].join('\n');

    const seeded = buildSeededNotebook(dual, '剛聽完一首獨立樂團歌');
    expect(seeded).toContain(SELF_SECTION_HEADER);
    expect(seeded).toContain('剛聽完一首獨立樂團歌');
    expect(seeded).toContain(OTHER_SECTION_HEADER);
    expect(seeded).toContain('剛認識對方');
    expect(seeded).not.toContain('舊的對方資料');
    expect(seeded.length).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);
  });
});

describe('eval/self-play runSelfPlay', () => {
  it('runs 16-turn dry-run with cold perturbation, idle fallback, and notebook evolution', async () => {
    const report = await runSelfPlay({
      turns: 16,
      dryRun: true,
      coldTurn: 6,
      coldCount: 2,
      idleTurn: 12,
      refineInterval: 3,
      baseNotebook: DEFAULT_NOTEBOOK,
    });

    expect(report.transcript).toHaveLength(16);
    expect(report.diagnostics.coherenceAndAmnesia.withinSystemPromptBudget).toBe(true);
    expect(report.diagnostics.coherenceAndAmnesia.maxSystemPromptChars).toBeLessThanOrEqual(
      SYSTEM_PROMPT_MAX_CHARS,
    );

    const coldTurns = report.transcript.filter((t) => t.perturbation === 'cold-dismissive');
    expect(coldTurns.map((t) => t.turn)).toEqual([6, 8]);
    expect(report.diagnostics.topicPacing.disengagementResponses).toHaveLength(2);
    expect(
      report.diagnostics.topicPacing.disengagementResponses.every((r) => r.graceful),
    ).toBe(true);

    const idleTurn = report.transcript.find((t) => t.perturbation === 'idle-gap');
    expect(idleTurn?.turn).toBe(12);
    expect(idleTurn?.agent).toBe('A');
    expect(report.diagnostics.idleGapInitiation.idleApiSupported).toBe(false);
    expect(report.diagnostics.idleGapInitiation.nonAbrupt).toBe(true);

    expect(report.diagnostics.dualSubjectMemoryEvolution.A.withinBudget).toBe(true);
    expect(report.diagnostics.dualSubjectMemoryEvolution.B.withinBudget).toBe(true);
    expect(report.diagnostics.dualSubjectMemoryEvolution.A.rewriteCount).toBeGreaterThanOrEqual(1);
    expect(report.diagnostics.dualSubjectMemoryEvolution.B.rewriteCount).toBeGreaterThanOrEqual(1);
    expect(report.diagnostics.dualSubjectMemoryEvolution.A.hasSelfSection).toBe(true);
    expect(report.diagnostics.dualSubjectMemoryEvolution.A.hasOtherSection).toBe(true);

    const md = formatTranscriptMarkdown(report);
    expect(md).toContain('## Transcript');
    expect(md).toContain('cold-dismissive');
    expect(md).toContain('idle-gap');
    expect(md).toContain('## Notebook Evolution Diffs');
  });

  it('uses session.initiateFromIdle when supported by the companion session', async () => {
    let idleCalled = false;
    const factory: SelfPlaySessionFactory = ({ agent, initialNotebook }) => {
      let nb = initialNotebook;
      let turnIndex = 0;
      const makeTrace = (reply: string, messages: LlmMessage[]) => ({
        turnIndex,
        systemPrompt: `stub-${agent}`,
        systemPromptChars: 6,
        messages,
        notebookBefore: nb,
        notebookAfter: nb,
        notebookDiff: { before: nb, after: nb, updated: false },
        reply,
        latencyMs: 1,
        model: 'stub',
      });
      return {
        async reply(msg) {
          turnIndex += 1;
          const text = `${agent}-r${turnIndex}-${msg.slice(0, 4)}`;
          return { reply: text, trace: makeTrace(text, [{ role: 'user', content: msg }]) };
        },
        async initiateFromIdle(opts) {
          idleCalled = true;
          turnIndex += 1;
          const text = `安靜${opts?.idleMinutes ?? 0}分鐘了，我剛喝完茶想到你。`;
          return { reply: text, trace: makeTrace(text, [{ role: 'user', content: 'idle' }]) };
        },
        getNotebook() {
          return nb;
        },
        async flushNotebook() {
          const before = nb;
          nb = `${SELF_SECTION_HEADER}\n剛喝茶\n\n${OTHER_SECTION_HEADER}\n初識`;
          return { before, after: nb, updated: before !== nb, reason: 'stub-flush' };
        },
      };
    };

    const report = await runSelfPlay({
      turns: 10,
      coldTurn: 4,
      coldCount: 2,
      idleTurn: 8,
      idleMinutes: 90,
      sessionFactory: factory,
    });

    expect(idleCalled).toBe(true);
    expect(report.diagnostics.idleGapInitiation.idleApiSupported).toBe(true);
    expect(report.diagnostics.idleGapInitiation.initiatedText).toContain('90分鐘');
    expect(report.diagnostics.idleGapInitiation.referencesSelfOrMemory).toBe(true);
  });
});
