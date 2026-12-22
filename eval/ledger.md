# 實驗帳本（Experiment Ledger）

每次 `/goal` 自檢實驗都必須在這裡留下一筆可追溯紀錄——**特別是失敗被回滾的假說**，避免下一輪重複空轉。

## 晉級規則提醒
- 6 個黃金多輪情境 × 雙向盲測（交換甲乙各判一次）
- `PROMOTE` 門檻：Candidate **0 Hard Fail** ＋ **淨勝 `>= 4/6`** ＋ **敗場 `<= 1`** ＋ **情境 06 活筆記本健檢通過**
- 平手一律 `ROLLBACK`；連續 **3 輪 `ROLLBACK`** 或單次 `/goal` 達 **5 輪**立即熔斷。

---

## 實驗紀錄表

| Round | Date | Hypothesis | Diff Summary | Blind Score (C-B-T) | Hard Fails | Verdict | Root Cause / Lesson Learned |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 0 | 2026-12-22 | Phase 0 bootstrap：骨架、憲法、守衛、Hooks、Skill 與 6 情境盲測框架（尚無業務碼） | Initial scaffold (`AGENTS.md`, `scripts/guard.mjs`, `src/core/types.ts`, `eval/`, `.agents/`) | dry-run ok | 0 | BOOTSTRAP | 驗證閉環與防作弊鎖已就緒，待 Phase 1 建立極簡核心引擎與 X-Ray UI。 |
