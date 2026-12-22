import type {
  ChatTurn,
  CompanionEngineFactory,
  LlmMessage,
  LlmRoleConfig,
  TurnTrace,
} from '../src/core/types.js';
import { chatCompletion } from './openai-compat.js';
import type { GoldenScenario } from './rubric.js';

export interface ScenarioRunResult {
  scenarioId: string;
  transcript: ChatTurn[];
  traces: TurnTrace[];
  notebookBefore: string;
  notebookMid?: string;
  notebookAfter: string;
}

export type SimUserResponder = (
  scenario: GoldenScenario,
  transcript: ChatTurn[],
  turnNumber: number,
) => Promise<string>;

export function createLlmSimUserResponder(simUserConfig: LlmRoleConfig): SimUserResponder {
  return async (scenario, transcript, turnNumber) => {
    const historyText = transcript
      .map((t) => `${t.role === 'user' ? '你' : '對方'}：${t.content}`)
      .join('\n');

    const messages: LlmMessage[] = [
      {
        role: 'system',
        content: [
          '你在進行一場台灣日常聊天實測，請完全入戲扮演以下角色。',
          `情境目標：${scenario.goal}`,
          `你的設定：${scenario.simUserPersona}`,
          '只輸出你下一句要發給對方的訊息（繁體中文、自然口語、不要加引號或解釋）。',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `目前已進行對話：\n${historyText}\n\n現在是第 ${turnNumber}/${scenario.turns} 輪，請回一句最自然的台灣日常訊息。`,
      },
    ];
    return chatCompletion(simUserConfig, messages);
  };
}

/**
 * Runs a full multi-turn scenario against a companion engine factory.
 * Captures every TurnTrace plus before/mid/after living-notebook snapshots.
 */
export async function runScenarioSession(
  scenario: GoldenScenario,
  engineFactory: CompanionEngineFactory,
  simUserResponder: SimUserResponder,
  chatConfig?: Partial<LlmRoleConfig>,
): Promise<ScenarioRunResult> {
  const session = engineFactory({
    initialNotebook: scenario.initialNotebook,
    llmConfig: chatConfig,
  });

  const notebookBefore = session.getNotebook();
  let notebookMid: string | undefined;
  const transcript: ChatTurn[] = [];
  const traces: TurnTrace[] = [];

  for (let turn = 1; turn <= scenario.turns; turn += 1) {
    const userMessage =
      turn === 1
        ? scenario.openingUserMessage
        : await simUserResponder(scenario, transcript, turn);

    transcript.push({
      role: 'user',
      content: userMessage,
      timestamp: new Date().toISOString(),
    });

    const { reply, trace } = await session.reply(userMessage);
    traces.push(trace);
    transcript.push({
      role: 'assistant',
      content: reply,
      timestamp: new Date().toISOString(),
    });

    if (scenario.midSessionTriggerTurn && turn === scenario.midSessionTriggerTurn) {
      await session.flushNotebook();
      notebookMid = session.getNotebook();
    }
  }

  await session.flushNotebook();
  const notebookAfter = session.getNotebook();

  return {
    scenarioId: scenario.id,
    transcript,
    traces,
    notebookBefore,
    notebookMid,
    notebookAfter,
  };
}
