import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatErrors, validate } from "./schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = resolve(HERE, "..", "..");
export const DEFAULT_PROFILES_DIR = join(DEFAULT_ROOT, "profiles");
export const DEFAULT_SCHEMAS_DIR = join(DEFAULT_ROOT, "schemas");

const UNION_ARRAY_PATHS = new Set([
  "stacks",
  "pauseAfter",
  "protectedPaths",
  "env.buildAllowlist",
  "env.hostCliAllowlist",
  "lenses.enabled",
  "warnings",
  "lint.eolWarnings",
  "riskPatterns.tier0Paths",
  "riskPatterns.tier2Paths",
  "riskPatterns.tier2ContentPatterns",
  "sast.extraRulePaths",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function dedupeUnion(baseArr, nextArr) {
  const seen = new Set();
  const out = [];
  for (const item of [...baseArr, ...nextArr]) {
    const key = typeof item === "string" ? item : JSON.stringify(item);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export function mergeProfiles(base, override, pathPrefix = "") {
  if (!isPlainObject(base)) return cloneJson(override);
  if (!isPlainObject(override)) return cloneJson(override);

  const result = cloneJson(base);
  for (const [key, nextVal] of Object.entries(override)) {
    if (key === "$schema" || key === "extends") continue;
    const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    const prevVal = result[key];

    if (isPlainObject(prevVal) && isPlainObject(nextVal)) {
      result[key] = mergeProfiles(prevVal, nextVal, fullPath);
    } else if (Array.isArray(prevVal) && Array.isArray(nextVal) && UNION_ARRAY_PATHS.has(fullPath)) {
      result[key] = dedupeUnion(prevVal, nextVal);
    } else {
      result[key] = cloneJson(nextVal);
    }
  }
  return result;
}

function loadProfileFile(profileName, profilesDir) {
  const relParts = profileName.split("/").filter(Boolean);
  if (relParts.some((p) => p === ".." || p === ".")) {
    throw new Error(`Invalid profile name "${profileName}".`);
  }
  const filePath = join(profilesDir, ...relParts) + ".json";
  if (!existsSync(filePath)) {
    throw new Error(`Profile "${profileName}" not found at ${filePath}.`);
  }
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function resolveWithExtends(profileName, profilesDir, visiting, cache) {
  if (cache.has(profileName)) return cache.get(profileName);
  if (visiting.has(profileName)) {
    throw new Error(`Circular profile extends detected involving "${profileName}".`);
  }
  visiting.add(profileName);

  const raw = loadProfileFile(profileName, profilesDir);
  let merged = {};
  if (Array.isArray(raw.extends)) {
    for (const parent of raw.extends) {
      const resolvedParent = resolveWithExtends(parent, profilesDir, visiting, cache);
      merged = mergeProfiles(merged, resolvedParent);
    }
  }
  merged = mergeProfiles(merged, raw);
  visiting.delete(profileName);
  cache.set(profileName, merged);
  return merged;
}

export function loadProfile({
  profileName = "defaults",
  stackNames = [],
  repoProfile = null,
  cliOverrides = null,
  profilesDir = DEFAULT_PROFILES_DIR,
  schemasDir = DEFAULT_SCHEMAS_DIR,
} = {}) {
  const profileSchema = JSON.parse(
    readFileSync(join(schemasDir, "profile.schema.json"), "utf8")
  );
  const visiting = new Set();
  const cache = new Map();

  let merged = resolveWithExtends("defaults", profilesDir, visiting, cache);

  if (profileName && profileName !== "defaults") {
    const named = resolveWithExtends(profileName, profilesDir, visiting, cache);
    merged = mergeProfiles(merged, named);
  }

  for (const stack of stackNames) {
    const stackKey = stack.startsWith("stacks/") ? stack : `stacks/${stack}`;
    const resolvedStack = resolveWithExtends(stackKey, profilesDir, visiting, cache);
    merged = mergeProfiles(merged, resolvedStack);
  }

  if (repoProfile) {
    const rawRepoCheck = validate(profileSchema, repoProfile, {
      rootLabel: "repoProfile",
      checkSchema: false,
    });
    if (!rawRepoCheck.ok) {
      throw new Error(`Invalid repo profile:\n${formatErrors(rawRepoCheck.errors)}`);
    }
    if (Array.isArray(repoProfile.extends)) {
      for (const parent of repoProfile.extends) {
        const resolvedParent = resolveWithExtends(parent, profilesDir, visiting, cache);
        merged = mergeProfiles(merged, resolvedParent);
      }
    }
    merged = mergeProfiles(merged, repoProfile);
  }

  if (cliOverrides) {
    merged = mergeProfiles(merged, cliOverrides);
  }

  delete merged.$schema;
  delete merged.extends;

  const check = validate(profileSchema, merged, {
    rootLabel: "mergedProfile",
    checkSchema: false,
  });
  if (!check.ok) {
    throw new Error(`Merged profile failed validation:\n${formatErrors(check.errors)}`);
  }

  return merged;
}
