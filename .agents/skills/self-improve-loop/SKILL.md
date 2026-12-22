---
name: self-improve-loop
description: >-
  Runs the isolated Builder / Simulated-User QA / Independent Blind Judge / Diagnostician
  improvement loop with a dual circuit breaker (max 5 total rounds or 3 consecutive rollbacks).
  Use this skill whenever the user invokes /goal or asks to iteratively improve conversation
  quality, natural memory, or persona autonomy in newaibo.
---

# `self-improve-loop` — 防空轉自檢循環 SOP

本 Skill 確保每次 `/goal` 迭代都符合「**單一假說、雙向盲測、沒贏就回滾、角色隔離、雙重熔斷**」。

---

## Phase A：讀史定基（啟動前必做）

1. 閱讀 `AGENTS.md` 確認所有硬紅線與 Non-Goals。
2. 閱讀 `eval/ledger.md`，**避開所有已證實失敗或被回滾的假說**。
3. 執行 `npm run eval:audit-check` 確認近期正式評測無連續異常熔斷；若退出碼為 `3`（同一題連續 2 次出現評測／裁判系統錯誤），立即停機先修評測工具。
4. 確認 `git status --short` 乾淨（無殘留失敗實驗），並記下目前基準 commit hash。
5. 初始化計數器：`totalRounds = 0`、`consecutiveRollbacks = 0`。

---

## Phase B：Builder 單一假說迭代

每輪開始時（`totalRounds += 1`）：
1. 根據 `eval/ledger.md` 與上一輪獨立診斷官報告，提出 **1 個**明確、可證偽的假說（例如：「把 `persona.ts` 對低能量短句的回應傾向改成分享自身小日常，降低審問感」）。
2. 在 `src/core/` 做**最小改動**（禁止順手重構、禁止碰 `eval/scenarios/`、`eval/rubric.ts`、`eval/judge.ts`、`eval/sim-user.ts`）。
3. 執行本地守衛與單元測試：
   ```bash
   npm run verify
   ```
   若失敗，先修至全綠才允許進入盲測。

---

## Phase C：獨立模擬使用者 QA ＋ 雙向盲測 Judge

執行專案 CLI（真實模型彼此隔離）：
```bash
npm run eval:ab -- --hypothesis "<本輪單一假說>"
```
- `eval/run-ab.ts` 會自動以 `git worktree` 載入未修改的 `HEAD` 當 `Baseline`，以 Working Tree 當 `Candidate`。
- 6 個黃金多輪情境皆採**交換甲乙順序的雙向盲測**。
- 檢查 exit code（`0` = `PROMOTE`、`2` = `ROLLBACK`、`3` = `INVALID_RUN`）與自動生成的 `eval/runs/<timestamp>/verdict.json`、`REPORT.md`、`eval/LATEST-REPORT.html`。

---

## Phase D：晉級、回滾或故障處置（嚴格角色隔離）

### 情境 1：`verdict === "PROMOTE"`
1. 確認 `eval/.last-pass.json` 已生成且符合當前 `src/core/` diff hash，且 `completedScenarioCount === 6`、`infraErrors.length === 0`。
2. 以 `npm run eval:audit-check -- --ledger-row eval/runs/<timestamp>` 產出機器核對列寫入 `eval/ledger.md`。
3. 建立單一目的 commit（只包含本輪假說改動與 `eval/ledger.md` 更新）。
4. 重置 `consecutiveRollbacks = 0`。

### 情境 2：`verdict === "ROLLBACK"`（含平手）
1. **立刻回滾**：
   ```bash
   git checkout -- src/
   ```
   （保留 `eval/runs/<timestamp>/` 供診斷，不提交任何失敗的 `src/` 變更。）
2. 以 `npm run eval:audit-check -- --ledger-row eval/runs/<timestamp>` 產出機器核對列寫入 `eval/ledger.md`。
3. `consecutiveRollbacks += 1`。
4. **啟動唯讀 `research` Subagent 作為「獨立診斷官」**（嚴禁 Builder 自己合理化失敗）：
   - 指示 Subagent 只讀檢視 `eval/runs/<timestamp>/verdict.json` 與 `transcripts.json` 及 `eval/ledger.md`。
   - 要求回報：(a) 逐字敗因證據、(b) 為何這不是隨機波動、(c) 下一輪建議的 **1 個**最小假說（或建議觸發熔斷）。

### 情境 3：`verdict === "INVALID_RUN"`（評測／裁判系統故障）
1. **嚴禁**手寫帳本掩蓋錯誤、**嚴禁**引用舊輪某題結果湊數、**嚴禁**寫入 `eval/.last-pass.json`。
2. 以 `npm run eval:audit-check -- --ledger-row eval/runs/<timestamp>` 如實記錄 `INVALID_RUN` 與錯誤清單至 `eval/ledger.md`。
3. 檢視 `data/incidents/incident-<timestamp>.json` 與 `eval/LATEST-REPORT.html` 的置頂錯誤／Raw Output。
4. 執行 `npm run eval:audit-check`；若觸發**動態連續異常熔斷**（同一題連續 2 輪系統錯誤），立即停機並要求先修復評測工具。
5. 所有錯誤注入測試與 `--dry-run` 必須輸出於獨立暫存目錄，禁止汙染正式 `eval/runs/`。

---

## Phase E：雙重熔斷（Circuit Breaker）

滿足任一條件立即停機，**禁止繼續開下一輪**：
- **條件 A**：`consecutiveRollbacks >= 3`（連續 3 輪打不贏舊版）。
- **條件 B**：`totalRounds >= 5`（達到單次 `/goal` 預算上限）。

停機收尾步驟：
1. 確認 `git status --short` 乾淨，程式停在最後一個 `PROMOTE` commit。
2. 在 `eval/ledger.md` 補上本次 `/goal` 的簡短總結。
3. 向使用者回報：
   - 本輪已證實晉級的改動與盲測比數。
   - 若觸發熔斷：明確列出卡關根因、已排除的假說、以及需要人類拍板的設計取捨。
