import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";

const IS_WIN = process.platform === "win32";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

const BASE_ENV_KEYS = new Set([
  "PATH",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "WINDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "TERM",
  "COLORTERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "DOTNET_ROOT",
  "DOTNET_ROOT_X86",
  "NUGET_PACKAGES",
]);

const FORCED_ENV = Object.freeze({
  DOTNET_CLI_TELEMETRY_OPTOUT: "1",
  NG_CLI_ANALYTICS: "false",
  SEMGREP_SEND_METRICS: "off",
});

function keyMatchesAllowlist(key, allowUpper) {
  const upper = key.toUpperCase();
  return allowUpper.has(upper) || upper.startsWith("LC_");
}

export function buildEnv({
  profile = "base",
  sourceEnv = process.env,
  allowlist = [],
  extra = {},
} = {}) {
  if (profile !== "base" && profile !== "build-only" && profile !== "host-cli") {
    throw new Error(`Unknown env profile "${profile}".`);
  }

  const allowUpper = new Set(BASE_ENV_KEYS);
  if (profile === "build-only" || profile === "host-cli") {
    for (const key of allowlist) {
      if (typeof key === "string" && key.length > 0) {
        allowUpper.add(key.toUpperCase());
      }
    }
  }

  const env = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (keyMatchesAllowlist(key, allowUpper)) {
      env[key] = String(value);
    }
  }

  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) {
      env[key] = String(value);
    }
  }

  for (const [key, value] of Object.entries(FORCED_ENV)) {
    env[key] = value;
  }

  return env;
}

function findOnPath(command, pathEnv) {
  const dirs = (pathEnv || "").split(IS_WIN ? ";" : ":").filter(Boolean);
  const hasExt = extname(command) !== "";
  const exts = IS_WIN && !hasExt ? [".exe", ".cmd", ".bat", ".com"] : [""];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${command}${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function extractJsTargetFromCmdShim(shimPath) {
  let text;
  try {
    text = readFileSync(shimPath, "utf8");
  } catch {
    return null;
  }
  const shimDir = dirname(shimPath);
  const patterns = [
    /"%(?:dp0|~dp0)%[\\/]*([^"]+\.(?:mjs|cjs|js))"/i,
    /'%(?:dp0|~dp0)%[\\/]*([^']+\.(?:mjs|cjs|js))'/i,
    /"([^"]+\.(?:mjs|cjs|js))"\s+%\*/i,
  ];

  for (const re of patterns) {
    const match = re.exec(text);
    if (!match) continue;
    const rawTarget = match[1].replaceAll("\\", "/");
    const candidate = isAbsolute(rawTarget) ? rawTarget : resolve(shimDir, rawTarget);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveExecutable(command, { pathEnv = process.env.PATH ?? process.env.Path } = {}) {
  const lower = command.toLowerCase();
  if (lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".js")) {
    return { ok: true, file: process.execPath, prefixArgs: [command] };
  }

  let resolvedPath = command;
  if (IS_WIN) {
    const isExplicitPath = command.includes("\\") || command.includes("/") || /^[a-zA-Z]:/.test(command);
    if (!isExplicitPath) {
      const found = findOnPath(command, pathEnv);
      if (found) resolvedPath = found;
    } else if (!existsSync(command) && extname(command) === "") {
      for (const ext of [".exe", ".cmd", ".bat"]) {
        if (existsSync(`${command}${ext}`)) {
          resolvedPath = `${command}${ext}`;
          break;
        }
      }
    }

    const ext = extname(resolvedPath).toLowerCase();
    if (ext === ".cmd" || ext === ".bat") {
      const jsTarget = extractJsTargetFromCmdShim(resolvedPath);
      if (jsTarget) {
        return { ok: true, file: process.execPath, prefixArgs: [jsTarget] };
      }
      return {
        ok: false,
        errorCode: "CMD_SHIM_UNSUPPORTED",
        errorMessage: `Refusing to run Windows batch shim "${resolvedPath}" with shell:true and no JS entrypoint was found.`,
      };
    }
  }

  return { ok: true, file: resolvedPath, prefixArgs: [] };
}

export function createHeadTailBuffer(maxBytes = DEFAULT_MAX_OUTPUT_BYTES) {
  const limit = Math.max(2, Math.floor(maxBytes));
  const headLimit = Math.floor(limit / 2);
  const tailLimit = limit - headLimit;

  let headChunks = [];
  let headSize = 0;
  let tail = Buffer.alloc(0);
  let totalBytes = 0;

  return {
    append(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (buf.length === 0) return;

      if (headSize < headLimit) {
        const remaining = headLimit - headSize;
        const headSlice = buf.subarray(0, remaining);
        headChunks.push(headSlice);
        headSize += headSlice.length;
        const overflow = buf.subarray(headSlice.length);
        if (overflow.length > 0) {
          tail = Buffer.concat([tail, overflow]);
        }
      } else {
        tail = Buffer.concat([tail, buf]);
      }

      if (tail.length > tailLimit) {
        tail = tail.subarray(tail.length - tailLimit);
      }
    },
    get truncated() {
      return totalBytes > limit;
    },
    toString() {
      const head = Buffer.concat(headChunks);
      if (totalBytes <= limit) {
        return Buffer.concat([head, tail]).toString("utf8");
      }
      const omitted = totalBytes - head.length - tail.length;
      return `${head.toString("utf8")}\n... [truncated ${omitted} bytes] ...\n${tail.toString("utf8")}`;
    },
  };
}

export function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (IS_WIN) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }

  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
  }

  const timer = setTimeout(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 500);
  timer.unref();
}

export function runCommand(command, args = [], options = {}) {
  if (typeof command !== "string" || command.length === 0) {
    throw new TypeError("command must be a non-empty string.");
  }
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) {
    throw new TypeError("args must be an array of strings.");
  }

  const {
    cwd,
    input,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    envProfile = "base",
    envAllowlist = [],
    envExtra = {},
    sourceEnv = process.env,
  } = options;

  const env = buildEnv({
    profile: envProfile,
    sourceEnv,
    allowlist: envAllowlist,
    extra: envExtra,
  });

  const resolved = resolveExecutable(command, { pathEnv: env.PATH ?? env.Path });
  if (!resolved.ok) {
    return Promise.resolve({
      code: null,
      signal: null,
      stdout: "",
      stderr: resolved.errorMessage,
      truncated: false,
      timedOut: false,
      durationMs: 0,
      errorCode: resolved.errorCode,
      errorMessage: resolved.errorMessage,
    });
  }

  const startedAt = Date.now();
  const stdoutBuf = createHeadTailBuffer(maxOutputBytes);
  const stderrBuf = createHeadTailBuffer(maxOutputBytes);

  return new Promise((done) => {
    let settled = false;
    let timedOut = false;
    let spawnError = null;

    const child = spawn(resolved.file, [...resolved.prefixArgs, ...args], {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: !IS_WIN,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    timer.unref();

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({
        code,
        signal,
        stdout: stdoutBuf.toString(),
        stderr: stderrBuf.toString(),
        truncated: stdoutBuf.truncated || stderrBuf.truncated,
        timedOut,
        durationMs: Date.now() - startedAt,
        errorCode: spawnError?.code ?? null,
        errorMessage: spawnError?.message ?? null,
      });
    };

    child.stdout.on("data", (chunk) => stdoutBuf.append(chunk));
    child.stderr.on("data", (chunk) => stderrBuf.append(chunk));

    child.on("error", (err) => {
      spawnError = err;
      finish(null, null);
    });

    child.on("close", (code, signal) => {
      finish(code, signal);
    });

    if (input !== undefined && input !== null) {
      child.stdin.on("error", () => {
        // Child may exit before consuming stdin (e.g., ENOENT or early exit).
      });
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}
