#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { formatErrors, validate, validateSchema } from "../src/core/schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, "..");

function toPosix(p) {
  return p.replaceAll("\\", "/");
}

function collectFiles(dir, predicate, results = []) {
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, predicate, results);
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results.sort();
}

function readJson(filePath, issues) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    issues.push(`Invalid JSON in ${filePath}: ${err.message}`);
    return null;
  }
}

function extractFrontmatter(text) {
  const normalized = text.replaceAll("\r\n", "\n");
  if (!normalized.startsWith("---\n")) return null;
  const end = normalized.indexOf("\n---\n", 4);
  if (end === -1) return null;
  return {
    yaml: normalized.slice(4, end),
    body: normalized.slice(end + 5),
  };
}

function validateArgs(argv) {
  let root = DEFAULT_ROOT;
  let strictAssets = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--strict-assets") {
      strictAssets = true;
    } else if (arg === "--root") {
      const next = argv[i + 1];
      if (!next) throw new Error("--root requires a directory path.");
      root = resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown flag "${arg}".`);
    }
  }
  return { root, strictAssets };
}

function validateSchemas(root, issues) {
  const schemasDir = join(root, "schemas");
  const files = collectFiles(schemasDir, (f) => f.endsWith(".schema.json"));
  const loaded = new Map();

  if (files.length === 0) {
    issues.push(`No schema files found in ${toPosix(relative(root, schemasDir))}.`);
    return loaded;
  }

  for (const file of files) {
    const rel = toPosix(relative(root, file));
    const schema = readJson(file, issues);
    if (!schema) continue;
    const res = validateSchema(schema, rel);
    if (!res.ok) {
      issues.push(`Schema validation failed for ${rel}:\n${formatErrors(res.errors)}`);
      continue;
    }
    loaded.set(rel.slice("schemas/".length), schema);
  }
  return loaded;
}

function validateProfiles(root, schemas, issues) {
  const profileSchema = schemas.get("profile.schema.json");
  if (!profileSchema) {
    issues.push("Cannot validate profiles: schemas/profile.schema.json missing or invalid.");
    return;
  }

  const profilesDir = join(root, "profiles");
  const files = collectFiles(profilesDir, (f) => f.endsWith(".json"));
  if (files.length === 0) {
    issues.push("No profile files found under profiles/.");
    return;
  }

  const seenNames = new Set();
  const parsedProfiles = [];

  for (const file of files) {
    const rel = toPosix(relative(root, file));
    const data = readJson(file, issues);
    if (!data) continue;
    const res = validate(profileSchema, data, { rootLabel: rel, checkSchema: false });
    if (!res.ok) {
      issues.push(`Profile validation failed for ${rel}:\n${formatErrors(res.errors)}`);
      continue;
    }
    if (seenNames.has(data.name)) {
      issues.push(`Duplicate profile name "${data.name}" in ${rel}.`);
    }
    seenNames.add(data.name);
    parsedProfiles.push({ rel, data });
  }

  for (const { rel, data } of parsedProfiles) {
    if (Array.isArray(data.extends)) {
      for (const parent of data.extends) {
        if (!seenNames.has(parent)) {
          issues.push(
            `Profile ${rel} extends unknown profile "${parent}".`
          );
        }
      }
    }
  }
}

function validateToolsLock(root, schemas, issues) {
  const lockSchema = schemas.get("tools-lock.schema.json");
  const lockPath = join(root, "tools.lock.json");
  if (!existsSync(lockPath)) {
    issues.push("Missing tools.lock.json.");
    return;
  }
  if (!lockSchema) {
    issues.push("Cannot validate tools.lock.json: schemas/tools-lock.schema.json missing or invalid.");
    return;
  }
  const lock = readJson(lockPath, issues);
  if (!lock) return;
  const res = validate(lockSchema, lock, { rootLabel: "tools.lock.json", checkSchema: false });
  if (!res.ok) {
    issues.push(`tools.lock.json failed schema validation:\n${formatErrors(res.errors)}`);
    return;
  }
  const names = new Set();
  for (const tool of lock.tools) {
    if (names.has(tool.name)) {
      issues.push(`tools.lock.json has duplicate tool "${tool.name}".`);
    }
    names.add(tool.name);
    if (tool.version && tool.deniedVersions.includes(tool.version)) {
      issues.push(
        `tools.lock.json pins denied version "${tool.version}" for tool "${tool.name}".`
      );
    }
  }
}

function validateAssets(root, strictAssets, issues, notes) {
  const assetsDir = join(root, "assets");
  if (!existsSync(assetsDir)) {
    if (strictAssets) {
      issues.push("Strict asset check failed: assets/ directory is missing.");
    } else {
      notes.push("Skipping assets/ checks (not created yet; use --strict-assets from M5 onward).");
    }
    return;
  }

  let totalDescChars = 0;
  const skillPath = join(assetsDir, "skill", "SKILL.md");
  if (existsSync(skillPath)) {
    const raw = readFileSync(skillPath, "utf8");
    const fm = extractFrontmatter(raw);
    if (!fm) {
      issues.push("assets/skill/SKILL.md is missing valid YAML frontmatter.");
    } else {
      try {
        const meta = parseYaml(fm.yaml);
        if (typeof meta?.description === "string") {
          totalDescChars += meta.description.length;
        }
      } catch (err) {
        issues.push(`Invalid YAML frontmatter in assets/skill/SKILL.md: ${err.message}`);
      }
      const lineCount = fm.body.trimEnd().split("\n").length;
      if (lineCount > 150) {
        issues.push(`assets/skill/SKILL.md body has ${lineCount} lines (limit: 150).`);
      }
    }
  } else if (strictAssets) {
    issues.push("Missing assets/skill/SKILL.md.");
  }

  const roleFiles = collectFiles(join(assetsDir, "roles"), (f) => f.endsWith(".md"));
  for (const file of roleFiles) {
    const rel = toPosix(relative(root, file));
    const raw = readFileSync(file, "utf8");
    const fm = extractFrontmatter(raw);
    if (!fm) {
      issues.push(`${rel} is missing valid YAML frontmatter.`);
      continue;
    }
    try {
      const meta = parseYaml(fm.yaml);
      if (typeof meta?.description === "string") {
        totalDescChars += meta.description.length;
      }
    } catch (err) {
      issues.push(`Invalid YAML frontmatter in ${rel}: ${err.message}`);
    }
    const lineCount = fm.body.trimEnd().split("\n").length;
    if (lineCount > 60) {
      issues.push(`${rel} body has ${lineCount} lines (limit: 60).`);
    }
  }

  if (totalDescChars >= 600) {
    issues.push(
      `Combined skill + role descriptions total ${totalDescChars} chars (must be < 600).`
    );
  }

  const tomlFiles = collectFiles(assetsDir, (f) => f.endsWith(".toml"));
  for (const file of tomlFiles) {
    const rel = toPosix(relative(root, file));
    try {
      parseToml(readFileSync(file, "utf8"));
    } catch (err) {
      issues.push(`Invalid TOML in ${rel}: ${err.message}`);
    }
  }
}

function validateDenyList(root, issues) {
  const denyPath = join(root, ".validate-denylist.json");
  if (!existsSync(denyPath)) return;
  let terms;
  try {
    terms = JSON.parse(readFileSync(denyPath, "utf8"));
  } catch (err) {
    issues.push(`Invalid .validate-denylist.json: ${err.message}`);
    return;
  }
  if (!Array.isArray(terms) || terms.some((t) => typeof t !== "string" || t.length === 0)) {
    issues.push(".validate-denylist.json must be an array of non-empty strings.");
    return;
  }

  const targets = ["src", "assets", "profiles", "config", "rules", "schemas"]
    .map((d) => join(root, d))
    .flatMap((d) => collectFiles(d, (f) => statSync(f).size < 512 * 1024));

  for (const file of targets) {
    const rel = toPosix(relative(root, file));
    const lower = readFileSync(file, "utf8").toLowerCase();
    for (const term of terms) {
      if (lower.includes(term.toLowerCase())) {
        issues.push(`Deny-listed term "${term}" found in ${rel}.`);
      }
    }
  }
}

function main() {
  const { root, strictAssets } = validateArgs(process.argv.slice(2));
  const issues = [];
  const notes = [];

  const schemas = validateSchemas(root, issues);
  validateProfiles(root, schemas, issues);
  validateToolsLock(root, schemas, issues);
  validateAssets(root, strictAssets, issues, notes);
  validateDenyList(root, issues);

  for (const note of notes) {
    process.stdout.write(`note: ${note}\n`);
  }

  if (issues.length > 0) {
    process.stderr.write(`Validation failed (${issues.length} issue(s)):\n`);
    for (const issue of issues) {
      process.stderr.write(`${issue}\n`);
    }
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `Validation passed (${schemas.size} schemas, profiles, tools.lock.json${strictAssets ? ", strict assets" : ""}).\n`
  );
}

try {
  main();
} catch (err) {
  process.stderr.write(`validate error: ${err.message}\n`);
  process.exitCode = 1;
}
