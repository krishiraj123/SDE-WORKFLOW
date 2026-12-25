import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadProfile, mergeProfiles } from "../../src/core/config.mjs";
import { digestOutput } from "../../src/core/digest.mjs";
import {
  buildEnv,
  createHeadTailBuffer,
  resolveExecutable,
  runCommand,
} from "../../src/core/exec.mjs";
import {
  createTempSnapshot,
  getChangedEntries,
  getRepoIdentity,
  getUnifiedDiff,
  inspectFileEncoding,
  rollbackToTree,
} from "../../src/core/git.mjs";
import { recordMetric, readMetrics, summarizeMetrics } from "../../src/core/metrics.mjs";
import {
  hashAnchor,
  redactText,
  redactValue,
  verifyAndRedactAnchor,
} from "../../src/core/redact.mjs";
import {
  acquireLock,
  atomicWriteJson,
  computeRepoId,
  LockError,
  normalizePathForId,
  readCurrentPointer,
  writeCurrentPointer,
} from "../../src/core/state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const BIN = join(ROOT, "bin", "sde.mjs");

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fileHash(path) {
  if (!existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  const run = (args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r;
  };
  run(["init", "-b", "main"]);
  run(["config", "user.name", "Test User"]);
  run(["config", "user.email", "test@example.com"]);
  writeFileSync(join(dir, "tracked.txt"), "hello world\n", "utf8");
  run(["add", "tracked.txt"]);
  run(["commit", "-m", "init"]);
  return run;
}

describe("M1: exec.mjs", () => {
  it("enforces strict allowlist env profiles and forced telemetry opt-outs", () => {
    const sourceEnv = {
      PATH: "/usr/bin",
      HOME: "/home/dev",
      LC_ALL: "C.UTF-8",
      HTTPS_PROXY: "http://proxy.corp:8080",
      SECRET_CORP_TOKEN: "top-secret",
      KENDO_UI_LICENSE: "kendo-license-value-12345",
      DOTNET_CLI_TELEMETRY_OPTOUT: "0",
    };

    const base = buildEnv({ profile: "base", sourceEnv });
    assert.equal(base.PATH, "/usr/bin");
    assert.equal(base.LC_ALL, "C.UTF-8");
    assert.equal(base.HTTPS_PROXY, "http://proxy.corp:8080");
    assert.equal(base.SECRET_CORP_TOKEN, undefined);
    assert.equal(base.KENDO_UI_LICENSE, undefined);
    assert.equal(base.DOTNET_CLI_TELEMETRY_OPTOUT, "1");
    assert.equal(base.NG_CLI_ANALYTICS, "false");
    assert.equal(base.SEMGREP_SEND_METRICS, "off");

    const buildOnly = buildEnv({
      profile: "build-only",
      sourceEnv,
      allowlist: ["KENDO_UI_LICENSE"],
    });
    assert.equal(buildOnly.KENDO_UI_LICENSE, "kendo-license-value-12345");
    assert.equal(buildOnly.SECRET_CORP_TOKEN, undefined);
  });

  it("caps output with head+tail truncation marker", () => {
    const buf = createHeadTailBuffer(40);
    buf.append("A".repeat(30));
    buf.append("B".repeat(30));
    buf.append("C".repeat(30));
    assert.equal(buf.truncated, true);
    const out = buf.toString();
    assert.match(out, /^A{20}\n\.\.\. \[truncated 50 bytes\] \.\.\.\nC{20}$/);
  });

  it("runs JS scripts, supports stdin, handles ENOENT, and kills timed-out trees", async () => {
    const dir = makeTempDir("sde exec test ");
    try {
      const echoScript = join(dir, "echo.mjs");
      writeFileSync(
        echoScript,
        `let d=""; process.stdin.on("data", c => d += c); process.stdin.on("end", () => process.stdout.write("IN:" + d + "|ARG:" + process.argv[2]));\n`,
        "utf8"
      );

      const ok = await runCommand(echoScript, ["path with spaces"], { input: "ping" });
      assert.equal(ok.code, 0);
      assert.equal(ok.stdout, "IN:ping|ARG:path with spaces");

      const missing = await runCommand("definitely-nonexistent-sde-bin-xyz", []);
      assert.equal(missing.errorCode, "ENOENT");

      const sleeper = join(dir, "sleep.mjs");
      writeFileSync(sleeper, `setTimeout(() => console.log("done"), 15000);\n`, "utf8");
      const timed = await runCommand(sleeper, [], { timeoutMs: 250 });
      assert.equal(timed.timedOut, true);
      assert.ok(timed.durationMs < 5000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  if (process.platform === "win32") {
    it("resolves Windows npm-style .cmd JS shims without shell:true and blocks opaque shims", async () => {
      const dir = makeTempDir("sde cmd shim ");
      try {
        const jsDir = join(dir, "node_modules", "demo");
        mkdirSync(jsDir, { recursive: true });
        writeFileSync(join(jsDir, "cli.js"), `console.log("SHIM_OK:" + process.argv[2]);\n`);
        const jsShim = join(dir, "demo.cmd");
        writeFileSync(
          jsShim,
          `@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*\r\n`,
          "utf8"
        );
        const resolved = resolveExecutable(jsShim);
        assert.equal(resolved.ok, true);
        assert.equal(resolved.file, process.execPath);

        const ran = await runCommand(jsShim, ["hello world"]);
        assert.equal(ran.code, 0);
        assert.equal(ran.stdout.trim(), "SHIM_OK:hello world");

        const opaqueShim = join(dir, "opaque.cmd");
        writeFileSync(opaqueShim, `@ECHO off\r\necho hi\r\n`, "utf8");
        const blocked = await runCommand(opaqueShim, []);
        assert.equal(blocked.errorCode, "CMD_SHIM_UNSUPPORTED");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe("M1: redact.mjs", () => {
  it("redacts connection strings, tokens, JWTs, emails, and dynamic secrets", () => {
    const fakeToken = ["ghp_", "A".repeat(24)].join("");
    const fakeKendo = "KENDO_DEMO_SECRET_987654";
    const sample = [
      `Server=db.prod.local;Database=Orders;Password=SuperSecret!;`,
      `mongodb+srv://appuser:MongoPass123@cluster.local/db`,
      `rediss://:RedisPass456@cache.local:6380`,
      `Authorization: Bearer my.secret.tokenvalue`,
      `Token=${fakeToken}`,
      `Email=alice@example.com`,
      `License=${fakeKendo}`,
    ].join("\n");

    const { text, redactions } = redactText(sample, { extraSecrets: [fakeKendo] });
    assert.ok(redactions >= 6);
    assert.equal(text.includes("SuperSecret!"), false);
    assert.equal(text.includes("MongoPass123"), false);
    assert.equal(text.includes("RedisPass456"), false);
    assert.equal(text.includes("my.secret.tokenvalue"), false);
    assert.equal(text.includes(fakeToken), false);
    assert.equal(text.includes("alice@example.com"), false);
    assert.equal(text.includes(fakeKendo), false);

    const nested = redactValue({ note: `contact alice@example.com`, arr: [fakeKendo, 42] }, {
      extraSecrets: [fakeKendo],
    });
    assert.equal(nested.value.arr[1], 42);
    assert.equal(nested.value.note.includes("alice@example.com"), false);
  });

  it("verifies anchor against raw file BEFORE redacting secret lines", () => {
    const secretVal = "ProdPass987654!";
    const rawLine = `const conn = "Server=db;Password=${secretVal};";`;
    const fileContent = `line1\n${rawLine}\nline3\n`;

    const res = verifyAndRedactAnchor({ fileContent, rawAnchor: rawLine, lineHint: 2 });
    assert.equal(res.found, true);
    assert.equal(res.line, 2);
    assert.equal(res.anchorHash, hashAnchor(rawLine));
    assert.equal(res.redactedAnchor.includes(secretVal), false);
    assert.match(res.redactedAnchor, /REDACTED:secret/);
  });
});

describe("M1: digest.mjs", () => {
  it("strips MSBuild boilerplate, caps test stack traces, and stays within maxTokens", () => {
    const lines = [
      "Determining projects to restore...",
      "All projects are up-to-date for restore.",
      "Build succeeded.",
      "Failed Orders.Tests.CreateOrder_RejectsOtherTenant",
      "Expected: 403",
      "Actual: 200",
      ...Array.from({ length: 40 }, (_, i) => `   at Frame${i}() in File.cs:line ${i + 1}`),
      "Test Run Failed.",
      ...Array.from({ length: 500 }, (_, i) => `Noise warning CS0168 line ${i}: ${"x".repeat(40)}`),
    ];

    const res = digestOutput(lines.join("\n"), { maxTokens: 1500 });
    assert.ok(res.estimatedTokens <= 1500, `Expected <= 1500 tokens, got ${res.estimatedTokens}`);
    assert.equal(res.truncated, true);
    assert.match(res.text, /CreateOrder_RejectsOtherTenant/);
    assert.match(res.text, /Frame14/);
    assert.equal(res.text.includes("Frame20"), false);
    assert.equal(res.text.includes("Determining projects to restore"), false);
  });
});

describe("M1: state.mjs", () => {
  it("recovers dead PID locks, blocks on alive locks, and swaps current pointer atomically", () => {
    const dir = makeTempDir("sde state test ");
    try {
      const lockPath = join(dir, "repo.lock");

      // Simulate stale dead-PID lock
      writeFileSync(
        lockPath,
        JSON.stringify({
          pid: 99999999,
          host: hostname(),
          createdAt: new Date(Date.now() - 120_000).toISOString(),
          nonce: "deadnonce",
        }),
        "utf8"
      );

      const handle = acquireLock(lockPath, { waitMs: 500 });
      assert.throws(
        () => acquireLock(lockPath, { waitMs: 80, retryMs: 15 }),
        (err) => err instanceof LockError
      );
      handle.release();
      assert.equal(existsSync(lockPath), false);

      // Atomic pointer swap keeps previousVersion
      const stateRoot = join(dir, "state home");
      const p1 = writeCurrentPointer("0.1.0", { stateRoot });
      assert.equal(p1.version, "0.1.0");
      assert.equal(p1.previousVersion, null);

      const p2 = writeCurrentPointer("0.2.0", { stateRoot });
      assert.equal(p2.version, "0.2.0");
      assert.equal(p2.previousVersion, "0.1.0");
      assert.equal(readCurrentPointer(stateRoot).version, "0.2.0");

      atomicWriteJson(join(dir, "sample.json"), { ok: true });
      assert.deepEqual(JSON.parse(readFileSync(join(dir, "sample.json"), "utf8")), { ok: true });

      if (process.platform === "win32") {
        assert.equal(
          normalizePathForId("C:\\Users\\Demo\\Repo\\"),
          normalizePathForId("c:/Users/Demo/Repo")
        );
        assert.equal(
          computeRepoId("C:\\Users\\Demo\\.git"),
          computeRepoId("c:/Users/Demo/.git")
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("M1: git.mjs", () => {
  it("snapshots untracked files in paths with spaces without touching user index", async () => {
    const base = makeTempDir("sde git repo ");
    const repoDir = join(base, "my main repo");
    const wtDir = join(base, "my linked worktree");
    try {
      const git = initGitRepo(repoDir);

      // Stage a change in user's real index AND add an untracked file
      writeFileSync(join(repoDir, "tracked.txt"), "staged change\n", "utf8");
      git(["add", "tracked.txt"]);
      const indexBefore = fileHash(join(repoDir, ".git", "index"));

      const snapA = await createTempSnapshot(repoDir);
      try {
        writeFileSync(join(repoDir, "new untracked file.txt"), "secret line here\n", "utf8");
        writeFileSync(join(repoDir, "tracked.txt"), "working edit\n", "utf8");

        const diff = await getUnifiedDiff(repoDir, { fromTree: snapA.treeHash });
        assert.match(diff.patch, /new untracked file\.txt/);
        assert.match(diff.patch, /\+secret line here/);
        assert.match(diff.patch, /\+working edit/);

        // User's real .git/index must be byte-for-byte unchanged
        assert.equal(fileHash(join(repoDir, ".git", "index")), indexBefore);

        // Changed entries detect untracked add
        const { entries } = await getChangedEntries(repoDir, snapA.treeHash);
        const paths = entries.map((e) => e.path).sort();
        assert.deepEqual(paths, ["new untracked file.txt", "tracked.txt"]);

        // Rollback restores modified tracked file and deletes ONLY newly added untracked file
        const rb = await rollbackToTree(repoDir, { targetTree: snapA.treeHash });
        assert.deepEqual(rb.deleted, ["new untracked file.txt"]);
        assert.deepEqual(rb.restored, ["tracked.txt"]);
        assert.equal(existsSync(join(repoDir, "new untracked file.txt")), false);
        assert.equal(readFileSync(join(repoDir, "tracked.txt"), "utf8"), "staged change\n");
        assert.equal(fileHash(join(repoDir, ".git", "index")), indexBefore);
      } finally {
        snapA.cleanup();
      }

      // Linked worktree shares repoId with separate worktreeId
      git(["worktree", "add", "-b", "wt-branch", wtDir]);
      const mainId = await getRepoIdentity(repoDir);
      const wtId = await getRepoIdentity(wtDir);
      assert.equal(mainId.repoId, wtId.repoId);
      assert.notEqual(mainId.worktreeId, wtId.worktreeId);
    } finally {
      spawnSync("git", ["worktree", "remove", "--force", wtDir], { cwd: repoDir });
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("detects BOM, CRLF/LF/mixed EOL, and binary files accurately", () => {
    assert.deepEqual(inspectFileEncoding(Buffer.from("a\r\nb\r\n")), {
      bom: "none",
      isBinary: false,
      eol: "crlf",
    });
    assert.deepEqual(
      inspectFileEncoding(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a\nb\n")])),
      { bom: "utf8bom", isBinary: false, eol: "lf" }
    );
    assert.deepEqual(inspectFileEncoding(Buffer.from("a\r\nb\n")), {
      bom: "none",
      isBinary: false,
      eol: "mixed",
    });
    assert.deepEqual(inspectFileEncoding(Buffer.from([0x89, 0x50, 0x00, 0x47])), {
      bom: "none",
      isBinary: true,
      eol: "none",
    });
  });
});

describe("M1: config.mjs, metrics.mjs, and sde stats", () => {
  it("merges layered profiles with union/replace semantics and catches circular extends", () => {
    const merged = loadProfile({
      profileName: "legacy-large",
      stackNames: ["angular19", "dotnet10"],
      repoProfile: {
        name: "my-repo",
        test: { allowedProjects: ["tests/Unit.Tests.csproj"] },
        env: { buildAllowlist: ["CUSTOM_KEY"] },
      },
    });
    assert.equal(merged.build.timeoutSec, 900);
    assert.ok(merged.env.buildAllowlist.includes("KENDO_UI_LICENSE"));
    assert.ok(merged.env.buildAllowlist.includes("CUSTOM_KEY"));
    assert.ok(merged.lenses.enabled.includes("angular19"));
    assert.ok(merged.lenses.enabled.includes("dotnet10"));
    assert.deepEqual(merged.test.allowedProjects, ["tests/Unit.Tests.csproj"]);

    const direct = mergeProfiles({ a: 1, protectedPaths: ["x"] }, { protectedPaths: ["x", "y"] });
    assert.deepEqual(direct.protectedPaths, ["x", "y"]);

    const tmpProfiles = makeTempDir("sde circular ");
    try {
      writeFileSync(join(tmpProfiles, "defaults.json"), JSON.stringify({ name: "defaults" }));
      writeFileSync(join(tmpProfiles, "a.json"), JSON.stringify({ name: "a", extends: ["b"] }));
      writeFileSync(join(tmpProfiles, "b.json"), JSON.stringify({ name: "b", extends: ["a"] }));
      assert.throws(
        () => loadProfile({ profileName: "a", profilesDir: tmpProfiles }),
        /Circular profile extends/
      );
    } finally {
      rmSync(tmpProfiles, { recursive: true, force: true });
    }
  });

  it("records metrics safely and serves sde stats on an isolated SDE_WORKFLOW_HOME", async () => {
    const base = makeTempDir("sde stats ");
    const repoDir = join(base, "repo");
    const homeDir = join(base, "sde-home");
    try {
      initGitRepo(repoDir);
      const id = await getRepoIdentity(repoDir);

      await recordMetric(
        id.repoId,
        {
          taskId: "t1",
          mode: "standard",
          riskTier: 1,
          role: "reviewer-correctness",
          outcome: "done",
          calls: 2,
          tokensIn: 1200,
          tokensOut: 300,
          tokenSource: "estimated",
          wallMs: 4200,
          gateMs: 1200,
          rollbacks: 0,
          rounds: 1,
          escapedBug: false,
        },
        { stateRoot: homeDir }
      );

      const loaded = readMetrics(id.repoId, { stateRoot: homeDir });
      assert.equal(loaded.length, 1);
      const summary = summarizeMetrics(loaded);
      assert.equal(summary.totalTokens, 1500);
      assert.equal(summary.estimatedCount, 1);

      const cli = spawnSync(process.execPath, [BIN, "stats", "--repo", repoDir, "--json"], {
        encoding: "utf8",
        env: { ...process.env, SDE_WORKFLOW_HOME: homeDir },
      });
      assert.equal(cli.status, 0, cli.stderr);
      const parsed = JSON.parse(cli.stdout);
      assert.equal(parsed.repoId, id.repoId);
      assert.equal(parsed.totalTokens, 1500);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
