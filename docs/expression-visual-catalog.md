# Live2D Expression Visual Catalog（UG / Aibo）

> **Phase 1 視覺實測報告** — 透過真實瀏覽器（Google Chrome + SwiftShader WebGL）於 `src/web/audit-expressions.html` 逐一切換並截圖驗證。
> 全部 9 個 `.exp3.json`（含含空白檔名 `6i gi a ri.exp3.json`）均回傳 HTTP 200；修正 `audit-expressions.html` 內聯 favicon 後 **0 Console Error / 0 Page Error**。

---

## 1. 預設狀態與 9 個 `.exp3.json` 實測對照表

| ID / 檔案 | 截圖 | `.exp3.json` 參數（對照 `cdi3`） | 實際視覺畫面 | 分類 | 覆蓋五官／`mouth off` | 建議 Phase 4 對應／排除 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `default`（重置） | ![default](./assets/expression-audit/00_default.png) | 無（`resetExpression()`） | 半垂眼、`:3` 貓嘴、雙手抱熱飲保溫杯坐在電競椅上、右扶手有老倉鼠、黃色髮夾為閉眼微笑 | 基準待機 | 否（完整顯示基礎五官） | `neutral` / `relaxed` 待機基準 |
| `1desk` (`1desk.exp3.json`) | ![1desk](./assets/expression-audit/01_1desk.png) | `Param4` (`desk` = 1) | 臉部完全不變，畫面下方加上一張貼滿草莓／愛心／皇冠貼紙與三隻倉鼠的藍色桌子 | **純道具開關** | 否 | **排除（永不於情緒系統自動觸發）** |
| `2mic` (`2mic.exp3.json`) | ![2mic](./assets/expression-audit/02_2mic.png) | `Param` (`mic` = 1) | 臉部完全不變，左側伸入一支粉紫色愛心麥克風懸臂 | **純道具開關** | 否 | **排除（永不於情緒系統自動觸發）** |
| `3clever` (`3clever.exp3.json`) | ![3clever](./assets/expression-audit/03_3clever.png) | `Param10` (`1face-all`=1), `Param11` (`2face-clever`=1), `Param25` (`emoji`=0.6) | 並非「狡黠／得意」，而是**睜大亮眼、微微揚眉、黃色髮夾變成開心大笑**；仍保留抱熱飲杯姿勢與 `:3` 貓嘴 | **純情緒表情** | 換臉層（`Param10`），保留基礎貓嘴（無 `Param28`） | **核准：`happy` / `curious` / 興奮高強度** |
| `4OAO` (`4OAO.exp3.json`) | ![4OAO](./assets/expression-audit/04_4OAO.png) | `Param26` (`3face-OAO`=1), `Param10`, `Param34` (`hand`), `Param13` (`cup`), `Param28` (`mouth off`), `Param53` (`hand3`), `Param25`=0.6, `Param32` (`sweat1`) | 空白圓眼瞪大、張口驚嚇、右上 `!!!`、髮夾冒汗微笑、**放下熱飲杯並伸手** | **複合表情＋動作姿勢** | **是**（`Param10` + `Param28` 關閉基礎嘴） | **核准（僅強烈情境短暫觸發）：`surprised`** |
| `5QAQ` (`5QAQ.exp3.json`) | ![5QAQ](./assets/expression-audit/05_5QAQ.png) | `Param23` (`4face-QAQ`=1), `Param10`, `Param13` (`cup`), `Param34` (`hand`), `Param25`=0.8 | `><` 緊閉飆淚、波浪大哭嘴、右上大字 **`QAQ`**、抬袖掩面／放下熱飲杯、髮夾變哭喪臉 | **複合表情＋動作姿勢** | 覆蓋整臉（`Param10` + `Param23`，未設 `Param28` 但完全覆蓋五官） | **謹慎選用（極端委屈／撒嬌大哭才觸發）**；不適合日常溫和情緒 |
| `6i gi a ri` (`6i gi a ri.exp3.json`) | ![6i gi a ri](./assets/expression-audit/06_6i_gi_a_ri.png) | `Param24` (`5face-i gi a ri`=1), `Param10`, `Param28` (`mouth off`), `Param13` (`cup`), `Param25`=0.8, `Param33` (`sweat2`), `Param34` (`hand`) | 逆轉裁判「**议!**（簡體異議，左側被畫布裁切一半）」大氣泡、伸手指人、耳機閃星芒、半垂眼大笑、髮夾憂鬱冒汗、放下熱飲杯 | **複合表情＋動作姿勢（含梗圖氣泡）** | **是**（`Param10` + `Param28`） | **預設排除於自動情緒綁定**（氣泡會裁切且搶戲，僅保留手動 X-Ray 預覽／特定彩蛋） |
| `7keyboard` (`7keyboard.exp3.json`) | ![7keyboard](./assets/expression-audit/07_7keyboard.png) | `Param22` (`6face-kb`=1), `Param10`, `Param28` (`mouth off`), `Param13` (`cup`), `Param14` (`keyboard`), `Param25`=0.6, `Param33` (`sweat2`), `Param53` (`hand3`) | 前方跳出**粉紅鍵盤道具＋打字手勢**、紅眼狡黠壞笑、漫畫衝擊線、髮夾冒汗大笑 | **複合表情＋道具開關** | **是**（`Param10` + `Param28`） | **排除（含鍵盤道具，避免聊天時亂跳）** |
| `8punch` (`8punch.exp3.json`) | ![8punch](./assets/expression-audit/08_8punch.png) | `Param27` (`7face-punch`=1), `Param28` (`mouth off`), `Param10`, `Param13` (`cup`), `Param53` (`hand3`), `Param25`=1 | 額側紅色怒氣青筋 `💢`、皺眉張口大喊、亂翹怒毛、墨鏡髮夾、放下熱飲杯 | **複合表情＋動作姿勢** | **是**（`Param10` + `Param28`） | **謹慎選用／預設排除**（視覺侵略性高，僅限玩笑鬧氣／高強度 `teasing` 且須人工確認） |
| `9` (`9.exp3.json`) | ![9](./assets/expression-audit/09_9.png) | `Param48` (`+1`=1), `Param28` (`mouth off`) | **袈裟＋佛珠＋木魚＋木魚槌**（功德 +1 梗）、空洞 `O` 嘴念經、袖上冒汗笑臉 | **純道具／換裝開關** | **是**（`Param28`） | **排除（永不於情緒系統自動觸發）** |

> **觀察到的切換殘影現象**：在 650ms 截圖間隔下，`07_7keyboard` 左緣、`08_8punch`、`09_9` 偶有上一個 `.exp3.json` 的淡出殘影（來自 `pixi-live2d-display` 的 fade-out 混疊）。Phase 4 在 `expression-blender.ts` 切換不同 `.exp3.json` 前應確保完整退場或以短冷卻控制切換頻率。

---

## 2. 程序化臉部參數實測結果

| 預設組 | 截圖 | 參數設定 | 實測視覺觀察 | Phase 4 可用性 |
| :--- | :--- | :--- | :--- | :--- |
| 臉紅 `blush` | ![blush](./assets/expression-audit/10_param_blush.png) | `ParamCheek=1`, `ParamMouthForm=0.4`, `ParamAngleZ=6` | **無明顯臉紅**：即使 `ParamCheek=1`，模型臉頰未繪出明顯紅暈（僅輕微歪頭） | `ParamCheek` 在本模型無顯著視覺效果；`shy` 情緒建議改用**微歪頭＋視線偏移＋微抿嘴＋粒子愛心／微光**表現 |
| 笑眼＋微笑 `smile`（睜眼） | ![smile](./assets/expression-audit/11_param_smile.png) | `ParamEyeLSmile=1`, `ParamEyeRSmile=1`, `ParamMouthForm=1`, `ParamMouthOpenY=0.3`, `ParamCheek=0.45` | `ParamEyeLSmile/RSmile` 在睜眼時**無弧形笑眼變化**；僅 `:3` 貓嘴微張呈現開心說話感 | 開心說話口型可用；「笑眼」無法靠 `EyeSmile` 單獨達成 |
| 笑眼備案 `smile_alt`（`ParamLowerBodyX12`） | ![smile_alt](./assets/expression-audit/11b_param_smile_alt.png) | `ParamLowerBodyX12=1`, `ParamMouthForm=1`, `ParamMouthOpenY=0.35`, `ParamCheek=0.6` | `ParamLowerBodyX12` 同樣未在睜眼狀態改變眼型 | 不可單獨依賴 |
| 笑眼閉眼 `smile_closed` | ![smile_closed](./assets/expression-audit/11c_param_smile_closed.png) | `ParamEyeLOpen=0.15`, `ParamEyeROpen=0.15`, `ParamEyeLSmile=1`, `ParamEyeRSmile=1`, `ParamMouthForm=1`, `ParamMouthOpenY=0.25`, `ParamCheek=0.55` | **效果極佳**：柔和微瞇的幸福雙眼＋張開的 `:3` 笑口 | **推薦用於 `relaxed` / `tender` / `happy` 及摸頭回饋** |
| 微皺眉 `frown` | ![frown](./assets/expression-audit/12_param_frown.png) | `ParamBrowLY=-0.6`, `ParamBrowRY=-0.6`, `ParamBrowLAngle=-0.7`, `ParamBrowRAngle=-0.7`, `ParamMouthForm=-0.7` | 嘴型明顯收斂為不悅小三角，眉眼微沉 | **可用**（輕度困擾／吐槽／小抱怨） |
| 歪頭好奇 `curious_tilt` | ![curious](./assets/expression-audit/13_param_curious_tilt.png) | `ParamAngleZ=-16`, `ParamAngleY=6`, `ParamBrowLY=0.5`, `ParamBrowRY=0.5`, `ParamEyeBallX=0.35`, `ParamMouthOpenY=0.25` | 歪頭角度很可愛，但**未設 `ParamMouthForm=1` 時，`ParamMouthOpenY=0.25` 會把預設 `:3` 嘴變成小倒三角** | **可用（修正重點：`curious` 必須保留 `ParamMouthForm >= 0.4` 或維持 `ParamMouthOpenY=0`）** |
| 睏倦 `sleepy` | ![sleepy](./assets/expression-audit/14_param_sleepy.png) | `ParamEyeLOpen=0.42`, `ParamEyeROpen=0.42`, `ParamBrowLY=-0.25`, `ParamBrowRY=-0.25`, `ParamAngleY=-8`, `ParamAngleZ=8` | **效果極佳**：明顯半闔睏倦眼神＋低頭輕斜，非常符合深夜氛圍 | **推薦用於 `sleepy` 與深夜時段待機** |

---

## 3. 請人類審核確認事項（進入 Phase 2 / Phase 4 前）

1. **道具類永久排除清單**：`1desk`、`2mic`、`7keyboard`、`9` 均為純道具／換裝，建議在 Phase 4 嚴格排除於自動情緒映射。
2. **建議核准的 `.exp3.json` 映射**：
   - `happy`（高強度）→ `3clever`（實測為眼睛發亮＋髮夾開心大笑，與檔名不同）
   - `surprised`（高強度）→ `4OAO`（驚嚇 `!!!`）
   - `5QAQ` / `6i gi a ri` / `8punch`：是否皆排除於自動觸發，或僅允許特定高強度情境（如 `5QAQ` 委屈大哭、`8punch` 玩笑鬧脾氣）？
3. **日常溫和情緒主力方案**：因 `ParamCheek` 與睜眼 `ParamEyeLSmile/RSmile` 在此模型中視覺不明顯，建議 Phase 4 的日常溫和情緒以 **中性臉＋`AngleX/Y/Z`＋`EyeBallX/Y`＋`EyeLOpen/ROpen`＋`MouthForm`＋`BrowLY/RY`（搭配 `ParamMouthForm >= 0.4` 保護 `:3` 嘴型）** 為主，輔以粒子特效（愛心／微光）補足害羞與幸福感。
