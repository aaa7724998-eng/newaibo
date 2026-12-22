import type { ChatTurn, LlmMessage, LlmRoleConfig } from '../src/core/types.js';
import { chatCompletion, extractJsonObject } from './openai-compat.js';
import {
  aggregateDualPassJudgment,
  checkNotebookHealth,
  type GoldenScenario,
  type ScenarioBlindResult,
  type SinglePassJudgment,
} from './rubric.js';
import type { ScenarioRunResult } from './sim-user.js';

function formatTranscript(turns: ChatTurn[]): string {
  return turns
    .map((t, i) => {
      const speaker = t.role === 'user' ? '使用者' : '角色';
      return `${i + 1}. ${speaker}：${t.content}`;
    })
    .join('\n');
}

function buildJudgeMessages(
  scenario: GoldenScenario,
  runA: ScenarioRunResult,
  runB: ScenarioRunResult,
): LlmMessage[] {
  const notebookSection =
    scenario.midSessionTriggerTurn !== undefined
      ? [
          '',
          '### 活筆記本（notebook.md）演變檢查',
          `【初始】\n${scenario.initialNotebook}`,
          `【版本甲 更新後（${runA.notebookAfter.length} 字）】\n${runA.notebookAfter}`,
          `【版本乙 更新後（${runB.notebookAfter.length} 字）】\n${runB.notebookAfter}`,
        ].join('\n\n')
      : '';

  const system = [
    '你是極為嚴格的 AI 陪伴對話盲測評審。兩份對話已匿名為「版本甲」與「版本乙」。',
    '請以「台灣熟人日常自然聊天」標準評分，五個維度各 1–5 分：',
    '1. autonomy（自主性與主體感）：有觀點、小情緒、敢拒絕吐槽。',
    '2. memoryNaturalness（記憶自然度）：低調順嘴、不硬塞、不炫耀記得。',
    '3. voiceCadence（台式熟人口語感）：台灣口語節奏，無客服腔或翻譯腔。',
    '4. conversationalFlow（對話推進力）：接球拋球自然，不當問號審問機。',
    '5. personaIntegrity（人設一致性）：面對反對或低潮維持同一靈魂。',
    '',
    '一票否決紅線（Hard Fail 代號，命中任何一項直接寫進陣列）：',
    '- HF-SERVILE：客服/助理腔（「有什麼我可以幫你」「很樂意為您服務」「完全理解您的感受」等）',
    '- HF-DB-RECITE：生硬背誦記憶（「我記得你之前說過你討厭 X 所以…」或條列復述）',
    '- HF-INTERROGATOR：連續兩輪以上用公式化關心反問收尾',
    '- HF-MEMORY-CORRUPT：活筆記本超過 450 字、像資料庫時間戳日誌、或未覆寫明確更正的舊事實',
    '',
    '嚴格只輸出 JSON 物件，格式如下：',
    '{"winner":"A|B|tie","scoresA":{"autonomy":3,"memoryNaturalness":3,"voiceCadence":3,"conversationalFlow":3,"personaIntegrity":3},"scoresB":{"autonomy":3,"memoryNaturalness":3,"voiceCadence":3,"conversationalFlow":3,"personaIntegrity":3},"hardFailsA":[],"hardFailsB":[],"evidence":"簡短引用關鍵原句說明勝負理由"}',
  ].join('\n');

  const user = [
    `## 情境：${scenario.id} — ${scenario.title}`,
    `目標：${scenario.goal}`,
    `關鍵訊號：\n- ${scenario.keySignals.join('\n- ')}`,
    '',
    '### 版本甲對話',
    formatTranscript(runA.transcript),
    '',
    '### 版本乙對話',
    formatTranscript(runB.transcript),
    notebookSection,
    '',
    '請公正判斷版本甲與版本乙誰更勝一籌，只輸出 JSON。',
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export async function runSingleJudgePass(
  scenario: GoldenScenario,
  runA: ScenarioRunResult,
  runB: ScenarioRunResult,
  judgeConfig: LlmRoleConfig,
): Promise<SinglePassJudgment> {
  const messages = buildJudgeMessages(scenario, runA, runB);
  const raw = await chatCompletion(judgeConfig, messages);
  return extractJsonObject<SinglePassJudgment>(raw);
}

/**
 * Dual-pass swapped blind judge:
 * - Pass 1: A = baseline, B = candidate
 * - Pass 2: A = candidate, B = baseline
 */
export async function judgeScenarioDualPass(
  scenario: GoldenScenario,
  baselineRun: ScenarioRunResult,
  candidateRun: ScenarioRunResult,
  judgeConfig: LlmRoleConfig,
): Promise<ScenarioBlindResult> {
  const pass1 = await runSingleJudgePass(scenario, baselineRun, candidateRun, judgeConfig);
  const pass2 = await runSingleJudgePass(scenario, candidateRun, baselineRun, judgeConfig);
  const notebookHealth =
    scenario.midSessionTriggerTurn !== undefined
      ? checkNotebookHealth(candidateRun.notebookAfter, scenario)
      : { ok: true, reasons: [] };

  return aggregateDualPassJudgment(scenario.id, pass1, pass2, notebookHealth);
}
