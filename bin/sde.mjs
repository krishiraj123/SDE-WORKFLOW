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
  ["stats", () => import("../src/commands/stats.mjs").then((m) => m.runStatsCommand)],
]);

const PLANNED_COMMANDS = new Map([
  ["check", "M2"],
  ["doctor", "M2"],
  ["init", "M2"],
  ["report", "M3"],
  ["waive", "M3"],
  ["learn", "M3"],
  ["lessons", "M3"],
  ["task", "M4"],
  ["approve", "M4"],
  ["decide", "M4"],
  ["resolve", "M4"],
  ["next", "M4"],
  ["submit", "M4"],
  ["review", "M4"],
  ["install", "M5"],
  ["update", "M5"],
  ["uninstall", "M5"],
  ["run", "M5"],
  ["hook", "M5"],
  ["eval", "M6"],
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
    `sde-workflow v${version}`,
    "",
    "Usage: sde <command> [options]",
    "",
    "Available now (M0-M1):",
    "  --help, -h         Show this help",
    "  --version, -v      Show version",
    "  stats              Show token, call, rollback, and escape metrics",
    "",
    "Planned commands by milestone:",
    "  M2: check, doctor, init",
    "  M3: report, waive, learn, lessons",
    "  M4: task, approve, decide, resolve, next, submit, review",
    "  M5: install, update, uninstall, run, hook",
    "  M6: eval",
    "",
    "Exit codes: 0 green, 1 blocked, 2 needs-human, 3 engine/tool error, 4 usage error.",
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

  const milestone = PLANNED_COMMANDS.get(first);
  if (milestone) {
    process.stderr.write(
      `Command "${first}" is not implemented yet (scheduled for ${milestone}).\n`
    );
    return EXIT.ERROR;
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
