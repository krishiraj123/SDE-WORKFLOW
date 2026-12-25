import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getRepoStateDir, withLock } from "./state.mjs";

export function getMetricsPath(repoId, stateRoot) {
  return join(getRepoStateDir(repoId, stateRoot), "metrics.jsonl");
}

export async function recordMetric(repoId, entry, { stateRoot } = {}) {
  const metricsPath = getMetricsPath(repoId, stateRoot);
  const lockPath = `${metricsPath}.lock`;

  const record = {
    ts: entry.ts ?? new Date().toISOString(),
    taskId: String(entry.taskId ?? "unknown"),
    mode: String(entry.mode ?? "standard"),
    riskTier: Number.isInteger(entry.riskTier) ? entry.riskTier : 1,
    role: entry.role ? String(entry.role) : null,
    outcome: String(entry.outcome ?? "unknown"),
    calls: Number.isFinite(entry.calls) ? entry.calls : 0,
    tokensIn: Number.isFinite(entry.tokensIn) ? entry.tokensIn : 0,
    tokensOut: Number.isFinite(entry.tokensOut) ? entry.tokensOut : 0,
    tokenSource: entry.tokenSource === "reported" ? "reported" : "estimated",
    wallMs: Number.isFinite(entry.wallMs) ? entry.wallMs : 0,
    gateMs: Number.isFinite(entry.gateMs) ? entry.gateMs : 0,
    rollbacks: Number.isFinite(entry.rollbacks) ? entry.rollbacks : 0,
    rounds: Number.isFinite(entry.rounds) ? entry.rounds : 0,
    escapedBug: Boolean(entry.escapedBug),
  };

  await withLock(lockPath, () => {
    mkdirSync(dirname(metricsPath), { recursive: true });
    appendFileSync(metricsPath, `${JSON.stringify(record)}\n`, "utf8");
  });

  return record;
}

export function readMetrics(repoId, { stateRoot } = {}) {
  const metricsPath = getMetricsPath(repoId, stateRoot);
  if (!existsSync(metricsPath)) return [];

  const entries = [];
  const lines = readFileSync(metricsPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed));
    } catch {
      // Skip torn trailing line rather than crashing stats
    }
  }
  return entries;
}

export function summarizeMetrics(entries) {
  const taskIds = new Set();
  const byRole = {};
  let calls = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let reportedCount = 0;
  let estimatedCount = 0;
  let wallMs = 0;
  let gateMs = 0;
  let rollbacks = 0;
  let escapedBugs = 0;

  for (const e of entries) {
    taskIds.add(e.taskId);
    calls += e.calls ?? 0;
    tokensIn += e.tokensIn ?? 0;
    tokensOut += e.tokensOut ?? 0;
    if (e.tokenSource === "reported") reportedCount += 1;
    else estimatedCount += 1;
    wallMs += e.wallMs ?? 0;
    gateMs += e.gateMs ?? 0;
    rollbacks += e.rollbacks ?? 0;
    if (e.escapedBug) escapedBugs += 1;

    if (e.role) {
      const r = (byRole[e.role] ??= { count: 0, tokensIn: 0, tokensOut: 0 });
      r.count += 1;
      r.tokensIn += e.tokensIn ?? 0;
      r.tokensOut += e.tokensOut ?? 0;
    }
  }

  const tasks = taskIds.size;
  return {
    records: entries.length,
    tasks,
    calls,
    avgCallsPerTask: tasks > 0 ? Number((calls / tasks).toFixed(1)) : 0,
    tokensIn,
    tokensOut,
    totalTokens: tokensIn + tokensOut,
    reportedCount,
    estimatedCount,
    wallMs,
    gateMs,
    avgWallMsPerTask: tasks > 0 ? Math.round(wallMs / tasks) : 0,
    rollbacks,
    escapedBugs,
    escapeRate: tasks > 0 ? Number((escapedBugs / tasks).toFixed(3)) : 0,
    byRole,
  };
}

export function formatStatsSummary(summary) {
  if (summary.records === 0) {
    return "No metrics recorded yet for this repository.";
  }

  const lines = [
    `Tasks: ${summary.tasks} (${summary.records} records)`,
    `AI calls: ${summary.calls} total (avg ${summary.avgCallsPerTask}/task)`,
    `Tokens: ${summary.totalTokens} total (in ${summary.tokensIn}, out ${summary.tokensOut}; ${summary.reportedCount} reported, ${summary.estimatedCount} estimated)`,
    `Time: ${Math.round(summary.wallMs / 1000)}s total (gates ${Math.round(summary.gateMs / 1000)}s, avg ${Math.round(summary.avgWallMsPerTask / 1000)}s/task)`,
    `Rollbacks: ${summary.rollbacks} | Escaped bugs: ${summary.escapedBugs} (rate ${summary.escapeRate})`,
  ];

  const roleEntries = Object.entries(summary.byRole).sort((a, b) => b[1].tokensIn - a[1].tokensIn);
  for (const [role, data] of roleEntries.slice(0, 5)) {
    const avg = Math.round((data.tokensIn + data.tokensOut) / Math.max(1, data.count));
    lines.push(`  role ${role}: ${data.count} runs, avg ${avg} tokens`);
  }
  return lines.join("\n");
}
