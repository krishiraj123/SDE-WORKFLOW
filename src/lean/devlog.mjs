import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { redactText, redactValue } from "../core/redact.mjs";
import {
  atomicWriteFile,
  atomicWriteJson,
  generateId,
  getWorktreeStateDir,
  readJsonSafe,
} from "../core/state.mjs";

export function getSnapshotPath(repoId, worktreeId, stateRoot) {
  return join(getWorktreeStateDir(repoId, worktreeId, stateRoot), "snapshot.json");
}

export function getDevLogPath(repoId, worktreeId, stateRoot) {
  return join(getWorktreeStateDir(repoId, worktreeId, stateRoot), "dev-log.jsonl");
}

export function loadSnapshot(repoId, worktreeId, { stateRoot } = {}) {
  return readJsonSafe(getSnapshotPath(repoId, worktreeId, stateRoot), null);
}

export function saveSnapshot(repoId, worktreeId, snapshot, { stateRoot } = {}) {
  const path = getSnapshotPath(repoId, worktreeId, stateRoot);
  atomicWriteJson(path, snapshot);
  return path;
}

export function startNewTaskLog(
  repoId,
  worktreeId,
  { goal, plannedFiles = [], startTreeHash, extraSecrets = [], stateRoot }
) {
  const taskId = generateId("ticket");
  const now = new Date().toISOString();
  const safeGoal = redactText(goal, { extraSecrets }).text.trim();

  const snapshot = {
    version: 1,
    taskId,
    goal: safeGoal,
    plannedFiles: [...new Set(plannedFiles.map((f) => String(f).replaceAll("\\", "/").replace(/^\.\//, "")))],
    startTreeHash,
    startedAt: now,
    updatedAt: now,
    checkAttempts: 0,
    failedTreeHashes: [],
    lastCheck: null,
  };
  saveSnapshot(repoId, worktreeId, snapshot, { stateRoot });

  const logPath = getDevLogPath(repoId, worktreeId, stateRoot);
  const firstEvent = {
    ts: now,
    taskId,
    event: "start",
    goal: safeGoal,
    plannedFiles: snapshot.plannedFiles,
    startTreeHash: startTreeHash.slice(0, 12),
  };
  atomicWriteFile(logPath, `${JSON.stringify(firstEvent)}\n`);

  return { taskId, snapshot, logPath };
}

export function appendDevLog(
  repoId,
  worktreeId,
  event,
  payload = {},
  { extraSecrets = [], stateRoot } = {}
) {
  const snapshot = loadSnapshot(repoId, worktreeId, { stateRoot });
  const logPath = getDevLogPath(repoId, worktreeId, stateRoot);
  const safePayload = redactValue(payload, { extraSecrets }).value;
  const entry = {
    ts: new Date().toISOString(),
    taskId: snapshot?.taskId ?? "no-ticket",
    event,
    ...safePayload,
  };
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");
  return entry;
}

export function readDevLog(repoId, worktreeId, { tail = 50, stateRoot } = {}) {
  const logPath = getDevLogPath(repoId, worktreeId, stateRoot);
  if (!existsSync(logPath)) return [];
  const entries = [];
  for (const line of readFileSync(logPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed));
    } catch {
      // Skip torn line cleanly
    }
  }
  return tail > 0 ? entries.slice(-tail) : entries;
}
