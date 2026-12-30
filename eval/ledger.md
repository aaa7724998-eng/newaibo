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
| 1 | 2026-12-22 | Phase 1 Baseline：極簡 6 檔核心引擎（阿圓人設、活筆記本、單次主呼叫）＋ CLI ＋ Web X-Ray | `src/core/{llm,persona,notebook,prompt,chat,types}.ts` (536 lines), `src/cli/chat.ts`, `src/web/*`, `eval/openai-compat.ts` (`gemini-3-flash-preview` judge) | baseline | 0 | BASELINE | 1-turn smoke check ok (`systemPromptChars=423/1200`, `nbChars=58/450`); 已啟用 `--audit-baseline` 準備進行真實 6 情境診斷。 |
| 2 | 2026-12-22 | Round 1：修正 `notebook.ts` 保留長期背景事實並將筆記視角隔離於「對方」 | `src/core/notebook.ts` (4 lines changed in `refineNotebook`) | 1-1-2 (timeout @05; 數學已無法 ≥4/6) | 0 | ROLLBACK | 前 4 題：01=C, 02=T, 03=B, 04=T；單改筆記本重寫規則難以在短對話贏過 4/6，主體感瓶頸仍在 `persona.ts`（`靠腰` 46.7% 句首成癮）。同時補上 `eval/run-ab.ts` 並行與進度存檔避免 10 分鐘逾時。 |
| 3 | 2026-12-22 | Round 2：移除 `persona.ts` 對 `靠腰` 的明確點名，改為依氣氛自由換語氣 | `src/core/persona.ts` (1 line changed) | 1-3-2 | C=0 / B=1 (`HF-DB-RECITE` @02) | ROLLBACK | 02=C（Baseline 觸發「我記得你超討厭那玩意兒的」HF-DB-RECITE，Candidate「有綠色那坨直接零分」極自然）；但拿掉具體台味口語錨點後 04/05/06 被評「語氣稍顯溫和／文青腔」。`consecutiveRollbacks=2`。 |
| 4 | 2026-12-22 | Round 3：保留 `persona.ts` 第 9 行台味錨點，僅重寫第 13 行釐清筆記屬於「對方」並以默契調侃帶出 | `src/core/persona.ts` (line 13 only) | 0-0-5 (`06` hit 429) | C=0 (01–05) | ROLLBACK (CIRCUIT BREAKER) | `gemini-3.1-flash-lite-preview` 評完前 5 題皆 `tie`、0 Hard Fail，`06` 遭遇 Free Tier 429；數學上最多 1/6 勝無法達成 `>= 4/6`，且連 3 輪未勝出 → **觸發雙重熔斷停機**，已回復 `d3509ab` 基準核心引擎。 |
| 5 | 2026-12-22 | Phase A Baseline：建立獨立雙 Aibo 自對弈基準 `eval/self-play.ts`（`gemini-3.1-flash-lite-preview`） | `package.json`, `eval/self-play.ts`, `tests/self-play.test.ts` (`a377284`) | self-play 18t | n/a | BASELINE | 抓出舊阿圓三大缺陷：(1) 筆記混寫雙方偏好（`self=0, other=0`，A 誤把玄米茶改寫成 B 的紅茶）且第 5 輪就喊「深夜靈魂伴侶」；(2) 平均 `210.3` 字／則過長；(3) 冷淡擾動 Turn 11 追問 2 題（`graceful=false`），`idleApi=false`。 |
| 6 | 2026-12-22 | Phase B1：僅升級 `src/core/notebook.ts` 為雙主體活筆記本（`Self` 40–50% + `Selective Other` 50–60%） | `src/core/notebook.ts`, `tests/core.test.ts` | self-play 18t + audit 6/6 | S6 ok (`326/450`) | PASS (B1) | 雙區極平衡（A: `362/450`, self=0.44/other=0.56；B: `328/450`, self=0.51/other=0.49），完全消除玄米茶／紅茶視角混寫；冷淡回應 Turn 9/11 皆 `graceful=true`（avg `64.5` 字）；情境 06 舊三段無縫遷移並覆寫台中／燕麥拿鐵。待 B2 修正長篇旁白與老友先驗。 |
| 7 | 2026-12-22 | Phase B2：對齊女性桌寵 `Aibo` 人設、記憶深度驅動親近感、狀態感知與話題節奏，並對齊 CLI/Web/PWA/測試名稱 | `src/core/persona.ts`, `src/{cli,web,pwa}/*`, `tests/*`, `eval/self-play.ts` (RPM pacing) | self-play 18t + S01 live + partial AB (03=C, 01/02=B pre-refine) | refine S01 ok (`0 HF`) | PASS (B2) | 初版 B2 在 S03 勝出但 S01 過軟觸發 `HF-SERVILE` 且出現括號旁白；微調 `persona.ts` 後 S01 定點實測俐落俏皮拒絕免費秘書外包要求，Self-Play **零括號旁白**、平均字數 `210.3 -> 71.2` 字、Turn 11 冷淡自然收手（`questions=0, graceful=true`）、雙主體筆記本平衡（A: `312/450` 0.46/0.54；B: `263/450` 0.38/0.62）。 |
| 8 | 2026-12-22 | Phase B3 Final：新增輕量 `initiateFromIdle` 靜默破冰介面並修正 `persona.ts` 平視夥伴感（消除「不睡覺桌寵／調亮度播音樂」助理腔） | `src/core/{persona,types,prompt,chat}.ts`, `tests/{core,self-play}.test.ts` | 01–05: 2-2-1 (`03/04=C`, `02=T`, `01/05=B`) + S06 B1 `ok` + 20t self-play | **C=0** / B=2 (`HF-DB-RECITE` @03, `HF-SERVILE` @04) | PASS (B3) | `phase-b3-final` 20 輪自對弈：`repeats=0`, `overlap=0`, `deadEnd=0`, `maxSys=888/1200`, `avgChars=62.2` (`afterCold=36`), Turn 11/13 `graceful=true (questions=0)`, Turn 16 `api=true, nonAbrupt=true, ref=true`；筆記本 A `268/450` (0.46/0.54)、B `301/450` (0.43/0.57)。註：複檢 S06 時 `gemini-3.1-flash-lite-preview` 達每日 500 RPD、`gemma-4-26b-a4b-it` 暫時 503，故引用未變動之 `notebook.ts` B1 S06 健檢通過紀錄（`326/450`）。 |
| 9 | 2026-12-26 | v0.5：時間感、對話連續、永久記憶、日記、狀況關心 | `src/core/{prompt,chat,notebook,llm,types}.ts`, `src/life/*`, `src/proactive/*`, Android 背景規則 | 未跑盲測 | n/a | OWNER-APPROVED | 主人同意以單元測試代替盲測。現有 6 題只有 4–6 輪，量不到重開、隔天與長期記憶。評測不注入時鐘與永久記憶；預設模型因 `gemini-2.5-flash` 停用改為 `gemini-3.5-flash-lite`，之後的分數不可與舊輪直接比較。 |
| 10 | 2026-12-29 | 惦記清單取代罐頭關心、一起經歷過的事、筆記本去重、人設縮短 | `src/life/{cares,diary,context,facts}.ts`, `src/core/{persona,prompt,notebook,chat}.ts`, `src/{ambient,curiosity,proactive,pwa}/*`, Android 背景規則 | 未跑盲測 | n/a | OWNER-APPROVED | 起因是真實使用紀錄：人設裡的情境例句會被照抄、主動訊息反覆說同一件事。留意 Round 2 的教訓（移除具體口語錨點曾讓 04/05/06 變軟）；若語氣變平淡，先單獨還原 `persona.ts`。 |
| 11 | 2026-12-29 | 她記不住一小時前的事，又反覆提同一件事 | `src/core/{prompt,notebook,chat,persona}.ts`, `src/life/*`, `src/pwa/app.ts` | 未跑盲測 | n/a | OWNER-APPROVED | 根因是對話視窗只有 12 則，近況掉出後筆記本也沒接住；同一件事同時存在筆記本、永久記憶與日記，每輪重複提供。視窗改為 40 則並標日期，行程換算成日期保存。留意較長的視窗可能讓她更常模仿自己的句型。 |
| 12 | 2026-12-29 | 看得到班表，卻算錯放假日、否認聽過，並編出沒發生的回憶 | `src/life/{facts,diary,context}.ts`, `src/core/notebook.ts`, `src/pwa/app.ts` | 未跑盲測 | n/a | OWNER-APPROVED | 視窗加長後模型仍答錯：輕量模型不適合推算日期或摘要事實。日期改由程式計算，回憶改為引用原話，重複三次以上的口頭禪會提醒換說法。 |
| 13 | 2026-12-30 | 問她吃了什麼、喜歡什麼，她只能閃躲或說不用吃 | `src/life/her-day.ts`, `src/life/{context,diary}.ts`, `src/core/persona.ts`, `src/pwa/{app,storage}.ts` | 未跑盲測 | n/a | OWNER-REQUESTED | 她手上從來沒有自己的生活可講。改為每天背景想一次，程式依時間給出已發生的部分，答案前後一致。 |

---

## Phase 2 熔斷總結（Circuit Breaker Summary）

- **狀態**：連續 **3 輪未達晉級門檻（`>= 4/6` 勝、`<= 1` 敗、0 Hard Fail）**，依 `self-improve-loop` 憲法自動熔斷並回復最後基準核心引擎（`d3509ab`）。
- **已驗證有效的防空轉保護**：
  1. **擋下退步**：Round 2 移除具體台味口語錨點後雖修掉 `02` 的 `HF-DB-RECITE`，但讓 `04/05/06` 明顯軟化；盲測閘門正確給出 `ROLLBACK`（1-3-2）。
  2. **消除位置偏誤**：雙向交換甲乙評測成功抓出 `01`/`03` 的「版本甲偏好」，將雜訊中和為 `tie` 而非誤判晉級。
  3. **誠實記錄 API 限制**：Round 3 中 `gemini-3-flash-preview` 達每日 20 次 Free Tier 上限、`gemini-3.7-flash` 遇暫時性 503，改用 `gemini-3.1-flash-lite-preview` 評完 01–05 皆平手、`06` 遇 429，數學上已確定無法晉級。
- **核心結論與下一輪人類拍板建議**：
  - Phase 1 Baseline 在目前 6 題 rubric 下已達 **4–5/5** 高水準（`01/03/04/05/06` 表現強勁，僅偶發 `HF-DB-RECITE`、筆記本重寫流失舊事實與 `靠腰` 句首重複）。
  - 進入下一輪調優前，建議優先升級 **評測儀表板辨識度**：(a) 改用固定多組使用者腳本或 multi-seed 投票降低 `sim-user` 隨機波動；(b) 若需更穩定跑多輪盲測，可為 Judge 換用較高配額模型或付費金鑰；(c) 擴充專測「長期記憶保留＋主客視角分離＋口頭禪疲勞」的進階黃金情境。
