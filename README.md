# newaibo

極簡、透明（Glass-Box）的台式日常 AI 陪伴聊天實驗專案。先建**憲法、架構守衛、盲測閉環與 Antigravity 自檢制度**，再寫核心對話引擎，徹底避免過度設計與維護空轉。

## 北極星目標（v0.1）

1. **自然記憶**：以單一精煉的 Markdown「活筆記本」（`<= 450` 字）取代向量資料庫與分數引擎，像真人印象般低調帶出、該忘會忘。
2. **說話自主性**：台式日常熟人感——有偏好、有小情緒、敢吐槽或拒絕，零順從客服腔。
3. **透明管線**：回覆階段永遠只有 1 次主 LLM 呼叫（零前處理 sidecar、零 tool schema）；每輪完整輸入／輸出與筆記本 diff 皆可供 X-Ray 透視。
4. **防空轉盲測閉環**：改前（`HEAD`）vs 改後（Working Tree）在 6 個黃金多輪情境進行**雙向盲測**，淨勝 `>= 4/6`、敗場 `<= 1` 且 0 Hard Fail 才允許晉級，否則自動回滾。

## 目前狀態：Phase 0（骨架與憲法已完成，尚無業務程式碼）

- `AGENTS.md`：專案憲法（體積紅線、單一假說、防作弊鎖、秘密衛生）。
- `scripts/guard.mjs`：架構體積、負面補丁詞、API 金鑰外洩與情境完整性守衛。
- `src/core/types.ts`：Glass-Box 對話引擎與 X-Ray `TurnTrace` 介面契約（**不含業務邏輯**）。
- `src/web/README.md`：Phase 1 單頁 X-Ray Web 介面佔位說明。
- `eval/`：6 個鎖定黃金情境、Rubric、模擬使用者 QA、雙向盲測 Judge、`run-ab.ts` 與 `ledger.md`。
- `.agents/`：Antigravity Lifecycle Hooks（防改題、防無收據 commit、即時守衛、收工閘門）與 `self-improve-loop` Skill。

## 目錄結構

```text
newaibo/
├── AGENTS.md                         # 專案憲法
├── scripts/guard.mjs                 # 自動化架構與秘密守衛
├── src/
│   ├── core/types.ts                 # 核心型別契約（Phase 1 上限 <= 6 檔 / <= 1,000 行）
│   └── web/README.md                 # Phase 1 單頁 X-Ray 說明
├── eval/
│   ├── scenarios/01..06-*.json       # 6 個鎖定黃金多輪情境
│   ├── rubric.ts                     # 評分維度、Hard Fail 紅線、晉級/回滾邏輯
│   ├── openai-compat.ts              # OpenAI 相容薄封裝與 .env 載入器
│   ├── sim-user.ts                   # 獨立模擬使用者 QA 執行器
│   ├── judge.ts                      # 雙向盲測（交換甲乙）獨立評審
│   ├── run-ab.ts                     # A/B 盲測 CLI（支援 --dry-run）
│   └── ledger.md                     # 實驗帳本
├── tests/                            # 情境、Rubric、守衛與 Hooks 單元測試
└── .agents/
    ├── hooks.json                    # PreToolUse / PostToolUse / Stop 硬執法
    ├── hooks/*.mjs                   # Hook 實作腳本
    └── skills/self-improve-loop/     # /goal 自檢循環與 3-5 輪熔斷 Skill
```

## 常用指令

```bash
cp .env.example .env      # 填入 GEMINI_API_KEY 或其他 OpenAI 相容供應商金鑰
npm install
npm run verify            # typecheck + guard + unit tests
npm run eval:dry          # 以 deterministic stub 驗證 6 情境雙向盲測管線
npm run eval:ab -- --hypothesis "說明單一假說"   # Phase 1 起執行真實 A/B 盲測
```
