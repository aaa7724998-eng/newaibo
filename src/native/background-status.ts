export interface BackgroundStatus {
  enabled: boolean;
  lastRunAt: number;
  lastSkipReason: string;
  pendingCount: number;
}

const SKIP_REASONS: Record<string, string> = {
  disabled: '主動發話是關閉的',
  'no-api-key': '還沒有 API Key',
  'system-dnd': '手機開著勿擾',
  'calendar-busy': '行事曆顯示你在忙',
  'quiet-hours': '在免打擾時段',
  'unanswered-streak': '已經傳了幾則，在等你回',
  cooldown: '離上一則還不夠久，先不吵你',
  'not-idle-yet': '你們才剛聊完不久',
  'nothing-on-mind': '心裡沒有特別惦記的事，先不吵你',
  'stale-slot': '這個時間不適合打擾',
  'llm-error': '連不上 AI，沒寫成',
  silent: '她想了想，決定先安靜',
  'empty-reply': 'AI 沒有寫出內容',
};
const OVERDUE_MS = 2 * 3_600_000;

/** One plain sentence: when the phone last woke her in the background, and what came of it. */
export function describeBackgroundRun(status: BackgroundStatus | null, now: number): string {
  if (!status) return '';
  if (!status.enabled) return `背景：${SKIP_REASONS.disabled}。`;
  if (!status.lastRunAt) return '背景：手機還沒有叫醒過她。請先確認「電池無限制」和「自啟動」。';
  const d = new Date(status.lastRunAt);
  const at = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const result = status.lastSkipReason
    ? `沒有傳訊息：${SKIP_REASONS[status.lastSkipReason] ?? status.lastSkipReason}`
    : '她傳了訊息給你';
  const overdue = now - status.lastRunAt > OVERDUE_MS ? '已經超過兩小時沒被叫醒，可能是手機省電或沒有網路。' : '';
  return `背景上次檢查 ${at}，${result}。${overdue}`;
}
