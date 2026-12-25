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
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { getRepoIdentity } from "../../src/core/git.mjs";
import {
  detectLeanConfig,
  globMatch,
  saveLeanConfig,
} from "../../src/lean/config.mjs";
import {
  addLesson,
  loadLessons,
  matchLessons,
  removeLesson,
} from "../../src/lean/lessons.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const BIN = join(ROOT, "bin", "sde.mjs");

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fileHash(path) {
  return existsSync(path)
    ? createHash("sha256").update(readFileSync(path)).digest("hex")
    : null;
}

function initRepo(dir) {
  mkdirSync(dir, { recursive: true });
  const git = (args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r;
  };
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test User"]);
  git(["config", "user.email", "test@example.com"]);
  writeFileSync(join(dir, "app.cs"), "public class App\r\n{\r\n}\r\n", "utf8");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { test: "echo ok" } }), "utf8");
  git(["add", "."]);
  git(["commit", "-m", "init"]);
  return git;
}

function runSde(args, { cwd, stateHome, extraEnv = {} }) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      SDE_WORKFLOW_HOME: stateHome,
      ...extraEnv,
    },
  });
}

describe("Lean Kit: config detection & globs", () => {
  it("matches globs and detects dotnet/angular/kendo repos", () => {
    assert.equal(globMatch(".github/**", ".github/workflows/ci.yml"), true);
    assert.equal(globMatch("tsconfig.*.json", "tsconfig.app.json"), true);
    assert.equal(globMatch("src/Orders/**", "src/Orders/Sub/Svc.cs"), true);
    assert.equal(globMatch("src/Orders/*.cs", "src/Orders/Sub/Svc.cs"), false);

    const dir = makeTempDir("sde lean detect ");
    try {
      writeFileSync(join(dir, "Demo.slnx"), "<Solution />\n", "utf8");
      writeFileSync(join(dir, "angular.json"), "{}\n", "utf8");
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          dependencies: { "@progress/kendo-angular-grid": "19.0.0" },
          scripts: { lint: "eslint ." },
        }),
        "utf8"
      );
      const { config, warnings } = detectLeanConfig(dir);
      assert.deepEqual(config.stacks, ["dotnet", "angular", "kendo"]);
      assert.deepEqual(config.buildCmd, ["dotnet", "build", "Demo.slnx", "--no-restore"]);
      assert.deepEqual(config.allowEnv, ["KENDO_UI_LICENSE"]);
      assert.equal(config.lintCmd[0], "npm");
      assert.ok(warnings.some((w) => w.includes("2026-05-19")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Lean Kit: lessons.json", () => {
  it("deduplicates, redacts, tags, matches, removes, and protects user entries from auto eviction", async () => {
    const stateRoot = makeTempDir("sde lessons ");
    const repoId = "0123456789abcdef";
    try {
      const a1 = await addLesson(repoId, "Always filter queries by TenantId (avoid foo@bar.com)", {
        tags: ["dotnet", "auth"],
        source: "user",
        stateRoot,
      });
      assert.equal(a1.action, "added");
      assert.equal(a1.entry.text.includes("foo@bar.com"), false);

      const a2 = await addLesson(repoId, a1.entry.text, {
        tags: ["mssql"],
        source: "user",
        stateRoot,
      });
      assert.equal(a2.action, "updated");
      assert.equal(a2.entry.count, 2);
      assert.deepEqual(a2.entry.tags, ["dotnet", "auth", "mssql"]);

      await addLesson(repoId, "Always include CancellationToken in async repo methods", {
        tags: ["dotnet"],
        source: "user",
        stateRoot,
      });
      await addLesson(repoId, "Global: never swallow caught exceptions", {
        tags: [],
        source: "user",
        stateRoot,
      });
      await addLesson(repoId, "Unrelated Python formatting note", {
        tags: ["python"],
        source: "user",
        stateRoot,
      });

      const store = loadLessons(repoId, { stateRoot });
      const matched = matchLessons(store.entries, {
        changedFiles: ["src/Orders/OrderService.cs"],
        goal: "Fix order auth check",
        limit: 8,
      });
      assert.ok(matched.some((e) => e.text.includes("TenantId")));
      assert.ok(matched.some((e) => e.text.includes("CancellationToken")));
      assert.ok(matched.some((e) => e.text.includes("swallow")));
      assert.equal(matched.some((e) => e.text.includes("Python")), false);

      // Fill to 20 with 1 auto lesson + 15 more user lessons, verify auto is evicted instead of user
      await addLesson(repoId, "Auto hint", { source: "auto", templateId: "auto-test", stateRoot });
      for (let i = 0; i < 15; i += 1) {
        await addLesson(repoId, `Rule number ${i}`, { source: "user", stateRoot });
      }
      assert.equal(loadLessons(repoId, { stateRoot }).entries.length, 20);
      const overflow = await addLesson(repoId, "One more user rule", { source: "user", stateRoot });
      assert.equal(overflow.evicted?.source, "auto");
      await assert.rejects(
        () => addLesson(repoId, "Cannot fit 21st user rule", { source: "user", stateRoot }),
        /lessons\.json is full/
      );

      const removed = await removeLesson(repoId, a1.entry.id, { stateRoot });
      assert.equal(removed?.id, a1.entry.id);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});

describe("Lean Kit: full daily workflow (init -> start -> note -> check -> pack -> undo)", () => {
  it("runs clean flow, isolates build-only env, packs redacted handoff with lessons, and undoes safely", async () => {
    const base = makeTempDir("sde lean e2e ");
    const repoDir = join(base, "my daily repo");
    const stateHome = join(base, "sde home");
    const fakeKendo = "KENDO_REAL_SECRET_VALUE_999";

    try {
      const git = initRepo(repoDir);
      const id = await getRepoIdentity(repoDir);

      // Configure deterministic node scripts for build (needs KENDO_UI_LICENSE) and test (must NOT see it!)
      writeFileSync(
        join(repoDir, "build.mjs"),
        `if (process.env.KENDO_UI_LICENSE !== "${fakeKendo}") { console.error("MISSING_KENDO"); process.exit(1); }\nconsole.log("BUILD_OK");\n`,
        "utf8"
      );
      writeFileSync(
        join(repoDir, "test.mjs"),
        `import { readFileSync } from "node:fs";\n` +
          `if (process.env.KENDO_UI_LICENSE) { console.error("LEAKED_KENDO_TO_TESTS"); process.exit(1); }\n` +
          `if (readFileSync("app.cs", "utf8").includes("FAIL_TEST")) { console.error("Failed Demo.Test\\nExpected: 1\\nActual: 2"); process.exit(1); }\n` +
          `console.log("TEST_OK");\n`,
        "utf8"
      );
      git(["add", "."]);
      git(["commit", "-m", "add scripts"]);

      saveLeanConfig(
        id.repoId,
        {
          name: "daily-demo",
          stacks: ["dotnet"],
          buildCmd: ["node", "build.mjs"],
          testCmd: ["node", "test.mjs"],
          lintCmd: null,
          secretScan: true,
          protectedPaths: [".github/**", ".editorconfig"],
          allowEnv: ["KENDO_UI_LICENSE"],
          maxFixAttempts: 2,
          reviewMaxTokens: 4000,
        },
        { stateRoot: stateHome }
      );

      // Save a repo lesson + start ticket + log a decision containing PII to prove redaction
      assert.equal(
        runSde(["learn", "Always check TenantId before returning orders", "--tags", "dotnet"], {
          cwd: repoDir,
          stateHome,
        }).status,
        0
      );
      assert.equal(
        runSde(["start", "Add tenant check to App", "--files", "app.cs"], {
          cwd: repoDir,
          stateHome,
        }).status,
        0
      );
      assert.equal(
        runSde(["note", "Kept sync signature for legacy callers; owner alice@example.com"], {
          cwd: repoDir,
          stateHome,
        }).status,
        0
      );

      // Stage something unrelated in real git index to verify sde never touches it
      const indexBefore = fileHash(join(repoDir, ".git", "index"));

      // 1. Passing edit (keeps CRLF!)
      writeFileSync(join(repoDir, "app.cs"), "public class App\r\n{\r\n  // ok\r\n}\r\n", "utf8");
      const pass = runSde(["check"], {
        cwd: repoDir,
        stateHome,
        extraEnv: { KENDO_UI_LICENSE: fakeKendo },
      });
      assert.equal(pass.status, 0, pass.stdout + pass.stderr);
      assert.match(pass.stdout, /All active checks passed/);

      // 2. Build fresh-chat review packet & verify goal, redacted note, lessons, and diff are inside!
      const pack = runSde(["pack", "--json"], {
        cwd: repoDir,
        stateHome,
        extraEnv: { KENDO_UI_LICENSE: fakeKendo },
      });
      assert.equal(pack.status, 0, pack.stderr);
      const packMeta = JSON.parse(pack.stdout);
      assert.equal(packMeta.lessonCount, 1);
      assert.equal(packMeta.noteCount, 1);
      assert.ok(packMeta.estimatedTokens <= 4000);
      const packetText = readFileSync(packMeta.packetPath, "utf8");
      assert.match(packetText, /Add tenant check to App/);
      assert.match(packetText, /Kept sync signature/);
      assert.equal(packetText.includes("alice@example.com"), false);
      assert.equal(packetText.includes(fakeKendo), false);
      assert.match(packetText, /Always check TenantId/);
      assert.match(packetText, /\+  \/\/ ok/);

      // 3. Failing test triggers compact digest; repeating same state triggers immediate STOP (exit 2)
      writeFileSync(join(repoDir, "app.cs"), "public class App\r\n{\r\n  // FAIL_TEST 1\r\n}\r\n", "utf8");
      const f1 = runSde(["check"], {
        cwd: repoDir,
        stateHome,
        extraEnv: { KENDO_UI_LICENSE: fakeKendo },
      });
      assert.equal(f1.status, 1);
      assert.match(f1.stdout, /Demo\.Test/);

      const fRepeat = runSde(["check"], {
        cwd: repoDir,
        stateHome,
        extraEnv: { KENDO_UI_LICENSE: fakeKendo },
      });
      assert.equal(fRepeat.status, 2);
      assert.match(fRepeat.stdout, /STOP:/);

      // 4. EOL flip + protected path + untracked secret hit
      mkdirSync(join(repoDir, ".github", "workflows"), { recursive: true });
      writeFileSync(join(repoDir, ".github", "workflows", "bad.yml"), "name: bad\n", "utf8");
      writeFileSync(join(repoDir, "app.cs"), "public class App\n{\n  // lf flip\n}\n", "utf8");
      const scopeFail = runSde(["check", "--skip-tests", "--skip-build"], {
        cwd: repoDir,
        stateHome,
      });
      assert.equal(scopeFail.status, 2); // exceeds maxFixAttempts=2
      assert.match(scopeFail.stdout, /Protected path modified/);
      assert.match(scopeFail.stdout, /Encoding\/EOL flipped/);
      assert.match(scopeFail.stdout, /Unplanned file/);

      const fakeSecret = ["ghp_", "Z".repeat(24)].join("");
      writeFileSync(join(repoDir, "leak.txt"), `token=${fakeSecret}\n`, "utf8");
      const secFail = runSde(["check"], { cwd: repoDir, stateHome });
      assert.equal(secFail.status, 2);
      assert.match(secFail.stdout, /secrets/i);
      assert.equal(secFail.stdout.includes(fakeSecret), false);
      assert.equal(secFail.stderr.includes(fakeSecret), false);

      // Auto lessons recorded without duplicates
      const lessonsAfter = runSde(["lessons"], { cwd: repoDir, stateHome });
      assert.match(lessonsAfter.stdout, /Never hardcode secrets/);
      assert.match(lessonsAfter.stdout, /protected config/);
      assert.match(lessonsAfter.stdout, /line endings/);

      // 5. Undo restores tracked CRLF file and removes only untracked files, keeping index untouched
      const undo = runSde(["undo"], { cwd: repoDir, stateHome });
      assert.equal(undo.status, 0, undo.stderr);
      assert.equal(existsSync(join(repoDir, "leak.txt")), false);
      assert.equal(existsSync(join(repoDir, ".github", "workflows", "bad.yml")), false);
      assert.equal(readFileSync(join(repoDir, "app.cs"), "utf8"), "public class App\r\n{\r\n}\r\n");
      assert.equal(fileHash(join(repoDir, ".git", "index")), indexBefore);

      // 6. Compact dev log recorded start, note, checks, undo
      const log = runSde(["log", "--json"], { cwd: repoDir, stateHome });
      assert.equal(log.status, 0);
      const events = JSON.parse(log.stdout).entries.map((e) => e.event);
      assert.ok(events.includes("start"));
      assert.ok(events.includes("note"));
      assert.ok(events.includes("check"));
      assert.ok(events.includes("undo"));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("Lean Kit: Copilot, Claude Code, and OpenCode assets + sde setup", () => {
  it("all host assets have valid frontmatter, tight line counts, and read-only permissions", () => {
    const checks = [
      ["assets/lean/SKILL.md", 80, "skill"],
      ["assets/lean/copilot/sde-reviewer.agent.md", 60, "copilot"],
      ["assets/lean/claude/sde-reviewer.md", 60, "claude"],
      ["assets/lean/opencode/sde-reviewer.md", 60, "opencode"],
    ];
    for (const [rel, maxLines, host] of checks) {
      const raw = readFileSync(join(ROOT, rel), "utf8").replaceAll("\r\n", "\n");
      assert.ok(raw.startsWith("---\n"), `${rel} missing frontmatter start`);
      const end = raw.indexOf("\n---\n", 4);
      assert.ok(end > 0, `${rel} missing frontmatter end`);
      const meta = parseYaml(raw.slice(4, end));
      assert.ok(meta.description, `${rel} missing description`);
      const bodyLines = raw.slice(end + 5).trimEnd().split("\n").length;
      assert.ok(bodyLines <= maxLines, `${rel} has ${bodyLines} lines (limit ${maxLines})`);

      if (host === "skill") {
        assert.equal(meta.name, "sde");
      } else if (host === "copilot") {
        assert.equal(meta.name, "sde-reviewer");
        assert.deepEqual(meta.tools, ["read", "search"]);
      } else if (host === "claude") {
        assert.equal(meta.name, "sde-reviewer");
        assert.equal(meta.tools, "Read, Grep, Glob");
      } else if (host === "opencode") {
        assert.equal(meta.mode, "subagent");
        assert.ok(Array.isArray(meta.permissions));
        assert.ok(
          meta.permissions.some((p) => p.action === "edit" && p.effect === "deny")
        );
        assert.ok(
          meta.permissions.some((p) => p.action === "shell" && p.effect === "deny")
        );
      }
    }
  });

  it("sde setup supports --dry-run, installs all 3 hosts cleanly, and rejects unknown hosts", () => {
    const fakeHome = makeTempDir("sde setup home ");
    try {
      const bad = runSde(["setup", "--tools", "bogus"], {
        cwd: ROOT,
        stateHome: fakeHome,
        extraEnv: { SDE_USER_HOME: fakeHome },
      });
      assert.equal(bad.status, 4);

      const dry = runSde(["setup", "--dry-run"], {
        cwd: ROOT,
        stateHome: fakeHome,
        extraEnv: { SDE_USER_HOME: fakeHome },
      });
      assert.equal(dry.status, 0, dry.stderr);
      assert.equal(existsSync(join(fakeHome, ".claude", "agents", "sde-reviewer.md")), false);

      const real = runSde(["setup", "--tools", "copilot,claude,opencode"], {
        cwd: ROOT,
        stateHome: fakeHome,
        extraEnv: { SDE_USER_HOME: fakeHome },
      });
      assert.equal(real.status, 0, real.stderr);
      assert.equal(existsSync(join(fakeHome, ".agents", "skills", "sde", "SKILL.md")), true);
      assert.equal(existsSync(join(fakeHome, ".copilot", "agents", "sde-reviewer.agent.md")), true);
      assert.equal(existsSync(join(fakeHome, ".claude", "skills", "sde", "SKILL.md")), true);
      assert.equal(existsSync(join(fakeHome, ".claude", "agents", "sde-reviewer.md")), true);
      assert.equal(existsSync(join(fakeHome, ".config", "opencode", "skills", "sde", "SKILL.md")), true);
      assert.equal(existsSync(join(fakeHome, ".config", "opencode", "agents", "sde-reviewer.md")), true);
      assert.match(real.stdout, /duplicate 'sde' skills/);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
