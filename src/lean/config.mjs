import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { atomicWriteJson, getRepoStateDir, readJsonSafe } from "../core/state.mjs";

export const DEFAULT_PROTECTED_PATHS = Object.freeze([
  ".editorconfig",
  "Directory.Build.props",
  "Directory.Build.targets",
  "Directory.Packages.props",
  "global.json",
  "nuget.config",
  "NuGet.Config",
  "angular.json",
  "tsconfig.json",
  "tsconfig.*.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "AGENTS.md",
  "CLAUDE.md",
  ".github/**",
]);

export function getLeanConfigPath(repoId, stateRoot) {
  return join(getRepoStateDir(repoId, stateRoot), "config.json");
}

export function loadLeanConfig(repoId, { stateRoot } = {}) {
  return readJsonSafe(getLeanConfigPath(repoId, stateRoot), null);
}

export function saveLeanConfig(repoId, config, { stateRoot } = {}) {
  const path = getLeanConfigPath(repoId, stateRoot);
  atomicWriteJson(path, config);
  return path;
}

export function validateLeanConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    return ["config.json must be a JSON object."];
  }
  for (const key of ["buildCmd", "testCmd", "lintCmd"]) {
    const val = cfg[key];
    if (val !== null && val !== undefined) {
      if (!Array.isArray(val) || val.length === 0 || val.some((x) => typeof x !== "string" || x.length === 0)) {
        errors.push(`"${key}" must be null or a non-empty array of strings.`);
      }
    }
  }
  if (cfg.maxFixAttempts !== undefined) {
    if (!Number.isInteger(cfg.maxFixAttempts) || cfg.maxFixAttempts < 1 || cfg.maxFixAttempts > 5) {
      errors.push('"maxFixAttempts" must be an integer between 1 and 5.');
    }
  }
  if (cfg.reviewMaxTokens !== undefined) {
    if (!Number.isInteger(cfg.reviewMaxTokens) || cfg.reviewMaxTokens < 1000 || cfg.reviewMaxTokens > 20000) {
      errors.push('"reviewMaxTokens" must be an integer between 1000 and 20000.');
    }
  }
  if (cfg.protectedPaths !== undefined) {
    if (!Array.isArray(cfg.protectedPaths) || cfg.protectedPaths.some((p) => typeof p !== "string")) {
      errors.push('"protectedPaths" must be an array of glob strings.');
    }
  }
  if (cfg.allowEnv !== undefined) {
    if (!Array.isArray(cfg.allowEnv) || cfg.allowEnv.some((p) => typeof p !== "string")) {
      errors.push('"allowEnv" must be an array of env var names.');
    }
  }
  return errors;
}

function escapeRegexChar(ch) {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

export function globMatch(pattern, relPosixPath) {
  const normPat = String(pattern).replaceAll("\\", "/").replace(/^\.\//, "");
  const normPath = String(relPosixPath).replaceAll("\\", "/").replace(/^\.\//, "");

  let rx = "^";
  for (let i = 0; i < normPat.length; i += 1) {
    const ch = normPat[i];
    if (ch === "*") {
      if (normPat[i + 1] === "*") {
        if (normPat[i + 2] === "/") {
          rx += "(?:.*/)?";
          i += 2;
        } else {
          rx += ".*";
          i += 1;
        }
      } else {
        rx += "[^/]*";
      }
    } else if (ch === "?") {
      rx += "[^/]";
    } else {
      rx += escapeRegexChar(ch);
    }
  }
  rx += "$";
  const flags = process.platform === "win32" ? "i" : "";
  return new RegExp(rx, flags).test(normPath);
}

export function isProtectedPath(relPosixPath, patterns = DEFAULT_PROTECTED_PATHS) {
  return patterns.some((pat) => globMatch(pat, relPosixPath));
}

export function detectLeanConfig(repoRoot) {
  const entries = readdirSync(repoRoot, { withFileTypes: true });
  const names = entries.map((e) => e.name);
  const stacks = [];
  const warnings = [];
  let buildCmd = null;
  let testCmd = null;
  let lintCmd = null;
  const allowEnv = [];

  const slnFile = names.find((n) => n.endsWith(".slnx") || n.endsWith(".sln"));
  const hasCsproj = names.some((n) => n.endsWith(".csproj"));
  if (slnFile || hasCsproj) {
    stacks.push("dotnet");
    buildCmd = slnFile
      ? ["dotnet", "build", slnFile, "--no-restore"]
      : ["dotnet", "build", "--no-restore"];
    testCmd = slnFile
      ? ["dotnet", "test", slnFile, "--no-build"]
      : ["dotnet", "test", "--no-build"];
  }

  const hasAngular = names.includes("angular.json");
  const pkgPath = join(repoRoot, "package.json");
  let pkg = null;
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch {
      pkg = null;
    }
  }

  if (hasAngular) {
    stacks.push("angular");
    warnings.push(
      "If using Angular 19, note official support ended on 2026-05-19. Do not upgrade during routine tickets."
    );
    const allDeps = { ...pkg?.dependencies, ...pkg?.devDependencies };
    if (Object.keys(allDeps).some((d) => d.startsWith("@progress/kendo-"))) {
      stacks.push("kendo");
      allowEnv.push("KENDO_UI_LICENSE");
    }
  }

  if (pkg && !stacks.includes("dotnet")) {
    const pm = names.includes("pnpm-lock.yaml")
      ? "pnpm"
      : names.includes("yarn.lock")
        ? "yarn"
        : "npm";
    stacks.push("node");
    if (pkg.scripts?.build) buildCmd = [pm, "run", "build"];
    if (pkg.scripts?.test) testCmd = [pm, "test"];
    if (pkg.scripts?.lint) lintCmd = [pm, "run", "lint"];
  } else if (pkg?.scripts?.lint && !lintCmd) {
    const pm = names.includes("pnpm-lock.yaml") ? "pnpm" : "npm";
    lintCmd = [pm, "run", "lint"];
  }

  return {
    config: {
      name: basename(repoRoot),
      stacks,
      buildCmd,
      testCmd,
      lintCmd,
      secretScan: true,
      protectedPaths: [...DEFAULT_PROTECTED_PATHS],
      allowEnv,
      maxFixAttempts: 2,
      reviewMaxTokens: 6000,
    },
    warnings,
  };
}
