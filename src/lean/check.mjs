import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { digestOutput } from "../core/digest.mjs";
import { runCommand } from "../core/exec.mjs";
import {
  createTempSnapshot,
  getChangedEntries,
  getHeadTreeHash,
  getUnifiedDiff,
  inspectFileEncoding,
  readBlobAtTree,
} from "../core/git.mjs";
import { findSecretHitsInAddedLines } from "../core/redact.mjs";
import { DEFAULT_PROTECTED_PATHS, globMatch, isProtectedPath } from "./config.mjs";
import { appendDevLog, loadSnapshot, saveSnapshot } from "./devlog.mjs";
import { addLesson } from "./lessons.mjs";

const FORBIDDEN_BETTERLEAKS_FLAGS = new Set(["-v", "--validate", "-a", "--analyze"]);

function collectExtraSecrets(allowEnv = []) {
  const secrets = [];
  for (const key of allowEnv) {
    const val = process.env[key];
    if (typeof val === "string" && val.length >= 8) {
      secrets.push(val);
    }
  }
  return secrets;
}

async function runSecretGate(patch, extraSecrets) {
  const startedAt = Date.now();
  const blCheck = await runCommand("betterleaks", ["--version"], {
    envProfile: "base",
    timeoutMs: 5_000,
  });

  if (blCheck.code === 0) {
    const args = ["stdin", "--git-diff", "--redact"];
    if (args.some((a) => FORBIDDEN_BETTERLEAKS_FLAGS.has(a))) {
      throw new Error("Refusing forbidden live-validation flag on betterleaks.");
    }
    const scan = await runCommand("betterleaks", args, {
      input: patch,
      envProfile: "base",
      timeoutMs: 30_000,
    });
    const durationMs = Date.now() - startedAt;
    if (scan.code === 0) {
      return { name: "secrets", status: "pass", mode: "betterleaks", durationMs, hits: [], reason: "Clean" };
    }
    if (scan.code === 1) {
      return {
        name: "secrets",
        status: "fail",
        mode: "betterleaks",
        durationMs,
        hits: [{ file: "diff", line: 0, rule: "betterleaks-finding" }],
        reason: "Potential secret detected by betterleaks (redacted).",
        digest: digestOutput(scan.stderr || scan.stdout, { maxTokens: 400, extraSecrets }).text,
      };
    }
    return {
      name: "secrets",
      status: "error",
      mode: "betterleaks",
      durationMs,
      hits: [],
      reason: `betterleaks exited ${scan.code}: ${scan.stderr.trim() || scan.errorMessage || "unknown error"}`,
    };
  }

  const hits = findSecretHitsInAddedLines(patch, { extraSecrets });
  const durationMs = Date.now() - startedAt;
  if (hits.length > 0) {
    const summary = hits.slice(0, 10).map((h) => `${h.file}:${h.line} (${h.rule})`);
    return {
      name: "secrets",
      status: "fail",
      mode: "builtin-regex",
      durationMs,
      hits,
      reason: `${hits.length} potential secret(s) detected (built-in regex fallback; install betterleaks for full coverage).`,
      digest: summary.join("\n"),
    };
  }
  return {
    name: "secrets",
    status: "pass",
    mode: "builtin-regex",
    durationMs,
    hits: [],
    reason: "Clean (built-in regex fallback; install betterleaks for full coverage).",
  };
}

function runScopeAndEncodingGate({
  worktreeRoot,
  baseTree,
  entries,
  plannedFiles,
  protectedPaths,
}) {
  const startedAt = Date.now();
  const protectedHits = [];
  const unplannedFiles = [];
  const eolFlips = [];
  const modeViolations = [];
  const binaryFiles = [];

  for (const entry of entries) {
    if (entry.isSymlink || entry.isSubmodule) {
      modeViolations.push(`${entry.path} (${entry.isSymlink ? "symlink" : "submodule"})`);
    }
    if (isProtectedPath(entry.path, protectedPaths)) {
      protectedHits.push(entry.path);
    }
    if (plannedFiles.length > 0 && !plannedFiles.some((pat) => globMatch(pat, entry.path))) {
      unplannedFiles.push(entry.path);
    }

    if (entry.status === "M") {
      const absPath = join(worktreeRoot, entry.path);
      const oldBuf = readBlobAtTree(worktreeRoot, baseTree, entry.path);
      if (oldBuf && existsSync(absPath)) {
        const newBuf = readFileSync(absPath);
        const oldEnc = inspectFileEncoding(oldBuf);
        const newEnc = inspectFileEncoding(newBuf);
        if (oldEnc.isBinary || newEnc.isBinary) {
          binaryFiles.push(entry.path);
        } else {
          if (oldEnc.bom !== newEnc.bom) {
            eolFlips.push(`${entry.path} (BOM ${oldEnc.bom} -> ${newEnc.bom})`);
          }
          if (oldEnc.eol !== "none" && newEnc.eol !== "none" && oldEnc.eol !== newEnc.eol) {
            eolFlips.push(`${entry.path} (EOL ${oldEnc.eol} -> ${newEnc.eol})`);
          }
        }
      }
    } else if (entry.status === "A") {
      const absPath = join(worktreeRoot, entry.path);
      if (existsSync(absPath) && !entry.isSymlink) {
        const enc = inspectFileEncoding(readFileSync(absPath));
        if (enc.isBinary) binaryFiles.push(entry.path);
      }
    }
  }

  const issues = [];
  if (modeViolations.length > 0) issues.push(`Symlink/submodule added: ${modeViolations.join(", ")}`);
  if (protectedHits.length > 0) issues.push(`Protected path modified: ${protectedHits.join(", ")}`);
  if (unplannedFiles.length > 0) issues.push(`Unplanned file(s) changed: ${unplannedFiles.join(", ")}`);
  if (eolFlips.length > 0) issues.push(`Encoding/EOL flipped: ${eolFlips.join(", ")}`);

  return {
    name: "scope",
    status: issues.length > 0 ? "fail" : "pass",
    durationMs: Date.now() - startedAt,
    reason: issues.length > 0 ? issues.join(" | ") : `${entries.length} changed file(s) within scope`,
    digest: issues.join("\n"),
    protectedHits,
    unplannedFiles,
    eolFlips,
    modeViolations,
    binaryFiles,
  };
}

async function runConfiguredCommandGate(
  name,
  cmdArray,
  { worktreeRoot, envProfile, allowEnv, extraSecrets, timeoutMs, digestKind }
) {
  if (!cmdArray || cmdArray.length === 0) {
    return {
      name,
      status: "skipped",
      durationMs: 0,
      reason: `No ${name}Cmd configured in config.json.`,
      digest: "",
    };
  }
  const res = await runCommand(cmdArray[0], cmdArray.slice(1), {
    cwd: worktreeRoot,
    envProfile,
    envAllowlist: allowEnv,
    timeoutMs,
  });

  if (res.timedOut) {
    return {
      name,
      status: "fail",
      durationMs: res.durationMs,
      reason: `${name} timed out after ${Math.round(timeoutMs / 1000)}s.`,
      digest: digestOutput(`${res.stdout}\n${res.stderr}`, {
        kind: digestKind,
        maxTokens: 1000,
        extraSecrets,
      }).text,
    };
  }
  if (res.errorCode) {
    return {
      name,
      status: "error",
      durationMs: res.durationMs,
      reason: `${name} failed to start (${res.errorCode}): ${res.errorMessage}`,
      digest: "",
    };
  }
  if (res.code !== 0) {
    const digested = digestOutput(`${res.stdout}\n${res.stderr}`, {
      kind: digestKind,
      maxTokens: 1200,
      extraSecrets,
    });
    return {
      name,
      status: "fail",
      durationMs: res.durationMs,
      reason: `${name} exited ${res.code} (${digested.errorLines} error line(s), digest ~${digested.estimatedTokens} tokens).`,
      digest: digested.text,
    };
  }
  return {
    name,
    status: "pass",
    durationMs: res.durationMs,
    reason: "Passed",
    digest: "",
  };
}

export async function runLeanCheck({
  identity,
  config,
  overrideFiles = null,
  skipTests = false,
  skipBuild = false,
  stateRoot,
}) {
  const { repoId, worktreeId, worktreeRoot } = identity;
  const snapshot = loadSnapshot(repoId, worktreeId, { stateRoot });
  const usedStartSnapshot = Boolean(snapshot?.startTreeHash);
  const baseTree = usedStartSnapshot
    ? snapshot.startTreeHash
    : await getHeadTreeHash(worktreeRoot);

  const allowEnv = config?.allowEnv ?? [];
  const extraSecrets = collectExtraSecrets(allowEnv);
  const maxFixAttempts = config?.maxFixAttempts ?? 2;
  const protectedPaths = config?.protectedPaths ?? DEFAULT_PROTECTED_PATHS;
  const plannedFiles =
    overrideFiles && overrideFiles.length > 0
      ? overrideFiles
      : snapshot?.plannedFiles ?? [];

  const liveSnap = await createTempSnapshot(worktreeRoot);
  const liveTree = liveSnap.treeHash;

  try {
    const { entries } = await getChangedEntries(worktreeRoot, baseTree, liveTree);
    const changedFiles = entries.map((e) => e.path);
    const { patch } = await getUnifiedDiff(worktreeRoot, {
      fromTree: baseTree,
      toTree: liveTree,
    });

    const gates = [];

    // 1. Secrets (always first; hit stops immediately for human review!)
    if (config?.secretScan !== false) {
      const secretsGate = await runSecretGate(patch, extraSecrets);
      gates.push(secretsGate);
      if (secretsGate.status === "fail") {
        await addLesson(
          repoId,
          "Never hardcode secrets or connection-string passwords; read them from config/env.",
          { tags: ["security", "secrets"], source: "auto", templateId: "auto-secret-hit", stateRoot }
        );
        appendDevLog(
          repoId,
          worktreeId,
          "check",
          { status: "needs-human", failedGates: ["secrets"], changedFiles, reason: secretsGate.reason },
          { extraSecrets, stateRoot }
        );
        return {
          status: "needs-human",
          exitCode: 2,
          usedStartSnapshot,
          baseTree,
          liveTree,
          changedFiles,
          gates,
          loopStop: false,
          attempt: snapshot?.checkAttempts ?? 0,
          maxFixAttempts,
          binaryFiles: [],
        };
      }
    }

    // 2. Scope + protected paths + symlink/submodule + BOM/EOL guard
    const scopeGate = runScopeAndEncodingGate({
      worktreeRoot,
      baseTree,
      entries,
      plannedFiles,
      protectedPaths,
    });
    gates.push(scopeGate);
    if (scopeGate.protectedHits.length > 0) {
      await addLesson(
        repoId,
        "Do not edit protected config/CI/lockfiles unless explicitly requested by the ticket.",
        { tags: ["config", "scope"], source: "auto", templateId: "auto-protected-edit", stateRoot }
      );
    }
    if (scopeGate.eolFlips.length > 0) {
      await addLesson(
        repoId,
        "Preserve existing file line endings (CRLF/LF) and UTF-8 BOM on legacy files.",
        { tags: ["legacy", "formatting"], source: "auto", templateId: "auto-eol-flip", stateRoot }
      );
    }

    // 3-5. Lint, Build (build-only env), Test (base env — never sees build license keys!)
    gates.push(
      await runConfiguredCommandGate("lint", config?.lintCmd, {
        worktreeRoot,
        envProfile: "base",
        allowEnv,
        extraSecrets,
        timeoutMs: 120_000,
        digestKind: "generic",
      })
    );

    if (!skipBuild) {
      gates.push(
        await runConfiguredCommandGate("build", config?.buildCmd, {
          worktreeRoot,
          envProfile: "build-only",
          allowEnv,
          extraSecrets,
          timeoutMs: 300_000,
          digestKind: "generic",
        })
      );
    }

    if (!skipTests) {
      gates.push(
        await runConfiguredCommandGate("test", config?.testCmd, {
          worktreeRoot,
          envProfile: "base",
          allowEnv,
          extraSecrets,
          timeoutMs: 300_000,
          digestKind: "test",
        })
      );
    }

    const failedGates = gates.filter((g) => g.status === "fail" || g.status === "error");
    const passed = failedGates.length === 0;
    let attempt = snapshot?.checkAttempts ?? 0;
    let loopStop = false;
    let loopReason = null;

    if (snapshot) {
      const seen = new Set(snapshot.failedTreeHashes ?? []);
      if (!passed) {
        attempt += 1;
        if (seen.has(liveTree)) {
          loopStop = true;
          loopReason = "Same failing file state repeated (no progress since a previous failed check).";
        } else if (attempt > maxFixAttempts) {
          loopStop = true;
          loopReason = `Exceeded maxFixAttempts (${attempt}/${maxFixAttempts}).`;
        }
        seen.add(liveTree);
      }
      snapshot.checkAttempts = attempt;
      snapshot.failedTreeHashes = [...seen];
      snapshot.updatedAt = new Date().toISOString();
      snapshot.lastCheck = {
        status: passed ? "pass" : loopStop ? "stopped" : "fail",
        attempt,
        changedFiles,
        failedGates: failedGates.map((g) => g.name),
        gates: gates.map((g) => ({
          name: g.name,
          status: g.status,
          reason: g.reason,
        })),
        summaryDigest: failedGates
          .map((g) => (g.digest ? `[${g.name}]\n${g.digest}` : `[${g.name}] ${g.reason}`))
          .join("\n\n")
          .slice(0, 2000),
        binaryFiles: scopeGate.binaryFiles,
      };
      saveSnapshot(repoId, worktreeId, snapshot, { stateRoot });
    }

    const status = passed ? "pass" : loopStop ? "stopped" : "fail";
    const exitCode = passed ? 0 : loopStop ? 2 : 1;

    appendDevLog(
      repoId,
      worktreeId,
      "check",
      {
        status,
        attempt,
        changedFiles,
        failedGates: failedGates.map((g) => g.name),
        ...(loopReason ? { loopReason } : {}),
        ...(failedGates.length > 0
          ? { digest: failedGates.map((g) => `${g.name}: ${g.reason}`).join(" | ") }
          : {}),
      },
      { extraSecrets, stateRoot }
    );

    return {
      status,
      exitCode,
      usedStartSnapshot,
      baseTree,
      liveTree,
      changedFiles,
      gates,
      loopStop,
      loopReason,
      attempt,
      maxFixAttempts,
      binaryFiles: scopeGate.binaryFiles,
    };
  } finally {
    liveSnap.cleanup();
  }
}

export function formatCheckReport(result) {
  const lines = [];
  if (!result.usedStartSnapshot) {
    lines.push('Tip: run `sde start "<goal>"` at ticket start for scope checks, dev log, and `sde undo`.');
  }
  lines.push(`Changed files: ${result.changedFiles.length}`);
  for (const gate of result.gates) {
    const tag = gate.status.toUpperCase().padEnd(7);
    lines.push(`  [${tag}] ${gate.name}: ${gate.reason} (${gate.durationMs}ms)`);
    if (gate.digest && (gate.status === "fail" || gate.status === "error")) {
      lines.push("--- digest ---");
      lines.push(gate.digest);
      lines.push("--------------");
    }
  }
  if (result.binaryFiles.length > 0) {
    lines.push(`Note: binary file(s) changed (review manually): ${result.binaryFiles.join(", ")}`);
  }
  if (result.loopStop) {
    lines.push("");
    lines.push(`STOP: ${result.loopReason}`);
    lines.push("Do NOT keep prompting AI in the same chat.");
    lines.push("Next: run `sde undo` to roll back, or run `sde pack` and open a fresh chat.");
  } else if (result.status === "pass") {
    lines.push("");
    lines.push("All active checks passed. Ready for fresh-chat review: run `sde pack`.");
  }
  return lines.join("\n");
}
