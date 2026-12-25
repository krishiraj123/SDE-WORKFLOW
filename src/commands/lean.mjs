import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const HOST_TARGETS = Object.freeze({
  copilot: {
    skill: [".agents", "skills", "sde", "SKILL.md"],
    agentSrc: ["assets", "lean", "copilot", "sde-reviewer.agent.md"],
    agentDest: [".copilot", "agents", "sde-reviewer.agent.md"],
  },
  claude: {
    skill: [".claude", "skills", "sde", "SKILL.md"],
    agentSrc: ["assets", "lean", "claude", "sde-reviewer.md"],
    agentDest: [".claude", "agents", "sde-reviewer.md"],
  },
  opencode: {
    skill: [".config", "opencode", "skills", "sde", "SKILL.md"],
    agentSrc: ["assets", "lean", "opencode", "sde-reviewer.md"],
    agentDest: [".config", "opencode", "agents", "sde-reviewer.md"],
  },
});
import {
  createTempSnapshot,
  getRepoIdentity,
  rollbackToTree,
} from "../core/git.mjs";
import {
  detectLeanConfig,
  getLeanConfigPath,
  loadLeanConfig,
  saveLeanConfig,
  validateLeanConfig,
} from "../lean/config.mjs";
import { formatCheckReport, runLeanCheck } from "../lean/check.mjs";
import {
  appendDevLog,
  getDevLogPath,
  loadSnapshot,
  readDevLog,
  saveSnapshot,
  startNewTaskLog,
} from "../lean/devlog.mjs";
import { addLesson, getLessonsPath, loadLessons, removeLesson } from "../lean/lessons.mjs";
import { buildReviewPacket } from "../lean/pack.mjs";

function parseArgs(args) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (["yes", "json", "skip-tests", "skip-build", "force", "dry-run"].includes(key)) {
        flags[key] = true;
      } else {
        const next = args[i + 1];
        if (next === undefined) {
          throw new Error(`Flag "--${key}" requires a value.`);
        }
        flags[key] = next;
        i += 1;
      }
    } else if (arg === "-y") {
      flags.yes = true;
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function splitCsv(value) {
  if (!value) return [];
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function resolveRepo(flags) {
  const target = flags.repo ? resolve(flags.repo) : process.cwd();
  return getRepoIdentity(target);
}

async function confirmYes(promptText) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(promptText)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

export async function runInitCommand(args = []) {
  const { flags } = parseArgs(args);
  const identity = await resolveRepo(flags);
  const existing = loadLeanConfig(identity.repoId);
  if (existing && !flags.force) {
    process.stdout.write(
      `Config already exists at ${getLeanConfigPath(identity.repoId)}.\nUse --force to overwrite.\n`
    );
    return 0;
  }

  const { config, warnings } = detectLeanConfig(identity.worktreeRoot);
  const errors = validateLeanConfig(config);
  if (errors.length > 0) {
    process.stderr.write(`Detected config invalid:\n- ${errors.join("\n- ")}\n`);
    return 3;
  }

  process.stdout.write(`Detected config for "${config.name}":\n`);
  process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
  for (const w of warnings) {
    process.stdout.write(`Warning: ${w}\n`);
  }

  if (!flags.yes) {
    const ok = await confirmYes("Save this config? (y/N): ");
    if (!ok) {
      process.stdout.write("Cancelled. Re-run with --yes to save non-interactively.\n");
      return 1;
    }
  }

  const savedPath = saveLeanConfig(identity.repoId, config);
  process.stdout.write(`Saved ${savedPath}\n`);
  process.stdout.write('Next: start a ticket with `sde start "<goal>" [--files a,b]`.\n');
  return 0;
}

export async function runStartCommand(args = []) {
  const { positionals, flags } = parseArgs(args);
  const goal = positionals.join(" ").trim();
  if (!goal) {
    process.stderr.write('Usage: sde start "<goal>" [--files file1,file2]\n');
    return 4;
  }

  const identity = await resolveRepo(flags);
  const snap = await createTempSnapshot(identity.worktreeRoot);
  try {
    const plannedFiles = splitCsv(flags.files);
    const { taskId, logPath } = startNewTaskLog(identity.repoId, identity.worktreeId, {
      goal,
      plannedFiles,
      startTreeHash: snap.treeHash,
    });
    process.stdout.write(`Started ${taskId}\n`);
    process.stdout.write(`Snapshot: ${snap.treeHash.slice(0, 12)}\n`);
    if (plannedFiles.length > 0) {
      process.stdout.write(`Planned files: ${plannedFiles.join(", ")}\n`);
    }
    process.stdout.write(`Dev log: ${logPath}\n`);
    return 0;
  } finally {
    snap.cleanup();
  }
}

export async function runNoteCommand(args = []) {
  const { positionals, flags } = parseArgs(args);
  const text = positionals.join(" ").trim();
  if (!text) {
    process.stderr.write('Usage: sde note "<decision or reason>"\n');
    return 4;
  }

  const identity = await resolveRepo(flags);
  const entry = appendDevLog(identity.repoId, identity.worktreeId, "note", { text });
  process.stdout.write(`Logged note (${entry.taskId}): ${entry.text}\n`);
  return 0;
}

export async function runCheckCommand(args = []) {
  const { flags } = parseArgs(args);
  const identity = await resolveRepo(flags);
  const config = loadLeanConfig(identity.repoId) ?? detectLeanConfig(identity.worktreeRoot).config;
  const configErrors = validateLeanConfig(config);
  if (configErrors.length > 0) {
    process.stderr.write(`Invalid config.json:\n- ${configErrors.join("\n- ")}\n`);
    return 3;
  }

  const overrideFiles = flags.files ? splitCsv(flags.files) : null;
  const result = await runLeanCheck({
    identity,
    config,
    overrideFiles,
    skipTests: Boolean(flags["skip-tests"]),
    skipBuild: Boolean(flags["skip-build"]),
  });

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatCheckReport(result)}\n`);
  }
  return result.exitCode;
}

export async function runUndoCommand(args = []) {
  const { flags } = parseArgs(args);
  const identity = await resolveRepo(flags);
  const snapshot = loadSnapshot(identity.repoId, identity.worktreeId);
  if (!snapshot?.startTreeHash) {
    process.stderr.write('No active snapshot found. Run `sde start "<goal>"` first.\n');
    return 1;
  }

  const rb = await rollbackToTree(identity.worktreeRoot, {
    targetTree: snapshot.startTreeHash,
  });
  snapshot.checkAttempts = 0;
  snapshot.failedTreeHashes = [];
  snapshot.updatedAt = new Date().toISOString();
  saveSnapshot(identity.repoId, identity.worktreeId, snapshot);

  appendDevLog(identity.repoId, identity.worktreeId, "undo", {
    restored: rb.restored,
    deleted: rb.deleted,
  });

  process.stdout.write(
    `Rolled back to ${snapshot.startTreeHash.slice(0, 12)} (restored ${rb.restored.length}, deleted ${rb.deleted.length}).\n`
  );
  return 0;
}

export async function runPackCommand(args = []) {
  const { flags } = parseArgs(args);
  const identity = await resolveRepo(flags);
  const config = loadLeanConfig(identity.repoId);
  const maxTokens = flags["max-tokens"] ? Number.parseInt(flags["max-tokens"], 10) : undefined;
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 500)) {
    process.stderr.write("--max-tokens must be an integer >= 500.\n");
    return 4;
  }

  const res = await buildReviewPacket({ identity, config, maxTokens });
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Review packet ready (~${res.estimatedTokens} tokens, ${res.changedFiles.length} file(s), ${res.lessonCount} lesson(s), ${res.noteCount} note(s)):\n`
    );
    process.stdout.write(`  ${res.packetPath}\n`);
    if (res.truncated) {
      process.stdout.write("  (Note: diff was truncated to stay within token cap.)\n");
    }
    process.stdout.write("\nPaste into a brand-new chat:\n");
    process.stdout.write(`  Copilot:     Use the sde-reviewer agent to review "${res.packetPath}"\n`);
    process.stdout.write(`  Claude Code: @sde-reviewer review "${res.packetPath}"\n`);
    process.stdout.write(`  OpenCode:    @sde-reviewer review "${res.packetPath}"\n`);
  }
  return 0;
}

export async function runSetupCommand(args = []) {
  const { flags } = parseArgs(args);
  const requested = flags.tools ? splitCsv(flags.tools).map((t) => t.toLowerCase()) : Object.keys(HOST_TARGETS);
  const unknown = requested.filter((t) => !Object.prototype.hasOwnProperty.call(HOST_TARGETS, t));
  if (unknown.length > 0) {
    process.stderr.write(
      `Unknown host(s): ${unknown.join(", ")}. Supported: ${Object.keys(HOST_TARGETS).join(", ")}.\n`
    );
    return 4;
  }

  const userHome = process.env.SDE_USER_HOME || homedir();
  const skillSrc = join(REPO_ROOT, "assets", "lean", "SKILL.md");
  if (!existsSync(skillSrc)) {
    process.stderr.write(`Missing skill asset at ${skillSrc}.\n`);
    return 3;
  }

  const ops = [];
  for (const host of requested) {
    const target = HOST_TARGETS[host];
    const agentSrc = join(REPO_ROOT, ...target.agentSrc);
    if (!existsSync(agentSrc)) {
      process.stderr.write(`Missing agent asset for ${host} at ${agentSrc}.\n`);
      return 3;
    }
    ops.push({ host, kind: "skill", src: skillSrc, dest: join(userHome, ...target.skill) });
    ops.push({ host, kind: "agent", src: agentSrc, dest: join(userHome, ...target.agentDest) });
  }

  const dryRun = Boolean(flags["dry-run"]);
  for (const op of ops) {
    if (dryRun) {
      process.stdout.write(`[dry-run] ${op.host} ${op.kind}: ${op.dest}\n`);
    } else {
      mkdirSync(dirname(op.dest), { recursive: true });
      copyFileSync(op.src, op.dest);
      process.stdout.write(`Installed ${op.host} ${op.kind}: ${op.dest}\n`);
    }
  }
  if (!dryRun && requested.includes("opencode") && (requested.includes("copilot") || requested.includes("claude"))) {
    process.stdout.write(
      "Note: OpenCode also checks ~/.agents/skills and ~/.claude/skills as fallbacks; if you see duplicate 'sde' skills, remove ~/.config/opencode/skills/sde/SKILL.md.\n"
    );
  }
  return 0;
}

export async function runLearnCommand(args = []) {
  const { positionals, flags } = parseArgs(args);
  const text = positionals.join(" ").trim();
  if (!text) {
    process.stderr.write('Usage: sde learn "<short rule>" [--tags tag1,tag2]\n');
    return 4;
  }

  const identity = await resolveRepo(flags);
  const tags = splitCsv(flags.tags);
  const res = await addLesson(identity.repoId, text, { tags, source: "user" });
  process.stdout.write(
    `${res.action === "added" ? "Saved" : "Updated"} ${res.entry.id} (seen ${res.entry.count}x): ${res.entry.text}\n`
  );
  if (res.evicted) {
    process.stdout.write(`(Evicted oldest auto lesson ${res.evicted.id} to stay capped.)\n`);
  }
  return 0;
}

export async function runLessonsCommand(args = []) {
  const { flags } = parseArgs(args);
  const identity = await resolveRepo(flags);

  if (flags.rm) {
    const removed = await removeLesson(identity.repoId, flags.rm);
    if (!removed) {
      process.stderr.write(`Lesson "${flags.rm}" not found.\n`);
      return 1;
    }
    process.stdout.write(`Removed ${removed.id}: ${removed.text}\n`);
    return 0;
  }

  const store = loadLessons(identity.repoId);
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ path: getLessonsPath(identity.repoId), ...store }, null, 2)}\n`);
    return 0;
  }

  if (store.entries.length === 0) {
    process.stdout.write('No lessons saved yet. Add one with `sde learn "<rule>" --tags dotnet,auth`.\n');
    return 0;
  }
  for (const e of store.entries) {
    const tagText = e.tags?.length ? ` [${e.tags.join(", ")}]` : "";
    process.stdout.write(`${e.id} (${e.source}, ${e.count}x): ${e.text}${tagText}\n`);
  }
  return 0;
}

export async function runLogCommand(args = []) {
  const { flags } = parseArgs(args);
  const identity = await resolveRepo(flags);
  const tail = flags.tail ? Number.parseInt(flags.tail, 10) : 20;
  const entries = readDevLog(identity.repoId, identity.worktreeId, { tail: Number.isInteger(tail) ? tail : 20 });

  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ path: getDevLogPath(identity.repoId, identity.worktreeId), entries }, null, 2)}\n`);
    return 0;
  }
  if (entries.length === 0) {
    process.stdout.write('No dev log entries yet. Start a ticket with `sde start "<goal>"`.\n');
    return 0;
  }
  for (const e of entries) {
    const detail = e.text ?? e.goal ?? e.digest ?? e.status ?? "";
    process.stdout.write(`${e.ts.slice(11, 19)} [${e.event}] ${detail}\n`);
  }
  return 0;
}
