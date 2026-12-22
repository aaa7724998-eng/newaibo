# newaibo

極簡、透明（Glass-Box）的台式日常 AI 陪伴聊天專案。先建**憲法、架構守衛、盲測閉環與 Antigravity 自檢制度**，再寫極簡核心對話引擎，徹底避免過度設計與維護空轉。

## 線上手機版（GitHub Pages BYOK PWA）

- **網址**：<https://aaa7724998-eng.github.io/newaibo/>
- **共用同一顆大腦**：由 `scripts/build-pages.mjs` 直接打包 `src/core/`（與 CLI、盲測 100% 同一版邏輯），零後端、零 APK 打包。
- **BYOK 隱私安全**：倉庫為 Public，**絕不包含任何 API Key**。首次打開點右上角「設定」貼上你的 Gemini / OpenAI 相容 API Key（僅存於手機瀏覽器 `localStorage`，直接呼叫模型端點）。
- **加入主畫面（像 App 一樣全螢幕用）**：
  - **iPhone (Safari)**：打開網址 → 底部分享按鈕 →「加入主畫面」。
  - **Android (Chrome)**：打開網址 → 右上角選單 →「安裝應用程式」／「加到主畫面」。
- **備份與透視**：右上角 **X-Ray** 可開關即時檢視 `systemPrompt`、`messages[]`、`notebook.md` diff，並支援一鍵匯出／匯入 JSON 備份（**不含 API Key**）。

---

## 北極星目標（v0.1）

1. **自然記憶**：以單一精煉的 Markdown「活筆記本」（`<= 450` 字）取代向量資料庫與分數引擎，像真人印象般低調帶出、該忘會忘。
2. **說話自主性**：台式日常熟人感（預設角色「阿圓」）——有偏好、有小情緒、敢吐槽或拒絕，零順從客服腔。
3. **透明管線**：回覆階段永遠只有 1 次主 LLM 呼叫（零前處理 sidecar、零 tool schema）；每輪完整輸入／輸出與筆記本 diff 皆可供 X-Ray 透視。
4. **防空轉盲測閉環**：改前（`HEAD`）vs 改後（Working Tree）在 6 個黃金多輪情境進行**雙向盲測**，淨勝 `>= 4/6`、敗場 `<= 1` 且 0 Hard Fail 才允許晉級，否則自動回滾。

---

## 完成狀態

- **Phase 0（憲法與閉環骨架）**：`AGENTS.md`、`scripts/guard.mjs`、6 個鎖定黃金情境、Rubric、雙向盲測 Judge、Antigravity Hooks 與 `self-improve-loop` Skill。
- **Phase 1（極簡核心引擎 + CLI + 本機 Web X-Ray）**：
  - 核心引擎 `src/core/`：**6 / 6 檔、536 / 1,000 行**（零 runtime 依賴、零負面規則詞、零秘密）。
  - 互動式 CLI：`src/cli/chat.ts`（支援 `/xray`、`/notebook`、`/flush`、`/quit`）。
  - 本機單頁 Web X-Ray：`src/web/server.ts` ＋ `src/web/index.html`。
- **Phase 2（真實基準審計 + `self-improve-loop` 盲測實驗 + 雙重熔斷）**：
  - 已完成真實 6 情境基準審計與唯讀獨立診斷官分析，執行 3 輪單一假說雙向盲測並於連 3 敗後自動熔斷（紀錄詳見 [eval/ledger.md](eval/ledger.md)），停留在已驗證強健的 Phase 1 Baseline（`d3509ab`）。
- **GitHub Pages BYOK PWA（`src/pwa/`）**：
  - 手機友善單頁 PWA、離線靜態快取 Service Worker、BYOK 設定與連線測試、響應式 X-Ray 抽屜、無金鑰 JSON 備份匯出／匯入，以及 GitHub Actions 自動部署（`.github/workflows/deploy-pages.yml`）。

---

## 目錄結構

```text
newaibo/
├── AGENTS.md                         # 專案憲法
├── scripts/
│   ├── guard.mjs                     # 自動化架構、負面規則、金鑰外洩與情境守衛
│   └── build-pages.mjs               # GitHub Pages 靜態 PWA 打包腳本（共用 src/core）
├── src/
│   ├── core/                         # 6/6 檔、536/1,000 行（零 runtime 依賴）
│   │   ├── types.ts                  # Glass-Box 與 TurnTrace 型別契約
│   │   ├── llm.ts                    # OpenAI 相容薄封裝（含 429/5xx 退避）
│   │   ├── persona.ts                # 阿圓台式日常熟人設定（純正向描述）
│   │   ├── notebook.ts               # 單一 Markdown 活筆記本清洗與背景精煉
│   │   ├── prompt.ts                 # 純函式 prompt 組裝（<= 1,200 字）
│   │   └── chat.ts                   # 主引擎：每輪 1 次主呼叫，每 3 輪背景精煉筆記
│   ├── pwa/                          # 手機友善 GitHub Pages BYOK PWA
│   ├── cli/chat.ts                   # 終端機互動聊天（/xray, /notebook, /flush）
│   └── web/                          # 本機單頁 Web X-Ray 介面（node:http）
├── eval/                             # 6 個鎖定黃金情境、盲測評審與 ledger.md
├── tests/                            # 單元／整合與 PWA 打包測試
└── .github/workflows/deploy-pages.yml # Push main 自動驗證並部署至 GitHub Pages
```

---

## 本機開發指令

```bash
cp .env.example .env      # 填入 GEMINI_API_KEY 或其他 OpenAI 相容供應商金鑰
npm install

npm run web               # 啟動本機單頁 Web X-Ray（http://localhost:3030）
npm run chat              # 啟動終端機互動聊天
npm run build:pages       # 打包靜態 GitHub Pages PWA 至 dist-pages/
npm run verify            # typecheck + guard + vitest
npm run eval:dry          # 以 deterministic stub 驗證 6 情境雙向盲測管線
npm run eval:ab -- --hypothesis "說明單一假說"
```
