import fs from 'node:fs';
import path from 'node:path';
import type {
  FormalRunSummary,
  RecurringFailureReport,
  RunModelsMeta,
} from './audit.js';
import { sanitizeSecrets } from './openai-compat.js';
import type {
  AbVerdict,
  GoldenScenario,
  JudgePassMeta,
  ScenarioBlindResult,
  ScenarioInfraError,
} from './rubric.js';
import type { ScenarioRunResult } from './sim-user.js';

export interface ReportArtifactPair {
  baseline?: ScenarioRunResult;
  candidate?: ScenarioRunResult;
}

export interface AuditReportInput {
  runId: string;
  timestamp: string;
  hypothesis: string;
  models?: RunModelsMeta;
  scenarios: GoldenScenario[];
  verdict: AbVerdict;
  artifacts: Record<string, ReportArtifactPair>;
  recentRuns: FormalRunSummary[];
  recurringAlert: RecurringFailureReport;
  incidentPath?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeMdCell(raw: string): string {
  return raw.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function formatRetrySummary(
  httpStatuses: Array<number | undefined>,
  contractRetries: number,
  finishReasons: Array<string | null | undefined>,
): string {
  const parts: string[] = [];
  if (httpStatuses.length > 0) {
    const counts = new Map<string, number>();
    for (const s of httpStatuses) {
      const k = s !== undefined ? String(s) : 'net';
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const detail = [...counts.entries()].map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join(',');
    parts.push(`retried ${httpStatuses.length}x: ${detail}`);
  }
  if (contractRetries > 0) {
    parts.push(`contractRetry ${contractRetries}x`);
  }
  if (finishReasons.some((f) => f === 'length')) {
    parts.push('TRUNCATED(length)');
  }
  return parts.length > 0 ? parts.join('; ') : '0';
}

function buildScenarioRetrySummary(
  result?: ScenarioBlindResult,
  errs: ScenarioInfraError[] = [],
): { total: number; label: string; truncated: boolean } {
  const httpStatuses: Array<number | undefined> = [];
  const finishReasons: Array<string | null | undefined> = [];
  let contractRetries = 0;

  if (result?.pass1Meta) {
    for (const r of result.pass1Meta.retries) httpStatuses.push(r.status);
    contractRetries += result.pass1Meta.contractRetries;
    finishReasons.push(result.pass1Meta.finishReason);
  }
  if (result?.pass2Meta) {
    for (const r of result.pass2Meta.retries) httpStatuses.push(r.status);
    contractRetries += result.pass2Meta.contractRetries;
    finishReasons.push(result.pass2Meta.finishReason);
  }
  for (const e of errs) {
    for (const r of e.retries) httpStatuses.push(r.status);
    contractRetries += e.contractRetries ?? 0;
    finishReasons.push(e.finishReason);
  }

  const total = httpStatuses.length + contractRetries;
  const truncated = finishReasons.some((f) => f === 'length');
  return {
    total,
    label: formatRetrySummary(httpStatuses, contractRetries, finishReasons),
    truncated,
  };
}

function verdictEmoji(v: AbVerdict['verdict']): string {
  if (v === 'PROMOTE') return '🟢';
  if (v === 'ROLLBACK') return '🟡';
  return '🔴';
}

function verdictLabel(v: AbVerdict['verdict']): string {
  if (v === 'INVALID_RUN') return 'INVALID_RUN (INFRA ERROR)';
  return v;
}

function formatPassLabel(
  result: ScenarioBlindResult | undefined,
  pass: 'pass1' | 'pass2',
): string {
  if (!result) return '—';
  const raw = pass === 'pass1' ? result.pass1.winner : result.pass2.winner;
  const mapped = pass === 'pass1' ? result.pass1WinnerMapped : result.pass2WinnerMapped;
  const hf =
    pass === 'pass1'
      ? [...result.pass1.hardFailsA.map((h) => `B:${h}`), ...result.pass1.hardFailsB.map((h) => `C:${h}`)]
      : [...result.pass2.hardFailsA.map((h) => `C:${h}`), ...result.pass2.hardFailsB.map((h) => `B:${h}`)];
  return `${raw}→${mapped}${hf.length ? ` [${hf.join(',')}]` : ''}`;
}

function computeLineDiff(before: string, after: string): Array<{ type: 'same' | 'del' | 'add'; text: string }> {
  const bLines = before.split(/\r?\n/);
  const aLines = after.split(/\r?\n/);
  const bSet = new Set(bLines);
  const aSet = new Set(aLines);
  const out: Array<{ type: 'same' | 'del' | 'add'; text: string }> = [];
  for (const line of bLines) {
    if (!aSet.has(line)) out.push({ type: 'del', text: line });
    else out.push({ type: 'same', text: line });
  }
  for (const line of aLines) {
    if (!bSet.has(line)) out.push({ type: 'add', text: line });
  }
  return out;
}

function getScenarioStatusRow(
  scenario: GoldenScenario,
  result: ScenarioBlindResult | undefined,
  errs: ScenarioInfraError[],
): {
  statusMd: string;
  statusKind: 'ok' | 'warn' | 'err' | 'missing';
  notebookMd: string;
  consistencyMd: string;
  retryInfo: { total: number; label: string; truncated: boolean };
  errorMd: string;
  rationaleMd: string;
} {
  const retryInfo = buildScenarioRetrySummary(result, errs);
  if (errs.length > 0) {
    const errorMd = errs
      .map((e) => `${e.stage}/${e.code}${e.httpStatus ? `(${e.httpStatus})` : ''}: ${sanitizeSecrets(e.message)}`)
      .join(' | ');
    return {
      statusMd: `❌ ERROR`,
      statusKind: 'err',
      notebookMd: result ? (result.notebookHealthOk ? 'PASS' : 'FAIL') : 'N/A',
      consistencyMd: '—',
      retryInfo,
      errorMd,
      rationaleMd: '—',
    };
  }
  if (!result) {
    return {
      statusMd: `⛔ MISSING`,
      statusKind: 'missing',
      notebookMd: scenario.midSessionTriggerTurn !== undefined ? 'MISSING' : 'N/A',
      consistencyMd: '—',
      retryInfo,
      errorMd: 'Scenario did not produce a judged result.',
      rationaleMd: '—',
    };
  }

  const consistencyMd =
    result.positionConsistency === 'consistent' ? '✅ 一致' : '⚠️ 位置矛盾';
  const notebookMd =
    scenario.midSessionTriggerTurn !== undefined
      ? result.notebookHealthOk
        ? '✅ PASS'
        : `❌ FAIL (${result.notebookHealthReasons.join('; ')})`
      : '—';
  const statusMd =
    retryInfo.total > 0
      ? `⚠️ OK (${retryInfo.label})`
      : `✅ OK (${result.winner})`;
  const rationaleMd = sanitizeSecrets(
    result.evidence.filter((e) => e && e.trim().length > 0).join(' / '),
  );

  return {
    statusMd,
    statusKind: retryInfo.total > 0 ? 'warn' : 'ok',
    notebookMd,
    consistencyMd,
    retryInfo,
    errorMd: result.notebookHealthOk ? '—' : result.notebookHealthReasons.join('; '),
    rationaleMd: rationaleMd || '—',
  };
}

export function generateMarkdownReport(input: AuditReportInput): string {
  const { runId, timestamp, hypothesis, models, scenarios, verdict, artifacts, recentRuns, recurringAlert, incidentPath } = input;
  const lines: string[] = [];

  lines.push(`# newaibo Eval Audit Report — \`${runId}\``);
  lines.push('');

  if (recurringAlert.tripped) {
    lines.push(`> **🚨 RECURRING FAILURE ALERT**: ${recurringAlert.message}`);
    lines.push('');
  }

  lines.push(`## ${verdictEmoji(verdict.verdict)} VERDICT: ${verdictLabel(verdict.verdict)}`);
  lines.push('');
  lines.push(`- **Completed**: \`${verdict.completedScenarioCount}/${verdict.expectedScenarioCount}\``);
  lines.push(`- **Score (C-B-T)**: \`${verdict.candidateWins}-${verdict.baselineWins}-${verdict.ties}\``);
  lines.push(`- **Candidate Hard Fails**: \`${verdict.candidateHardFails}\``);
  lines.push(`- **Judge / Infra Errors**: \`${verdict.infraErrors.length}\``);
  lines.push(`- **Total Retries**: \`${verdict.totalRetries}\``);
  lines.push(`- **Scenario 06 Notebook**: \`${verdict.scenario06NotebookOk ? 'PASS' : 'FAIL/MISSING'}\``);
  lines.push(`- **Hypothesis**: ${hypothesis}`);
  lines.push(`- **Timestamp**: \`${timestamp}\``);
  if (models) {
    lines.push(`- **Models**: chat=\`${models.chat}\`, sim_user=\`${models.simUser}\`, judge=\`${models.judge}\``);
  }
  if (incidentPath) {
    lines.push(`- **Incident Pack**: \`${incidentPath}\``);
  }
  lines.push(`- **Verdict Reasons**: ${verdict.reasons.join(' | ') || '—'}`);
  lines.push('');

  lines.push('## 歷史正式 Run 紅綠燈總覽');
  lines.push('');
  lines.push('| Status | Run ID | Completed | Score (C-B-T) | S06 NB | Retries | Anomalies | Hypothesis |');
  lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
  if (recentRuns.length === 0) {
    lines.push('| — | (no formal runs yet) | — | — | — | — | — | — |');
  } else {
    for (const r of recentRuns.slice(0, 10)) {
      lines.push(
        `| ${verdictEmoji(r.verdict)} ${r.verdict} | \`${r.runId}\` | ${r.completedScenarioCount}/${r.expectedScenarioCount} | ${r.candidateWins}-${r.baselineWins}-${r.ties} | ${r.scenario06NotebookOk ? 'PASS' : 'FAIL'} | ${r.totalRetries} | ${escapeMdCell(r.anomalySummary)} | ${escapeMdCell(r.hypothesis)} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 6 題明細表');
  lines.push('');
  lines.push('| Scenario | Status | Pass 1 (A=B,B=C) | Pass 2 (A=C,B=B) | Position Consistency | Notebook Health | Retries / Truncation | Error Details | Key Judge Rationale |');
  lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |');

  for (const s of scenarios) {
    const result = verdict.results.find((r) => r.scenarioId === s.id);
    const errs = verdict.infraErrors.filter((e) => e.scenarioId === s.id);
    const row = getScenarioStatusRow(s, result, errs);
    lines.push(
      `| \`${s.id}\` | ${escapeMdCell(row.statusMd)} | ${escapeMdCell(formatPassLabel(result, 'pass1'))} | ${escapeMdCell(formatPassLabel(result, 'pass2'))} | ${escapeMdCell(row.consistencyMd)} | ${escapeMdCell(row.notebookMd)} | ${escapeMdCell(row.retryInfo.label)} | ${escapeMdCell(row.errorMd)} | ${escapeMdCell(row.rationaleMd.slice(0, 220))} |`,
    );
  }
  lines.push('');

  lines.push('## 深查紀錄（錯誤、Raw Judge Output、對話對照、活筆記本 Diff）');
  lines.push('');

  for (const s of scenarios) {
    const result = verdict.results.find((r) => r.scenarioId === s.id);
    const errs = verdict.infraErrors.filter((e) => e.scenarioId === s.id);
    const pair = artifacts[s.id];

    lines.push(`### ${s.id} — ${s.title}`);
    lines.push('');

    if (errs.length > 0) {
      lines.push('**Raw Errors**:');
      for (const e of errs) {
        lines.push(`- \`${e.stage}\` / \`${e.code}\` (http=${e.httpStatus ?? 'n/a'}, finish=${e.finishReason ?? 'n/a'}, retries=${e.retries.length}, contractRetries=${e.contractRetries ?? 0}): ${sanitizeSecrets(e.message)}`);
        if (e.rawOutputs && e.rawOutputs.length > 0) {
          for (let i = 0; i < e.rawOutputs.length; i += 1) {
            lines.push(`  - Raw output #${i + 1}: \`\`\`\n${sanitizeSecrets(e.rawOutputs[i])}\n\`\`\``);
          }
        }
      }
      lines.push('');
    }

    if (result) {
      if (result.pass1Meta) {
        lines.push(`- **Pass 1 meta**: finish=\`${result.pass1Meta.finishReason ?? 'null'}\`, http=\`${result.pass1Meta.httpStatus ?? 'n/a'}\`, latency=\`${result.pass1Meta.latencyMs}ms\`, retries=\`${result.pass1Meta.retries.length}\`, contractRetries=\`${result.pass1Meta.contractRetries}\``);
        lines.push(`  \`\`\`json\n${sanitizeSecrets(result.pass1Meta.rawOutput)}\n  \`\`\``);
      }
      if (result.pass2Meta) {
        lines.push(`- **Pass 2 meta**: finish=\`${result.pass2Meta.finishReason ?? 'null'}\`, http=\`${result.pass2Meta.httpStatus ?? 'n/a'}\`, latency=\`${result.pass2Meta.latencyMs}ms\`, retries=\`${result.pass2Meta.retries.length}\`, contractRetries=\`${result.pass2Meta.contractRetries}\``);
        lines.push(`  \`\`\`json\n${sanitizeSecrets(result.pass2Meta.rawOutput)}\n  \`\`\``);
      }
      lines.push('');
    }

    if (pair?.baseline || pair?.candidate) {
      const bTurns = pair.baseline?.transcript ?? [];
      const cTurns = pair.candidate?.transcript ?? [];
      const maxLen = Math.max(bTurns.length, cTurns.length);
      lines.push('| # | Role | Baseline | Candidate |');
      lines.push('| :--- | :--- | :--- | :--- |');
      for (let i = 0; i < maxLen; i += 1) {
        const b = bTurns[i];
        const c = cTurns[i];
        const role = (b?.role ?? c?.role) === 'user' ? '使用者' : '角色';
        lines.push(
          `| ${i + 1} | ${role} | ${escapeMdCell(b?.content ?? '—')} | ${escapeMdCell(c?.content ?? '—')} |`,
        );
      }
      lines.push('');

      if (s.midSessionTriggerTurn !== undefined && pair.candidate) {
        const diffLines = computeLineDiff(pair.candidate.notebookBefore, pair.candidate.notebookAfter);
        lines.push(`**Candidate Notebook Diff (${pair.candidate.notebookAfter.length}/450 chars)**:`);
        lines.push('```diff');
        for (const d of diffLines) {
          const prefix = d.type === 'del' ? '- ' : d.type === 'add' ? '+ ' : '  ';
          lines.push(`${prefix}${d.text}`);
        }
        lines.push('```');
        lines.push('');
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

function renderPassMetaHtml(label: string, meta?: JudgePassMeta): string {
  if (!meta) return '';
  const retriesHtml =
    meta.retries.length > 0
      ? `<ul>${meta.retries
          .map(
            (r) =>
              `<li>attempt #${r.attempt}: status=<code>${r.status ?? 'net'}</code>, reason=${escapeHtml(sanitizeSecrets(r.reason))}, backoff=${r.backoffMs}ms, elapsed=${r.elapsedMs}ms</li>`,
          )
          .join('')}</ul>`
      : '<span>none</span>';

  return `
    <div class="meta-box">
      <h4>${escapeHtml(label)} Meta</h4>
      <div class="meta-kv">
        <span>finish_reason: <code>${escapeHtml(meta.finishReason ?? 'null')}</code></span>
        <span>http: <code>${escapeHtml(String(meta.httpStatus ?? 'n/a'))}</code></span>
        <span>latency: <code>${meta.latencyMs}ms</code></span>
        <span>http retries: <code>${meta.retries.length}</code></span>
        <span>contract retries: <code>${meta.contractRetries}</code></span>
        ${meta.model ? `<span>model: <code>${escapeHtml(meta.model)}</code></span>` : ''}
      </div>
      <div><strong>Retry timeline:</strong> ${retriesHtml}</div>
      <pre class="raw-json">${escapeHtml(sanitizeSecrets(meta.rawOutput))}</pre>
    </div>`;
}

export function generateHtmlReport(input: AuditReportInput): string {
  const { runId, timestamp, hypothesis, models, scenarios, verdict, artifacts, recentRuns, recurringAlert, incidentPath } = input;
  const bannerClass =
    verdict.verdict === 'PROMOTE'
      ? 'banner-promote'
      : verdict.verdict === 'ROLLBACK'
        ? 'banner-rollback'
        : 'banner-invalid';

  const recurringHtml = recurringAlert.tripped
    ? `<div class="alert-recurring"><strong>🚨 RECURRING FAILURE ALERT</strong> — ${escapeHtml(recurringAlert.message)}</div>`
    : '';

  const recentRows =
    recentRuns.length === 0
      ? '<tr><td colspan="8" class="muted">尚無正式評估紀錄</td></tr>'
      : recentRuns
          .slice(0, 10)
          .map((r) => {
            const cls =
              r.verdict === 'PROMOTE'
                ? 'pill-promote'
                : r.verdict === 'ROLLBACK'
                  ? 'pill-rollback'
                  : 'pill-invalid';
            return `<tr>
              <td><span class="pill ${cls}">${verdictEmoji(r.verdict)} ${escapeHtml(r.verdict)}</span></td>
              <td><code>${escapeHtml(r.runId)}</code></td>
              <td>${r.completedScenarioCount}/${r.expectedScenarioCount}</td>
              <td>${r.candidateWins}-${r.baselineWins}-${r.ties}</td>
              <td>${r.scenario06NotebookOk ? '✅ PASS' : '❌ FAIL'}</td>
              <td>${r.totalRetries}</td>
              <td>${escapeHtml(r.anomalySummary)}</td>
              <td>${escapeHtml(r.hypothesis)}</td>
            </tr>`;
          })
          .join('\n');

  const scenarioRows = scenarios
    .map((s) => {
      const result = verdict.results.find((r) => r.scenarioId === s.id);
      const errs = verdict.infraErrors.filter((e) => e.scenarioId === s.id);
      const row = getScenarioStatusRow(s, result, errs);
      const rowCls =
        row.statusKind === 'err' || row.statusKind === 'missing'
          ? 'row-error'
          : row.statusKind === 'warn'
            ? 'row-warn'
            : '';
      return `<tr class="${rowCls}">
        <td><strong>${escapeHtml(s.id)}</strong><div class="sub">${escapeHtml(s.title)}</div></td>
        <td><span class="status-tag status-${row.statusKind}">${escapeHtml(row.statusMd)}</span></td>
        <td><code>${escapeHtml(formatPassLabel(result, 'pass1'))}</code></td>
        <td><code>${escapeHtml(formatPassLabel(result, 'pass2'))}</code></td>
        <td>${escapeHtml(row.consistencyMd)}</td>
        <td>${escapeHtml(row.notebookMd)}</td>
        <td>${escapeHtml(row.retryInfo.label)}</td>
        <td class="err-cell">${escapeHtml(row.errorMd)}</td>
        <td class="rationale-cell">${escapeHtml(row.rationaleMd)}</td>
      </tr>`;
    })
    .join('\n');

  const detailBlocks = scenarios
    .map((s) => {
      const result = verdict.results.find((r) => r.scenarioId === s.id);
      const errs = verdict.infraErrors.filter((e) => e.scenarioId === s.id);
      const pair = artifacts[s.id];
      const openByDefault = errs.length > 0 || !result || !result.notebookHealthOk;

      const errHtml =
        errs.length > 0
          ? `<div class="error-panel"><h4>Raw Errors (${errs.length})</h4>${errs
              .map(
                (e) => `<div class="err-item">
                  <div><strong>${escapeHtml(e.stage)}</strong> / <code>${escapeHtml(e.code)}</code> · http=<code>${escapeHtml(String(e.httpStatus ?? 'n/a'))}</code> · finish=<code>${escapeHtml(e.finishReason ?? 'n/a')}</code> · retries=<code>${e.retries.length}</code> · contractRetries=<code>${e.contractRetries ?? 0}</code></div>
                  <p>${escapeHtml(sanitizeSecrets(e.message))}</p>
                  ${
                    e.retries.length > 0
                      ? `<ul>${e.retries
                          .map(
                            (r) =>
                              `<li>attempt #${r.attempt}: status=${escapeHtml(String(r.status ?? 'net'))}, reason=${escapeHtml(sanitizeSecrets(r.reason))}, backoff=${r.backoffMs}ms, elapsed=${r.elapsedMs}ms</li>`,
                          )
                          .join('')}</ul>`
                      : ''
                  }
                  ${(e.rawOutputs ?? [])
                    .map(
                      (raw, idx) =>
                        `<details><summary>Raw Output #${idx + 1}</summary><pre class="raw-json">${escapeHtml(sanitizeSecrets(raw))}</pre></details>`,
                    )
                    .join('')}
                </div>`,
              )
              .join('')}</div>`
          : '';

      const metaHtml =
        result?.pass1Meta || result?.pass2Meta
          ? `<div class="meta-grid">${renderPassMetaHtml('Pass 1 (A=baseline, B=candidate)', result.pass1Meta)}${renderPassMetaHtml('Pass 2 (A=candidate, B=baseline)', result.pass2Meta)}</div>`
          : '';

      let transcriptHtml = '';
      if (pair?.baseline || pair?.candidate) {
        const bTurns = pair.baseline?.transcript ?? [];
        const cTurns = pair.candidate?.transcript ?? [];
        const maxLen = Math.max(bTurns.length, cTurns.length);
        const rows = [];
        for (let i = 0; i < maxLen; i += 1) {
          const b = bTurns[i];
          const c = cTurns[i];
          const role = (b?.role ?? c?.role) === 'user' ? '使用者' : '角色';
          rows.push(`<tr>
            <td>${i + 1}</td>
            <td>${role}</td>
            <td class="pre-wrap">${escapeHtml(b?.content ?? '—')}</td>
            <td class="pre-wrap">${escapeHtml(c?.content ?? '—')}</td>
          </tr>`);
        }
        transcriptHtml = `<h4>A/B 對話逐字稿對照</h4>
          <table class="sub-table"><thead><tr><th>#</th><th>Role</th><th>Baseline</th><th>Candidate</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
      }

      let notebookHtml = '';
      if (s.midSessionTriggerTurn !== undefined && pair?.candidate) {
        const diffLines = computeLineDiff(pair.candidate.notebookBefore, pair.candidate.notebookAfter);
        const diffSpans = diffLines
          .map((d) => {
            const cls = d.type === 'del' ? 'diff-del' : d.type === 'add' ? 'diff-add' : 'diff-same';
            const prefix = d.type === 'del' ? '- ' : d.type === 'add' ? '+ ' : '  ';
            return `<div class="${cls}">${escapeHtml(prefix + d.text)}</div>`;
          })
          .join('');
        notebookHtml = `<h4>活筆記本前後 Diff（Candidate: ${pair.candidate.notebookAfter.length}/450 字）</h4>
          <div class="diff-box">${diffSpans}</div>
          ${pair.candidate.notebookMid ? `<details><summary>Turn ${s.midSessionTriggerTurn} 中場快照（${pair.candidate.notebookMid.length} 字）</summary><pre class="raw-json">${escapeHtml(pair.candidate.notebookMid)}</pre></details>` : ''}`;
      }

      const tag = errs.length > 0 ? '❌ ERROR' : !result ? '⛔ MISSING' : `✅ ${result.winner}`;
      return `<details class="scenario-detail"${openByDefault ? ' open' : ''}>
        <summary><strong>${escapeHtml(s.id)}</strong> — ${escapeHtml(s.title)} <span class="sum-tag">${escapeHtml(tag)}</span></summary>
        <div class="detail-body">
          ${errHtml}
          ${metaHtml}
          ${transcriptHtml}
          ${notebookHtml}
        </div>
      </details>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>newaibo Eval Audit Report — ${escapeHtml(runId)}</title>
<style>
  :root { color-scheme: dark; --bg:#0d1117; --card:#161b22; --line:#30363d; --text:#e6edf3; --muted:#8b949e; --green:#2ea043; --yellow:#d29922; --red:#f85149; --blue:#58a6ff; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--text); line-height:1.45; }
  main { max-width: 1380px; margin: 0 auto; padding: 20px; }
  .alert-recurring { background:#490202; border:2px solid var(--red); color:#ffdcd7; padding:14px 16px; border-radius:10px; margin-bottom:16px; font-size:15px; }
  .banner { border-radius:12px; padding:18px 20px; margin-bottom:20px; border:1px solid var(--line); background:var(--card); }
  .banner-promote { border-left:8px solid var(--green); }
  .banner-rollback { border-left:8px solid var(--yellow); }
  .banner-invalid { border-left:8px solid var(--red); background:#251114; }
  .banner h1 { margin:0 0 8px 0; font-size:22px; }
  .stats { display:flex; flex-wrap:wrap; gap:10px; margin:10px 0; }
  .stat { background:#0d1117; border:1px solid var(--line); border-radius:8px; padding:6px 12px; font-size:13px; }
  .stat strong { color:#fff; }
  .meta-line { color:var(--muted); font-size:12px; margin-top:6px; word-break:break-word; }
  section { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px; margin-bottom:18px; overflow-x:auto; }
  h2 { margin:0 0 12px 0; font-size:16px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { border:1px solid var(--line); padding:8px 10px; text-align:left; vertical-align:top; }
  th { background:#21262d; white-space:nowrap; }
  .sub { color:var(--muted); font-size:11px; margin-top:2px; }
  .muted { color:var(--muted); }
  .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; white-space:nowrap; }
  .pill-promote { background:#16381e; color:#7ee787; }
  .pill-rollback { background:#3b2e11; color:#f2cc60; }
  .pill-invalid { background:#490202; color:#ffa198; }
  .row-error { background:#2a1215; }
  .row-warn { background:#251f10; }
  .status-tag { font-weight:600; white-space:nowrap; }
  .status-err, .status-missing { color:#ffa198; }
  .status-warn { color:#f2cc60; }
  .status-ok { color:#7ee787; }
  .err-cell { max-width:260px; word-break:break-word; color:#ffdcd7; }
  .rationale-cell { max-width:300px; word-break:break-word; color:#c9d1d9; }
  .controls { display:flex; gap:8px; margin-bottom:10px; }
  button { background:#21262d; color:var(--text); border:1px solid var(--line); border-radius:6px; padding:6px 12px; cursor:pointer; font-size:12px; }
  button:hover { border-color:var(--blue); }
  details.scenario-detail { border:1px solid var(--line); border-radius:10px; margin-bottom:10px; background:#0d1117; }
  details.scenario-detail > summary { padding:10px 14px; cursor:pointer; list-style:none; display:flex; justify-content:space-between; align-items:center; }
  details.scenario-detail > summary:hover { background:#161b22; }
  .sum-tag { font-size:12px; color:var(--muted); }
  .detail-body { padding:12px 14px; border-top:1px solid var(--line); }
  .error-panel { background:#2a1215; border:1px solid var(--red); border-radius:8px; padding:10px 12px; margin-bottom:12px; }
  .err-item { margin-bottom:8px; }
  .meta-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap:12px; margin-bottom:12px; }
  .meta-box { background:#161b22; border:1px solid var(--line); border-radius:8px; padding:10px; }
  .meta-kv { display:flex; flex-wrap:wrap; gap:8px; font-size:12px; color:var(--muted); margin-bottom:6px; }
  .raw-json { background:#010409; border:1px solid var(--line); border-radius:6px; padding:8px; overflow-x:auto; white-space:pre-wrap; word-break:break-word; font-size:12px; }
  .pre-wrap { white-space:pre-wrap; word-break:break-word; }
  .diff-box { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; border:1px solid var(--line); border-radius:6px; overflow-x:auto; }
  .diff-del { background:#3c1618; color:#ffa198; padding:2px 8px; }
  .diff-add { background:#122d1a; color:#7ee787; padding:2px 8px; }
  .diff-same { color:var(--muted); padding:2px 8px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
  h4 { margin:10px 0 6px 0; font-size:13px; color:#c9d1d9; }
</style>
</head>
<body>
<main>
  ${recurringHtml}
  <header class="banner ${bannerClass}">
    <h1>${verdictEmoji(verdict.verdict)} VERDICT: ${escapeHtml(verdictLabel(verdict.verdict))}</h1>
    <div class="stats">
      <div class="stat">Completed: <strong>${verdict.completedScenarioCount}/${verdict.expectedScenarioCount}</strong></div>
      <div class="stat">Score (C-B-T): <strong>${verdict.candidateWins}-${verdict.baselineWins}-${verdict.ties}</strong></div>
      <div class="stat">Candidate Hard Fails: <strong>${verdict.candidateHardFails}</strong></div>
      <div class="stat">Judge / Infra Errors: <strong>${verdict.infraErrors.length}</strong></div>
      <div class="stat">Total Retries: <strong>${verdict.totalRetries}</strong></div>
      <div class="stat">Scenario 06 Notebook: <strong>${verdict.scenario06NotebookOk ? 'PASS' : 'FAIL / MISSING'}</strong></div>
    </div>
    <div class="meta-line"><strong>Run ID:</strong> <code>${escapeHtml(runId)}</code> · <strong>Time:</strong> <code>${escapeHtml(timestamp)}</code> · <strong>Hypothesis:</strong> ${escapeHtml(hypothesis)}</div>
    ${models ? `<div class="meta-line"><strong>Models:</strong> chat=<code>${escapeHtml(models.chat)}</code> · sim_user=<code>${escapeHtml(models.simUser)}</code> · judge=<code>${escapeHtml(models.judge)}</code></div>` : ''}
    ${incidentPath ? `<div class="meta-line"><strong>Incident Pack:</strong> <code>${escapeHtml(incidentPath)}</code></div>` : ''}
    <div class="meta-line"><strong>Reasons:</strong> ${escapeHtml(verdict.reasons.join(' | ') || '—')}</div>
  </header>

  <section>
    <h2>歷史正式 Run 紅綠燈總覽</h2>
    <table>
      <thead><tr><th>Status</th><th>Run ID</th><th>Completed</th><th>Score</th><th>S06 NB</th><th>Retries</th><th>Anomalies</th><th>Hypothesis</th></tr></thead>
      <tbody>${recentRows}</tbody>
    </table>
  </section>

  <section>
    <h2>6 題明細表</h2>
    <table>
      <thead><tr><th>Scenario</th><th>Status</th><th>Pass 1</th><th>Pass 2</th><th>Position Consistency</th><th>Notebook Health</th><th>Retries / Truncation</th><th>Error Details</th><th>關鍵裁判理由</th></tr></thead>
      <tbody>${scenarioRows}</tbody>
    </table>
  </section>

  <section>
    <h2>可摺疊深查區塊</h2>
    <div class="controls">
      <button type="button" onclick="document.querySelectorAll('details.scenario-detail').forEach(d=>d.open=true)">全部展開</button>
      <button type="button" onclick="document.querySelectorAll('details.scenario-detail').forEach(d=>d.open=false)">全部收合</button>
    </div>
    ${detailBlocks}
  </section>
</main>
</body>
</html>
`;
}

export function writeRunReports(opts: {
  runDir: string;
  latestReportDir?: string;
  input: AuditReportInput;
}): { runReportMd: string; latestReportMd?: string; latestReportHtml?: string } {
  fs.mkdirSync(opts.runDir, { recursive: true });
  const md = generateMarkdownReport(opts.input);
  const runReportMd = path.join(opts.runDir, 'REPORT.md');
  fs.writeFileSync(runReportMd, md, 'utf8');

  let latestReportMd: string | undefined;
  let latestReportHtml: string | undefined;
  if (opts.latestReportDir) {
    fs.mkdirSync(opts.latestReportDir, { recursive: true });
    latestReportMd = path.join(opts.latestReportDir, 'LATEST-REPORT.md');
    latestReportHtml = path.join(opts.latestReportDir, 'LATEST-REPORT.html');
    fs.writeFileSync(latestReportMd, md, 'utf8');
    fs.writeFileSync(latestReportHtml, generateHtmlReport(opts.input), 'utf8');
  }

  return { runReportMd, latestReportMd, latestReportHtml };
}
