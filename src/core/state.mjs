import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";

const IS_WIN = process.platform === "win32";

export class LockError extends Error {
  constructor(message) {
    super(message);
    this.name = "LockError";
  }
}

export function normalizePathForId(inputPath) {
  let canonical;
  try {
    canonical = realpathSync.native(inputPath);
  } catch {
    canonical = resolve(inputPath);
  }
  let normalized = canonical.replaceAll("\\", "/");
  if (normalized.length > 1 && normalized.endsWith("/") && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }
  if (IS_WIN && /^[A-Z]:/.test(normalized)) {
    normalized = normalized[0].toLowerCase() + normalized.slice(1);
  }
  return normalized;
}

export function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function computeRepoId(gitCommonDir) {
  return sha256Hex(normalizePathForId(gitCommonDir)).slice(0, 16);
}

export function computeWorktreeId(worktreeRoot) {
  return sha256Hex(normalizePathForId(worktreeRoot)).slice(0, 16);
}

export function getStateRoot() {
  if (process.env.SDE_WORKFLOW_HOME && process.env.SDE_WORKFLOW_HOME.trim().length > 0) {
    return resolve(process.env.SDE_WORKFLOW_HOME);
  }
  return join(homedir(), ".sde-workflow");
}

export function getRepoStateDir(repoId, stateRoot = getStateRoot()) {
  return join(stateRoot, "state", repoId);
}

export function getWorktreeStateDir(repoId, worktreeId, stateRoot = getStateRoot()) {
  return join(getRepoStateDir(repoId, stateRoot), "worktrees", worktreeId);
}

export function getTaskDir(repoId, worktreeId, taskId, stateRoot = getStateRoot()) {
  return join(getWorktreeStateDir(repoId, worktreeId, stateRoot), "tasks", taskId);
}

export function generateId(prefix = "id") {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
}

export function atomicWriteFile(filePath, content, { encoding = "utf8" } = {}) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;

  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, encoding);
  const fd = openSync(tmpPath, "w");
  try {
    writeSync(fd, buf);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (!IS_WIN || (err.code !== "EPERM" && err.code !== "EACCES" && err.code !== "EBUSY")) {
        break;
      }
      sleepSync(15 * (attempt + 1));
    }
  }

  try {
    unlinkSync(tmpPath);
  } catch {
    // ignore cleanup failure
  }
  throw lastErr;
}

export function atomicWriteJson(filePath, data) {
  atomicWriteFile(filePath, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8" });
}

export function readJsonSafe(filePath, fallback = null) {
  if (!existsSync(filePath)) return fallback;
  return JSON.parse(readFileSync(filePath, "utf8"));
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function readLockMeta(lockPath) {
  try {
    return JSON.parse(readFileSync(lockPath, "utf8"));
  } catch {
    return null;
  }
}

function isLockStale(lockPath, meta, staleMs) {
  if (!meta) {
    try {
      return Date.now() - statSync(lockPath).mtimeMs > staleMs;
    } catch {
      return true;
    }
  }
  const currentHost = hostname();
  if (meta.host === currentHost) {
    return !isProcessAlive(meta.pid);
  }
  const createdMs = Date.parse(meta.createdAt);
  if (!Number.isFinite(createdMs)) return true;
  return Date.now() - createdMs > staleMs;
}

export function acquireLock(
  lockPath,
  { staleMs = 30_000, waitMs = 2_000, retryMs = 25, pid = process.pid } = {}
) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + waitMs;
  const nonce = randomBytes(8).toString("hex");
  const payload = JSON.stringify({
    pid,
    host: hostname(),
    createdAt: new Date().toISOString(),
    nonce,
  });

  while (true) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        writeSync(fd, payload, null, "utf8");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      let released = false;
      return {
        lockPath,
        nonce,
        release() {
          if (released) return;
          released = true;
          const current = readLockMeta(lockPath);
          if (current && current.nonce !== nonce) return;
          try {
            unlinkSync(lockPath);
          } catch (err) {
            if (err.code !== "ENOENT") throw err;
          }
        },
      };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;

      const meta = readLockMeta(lockPath);
      if (isLockStale(lockPath, meta, staleMs)) {
        try {
          unlinkSync(lockPath);
          continue;
        } catch (unlinkErr) {
          if (unlinkErr.code === "ENOENT") continue;
        }
      }

      if (Date.now() >= deadline) {
        const owner = meta ? `pid=${meta.pid} host=${meta.host}` : "unknown owner";
        throw new LockError(`Timed out acquiring lock ${lockPath} (${owner}).`);
      }
      sleepSync(retryMs);
    }
  }
}

export async function withLock(lockPath, fn, options = {}) {
  const handle = acquireLock(lockPath, options);
  try {
    return await fn();
  } finally {
    handle.release();
  }
}

export function getCurrentPointerPath(stateRoot = getStateRoot()) {
  return join(stateRoot, "current.json");
}

export function readCurrentPointer(stateRoot = getStateRoot()) {
  return readJsonSafe(getCurrentPointerPath(stateRoot), null);
}

export function writeCurrentPointer(version, { stateRoot = getStateRoot(), keepPrevious = true } = {}) {
  if (typeof version !== "string" || version.length === 0) {
    throw new TypeError("version must be a non-empty string.");
  }
  const pointerPath = getCurrentPointerPath(stateRoot);
  const existing = readCurrentPointer(stateRoot);
  const next = {
    version,
    previousVersion:
      keepPrevious && existing?.version && existing.version !== version
        ? existing.version
        : existing?.previousVersion ?? null,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(pointerPath, next);
  return next;
}
