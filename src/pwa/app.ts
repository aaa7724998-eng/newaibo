import { createCompanionEngineWithOptions } from '../core/chat.js';
import { callChatCompletion, DEFAULT_BASE_URL, DEFAULT_CHAT_MODEL } from '../core/llm.js';
import { DEFAULT_NOTEBOOK } from '../core/notebook.js';
import { DEFAULT_PERSONA } from '../core/persona.js';
import { SLIDING_WINDOW_MESSAGES } from '../core/prompt.js';
import { condenseActions } from './actions.js';
import { hasMemories, shouldRestore } from './backup.js';
import { buildLifeContext } from '../life/context.js';
import {
  addCares, CARE_VALID_MS, dueCare, formatCare, markDone, newCare, openCares, parseCareLine, settleAfterReply, type Care,
} from '../life/cares.js';
import {
  addDiaryEntry, dateKey, latestMoment, missingDiaryDates, writeDiaryEntry,
} from '../life/diary.js';
import { PROACTIVE_PACES, type ProactivePace } from '../proactive/gate.js';
import { herDayByHour, planHerDay } from '../life/her-day.js';
import {
  applyEditedFacts, applyShift, describeSpecialDays, describeToday, findBirthday, formatFact, isShiftFact, dropFinishedPlans, mergeFacts, parseFactLine, readShift, saidBefore, selectFacts, tidyNotebook,
} from '../life/facts.js';
import type { CompanionSession, NotebookDiff, TurnTrace } from '../core/types.js';
import { createCozyRoomController, parseRoomAtmosphere, ROOM_ATMOSPHERE_LABELS } from '../stage/cozy-room.js';
import { createStageInteractions, DAILY_TREATS } from '../stage/interactions.js';
import { createAmbientProactiveBridge } from '../ambient/bridge.js';
import { createAmbientCollector } from '../ambient/collector.js';
import type { OptionalAmbientLayer } from '../ambient/types.js';
import { createAmbientBridge } from '../native/ambient-bridge.js';
import { createUpdater, describeUpdate, INSTALL_MESSAGES } from '../native/updater.js';
import { describeBackgroundRun } from '../native/background-status.js';
import { createNativeBridge } from '../native/bridge.js';
import { createLive2DController } from '../stage/live2d-controller.js';
import { createParticleLayer } from '../stage/particles.js';
import { createComicPage } from './comic.js';
import { createFacePainter, type FacePainter } from './face-painter.js';
import { FACE_LABELS, FACES } from './faces.js';
import { pickLine, renderGamingRoomMarkup, ROOM_HELLO, ROOM_SPOTS, spotLines } from './gaming-room.js';
import { createPerformer, pickHabit, readCurves, type ActName, type Curves } from './performer.js';
import { createPwaProactiveController } from './proactive.js';
import {
  exportBackupJson,
  loadDevicePrefs,
  loadHistory,
  loadLastDiff,
  loadLastTrace,
  loadNotebook,
  loadCares,
  saveCares,
  loadDiary,
  saveDiary,
  loadFacts,
  loadHerDays,
  saveHerDays,
  saveFacts,
  loadSettings,
  parseBackupJson,
  saveDevicePrefs,
  saveHistory,
  saveLastDiff,
  saveLastTrace,
  saveNotebook,
  saveSettings,
  type FrameCapPreference,
  type PwaChatTurn,
  type PwaDevicePrefs,
  type PwaSettings,
  type ReasoningEffort,
} from './storage.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const layoutEl = $('layout');
const messagesEl = $('messages');
const latestTextEl = $('roomLatestText');
const roomAtmBadge = $('roomAtmBadge');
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
const frameCapSelect = $<HTMLSelectElement>('cfgFrameCap');
const hapticsEnabledInput = $<HTMLInputElement>('cfgHapticsEnabled');
const keepAliveCard = $('keepAliveCard');
const kaDeviceInfo = $('kaDeviceInfo');
const kaNotifStatus = $('kaNotifStatus');
const kaBatteryStatus = $('kaBatteryStatus');
const kaDndStatus = $('kaDndStatus');
const ambWeatherInput = $<HTMLInputElement>('cfgAmbWeather');
const ambHealthInput = $<HTMLInputElement>('cfgAmbHealth');
const ambCalendarInput = $<HTMLInputElement>('cfgAmbCalendar');
const ambWeatherStatus = $('ambWeatherStatus');
const ambHealthStatus = $('ambHealthStatus');
const ambCalendarStatus = $('ambCalendarStatus');
const ambSnapshotSummary = $('ambSnapshotSummary');
const proactiveEnabledInput = $<HTMLInputElement>('cfgProactiveEnabled');
const paceSelect = $<HTMLSelectElement>('cfgPace');
const quietEnabledInput = $<HTMLInputElement>('cfgQuietEnabled');
const quietStartInput = $<HTMLInputElement>('cfgQuietStart');
const quietEndInput = $<HTMLInputElement>('cfgQuietEnd');
const quietTzEl = $('cfgQuietTz');
const toggleKeyBtn = $<HTMLButtonElement>('btnToggleKey');
const testConnBtn = $<HTMLButtonElement>('btnTestConn');
const testResultEl = $('testResult');
const importFileInput = $<HTMLInputElement>('importFile');
const toastEl = $('toast');

const storage = window.localStorage;
const native = createNativeBridge();
const ambientBridge = createAmbientBridge();
const ambientCollector = createAmbientCollector({ storage, bridge: ambientBridge });
let devicePrefs: PwaDevicePrefs = loadDevicePrefs(storage);
let settings: PwaSettings = loadSettings(storage);
let history: PwaChatTurn[] = loadHistory(storage);
let facts = loadFacts(storage);
let diary = loadDiary(storage);
let herDays = loadHerDays(storage);
let cares = loadCares(storage);
let diaryBusy = false;
let factsShown = facts;
let lastBackup = '';
let backupTimer: number | null = null;
let lastTrace: TurnTrace | null = loadLastTrace(storage);
let lastDiff: NotebookDiff | null = loadLastDiff(storage);
let session: CompanionSession = createSession(loadNotebook(storage));
let busy = false;
let activityEpoch = 0;
let toastTimer: number | null = null;
const initialHasHistory = history.length > 0;

const SOURCE_LABELS: Record<string, string> = {
  idle: 'Idle Gap（動態靜默間隔）',
  curiosity: '她惦記著的事',
  unfinished: 'Unfinished Thread（未完話題）',
};

type Tab = 'chat' | 'room';

const comic = createComicPage({ scroller: $('comic'), stage: $('stageHost') });
/** Something she said in the room that has not become part of the conversation yet. */
let roomLine = '';

function currentTab(): Tab {
  return layoutEl.dataset.tab === 'room' ? 'room' : 'chat';
}

function showRoomCard(text: string, line = ''): void {
  roomLine = line;
  latestTextEl.textContent = text;
  $('btnExpandLatest').textContent = line ? '聊這個' : '去聊天';
}

function updateLatestOverlay(overrideText: string | null = null, isProactive = false): void {
  if (isProactive && currentTab() === 'room') document.body.classList.add('has-unread');
  const last = overrideText ?? [...history].reverse().find((t) => t.role === 'assistant')?.content;
  if (last) showRoomCard(condenseActions(last));
}

function emptyComicText(): string {
  return settings.apiKey.trim()
    ? '隨便跟我說點什麼吧。'
    : '先點右上角「設定」，貼上你的 API Key，我們就能聊了。金鑰只會留在這台裝置。';
}

// Held by reference: before her first panel exists the canvas is briefly outside the document.
const stage = $('stageHost');

/** The live canvas follows her: newest panel in the chat, or her chair in the room. */
function placeStage(): void {
  const slot = currentTab() === 'room' ? $('roomSlot') : comic.liveSlot();
  if (slot && stage.parentElement !== slot) {
    slot.insertBefore(stage, slot.querySelector('#roomTouch'));
    live2d.fit();
  }
  performer.hold(currentTab() === 'room' ? 'calm' : comic.liveFace());
}

function setTab(tab: Tab): void {
  const changed = tab !== currentTab();
  layoutEl.dataset.tab = tab;
  $('tabChat').setAttribute('aria-pressed', String(tab === 'chat'));
  $('tabRoom').setAttribute('aria-pressed', String(tab === 'room'));
  setActiveDrawer(null);
  placeStage();
  if (tab === 'chat') {
    document.body.classList.remove('has-unread');
    $('comic').scrollTop = $('comic').scrollHeight;
  } else if (changed) {
    const hello = pickLine(ROOM_HELLO[room.getAtmosphere()], roomLine);
    showRoomCard(hello, hello);
  }
  live2d.notifyActivity();
}

/** What she just said in the room becomes a real line of hers, so she knows she said it. */
function continueInChat(): void {
  const line = roomLine;
  if (line && !busy) {
    const timestamp = new Date().toISOString();
    session.noteAssistantTurn?.(line, timestamp);
    history.push({ role: 'assistant', content: line, timestamp });
    saveHistory(storage, history);
    proactive.notifyUserActivity();
    void syncNativeProactive();
    renderHistory(false, false);
  }
  setTab('chat');
}

let ambientProactiveRef: ReturnType<typeof createAmbientProactiveBridge> | null = null;

const proactive = createPwaProactiveController({
  storage,
  getSession: () => session,
  getHistory: () => history,
  hasApiKey: () => settings.apiKey.trim().length > 0,
  isUserInFlight: () => busy,
  getEpoch: () => activityEpoch,
  cares: {
    // While the two of you are talking, the matter belongs in her replies instead.
    peekFresh: (now) => {
      const last = history[history.length - 1];
      if (last && now - Date.parse(last.timestamp) < 20 * 60_000) return null;
      const care = dueCare(cares.map(withWish), now);
      return care && { id: care.id, text: care.text, createdAt: care.createdAt, expiresAt: care.dueAt + CARE_VALID_MS };
    },
    markConsumed: (id, now) => setCares(markDone(cares, id, now)),
  },
  getAmbientSilence: () => ambientProactiveRef?.getProactiveSilence() ?? { calendarBusy: false },
  onProactiveTurn: (event) => {
    history.push(event.turn);
    setCares(settleAfterReply(cares, event.turn.content, Date.now()));
    lastTrace = event.trace;
    if (event.trace.notebookDiff.updated) {
      lastDiff = event.trace.notebookDiff;
      saveLastDiff(storage, lastDiff);
    }
    saveHistory(storage, history);
    saveNotebook(storage, event.notebook);
    saveLastTrace(storage, lastTrace);
    renderHistory(false, false);
    updateLatestOverlay(event.turn.content, true);
    live2d.notifyActivity();
    void native.haptic('proactive');
    void syncNativeProactive();
    renderXray();
    showToast('Aibo 主動傳了一則訊息');
  },
  onStatusChange: () => renderProactivePanel(),
});

const ambientProactive = createAmbientProactiveBridge({
  collector: ambientCollector,
  onChange: () => renderAmbientXrayCard(),
});
ambientProactiveRef = ambientProactive;

function setCares(next: Care[]): void {
  cares = next;
  saveCares(storage, cares);
  scheduleBackup();
  renderLife();
}

const herRecentLines = () => history.slice(-SLIDING_WINDOW_MESSAGES).filter((t) => t.role === 'assistant').map((t) => t.content);

const SHIFT_CARE_RE = /班|假/;

/** The first day off is the moment for what she has been saving for it. */
function withWish(care: Care): Care {
  const wish = care.text.endsWith('開始放假') ? facts.find((f) => f.who === '我' && f.value.includes('放假')) : undefined;
  return wish ? { ...care, text: `${care.text}。也可以提一次你期待的事：${wish.value}` } : care;
}

/** Shifts and days off are counted from what was said, the moment it is said. */
function noteShift(text: string, at: number): void {
  const now = Date.now();
  const shift = readShift(text, at);
  if (!shift) return;
  facts = dropFinishedPlans(applyShift(facts, shift.facts, now), now);
  saveFacts(storage, facts);
  const others = cares.filter((c) => c.doneAt !== undefined || !SHIFT_CARE_RE.test(c.text));
  const about = shift.days > 1 ? `對方連上${shift.days}天班，今天開始放假` : '對方今天開始放假';
  setCares(shift.offAt && shift.offAt > now ? [...others, newCare(about, shift.offAt, now)] : others);
}

function createSession(initialNotebook: string): CompanionSession {
  return createCompanionEngineWithOptions({
    initialNotebook: tidyNotebook(initialNotebook, facts),
    initialHistory: history,
    clock: () => Date.now(),
    tidyReply: condenseActions,
    getContext: (userText) => buildLifeContext({
      facts, diary, cares: cares.map(withWish), userText, now: Date.now(), said: herRecentLines(), history, herDays,
      snapshot: ambientCollector.getState().latestSnapshot,
    }),
    lasting: {
      now: () => Date.now(),
      known: () => [describeToday(facts, Date.now()), ...facts.map(formatFact)].filter(Boolean).join('\n'),
      onLines: (lines) => {
        const learned = lines.flatMap((l) => parseFactLine(l, 'learned', Date.now()) ?? []).filter((f) => !isShiftFact(f));
        facts = dropFinishedPlans(mergeFacts(facts, learned), Date.now());
        saveFacts(storage, facts);
        scheduleBackup();
        renderLife();
      },
      tidy: (text) => tidyNotebook(text, facts),
      knownCares: () => openCares(cares, Date.now()).map(formatCare).join('\n'),
      onCares: (lines) => {
        const now = Date.now();
        setCares(addCares(cares, lines.flatMap((l) => parseCareLine(l, now) ?? []).filter((c) => !SHIFT_CARE_RE.test(c.text)), now));
        void syncNativeProactive();
      },
    },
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
  const speech = comic.render(history, { thinking: typing, emptyText: emptyComicText() });
  if (currentTab() === 'chat') {
    placeStage();
    if (typing) performer.hold('aside');
    else if (speech) {
      performer.speak(speech.delay, speech.duration);
      if (speech.act) performer.play(speech.act);
    }
  }
  messagesEl.innerHTML = '';
  if (history.length === 0 && !typing) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = settings.apiKey
      ? '隨便丟一句話給 Aibo 吧。<br/><span>右上方可開啟 X-Ray 即時透視 Prompt 與活筆記本變化。</span>'
      : '先點右上角「設定」填入你的 Gemini API Key，<br/><span>金鑰只會保存在這支手機的瀏覽器裡。</span>';
    messagesEl.appendChild(empty);
    updateLatestOverlay(null, false);
    return;
  }

  for (const turn of history) {
    const div = document.createElement('div');
    const isProactive = turn.role === 'assistant' && Boolean(turn.proactive);
    div.className = `bubble ${turn.role}${isProactive ? ' proactive' : ''}`;
    if (isProactive && turn.proactive) {
      const badge = document.createElement('div');
      badge.className = 'proactive-badge';
      badge.textContent = `主動發話 · ${SOURCE_LABELS[turn.proactive.source] || turn.proactive.source}`;
      div.appendChild(badge);
      const body = document.createElement('div');
      body.textContent = turn.content;
      div.appendChild(body);
      const reason = document.createElement('div');
      reason.className = 'proactive-reason';
      reason.textContent = `理由：${turn.proactive.reason}`;
      div.appendChild(reason);
    } else {
      div.textContent = turn.content;
    }
    messagesEl.appendChild(div);
  }

  if (showResumeDivider && history.length > 0) {
    const divider = document.createElement('div');
    divider.className = 'resume-divider';
    divider.textContent = '以上是之前的對話 · Aibo 還記得，直接接著聊就好';
    messagesEl.appendChild(divider);
  }

  if (typing) {
    const dotWrap = document.createElement('div');
    dotWrap.className = 'bubble assistant typing';
    dotWrap.setAttribute('aria-label', 'Aibo 正在輸入');
    dotWrap.innerHTML = '<span></span><span></span><span></span>';
    messagesEl.appendChild(dotWrap);
    updateLatestOverlay('…', false);
  } else {
    updateLatestOverlay(null, false);
  }

  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function fmtTime(ts: number | string | null): string {
  if (!ts) return '尚未執行';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleTimeString('zh-TW', { hour12: false });
}

function fmtCountdown(targetAt: number | null): string {
  if (!targetAt) return '無（排程停用或已達未讀上限）';
  const diffSec = Math.ceil((targetAt - Date.now()) / 1000);
  if (diffSec <= 0) return '已到期（等待下次 tick / 切回前景）';
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  if (h > 0) return `${h} 小時 ${m} 分 ${s} 秒後（${fmtTime(targetAt)}）`;
  if (m > 0) return `${m} 分 ${s} 秒後（${fmtTime(targetAt)}）`;
  return `${s} 秒後（${fmtTime(targetAt)}）`;
}

function renderProactivePanel(): void {
  const status = proactive.getStatus();
  const lastProactive = proactive.getLastProactive();
  const q = status.quietHours;
  const qLabel = q.enabled
    ? `${String(q.startHour).padStart(2, '0')}:00–${String(q.endHour).padStart(2, '0')}:00 ${q.timeZone}`
    : `已關閉（${q.timeZone}）`;
  const lines = [
    `前景/連線：${status.activeSseClients > 0 ? '前景連線中（可觸發）' : '待命中（缺 Key / 背景 / 離線）'}`,
    `排程狀態：${status.enabled ? (status.running ? '執行中' : '已啟用待啟動') : '已停用'}（allowSilence=${status.allowSilence}）`,
    `免打擾：${qLabel}`,
    `最後 Tick：${fmtTime(status.lastTickAt)}`,
    status.lastSkipReason
      ? `攔截 Gate：${status.lastSkipReason}${status.lastSkipDetail ? ` — ${status.lastSkipDetail}` : ''}`
      : '攔截 Gate：無',
    `連續未讀：${status.unansweredStreak} / ${status.maxUnansweredStreak}`,
    `上次 [[SILENT]]：${status.lastTrigger?.silent ? '是' : '否'}${status.lastSilentAt ? `（${fmtTime(status.lastSilentAt)}）` : ''}`,
    `預計下次觸發：${fmtCountdown(status.nextTriggerEstimateAt)}`,
  ];
  const curiosityStatus = proactive.getCuriosityStatus();
  if (curiosityStatus) {
    lines.push(`好奇心佇列：${curiosityStatus.queueSize} 則（下則來源：${curiosityStatus.nextSourceKind || '無'} · 冷卻主題：${curiosityStatus.coolingTopicsCount}）`);
  }
  if (status.consecutiveFailures > 0) {
    lines.push(`退避自癒：連續失敗 ${status.consecutiveFailures} 次，退避 ${status.currentBackoffMs} ms`);
  }
  if (status.incidents.length > 0) {
    lines.push(`最近事故：${status.incidents[status.incidents.length - 1].message}`);
  }
  if (lastProactive) {
    lines.push(`最近主動：#${lastProactive.eventId} · ${SOURCE_LABELS[lastProactive.source] || lastProactive.source}`);
    lines.push(`觸發理由：${lastProactive.reason}`);
  }
  $('xProactive').textContent = lines.join('\n');
}

function renderAmbientXrayCard(): void {
  const el = document.getElementById('xAmbient');
  if (!el) return;
  const diag = ambientProactive.getDiagnostics();
  const snap = diag.latestSnapshot;
  const permStr = [
    `base=${diag.permissions.base}`,
    `weather=${diag.config.weatherEnabled ? diag.permissions.weather : `off(${diag.permissions.weather})`}`,
    `health=${diag.config.healthEnabled ? diag.permissions.health : `off(${diag.permissions.health})`}`,
    `calendar=${diag.config.calendarEnabled ? diag.permissions.calendar : `off(${diag.permissions.calendar})`}`,
  ].join(' · ');

  const silenceLine = ambientProactive.getProactiveSilence().calendarBusy
    ? '靜默閘門：行事曆忙碌中，她先不打擾'
    : snap?.base.dndActive
      ? '靜默閘門：勿擾中，她仍會傳訊息，但不響也不震'
      : '靜默閘門：正常（無行事曆忙碌攔截）';

  const summaryParts: string[] = [];
  if (snap) {
    summaryParts.push(`時段=${snap.base.period}${snap.base.isWeekend ? '(假日)' : ''}`);
    if (snap.base.batteryPercent !== null) summaryParts.push(`電量=${snap.base.batteryPercent}%${snap.base.isCharging ? '充電中' : ''}`);
    if (snap.weather.available) summaryParts.push(`天氣=${snap.weather.isRaining ? '雨' : (snap.weather.condition || 'ok')}`);
    if (snap.health.available) {
      if (typeof snap.health.sleepDurationMin === 'number') summaryParts.push(`睡眠=${Math.round(snap.health.sleepDurationMin / 6) / 10}h`);
      if (typeof snap.health.todaySteps === 'number') summaryParts.push(`步數=${snap.health.todaySteps}`);
    }
    if (snap.calendar.available) summaryParts.push(`忙碌=${snap.calendar.busyNow ? '是' : snap.calendar.busyWithin30m ? '30m內' : '否'}`);
  }
  const summaryLine = snap
    ? `本機快照摘要：${summaryParts.join(' · ')}（${fmtTime(snap.capturedAtMs)}，零座標/零標題）`
    : '本機快照摘要：尚無快照';

  el.textContent = [
    `權限與開關：${permStr}`,
    silenceLine,
    summaryLine,
  ].join('\n');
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
  renderProactivePanel();
  renderAmbientXrayCard();
}

function setBadge(el: HTMLElement, ok: boolean, okText: string, warnText: string): void {
  el.textContent = ok ? okText : warnText;
  el.className = ok ? 'keepalive-badge ok' : 'keepalive-badge warn';
}

async function refreshKeepAliveCard(): Promise<void> {
  if (!native.isNative) {
    keepAliveCard.hidden = true;
    return;
  }
  keepAliveCard.hidden = false;
  const st = await native.getKeepAliveStatus();
  const brand = st.isXiaomiHyperOs ? 'HyperOS / 小米系裝置' : `${st.manufacturer} 裝置`;
  kaDeviceInfo.textContent = `${brand}（${st.model} · Android API ${st.sdkInt}）· 建議開啟「自啟動」與「省電無限制」以確保鎖屏推播。`;
  setBadge(kaNotifStatus, st.notificationsGranted, '已允許', '未允許');
  setBadge(kaBatteryStatus, st.isIgnoringBatteryOptimizations, '無限制', '受系統限制');
  setBadge(kaDndStatus, !st.dndActive, '正常提醒', '勿擾中，只靜靜傳');
  $('kaLastRun').textContent = describeBackgroundRun(await native.getBackgroundStatus(), Date.now());
}

const updater = createUpdater(native.isNative);
const UPDATE_CHECK_EVERY_MS = 6 * 3_600_000;
let updateCheckedAt = 0;
let updateReady = false;
let updateBusy = false;

async function checkUpdate(force = false): Promise<void> {
  if (!native.isNative || updateBusy || (!force && Date.now() - updateCheckedAt < UPDATE_CHECK_EVERY_MS)) return;
  updateBusy = true;
  $('updateCard').hidden = false;
  try {
    const info = await updater.check();
    // An unreachable release is asked about again next time the app opens.
    if (info?.latest) updateCheckedAt = Date.now();
    updateReady = Boolean(info?.available);
    $('updateStatus').textContent = describeUpdate(info);
    $('btnUpdate').textContent = updateReady ? '下載並更新' : '檢查更新';
    $('btnOpenSettings').textContent = updateReady ? '有更新' : '設定';
  } finally {
    updateBusy = false;
  }
}

async function installUpdate(): Promise<void> {
  if (updateBusy) return;
  updateBusy = true;
  const btn = $<HTMLButtonElement>('btnUpdate');
  btn.disabled = true;
  $('updateStatus').textContent = '準備下載…';
  try {
    await autoBackup();
    const status = await updater.install((percent) => { $('updateStatus').textContent = `下載中 ${percent}%`; });
    $('updateStatus').textContent = INSTALL_MESSAGES[status];
  } finally {
    updateBusy = false;
    btn.disabled = false;
  }
}

async function syncNativeProactive(): Promise<void> {
  if (!native.isNative) return;
  const p = proactive.getStatus();
  const recent = history.slice(-12).map((t) => ({ role: t.role, content: t.content, at: Date.parse(t.timestamp) }));
  const ambientPatch = ambientProactive.getBackgroundSyncPatch();
  const birthday = findBirthday(facts);
  await native.syncBackgroundProactive({
    enabled: p.enabled,
    quietEnabled: p.quietHours.enabled,
    quietStartHour: p.quietHours.startHour,
    quietEndHour: p.quietHours.endHour,
    allowSilence: p.allowSilence,
    unansweredStreak: p.unansweredStreak,
    maxUnansweredStreak: p.maxUnansweredStreak,
    nextAllowedAt: p.nextAllowedAt,
    lastActivityAt: p.lastActivityAt,
    idleThresholdMs: p.idleThresholdMs,
    baseUrl: settings.baseUrl,
    model: settings.model,
    reasoningEffort: settings.reasoningEffort,
    notebook: session.getNotebook(),
    recentTurnsJson: JSON.stringify(recent),
    caresJson: JSON.stringify(openCares(cares, Date.now()).slice(0, 10).map(withWish).map((c) => ({
      id: c.id, text: c.text, dueAt: c.dueAt, expiresAt: c.dueAt + CARE_VALID_MS,
    }))),
    unansweredWaitsJson: JSON.stringify(PROACTIVE_PACES[proactive.getPace()].unansweredWaitMs),
    dayNotesJson: JSON.stringify(Object.fromEntries(Array.from({ length: 7 }, (_, i) => {
      const noon = new Date().setHours(12, 0, 0, 0) + i * 86_400_000;
      return [dateKey(noon), { today: describeToday(facts, noon), hers: herDayByHour(herDays, dateKey(noon)) }];
    }))),
    persona: DEFAULT_PERSONA,
    lifeContext: [selectFacts(facts, '', Date.now()), latestMoment(diary) && `你們一起經歷過：${latestMoment(diary)}`].filter(Boolean).join('\n'),
    birthday: birthday ? `${birthday.month}/${birthday.day}` : '',
    calendarBusy: ambientPatch.calendarBusy,
    calendarEnabled: ambientPatch.calendarEnabled,
  });
}

async function drainPendingNativeProactive(): Promise<void> {
  if (!native.isNative) return;
  const pending = await native.consumePendingProactiveMessages();
  if (pending.length === 0) return;
  let nextId = Math.max(0, ...history.map((t) => t.proactive?.eventId ?? 0));
  for (const item of pending) {
    nextId += 1;
    const now = Date.now();
    setCares(settleAfterReply(item.careId ? markDone(cares, item.careId, now) : cares, item.content, now));
    session.noteAssistantTurn?.(item.content, item.createdAt);
    history.push({
      role: 'assistant',
      content: item.content,
      timestamp: item.createdAt,
      proactive: {
        eventId: nextId,
        source: item.source,
        reason: item.reason,
        idleMinutes: 0,
        createdAt: item.createdAt,
      },
    });
  }
  history.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  saveHistory(storage, history);
  const latest = pending[pending.length - 1];
  proactive.noteBackgroundMessages(pending.length, Date.parse(latest.createdAt) || Date.now());
  renderHistory(false, false);
  updateLatestOverlay(latest.content, true);
  live2d.notifyActivity();
  renderXray();
  showToast(`收到 ${pending.length} 則 Aibo 背景訊息`);
}

function ambientBadgeLabel(enabled: boolean, perm: string): { ok: boolean; text: string } {
  if (perm === 'native-only') return { ok: false, text: '僅 Android App' };
  if (perm === 'unavailable') return { ok: false, text: '裝置不支援' };
  if (!enabled) return { ok: false, text: perm === 'denied' ? '未授權' : '未啟用' };
  return perm === 'granted' ? { ok: true, text: '已啟用' } : { ok: false, text: '待授權' };
}

async function refreshAmbientCard(): Promise<void> {
  await ambientCollector.refreshPermissions();
  const st = ambientCollector.getState();
  ambWeatherInput.checked = st.config.weatherEnabled;
  ambHealthInput.checked = st.config.healthEnabled;
  ambCalendarInput.checked = st.config.calendarEnabled;
  const wB = ambientBadgeLabel(st.config.weatherEnabled, st.permissions.weather);
  const hB = ambientBadgeLabel(st.config.healthEnabled, st.permissions.health);
  const cB = ambientBadgeLabel(st.config.calendarEnabled, st.permissions.calendar);
  setBadge(ambWeatherStatus, wB.ok, wB.text, wB.text);
  setBadge(ambHealthStatus, hB.ok, hB.text, hB.text);
  setBadge(ambCalendarStatus, cB.ok, cB.text, cB.text);
  const latest = st.latestSnapshot;
  ambSnapshotSummary.textContent = latest
    ? `本機快取：${st.historyCount} 筆（24h 自動清理）· 最近更新：${fmtTime(latest.capturedAtMs)} · 時段：${latest.base.period}${latest.base.batteryPercent !== null ? ` · 電量：${latest.base.batteryPercent}%` : ''}`
    : '尚無本機快照（所有資料僅留存本機 24 小時）';
}

function openSettings(): void {
  const pStatus = proactive.getStatus();
  apiKeyInput.value = settings.apiKey;
  baseUrlInput.value = settings.baseUrl;
  modelInput.value = settings.model;
  effortSelect.value = settings.reasoningEffort;
  frameCapSelect.value = devicePrefs.frameCap;
  hapticsEnabledInput.checked = devicePrefs.hapticsEnabled;
  proactiveEnabledInput.checked = pStatus.enabled;
  paceSelect.value = proactive.getPace();
  quietEnabledInput.checked = pStatus.quietHours.enabled;
  quietStartInput.value = String(pStatus.quietHours.startHour);
  quietEndInput.value = String(pStatus.quietHours.endHour);
  quietTzEl.textContent = pStatus.quietHours.timeZone;
  testResultEl.textContent = '';
  testResultEl.className = 'test-result';
  void refreshKeepAliveCard();
  void refreshAmbientCard();
  settingsModal.classList.add('open');
}

function closeSettings(): void {
  settingsModal.classList.remove('open');
}

function setActiveDrawer(mode: 'chat' | 'xray' | null): void {
  layoutEl.classList.toggle('chat-open', mode === 'chat');
  layoutEl.classList.toggle('xray-open', mode === 'xray');
  $('btnToggleChat').textContent = mode === 'chat' ? '回漫畫' : '文字';
  $('btnToggleXray').textContent = mode === 'xray' ? '關閉 X-Ray' : 'X-Ray';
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
  activityEpoch += 1;
  proactive.notifyUserActivity();
  live2d.notifyActivity();
  sendBtn.disabled = true;
  inputEl.value = '';
  autoResizeInput();

  history.push({ role: 'user', content: text, timestamp: new Date().toISOString() });
  saveHistory(storage, history);
  renderHistory(false, true);
  noteShift(text, Date.now());

  try {
    const result = await session.reply(text);
    history.push({
      role: 'assistant',
      content: result.reply,
      timestamp: new Date().toISOString(),
    });
    lastTrace = result.trace;
    setCares(settleAfterReply(cares, result.reply, Date.now()));
    if (result.trace.notebookDiff.updated) {
      lastDiff = result.trace.notebookDiff;
      saveLastDiff(storage, lastDiff);
      void proactive.refreshCuriosity(false);
    }
    saveHistory(storage, history);
    saveNotebook(storage, session.getNotebook());
    saveLastTrace(storage, lastTrace);
    renderHistory(false, false);
    live2d.notifyActivity();
    void syncNativeProactive();
    scheduleBackup();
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
    proactive.notifyUserActivity();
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

const memories = () => ({ notebook: session.getNotebook(), history, facts, diary, cares });

/** Saves her memories by itself whenever they changed; the web version still exports by hand. */
async function autoBackup(): Promise<void> {
  if (backupTimer !== null) window.clearTimeout(backupTimer);
  backupTimer = null;
  const current = memories();
  const date = dateKey(Date.now());
  const fingerprint = date + JSON.stringify(current);
  if (!native.isNative || !hasMemories(current) || fingerprint === lastBackup) return;
  const res = await native.saveBackup(exportBackupJson(current), date);
  if (res.privateSaved && res.location) lastBackup = fingerprint;
  const time = new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
  $('backupStatus').textContent = res.location
    ? `記憶已自動備份（${time}）：手機的 ${res.location}`
    : '自動備份沒有成功寫進手機的「文件」資料夾，下次會再試。';
}

function scheduleBackup(): void {
  if (backupTimer !== null) window.clearTimeout(backupTimer);
  backupTimer = window.setTimeout(() => void autoBackup(), 4000);
}

async function handleExport(): Promise<void> {
  const json = exportBackupJson(memories());
  if (native.isNative) {
    const { location } = await native.saveBackup(json, dateKey(Date.now()));
    showToast(location ? `已存到手機的 ${location}` : '備份沒有存成功，請再試一次', !location);
    return;
  }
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

function applyBackup(raw: string): ReturnType<typeof parseBackupJson> {
  const parsed = parseBackupJson(raw);
  history = parsed.history;
  if (parsed.facts) saveFacts(storage, (facts = parsed.facts));
  if (parsed.diary) saveDiary(storage, (diary = parsed.diary));
  if (parsed.cares) saveCares(storage, (cares = parsed.cares));
  renderLife();
  session = createSession(parsed.notebook);
  lastTrace = null;
  lastDiff = null;
  saveNotebook(storage, parsed.notebook);
  saveHistory(storage, history);
  saveLastTrace(storage, null);
  saveLastDiff(storage, null);
  renderHistory(history.length > 0, false);
  renderXray();
  return parsed;
}

async function handleImport(file: File): Promise<void> {
  try {
    const parsed = applyBackup(await file.text());
    scheduleBackup();
    showToast(`已匯入筆記本（${parsed.notebook.length} 字）與 ${history.length} 則訊息`);
  } catch (err) {
    showToast(`匯入失敗：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function renderLife(): void {
  const list = $('diaryList');
  list.textContent = '';
  if (diary.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'diary-empty';
    empty.textContent = '還沒有日記。她會在隔天，寫下前一天的事。';
    list.appendChild(empty);
  }
  for (const entry of [...diary].reverse()) {
    const item = document.createElement('article');
    item.className = 'diary-entry';
    const moments = (entry.moments ?? []).map((m) => ['small', `一起：${m}`]);
    for (const [tag, text] of [['h3', entry.date], ['p', entry.text], ...moments]) {
      if (!text) continue;
      const el = document.createElement(tag);
      el.textContent = text;
      item.appendChild(el);
    }
    list.appendChild(item);
  }
  const mind = $('caresList');
  mind.textContent = '';
  const open = openCares(cares, Date.now());
  if (open.length === 0) mind.textContent = '現在心裡沒有掛著什麼事。';
  for (const care of open) {
    const row = document.createElement('div');
    row.className = 'care-row';
    const label = document.createElement('span');
    label.textContent = formatCare(care).replace('｜', '　');
    const drop = document.createElement('button');
    drop.type = 'button';
    drop.textContent = '不用記了';
    drop.addEventListener('click', () => {
      setCares(markDone(cares, care.id, Date.now()));
      void syncNativeProactive();
    });
    row.append(label, drop);
    mind.appendChild(row);
  }
}

/** Writes the days she has not written yet, then lets the latest thought become a reason to talk. */
async function catchUpDiary(): Promise<void> {
  if (diaryBusy || !settings.apiKey.trim()) return;
  diaryBusy = true;
  let latestThought = '';
  const today = dateKey(Date.now());
  const llm = { llmConfig: { ...settings }, caller: callChatCompletion };
  // Her own day comes first; without one, the diary is still written.
  try {
    if (!herDays.some((d) => d.date === today)) {
      const { day, tastes } = await planHerDay({ date: today, days: herDays, facts, notebook: session.getNotebook(), now: Date.now(), ...llm });
      herDays = [...herDays, day].slice(-3);
      saveHerDays(storage, herDays);
      facts = mergeFacts(facts, tastes);
      saveFacts(storage, facts);
      scheduleBackup();
      renderLife();
    }
  } catch {
    // Tried again next time the app opens.
  }
  try {
    for (const date of missingDiaryDates(diary, history, Date.now())) {
      const entry = await writeDiaryEntry({
        date, history, entries: diary, notebook: session.getNotebook(), persona: DEFAULT_PERSONA,
        now: Date.now(), cares: cares.map(formatCare), ...llm,
        herDay: Object.values(herDays.find((d) => d.date === date)?.parts ?? {}).join('；'),
      });
      diary = addDiaryEntry(diary, entry);
      latestThought = entry.thought;
      saveDiary(storage, diary);
      scheduleBackup();
      renderLife();
    }
  } catch {
    // Offline or out of quota: the missing days are tried again next time the app opens.
  } finally {
    diaryBusy = false;
  }
  offerReasonsToTalk(latestThought);
}

/** Only the newest page leaves something on her mind; special days always do. */
function offerReasonsToTalk(thought = ''): void {
  const now = Date.now();
  const fresh = describeSpecialDays(facts, now)
    // The phone greets the birthday by itself (AiboProactiveWorker); one greeting is enough.
    .filter((line) => line.startsWith('今天') && !line.includes('放假') && !line.includes('上班') && !(native.isNative && line.includes('對方的生日')))
    .map((line) => newCare(line, now, now));
  // A thought for a set day waits for that day, however often it came up before.
  const dated = parseCareLine(thought || (diary.at(-1)?.thought ?? ''), now);
  if (dated) fresh.push(dated);
  else if (thought && !saidBefore(thought, herRecentLines())) fresh.push(newCare(thought, now, now));
  if (fresh.length > 0) setCares(addCares(cares, fresh, now));
  void syncNativeProactive();
}

function openLife(): void {
  factsShown = facts;
  $<HTMLTextAreaElement>('factsInput').value = facts.map(formatFact).join('\n');
  $('factsResult').textContent = '';
  renderLife();
  $('lifeModal').classList.add('open');
}

function saveEditedFacts(): void {
  const result = applyEditedFacts(facts, $<HTMLTextAreaElement>('factsInput').value, Date.now());
  if (result.rejected.length > 0) {
    $('factsResult').textContent = `這行看不懂：「${result.rejected[0]}」。請寫成「對方・生日：5/20」。`;
    return;
  }
  // Anything she learned while this panel was open stays.
  facts = mergeFacts(result.facts, facts.filter((f) => !factsShown.includes(f)));
  factsShown = facts;
  saveFacts(storage, facts);
  scheduleBackup();
  offerReasonsToTalk();
  $('factsResult').textContent = '她記住了。';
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

$('btnToggleChat').addEventListener('click', () => {
  setActiveDrawer(layoutEl.classList.contains('chat-open') ? null : 'chat');
});
$('btnExpandLatest').addEventListener('click', continueInChat);
$('tabChat').addEventListener('click', () => setTab('chat'));
$('tabRoom').addEventListener('click', () => setTab('room'));
$('btnCloseChat').addEventListener('click', () => setActiveDrawer(null));
$('btnToggleXray').addEventListener('click', () => {
  setActiveDrawer(layoutEl.classList.contains('xray-open') ? null : 'xray');
});
$('btnCloseXray').addEventListener('click', () => setActiveDrawer(null));
$('btnOpenLife').addEventListener('click', openLife);
$('btnSaveFacts').addEventListener('click', saveEditedFacts);
$('btnCloseLife').addEventListener('click', () => $('lifeModal').classList.remove('open'));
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

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const rawKey = apiKeyInput.value.trim();
  const baseUrl = baseUrlInput.value.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
  const model = modelInput.value.trim() || DEFAULT_CHAT_MODEL;
  const reasoningEffort = (effortSelect.value as ReasoningEffort) || 'none';
  devicePrefs = {
    frameCap: frameCapSelect.value === '60' ? '60' : 'auto' as FrameCapPreference,
    hapticsEnabled: hapticsEnabledInput.checked,
  };
  saveDevicePrefs(storage, devicePrefs);
  live2d.setFrameCapPreference(devicePrefs.frameCap);
  void native.setHapticsEnabled(devicePrefs.hapticsEnabled);

  if (native.isNative) {
    if (rawKey) await native.saveApiKey(rawKey);
    else await native.clearApiKey();
    settings = { apiKey: rawKey, baseUrl, model, reasoningEffort };
    // Never keep plaintext API key in WebView localStorage when AndroidKeyStore is active.
    saveSettings(storage, { apiKey: '', baseUrl, model, reasoningEffort });
  } else {
    settings = { apiKey: rawKey, baseUrl, model, reasoningEffort };
    saveSettings(storage, settings);
  }
  proactive.setPace(paceSelect.value as ProactivePace);
  proactive.updateConfig({
    enabled: proactiveEnabledInput.checked,
    quietHours: {
      enabled: quietEnabledInput.checked,
      startHour: Math.max(0, Math.min(23, Number(quietStartInput.value) || 0)),
      endHour: Math.max(0, Math.min(23, Number(quietEndInput.value) || 0)),
    },
  });
  session = createSession(session.getNotebook());
  void syncNativeProactive();
  updateHeaderStatus();
  renderHistory(false, false);
  renderXray();
  closeSettings();
  void catchUpDiary();
  showToast(native.isNative ? '設定已儲存（金鑰以 Keystore 加密）' : '設定已儲存於此裝置瀏覽器');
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
$('btnProactiveTick').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('btnProactiveTick');
  btn.disabled = true;
  try {
    const outcome = await proactive.tickOnce();
    renderProactivePanel();
    if (outcome.status === 'skipped') showToast(`已跳過：${outcome.reason}`);
    else if (outcome.status === 'silent') showToast('Aibo 選擇先保持安靜（[[SILENT]]）');
    else if (outcome.status === 'error') showToast(`主動觸發失敗：${outcome.message.slice(0, 60)}`, true);
  } finally {
    btn.disabled = false;
  }
});
$('btnResetChat').addEventListener('click', () => {
  if (history.length > 0 && !window.confirm('重開對話畫面？（活筆記本印象會保留）')) return;
  activityEpoch += 1;
  history = [];
  lastTrace = null;
  session = createSession(session.getNotebook());
  proactive.reset();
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

// Register minimal same-origin static shell Service Worker (Web/PWA only; Android uses bundled assets)
if (!native.isNative && 'serviceWorker' in navigator) {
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

// Mount her gaming room & the Live2D Aibo stage
const roomOverride = parseRoomAtmosphere(new URLSearchParams(window.location.search).get('room'));
const room = createCozyRoomController({
  host: $('roomBackdropHost'),
  initialOverride: roomOverride,
  renderMarkup: renderGamingRoomMarkup,
  onAtmosphereChange: (atm) => {
    roomAtmBadge.textContent = ROOM_ATMOSPHERE_LABELS[atm] || atm;
    setLights(atm !== 'night');
  },
});
room.mount();

function setLights(on: boolean): void {
  document.body.classList.toggle('lights-off', !on);
  $('btnLight').textContent = on ? '關燈' : '開燈';
}
$('btnLight').addEventListener('click', () => {
  const on = document.body.classList.contains('lights-off');
  setLights(on);
  react(on ? 'squint' : 'hum');
  const line = on ? '好亮，眼睛痛。' : '這樣才有打電動的感覺。';
  showRoomCard(line, line);
});

const stageHost = $('stageHost');
const treatPopout = $('treatPopout');
const treatBtn = $('btnToggleTreats');

let facePainter: FacePainter | null = null;
const live2d = createLive2DController({
  host: stageHost,
  frameCapPreference: devicePrefs.frameCap,
  onModel: (model) => {
    const { PIXI } = window as unknown as { PIXI: { Texture: { from: (canvas: HTMLCanvasElement) => unknown } } };
    facePainter = createFacePainter(model, (canvas) => PIXI.Texture.from(canvas));
  },
  // Without WebGL the stills in each panel carry the whole page.
  onStatusChange: (status) => document.body.classList.toggle('stage-ready', status === 'ready'),
});
void live2d.mount();
const roomTouch = $('roomTouch');
roomTouch.addEventListener('pointerdown', () => live2d.notifyActivity());

const affectEl = $('xAffect');
const affectPreviewEl = $('affectPreviewBtns');

let handCurves: Curves = [];
void fetch('./models/ug/loop.motion3.json')
  .then((res) => res.json())
  .then((motion) => { handCurves = readCurves(motion); })
  .catch(() => {}); // Her hands just stay still.

const performer = createPerformer({
  write: (params) => live2d.setParameters(params, true),
  draw: (index, clock, eyelids) => facePainter?.show(index, clock, eyelids),
  wake: (ms) => live2d.notifyActivity(ms),
  curves: () => handCurves,
  still: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
});
live2d.setTickerHook(performer.tick);
window.addEventListener('pointermove', (e) => {
  performer.look((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * 2 - 1);
}, { passive: true });

let lastHabit: ActName | null = null;
let habitTimer: number | null = null;
const pesterTimes = new Map<string, number[]>();

/** True on the third time in eight seconds. */
function pestered(what: string): boolean {
  const at = Date.now();
  const recent = [...(pesterTimes.get(what) ?? []).filter((t) => at - t < 8000), at];
  pesterTimes.set(what, recent.length >= 3 ? [] : recent);
  return recent.length >= 3;
}

function react(act: ActName): void {
  performer.play(act);
  scheduleHabit(9000);
}

/** Left alone in her room, she finds something to do. */
function scheduleHabit(afterMs = 5000 + Math.random() * 6000): void {
  if (habitTimer !== null) window.clearTimeout(habitTimer);
  habitTimer = window.setTimeout(() => {
    scheduleHabit();
    if (currentTab() !== 'room' || document.hidden || performer.getState().act) return;
    const habit = pickHabit(room.getAtmosphere(), lastHabit, Math.random());
    lastHabit = habit.act;
    performer.play(habit.act, () => {
      const after = habit.then?.[Math.floor(Math.random() * habit.then.length)];
      if (!after) return;
      performer.play(after.act);
      showRoomCard(after.line, after.line);
    });
  }, afterMs);
}
scheduleHabit(3500);

const particles = createParticleLayer({ host: $('particleLayer') });
const interactions = createStageInteractions({
  host: roomTouch,
  live2d,
  particles,
  attachTicker: false,
  onInteraction: (ev) => {
    live2d.notifyActivity();
    if (ev.kind === 'head-pat') void native.haptic('pat');
    else if (ev.kind === 'feed') void native.haptic('feed');
    const fedUp = ev.kind === 'cheek-poke' && pestered('cheek');
    const line = fedUp ? '再戳我真的要生氣了喔！' : ev.whisper;
    showRoomCard(line, line);
    if (fedUp) react('furious');
    else if (ev.kind === 'feed') react('treat');
    else if (ev.kind === 'head-pat') react(ev.streak >= 3 ? 'melted' : 'patted');
    else react(ev.kind === 'cheek-poke' ? 'poked' : 'noticed');
  },
  onSensoryThought: (thought) => {
    const accepted = proactive.pushSensoryThought(thought.text, thought.topicTag, thought.ttlMs);
    if (accepted) renderProactivePanel();
  },
});

for (const spot of ROOM_SPOTS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('aria-label', spot.label);
  const [x, y, w, h] = spot.box;
  btn.style.cssText = `left:calc(var(--u)*${x});top:calc(var(--u)*${y});width:calc(var(--u)*${w});height:calc(var(--u)*${h})`;
  btn.addEventListener('click', () => {
    const fedUp = spot.fedUp && pestered(spot.id) ? spot.fedUp : '';
    const line = fedUp || pickLine(spotLines(spot, room.getAtmosphere()), roomLine);
    showRoomCard(line, line);
    react(fedUp ? 'furious' : spot.act);
  });
  $('roomSpots').appendChild(btn);
}

const previewBtns = FACES.map((face) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'affect-preview-btn';
  btn.textContent = FACE_LABELS[face];
  btn.addEventListener('click', () => performer.hold(face));
  affectPreviewEl.appendChild(btn);
  return { face, btn };
});
window.setInterval(() => {
  if (!layoutEl.classList.contains('xray-open')) return;
  const state = performer.getState();
  affectEl.textContent = `目前表情：${FACE_LABELS[state.face]}（${state.face}）\n正在做：${state.act ?? '待機呼吸與眨眼'}${state.talking ? ' · 說話中' : ''}`;
  for (const { face, btn } of previewBtns) btn.classList.toggle('active', face === state.face);
}, 300);

const closeTreatTray = () => {
  treatPopout.classList.remove('open');
  treatBtn.classList.remove('active');
};
for (const treat of DAILY_TREATS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'room-treat-pill';
  btn.dataset.treatId = treat.id;
  btn.textContent = treat.label;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    live2d.notifyActivity();
    interactions.feed(treat.id);
    closeTreatTray();
  });
  treatPopout.appendChild(btn);
}
$('btnQuickPat').addEventListener('click', (e) => {
  e.stopPropagation();
  live2d.notifyActivity();
  interactions.triggerZone('head-pat', 50, 24);
  closeTreatTray();
});
treatBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = treatPopout.classList.toggle('open');
  treatBtn.classList.toggle('active', open);
});
document.addEventListener('click', closeTreatTray);

// HyperOS 3 Keep-Alive health check buttons
$('btnKaNotif').addEventListener('click', async () => {
  const granted = await native.requestNotificationPermission();
  showToast(granted ? '已允許通知權限' : '通知權限尚未開啟', !granted);
  await refreshKeepAliveCard();
});
$('btnKaBattery').addEventListener('click', async () => {
  await native.openBatteryOptimizationSettings();
});
$('btnKaAutostart').addEventListener('click', async () => {
  await native.openHyperOsAutostartSettings();
});
$('btnKaPower').addEventListener('click', async () => {
  await native.openHyperOsBatterySaverSettings();
});
$('btnKaTestPush').addEventListener('click', async () => {
  await syncNativeProactive();
  const ok = await native.triggerTestBackgroundPush();
  showToast(ok ? '已排入背景測試推播，幾秒後會出現在通知欄' : '無法排入測試推播', !ok);
});
$('btnUpdate').addEventListener('click', () => void (updateReady ? installUpdate() : checkUpdate(true)));
$('btnKaRefresh').addEventListener('click', () => void refreshKeepAliveCard());

const bindAmbientToggle = (input: HTMLInputElement, layer: OptionalAmbientLayer, label: string) => {
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const res = await ambientCollector.setLayerEnabled(layer, input.checked);
      input.checked = res.enabled;
      if (res.permission === 'native-only') showToast(`${label}僅於 Android App 支援`, true);
      else if (res.permission === 'unavailable') showToast(`${label}目前裝置不可用`, true);
      else if (res.permission === 'denied' && !res.enabled) showToast(`${label}未獲授權，維持停用`);
      else {
        showToast(res.enabled ? `已啟用${label}` : `已停用${label}`);
        await ambientProactive.refresh({ force: false });
        void syncNativeProactive();
      }
      await refreshAmbientCard();
      renderAmbientXrayCard();
    } finally {
      input.disabled = false;
    }
  });
};
bindAmbientToggle(ambWeatherInput, 'weather', '環境天氣');
bindAmbientToggle(ambHealthInput, 'health', '睡眠與步數');
bindAmbientToggle(ambCalendarInput, 'calendar', '忙碌防打擾');
$('btnAmbRefresh').addEventListener('click', async () => {
  await ambientProactive.refresh({ force: true });
  await refreshAmbientCard();
  void syncNativeProactive();
  showToast('已更新本機情境快照');
});
$('btnAmbClear').addEventListener('click', () => {
  ambientCollector.clearLocalData();
  renderAmbientXrayCard();
  void refreshAmbientCard();
  void syncNativeProactive();
  showToast('已清除本機 24h 情境紀錄');
});

window.addEventListener('aibo:open-proactive', () => {
  void drainPendingNativeProactive();
  setTab('chat');
});

native.onAppStateChange((isActive) => {
  if (!isActive) {
    live2d.pause();
    void syncNativeProactive();
    void autoBackup();
    if (history.length > 0 && settings.apiKey) void handleFlush(true);
  } else {
    room.refresh();
    live2d.resume();
    void drainPendingNativeProactive();
    void checkUpdate();
    void ambientProactive.refresh().then(() => {
      void catchUpDiary();
      void proactive.wakeAndCheck();
    });
  }
});

(window as unknown as { __stageDebug?: unknown }).__stageDebug = {
  room, live2d, particles, interactions, performer, native, ambientCollector, ambientProactive,
};

async function bootstrapNativeState(): Promise<void> {
  if (!native.isNative) return;
  await native.applyInitialInsets();
  await native.setHapticsEnabled(devicePrefs.hapticsEnabled);
  if (shouldRestore(storage, memories())) {
    const saved = await native.loadBackup();
    try {
      if (saved) {
        applyBackup(saved);
        showToast('她的記憶已從備份找回來了');
      }
    } catch {
      showToast('找到備份但讀不出來，請用「匯入備份」選擇手機文件裡的檔案', true);
    }
  }
  const legacyWebKey = settings.apiKey.trim();
  const loaded = await native.loadApiKey(legacyWebKey);
  if (loaded.apiKey) {
    settings = { ...settings, apiKey: loaded.apiKey };
    if (legacyWebKey) {
      saveSettings(storage, { ...settings, apiKey: '' });
    }
  } else if (legacyWebKey) {
    await native.saveApiKey(legacyWebKey);
    saveSettings(storage, { ...settings, apiKey: '' });
  }
  session = createSession(session.getNotebook());
  updateHeaderStatus();
  renderHistory(initialHasHistory, false);
  await drainPendingNativeProactive();
  await ambientProactive.refresh();
  await syncNativeProactive();
  void catchUpDiary();
  void autoBackup();
  void checkUpdate();
  await refreshKeepAliveCard();
  await refreshAmbientCard();
}

// Initial render (default: Room Companion Mode, drawers closed)
updateHeaderStatus();
renderHistory(initialHasHistory, false);
renderXray();
proactive.start();
void ambientProactive.refresh();
void bootstrapNativeState();
if (!native.isNative) {
  void catchUpDiary();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void catchUpDiary();
  });
}
window.setInterval(() => {
  renderProactivePanel();
  renderAmbientXrayCard();
}, 1000);
