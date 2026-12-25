#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EXIT = Object.freeze({
  OK: 0,
  BLOCKED: 1,
  NEEDS_HUMAN: 2,
  ERROR: 3,
  USAGE: 4,
});

const IMPLEMENTED_COMMANDS = new Map([
  ["setup", () => import("../src/commands/lean.mjs").then((m) => m.runSetupCommand)],
  ["init", () => import("../src/commands/lean.mjs").then((m) => m.runInitCommand)],
  ["start", () => import("../src/commands/lean.mjs").then((m) => m.runStartCommand)],
  ["note", () => import("../src/commands/lean.mjs").then((m) => m.runNoteCommand)],
  ["check", () => import("../src/commands/lean.mjs").then((m) => m.runCheckCommand)],
  ["undo", () => import("../src/commands/lean.mjs").then((m) => m.runUndoCommand)],
  ["pack", () => import("../src/commands/lean.mjs").then((m) => m.runPackCommand)],
  ["learn", () => import("../src/commands/lean.mjs").then((m) => m.runLearnCommand)],
  ["lessons", () => import("../src/commands/lean.mjs").then((m) => m.runLessonsCommand)],
  ["log", () => import("../src/commands/lean.mjs").then((m) => m.runLogCommand)],
  ["stats", () => import("../src/commands/stats.mjs").then((m) => m.runStatsCommand)],
]);

function checkNodeVersion() {
  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (!Number.isInteger(major) || major < 22) {
    process.stderr.write(
      `sde requires Node.js >= 22.0.0 (detected ${process.versions.node}).\n`
    );
    return false;
  }
  return true;
}

function readPackageVersion() {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkgPath = join(here, "..", "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  return pkg.version;
}

function printHelp(version) {
  const lines = [
    `sde-workflow v${version} (Lean Daily Kit)`,
    "",
    "Usage: sde <command> [options]",
    "",
    "Daily commands:",
    "  setup [--tools list] [--dry-run]      Install SKILL.md + reviewer (copilot,claude,opencode)",
    "  init [--yes] [--force]                Detect repo config and save config.json",
    '  start "<goal>" [--files a,b]          Snapshot repo & start ticket dev log',
    '  note "<decision>"                     Log a key decision for fresh-chat review',
    "  check [--files a,b] [--skip-tests]    Secrets, scope/EOL guard, lint/build/test + digest",
    "  pack [--max-tokens N]                 Build compact review-packet.md for a new chat",
    "  undo                                  Roll back to sde start snapshot (keeps index safe)",
    '  learn "<rule>" [--tags a,b]           Save a recurring mistake to lessons.json',
    "  lessons [--rm L-001]                  List or remove saved lessons",
    "  log [--tail N]                        View compact ticket dev log",
    "  stats [--json]                        Show recorded metrics (if any)",
    "",
    "Exit codes: 0 ok/green, 1 blocked/failed, 2 STOP/needs-human, 3 error, 4 usage.",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function main(argv) {
  if (!checkNodeVersion()) {
    return EXIT.ERROR;
  }

  const version = readPackageVersion();
  const [first, ...rest] = argv;

  if (!first || first === "--help" || first === "-h" || first === "help") {
    printHelp(version);
    return EXIT.OK;
  }

  if (first === "--version" || first === "-v" || first === "version") {
    process.stdout.write(`${version}\n`);
    return EXIT.OK;
  }

  const loader = IMPLEMENTED_COMMANDS.get(first);
  if (loader) {
    const handler = await loader();
    return handler(rest);
  }

  process.stderr.write(
    `Unknown command "${first}". Run "sde --help" for usage.\n`
  );
  return EXIT.USAGE;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`sde error: ${message}\n`);
    process.exitCode = EXIT.ERROR;
  });
