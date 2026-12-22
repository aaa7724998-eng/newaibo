# newaibo

極簡、透明（Glass-Box）的台式日常 AI 陪伴聊天專案。先建**憲法、架構守衛、盲測閉環與 Antigravity 自檢制度**，再寫極簡核心對話引擎，徹底避免過度設計與維護空轉。

## 北極星目標（v0.1）

1. **自然記憶**：以單一精煉的 Markdown「活筆記本」（`<= 450` 字）取代向量資料庫與分數引擎，像真人印象般低調帶出、該忘會忘。
2. **說話自主性**：台式日常熟人感（預設角色「阿圓」）——有偏好、有小情緒、敢吐槽或拒絕，零順從客服腔。
3. **透明管線**：回覆階段永遠只有 1 次主 LLM 呼叫（零前處理 sidecar、零 tool schema）；每輪完整輸入／輸出與筆記本 diff 皆可供 X-Ray 透視。
4. **防空轉盲測閉環**：改前（`HEAD`）vs 改後（Working Tree）在 6 個黃金多輪情境進行**雙向盲測**，淨勝 `>= 4/6`、敗場 `<= 1` 且 0 Hard Fail 才允許晉級，否則自動回滾。

---

## 完成狀態：Phase 0 / Phase 1 / Phase 2 皆已完成

- **Phase 0（憲法與閉環骨架）**：`AGENTS.md`、`scripts/guard.mjs`、6 個鎖定黃金情境、Rubric、雙向盲測 Judge、Antigravity Hooks 與 `self-improve-loop` Skill。
- **Phase 1（極簡核心引擎 + CLI + Web X-Ray）**：
  - 核心引擎 `src/core/`：**6 / 6 檔、536 / 1,000 行**（零 runtime 依賴、零負面規則詞、零秘密）。
  - 互動式 CLI：`src/cli/chat.ts`（支援 `/xray`、`/notebook`、`/flush`、`/quit`）。
  - 單頁 Web X-Ray 介面：`src/web/server.ts` ＋ `src/web/index.html`（左欄純對話、右欄即時透視 `systemPrompt`、`messages[]` JSON、字數／延遲與 `notebook.md` diff）。
- **Phase 2（真實基準審計 + `self-improve-loop` 盲測實驗 + 雙重熔斷）**：
  - 已完成真實 6 情境基準審計與唯讀獨立診斷官（Independent Diagnostician）分析。
  - 已執行 3 輪真實單一假說雙向盲測實驗（紀錄詳見 [eval/ledger.md](eval/ledger.md)）：
    - **Round 1**（`notebook.ts` 長期事實保留與對方視角隔離）：前 4 題 `1-1-2`，數學上已無法 `>= 4/6` → **ROLLBACK**。
    - **Round 2**（`persona.ts` 移除「靠腰」明確點名）：`1-3-2`（雖修掉 `02` 的 `HF-DB-RECITE`，但削弱台味語氣導致 `04/05/06` 落敗）→ **ROLLBACK**。
    - **Round 3**（`persona.ts` 第 13 行釐清筆記屬於對方並維持台味錨點）：`0-0-5`（`06` 遇 Free Tier 429，數學上無法達標）→ **ROLLBACK & 觸發 3 連敗熔斷**，停留在已驗證強健的 Phase 1 Baseline（`d3509ab`）。

---

## 目錄結構

```text
newaibo/
├── AGENTS.md                         # 專案憲法
├── scripts/guard.mjs                 # 自動化架構、負面規則、金鑰外洩與情境守衛
├── src/
│   ├── core/                         # 6/6 檔、536/1,000 行（零 runtime 依賴）
│   │   ├── types.ts                  # Glass-Box 與 TurnTrace 型別契約
│   │   ├── llm.ts                    # OpenAI 相容薄封裝（含 429/5xx 退避）
│   │   ├── persona.ts                # 阿圓台式日常熟人設定（純正向描述）
│   │   ├── notebook.ts               # 單一 Markdown 活筆記本清洗與背景精煉
│   │   ├── prompt.ts                 # 純函式 prompt 組裝（<= 1,200 字）
│   │   └── chat.ts                   # 主引擎：每輪 1 次主呼叫，每 3 輪背景精煉筆記
│   ├── cli/chat.ts                   # 終端機互動聊天（/xray, /notebook, /flush）
│   └── web/                          # 單頁 Web X-Ray 介面（node:http + 原生 HTML/JS）
├── eval/
│   ├── scenarios/01..06-*.json       # 6 個鎖定黃金多輪情境
│   ├── rubric.ts                     # 評分維度、Hard Fail 紅線、晉級/回滾邏輯
│   ├── openai-compat.ts              # OpenAI 相容評測呼叫器與 .env 載入器
│   ├── sim-user.ts                   # 獨立模擬使用者 QA 執行器
│   ├── judge.ts                      # 雙向盲測（交換甲乙）獨立評審
│   ├── run-ab.ts                     # A/B 盲測 CLI（支援 --dry-run / --audit-baseline）
│   └── ledger.md                     # 完整實驗帳本與 Phase 2 熔斷總結
├── tests/                            # 6 個測試檔、28 項單元／整合測試
└── .agents/
    ├── hooks.json                    # PreToolUse / PostToolUse / Stop 硬執法
    ├── hooks/*.mjs                   # Hook 實作腳本
    └── skills/self-improve-loop/     # /goal 自檢循環與 3-5 輪熔斷 Skill
```

---

## 快速開始

```bash
cp .env.example .env      # 填入 GEMINI_API_KEY 或其他 OpenAI 相容供應商金鑰
npm install

# 啟動 Web X-Ray 透視聊天介面（預設 http://localhost:3030）
npm run web

# 或啟動終端機互動聊天
npm run chat

# 驗證與測試
npm run verify            # typecheck + guard + vitest (28 tests)
npm run eval:dry          # 以 deterministic stub 驗證 6 情境雙向盲測管線

# 執行真實 6 情境雙向盲測（改前 HEAD vs 當前 Working Tree）
npm run eval:ab -- --hypothesis "說明單一假說"
```

> **免費方案小提示**：`eval/openai-compat.ts` 預設 Judge 模型為 `gemini-3-flash-preview`（Free Tier 約 20 req/day）；若達上限，可在 `.env` 或指令前改用 `JUDGE_MODEL=gemini-3.1-flash-lite-preview`。
