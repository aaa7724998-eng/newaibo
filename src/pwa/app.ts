import { createCompanionEngine } from '../core/chat.js';
import { callChatCompletion, DEFAULT_BASE_URL, DEFAULT_CHAT_MODEL } from '../core/llm.js';
import { DEFAULT_NOTEBOOK } from '../core/notebook.js';
import type { ChatTurn, CompanionSession, NotebookDiff, TurnTrace } from '../core/types.js';
import {
  exportBackupJson,
  loadHistory,
  loadLastDiff,
  loadLastTrace,
  loadNotebook,
  loadSettings,
  parseBackupJson,
  saveHistory,
  saveLastDiff,
  saveLastTrace,
  saveNotebook,
  saveSettings,
  type PwaSettings,
  type ReasoningEffort,
} from './storage.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const layoutEl = $('layout');
const messagesEl = $('messages');
const composerEl = $<HTMLFormElement>('composer');
const inputEl = $<HTMLTextAreaElement>('input');
const sendBtn = $<HTMLButtonElement>('btnSend');
const statusDot = $('statusDot');
const modelBadge = $('modelBadge');
const settingsModal = $('settingsModal');
const apiKeyInput = $<HTMLInputElement>('cfgApiKey');
const baseUrlInput = $<HTMLInputElement>('cfgBaseUrl');
const modelInput = $<HTMLInputElement>('cfgModel');
const effortSelect = $<HTMLSelectElement>('cfgEffort');
const toggleKeyBtn = $<HTMLButtonElement>('btnToggleKey');
const testConnBtn = $<HTMLButtonElement>('btnTestConn');
const testResultEl = $('testResult');
const importFileInput = $<HTMLInputElement>('importFile');
const toastEl = $('toast');

const storage = window.localStorage;
let settings: PwaSettings = loadSettings(storage);
let history: ChatTurn[] = loadHistory(storage);
let lastTrace: TurnTrace | null = loadLastTrace(storage);
let lastDiff: NotebookDiff | null = loadLastDiff(storage);
let session: CompanionSession = createSession(loadNotebook(storage));
let busy = false;
let toastTimer: number | null = null;
const initialHasHistory = history.length > 0;

function createSession(initialNotebook: string): CompanionSession {
  return createCompanionEngine({
    initialNotebook,
    llmConfig: {
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
      reasoningEffort: settings.reasoningEffort,
    },
  });
}

function showToast(text: string, isError = false): void {
  toastEl.textContent = text;
  toastEl.className = isError ? 'toast show error' : 'toast show';
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.className = 'toast';
  }, 2800);
}

function updateHeaderStatus(): void {
  const ready = settings.apiKey.trim().length > 0;
  statusDot.className = ready ? 'dot ready' : 'dot missing';
  statusDot.title = ready ? '已設定 API Key' : '尚未設定 API Key';
  modelBadge.textContent = settings.model || DEFAULT_CHAT_MODEL;
}

function renderHistory(showResumeDivider: boolean, typing = false): void {
  messagesEl.innerHTML = '';
  if (history.length === 0 && !typing) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = settings.apiKey
      ? '隨便丟一句話給 Aibo 吧。<br/><span>右上方可開啟 X-Ray 即時透視 Prompt 與活筆記本變化。</span>'
      : '先點右上角「設定」填入你的 Gemini API Key，<br/><span>金鑰只會保存在這支手機的瀏覽器裡。</span>';
    messagesEl.appendChild(empty);
    return;
  }

  for (const turn of history) {
    const div = document.createElement('div');
    div.className = `bubble ${turn.role}`;
    div.textContent = turn.content;
    messagesEl.appendChild(div);
  }

  if (showResumeDivider && history.length > 0) {
    const divider = document.createElement('div');
    divider.className = 'resume-divider';
    divider.textContent = '以上為先前本機紀錄 · Aibo 仍保有這份活筆記本印象';
    messagesEl.appendChild(divider);
  }

  if (typing) {
    const dotWrap = document.createElement('div');
    dotWrap.className = 'bubble assistant typing';
    dotWrap.setAttribute('aria-label', 'Aibo 正在輸入');
    dotWrap.innerHTML = '<span></span><span></span><span></span>';
    messagesEl.appendChild(dotWrap);
  }

  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderXray(): void {
  const nb = session.getNotebook();
  $('mModel').textContent = lastTrace?.model || settings.model;
  $('mLatency').textContent = lastTrace ? `${lastTrace.latencyMs} ms` : '—';

  const sysEl = $('mSysChars');
  const sysLen = lastTrace?.systemPromptChars ?? 0;
  sysEl.textContent = `${sysLen} / 1200`;
  sysEl.className = sysLen <= 1200 ? 'val ok' : 'val warn';

  const nbEl = $('mNbChars');
  nbEl.textContent = `${nb.length} / 450`;
  nbEl.className = nb.length <= 450 ? 'val ok' : 'val warn';

  $('xNotebook').textContent = nb || '（空）';
  $('xDiffBefore').textContent = lastDiff?.before || '尚無更新';
  $('xDiffAfter').textContent = lastDiff?.after || '尚無更新';
  $('xSystemPrompt').textContent = lastTrace?.systemPrompt || '送出訊息後顯示';
  $('xMessages').textContent = lastTrace ? JSON.stringify(lastTrace.messages, null, 2) : '[]';
}

function openSettings(): void {
  apiKeyInput.value = settings.apiKey;
  baseUrlInput.value = settings.baseUrl;
  modelInput.value = settings.model;
  effortSelect.value = settings.reasoningEffort;
  testResultEl.textContent = '';
  testResultEl.className = 'test-result';
  settingsModal.classList.add('open');
}

function closeSettings(): void {
  settingsModal.classList.remove('open');
}

function setXrayOpen(open: boolean): void {
  layoutEl.classList.toggle('xray-open', open);
  $('btnToggleXray').textContent = open ? '關閉 X-Ray' : 'X-Ray';
}

async function handleSend(): Promise<void> {
  if (busy) return;
  const text = inputEl.value.trim();
  if (!text) return;

  if (!settings.apiKey.trim()) {
    openSettings();
    showToast('請先填入 API Key', true);
    return;
  }

  busy = true;
  sendBtn.disabled = true;
  inputEl.value = '';
  autoResizeInput();

  history.push({ role: 'user', content: text, timestamp: new Date().toISOString() });
  saveHistory(storage, history);
  renderHistory(false, true);

  try {
    const result = await session.reply(text);
    history.push({
      role: 'assistant',
      content: result.reply,
      timestamp: new Date().toISOString(),
    });
    lastTrace = result.trace;
    if (result.trace.notebookDiff.updated) {
      lastDiff = result.trace.notebookDiff;
      saveLastDiff(storage, lastDiff);
    }
    saveHistory(storage, history);
    saveNotebook(storage, session.getNotebook());
    saveLastTrace(storage, lastTrace);
    renderHistory(false, false);
    renderXray();
  } catch (err) {
    history.pop();
    saveHistory(storage, history);
    inputEl.value = text;
    autoResizeInput();
    renderHistory(false, false);
    const msg = err instanceof Error ? err.message : String(err);
    showToast(`傳送失敗：${msg.slice(0, 90)}`, true);
  } finally {
    busy = false;
    sendBtn.disabled = false;
    inputEl.focus();
  }
}

async function handleFlush(silent = false): Promise<void> {
  if (!settings.apiKey.trim()) {
    if (!silent) openSettings();
    return;
  }
  const btn = $<HTMLButtonElement>('btnFlush');
  btn.disabled = true;
  try {
    const diff = await session.flushNotebook();
    lastDiff = diff;
    saveNotebook(storage, session.getNotebook());
    saveLastDiff(storage, diff);
    renderXray();
    if (!silent) {
      showToast(diff.updated ? '活筆記本已更新並存檔' : '活筆記本目前無須更新');
    }
  } catch (err) {
    if (!silent) {
      showToast(`整理失敗：${err instanceof Error ? err.message : String(err)}`, true);
    }
  } finally {
    btn.disabled = false;
  }
}

function handleExport(): void {
  const json = exportBackupJson({ notebook: session.getNotebook(), history });
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `newaibo-backup-${stamp}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('已匯出備份（不含 API Key）');
}

async function handleImport(file: File): Promise<void> {
  try {
    const raw = await file.text();
    const parsed = parseBackupJson(raw);
    history = parsed.history;
    session = createSession(parsed.notebook);
    lastTrace = null;
    lastDiff = null;
    saveNotebook(storage, parsed.notebook);
    saveHistory(storage, history);
    saveLastTrace(storage, null);
    saveLastDiff(storage, null);
    renderHistory(history.length > 0, false);
    renderXray();
    showToast(`已匯入筆記本（${parsed.notebook.length} 字）與 ${history.length} 則訊息`);
  } catch (err) {
    showToast(`匯入失敗：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function autoResizeInput(): void {
  inputEl.style.height = 'auto';
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 120)}px`;
}

// Event bindings
composerEl.addEventListener('submit', (e) => {
  e.preventDefault();
  void handleSend();
});

inputEl.addEventListener('input', autoResizeInput);
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void handleSend();
  }
});

$('btnToggleXray').addEventListener('click', () => {
  setXrayOpen(!layoutEl.classList.contains('xray-open'));
});
$('btnCloseXray').addEventListener('click', () => setXrayOpen(false));
$('btnOpenSettings').addEventListener('click', openSettings);
$('btnCloseSettings').addEventListener('click', closeSettings);
settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) closeSettings();
});

toggleKeyBtn.addEventListener('click', () => {
  const show = apiKeyInput.type === 'password';
  apiKeyInput.type = show ? 'text' : 'password';
  toggleKeyBtn.textContent = show ? '隱藏' : '顯示';
});

$('settingsForm').addEventListener('submit', (e) => {
  e.preventDefault();
  settings = {
    apiKey: apiKeyInput.value.trim(),
    baseUrl: baseUrlInput.value.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL,
    model: modelInput.value.trim() || DEFAULT_CHAT_MODEL,
    reasoningEffort: (effortSelect.value as ReasoningEffort) || 'none',
  };
  saveSettings(storage, settings);
  session = createSession(session.getNotebook());
  updateHeaderStatus();
  renderHistory(false, false);
  renderXray();
  closeSettings();
  showToast('設定已儲存於此裝置瀏覽器');
});

testConnBtn.addEventListener('click', async () => {
  const apiKey = apiKeyInput.value.trim();
  const baseUrl = baseUrlInput.value.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
  const model = modelInput.value.trim() || DEFAULT_CHAT_MODEL;
  const reasoningEffort = (effortSelect.value as ReasoningEffort) || 'none';
  if (!apiKey) {
    testResultEl.textContent = '請先貼上 API Key';
    testResultEl.className = 'test-result err';
    return;
  }
  testConnBtn.disabled = true;
  testResultEl.textContent = '連線測試中…';
  testResultEl.className = 'test-result';
  const t0 = Date.now();
  try {
    const reply = await callChatCompletion(
      { apiKey, baseUrl, model, temperature: 0.2, reasoningEffort },
      [{ role: 'user', content: '回一個字：好' }],
      { maxRetries: 1, timeoutMs: 20_000 },
    );
    testResultEl.textContent = `連線成功（${Date.now() - t0} ms）· 回覆：${reply.slice(0, 20)}`;
    testResultEl.className = 'test-result ok';
  } catch (err) {
    testResultEl.textContent = `連線失敗：${err instanceof Error ? err.message : String(err)}`;
    testResultEl.className = 'test-result err';
  } finally {
    testConnBtn.disabled = false;
  }
});

$('btnFlush').addEventListener('click', () => void handleFlush(false));
$('btnResetChat').addEventListener('click', () => {
  if (history.length > 0 && !window.confirm('重開對話畫面？（活筆記本印象會保留）')) return;
  history = [];
  lastTrace = null;
  session = createSession(session.getNotebook());
  saveHistory(storage, history);
  saveLastTrace(storage, null);
  renderHistory(false, false);
  renderXray();
  showToast('已重開對話，活筆記本保留');
});

$('btnResetNotebook').addEventListener('click', () => {
  if (!window.confirm('確定要把活筆記本清空重來嗎？此動作無法復原。')) return;
  session = createSession(DEFAULT_NOTEBOOK);
  lastDiff = null;
  saveNotebook(storage, DEFAULT_NOTEBOOK);
  saveLastDiff(storage, null);
  renderXray();
  showToast('已重設活筆記本');
});

$('btnExport').addEventListener('click', handleExport);
$('btnImport').addEventListener('click', () => importFileInput.click());
importFileInput.addEventListener('change', () => {
  const file = importFileInput.files?.[0];
  importFileInput.value = '';
  if (file) void handleImport(file);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && history.length > 0 && settings.apiKey) {
    void handleFlush(true);
  }
});

// Register minimal same-origin static shell Service Worker with automatic update reload
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  if (hadController) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    });
  }
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .catch(() => {});
  });
}

// Initial render
updateHeaderStatus();
renderHistory(initialHasHistory, false);
renderXray();
if (window.innerWidth >= 960) {
  setXrayOpen(true);
}
if (!settings.apiKey) {
  openSettings();
}
