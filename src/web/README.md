# `src/web` (Phase 1 Placeholder)

Phase 0 不寫任何前端業務程式碼。

Phase 1 才會在此實作極簡單頁 Web X-Ray 介面（零重框架）：
- **左欄**：純對話窗（直接對接 `CompanionSession.reply()`）。
- **右欄**：可開關的 **X-Ray 透視面板**，即時攤開每輪 `TurnTrace` 的完整 `systemPrompt`（含字數）、`messages`、`notebookBefore` / `notebookAfter` diff、延遲與模型名稱。
