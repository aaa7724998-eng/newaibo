# AGENTS.md — `newaibo` 專案憲法

本專案的核心承諾只有兩個：**自然記憶（像熟人印象，不像背資料庫）** 與 **說話自主性（台式日常熟人感，不像順從客服）**。任何改動都必須讓輸入與輸出保持透明、可驗收、且真的變好。

**動手前先讀 [`docs/AIBO-LEGACY.md`](docs/AIBO-LEGACY.md)**：她是誰、主人選出的五個時刻，以及各代踩過的坑。它說明方向，不放寬本文件的任何限制；兩者衝突時先問主人。

---

## 1. 北極星與 v0.1 Non-Goals

### 唯一交付範圍（v0.1）
- 極簡純 TypeScript 對話引擎（`src/core/`，零重框架）。
- CLI：`eval:ab`（6 情境多輪雙向盲測）、`eval:dry`（管線煙霧測試）、`guard`（憲法守衛）、`chat`。
- 極簡單頁 Web X-Ray 介面（本機 `src/web/`）與共用同一顆 `src/core/` 的純靜態 **GitHub Pages BYOK PWA**（`src/pwa/`，零後端、零金鑰入庫）。

### 明確 Non-Goals（v0.1 嚴禁實作）
- 禁止語音（TTS / STT）、Android / Capacitor 原生打包、原生感測器（健康／睡眠／天氣／定位）。
- 禁止在 **`src/core/` 前景對話路徑** 加入聯網搜尋、Tool Calling、行事曆或前處理 sidecar LLM 呼叫。
- 禁止向量資料庫、Embedding、知識圖譜、遺忘曲線公式與多層權重分數引擎。
- 禁止帳號登入、雲端 DB、多頁設定、成就與微調資料匯出。

### 外圍非同步模組邊界（v0.2+ 人類明確授權）
- **`src/proactive/`**（`<= 4` 檔、單檔 `<= 250` 行、總行數 `<= 450` 行）：零 Token 第一層 Gate 與排程生命週期（Web SSE 與 PWA wall-clock 共用）。
- **`src/curiosity/`**（`<= 4` 檔、單檔 `<= 250` 行、總行數 `<= 550` 行）：可插拔話題素材源與去重冷卻佇列。沒有內建的罐頭念頭；可選配白名單公開 RSS/Atom 資訊源（嚴格 timeout、HTML 清洗，失敗時靜默略過）。
- **鐵律**：所有素材收集僅能於背景非同步執行並寫入佇列；**`src/core/` 前景主對話 `session.reply()` 永遠保持零外部聯網、零 tool schema、零阻塞前處理、單次主 LLM 呼叫**。

### 外圍表現層邊界（v0.3 人類明確授權）
- **`src/stage/`**（`<= 8` 檔、單檔 `<= 250` 行、總行數 `<= 1,600` 行）：Live2D 舞台控制、房間背景、觸控互動／粒子與規則式情緒臉部混合器。
- **雙端共用與零重框架**：本機 Web（`src/web/`）與 GitHub Pages PWA（`src/pwa/`）共用同一套 `src/stage/`，使用離線預打包 PixiJS / Cubism4（`./vendor/*.js`）與純 TypeScript + `esbuild`，不引入 React / Vite。
- **紅線不變**：`src/core/` 維持純淨（`<= 6` 檔、`<= 1,000` 行、前景對話永遠 **1 次主 LLM 呼叫、零 tool schema、零 sidecar LLM、零負面補丁**）；聊天紀錄與氣泡顯示絕不得出現 `[OS]` 或任何表情控制標記。

### 外圍 Android 原生與本地情境感知邊界（v0.4 人類明確授權）
- **`android/`**（Capacitor 8 原生殼，`com.newaibo.app`，API 36 / Java 21）：僅封裝 Android 16 Edge-to-Edge、Keystore AES-256-GCM、觸覺回饋、HyperOS 3 保活引導、WorkManager 背景主動發話與分層唯讀情境感知插件。
- **`src/native/`**（`<= 4` 檔、單檔 `<= 250` 行、總行數 `<= 650` 行）：原生橋接層與優雅降級封裝，確保非 Android 瀏覽器／GitHub Pages PWA 無痛相容。
- **App 內更新**（主人 2026-12-29 授權）：只向本 repo 的 `latest-apk` 發布查詢與下載，核對 SHA-256、套件名與版本號；安裝一律由 Android 系統詢問主人，不靜默安裝。
- **`src/ambient/`**（`<= 5` 檔、單檔 `<= 250` 行、總行數 `<= 900` 行）：本地情境收集、隱私 TTL 清理與行事曆忙碌靜默。感測器只決定「要不要安靜」，不產生任何句子。
- **仍嚴格禁止**：TTS/STT、桌面懸浮視窗（`PetOverlay*`）、床墊睡眠感測器、修改 `src/core/` 前景對話路徑、以及在任何 Prompt 或外傳請求中包含 `[OS]` 標籤、原始經緯度、健康明細 JSON 或行事曆標題／內文。

### 她的內在邊界（v0.5 人類明確授權，2026-12-26）
- **`src/life/`**（`<= 5` 檔、單檔 `<= 250` 行、總行數 `<= 650` 行；主人 2026-12-29 核准調升）：永久記憶、每日小日記、一起經歷過的事、惦記清單、狀況關心。資料存在裝置本機與主人自己的備份，不進 repo。
- **永久記憶**：從既有的背景筆記精煉同一次呼叫取得，主人手寫的內容優先，模型只能更新自己學到的。
- **日記**：每個過完的日子一次背景呼叫，最多回補三天；只取材自真實對話。
- **自動備份**（主人授權）：記憶、日記、對話與筆記本會備份到手機 `Documents/Aibo`（保留 7 天）與 Android 端對端加密備份；API Key、設定與感測資料永遠排除。
- **惦記清單**（`cares.ts`）：她主動開口的理由，附上適合開口的時間；來自同一次背景精煉或日記，說過就劃掉，過期兩天自動放下。程式不替她寫關心句或小念頭；沒有惦記時，要安靜滿四小時才可能閒聊。
- **一起經歷過的事**：存在日記條目的 `moments`，聊到相關話題才想起。
- **筆記本只放近況**：永久記憶的格式行與重述會自動清掉，避免重複佔位。
- **近期行程**：班表與放假日換算成日期存在永久記憶，結束前每輪都帶著，結束一週後自動忘掉。
- **同一件事只提供一次**：她最近說過的看法與回憶，不再放進當輪 Prompt。
- **狀況關心**：進入 Prompt 的只能是感受描述，沒有數字、地點與標題。
- **紅線不變**：前景對話仍是單次主 LLM 呼叫，System Prompt 仍 `<= 1,200` 字。

---

## 2. 硬體積與 Prompt 紅線（由 `scripts/guard.mjs` 強制執行）

| 項目 | 硬上限 |
| :--- | :--- |
| `src/core/` `.ts` 檔數（不含測試） | **`<= 6` 檔** |
| `src/core/*.ts` 單檔行數 | **`<= 250` 行** |
| `src/core/*.ts` 總行數 | **`<= 1,000` 行** |
| `src/stage/` `.ts` 檔數（不含測試） | **`<= 8` 檔** |
| `src/stage/*.ts` 單檔行數 / 總行數 | **`<= 250` 行 / `<= 1,600` 行** |
| `src/native/` `.ts` 檔數（不含測試） | **`<= 4` 檔** |
| `src/native/*.ts` 單檔行數 / 總行數 | **`<= 250` 行 / `<= 650` 行** |
| `src/ambient/` `.ts` 檔數（不含測試） | **`<= 5` 檔** |
| `src/ambient/*.ts` 單檔行數 / 總行數 | **`<= 250` 行 / `<= 900` 行** |
| `src/life/` `.ts` 檔數 / 單檔 / 總行數 | **`<= 5` 檔 / `<= 250` 行 / `<= 650` 行** |
| 最終組裝 `system` Prompt 總字數（含活筆記本） | **`<= 1,200` 字** |
| 活筆記本 `notebook.md` 字數 | **`<= 450` 字** |
| 負面補丁禁令（`src/core/persona.ts`, `src/core/prompt.ts`） | **嚴禁堆疊** `不要說`、`別說`、`禁止說`、`不可說`、`絕對不能`、`切勿`、`切記不要`、`千萬別` 等負面規則詞；請改寫成正面狀態與個性描述。 |

### 透明管線不變量
- 前景對話帶最近 40 則訊息，跨日的訊息標上日期；不是 System Prompt 的一部分，不計入 1,200 字。
- 回覆階段**永遠只有 1 次主 LLM 呼叫**（零前處理 sidecar、零 tool schema）。
- `notebook.md` 採背景非同步精煉重寫（每滿 3 輪或對話結束），保留重寫前後 diff 供 `TurnTrace` 與 X-Ray 檢視。

---

## 3. 單一假說與防作弊紀律

1. **單一假說（Single-Hypothesis Discipline）**：每輪實驗只針對 **1 個根因** 做最小改動，禁止同時混改多個檔案或把重構跟提示詞調優混在一起。
2. **嚴禁改題作弊（Anti-Reward-Hacking Lock）**：以下檔案已由 `.agents/hooks.json` 鎖定，沒有人類明確授權（`ALLOW_EVAL_EDIT=1`）不得修改或刪除：
   - `eval/scenarios/*`
   - `eval/rubric.ts`
   - `eval/judge.ts`
   - `eval/sim-user.ts`
3. **無盲測收據不得 commit**：一旦 `src/core/chat.ts` 存在，任何包含 `src/core/` 變更的 `git commit` 都必須附上對應當前 staged diff hash 的 `eval/.last-pass.json`，且 `verdict === "PROMOTE"`（淨勝 `>= 4/6`、敗場 `<= 1`、0 Hard Fail、情境 06 活筆記本健檢通過）。平手一律回滾。
4. **雙重熔斷（Circuit Breaker）**：單次 `/goal` 最多跑 **5 輪**實驗；只要連續 **3 輪 `ROLLBACK`** 就立即停機、回復最後勝出版本、記錄失敗分析至 `eval/ledger.md`，等待人類拍板。

---

## 4. 秘密衛生（Public Repo 紅線）

- 嚴禁將 `.env`、真實 API Key（`AIza...`、`sk-...`、`ghp_...`）、個人對話紀錄或備份匯出檔 commit 進 repo。
- `scripts/guard.mjs` 與 `.agents/hooks/pre-tool-guard.mjs` 會攔截任何疑似金鑰字串。

---

## 5. 完成前必跑驗證

```bash
npm run verify
```

（依序執行 `tsc --noEmit`、`node scripts/guard.mjs`、`vitest run`。）
