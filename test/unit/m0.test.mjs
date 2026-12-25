import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  formatErrors,
  isSafeRepoPath,
  isValidDateTime,
  validate,
  validateSchema,
} from "../../src/core/schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const BIN = join(ROOT, "bin", "sde.mjs");
const VALIDATE = join(ROOT, "scripts", "validate.mjs");

function loadJson(rel) {
  return JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
}

function runNode(scriptPath, args = []) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: "utf8",
    cwd: ROOT,
  });
}

describe("M0: repository contracts", () => {
  it("package.json declares Node >= 22 and zero runtime dependencies", () => {
    const pkg = loadJson("package.json");
    assert.equal(pkg.type, "module");
    assert.equal(pkg.engines?.node, ">=22.0.0");
    assert.equal(pkg.dependencies, undefined);
    assert.ok(pkg.devDependencies?.yaml);
    assert.ok(pkg.devDependencies?.["smol-toml"]);
  });

  it("all 12 schemas conform to the closed schema subset", () => {
    const expected = [
      "profile.schema.json",
      "plan.schema.json",
      "acceptance.schema.json",
      "decisions.schema.json",
      "task.schema.json",
      "findings.schema.json",
      "waivers.schema.json",
      "gates.schema.json",
      "manifest.schema.json",
      "packet.schema.json",
      "role-result.schema.json",
      "tools-lock.schema.json",
    ];
    for (const name of expected) {
      const schema = loadJson(`schemas/${name}`);
      const res = validateSchema(schema, name);
      assert.equal(res.ok, true, `${name} invalid:\n${formatErrors(res.errors)}`);
    }
  });

  it("validateSchema rejects unsupported JSON Schema keywords", () => {
    for (const bad of [
      { type: "object", $ref: "#/defs/foo" },
      { oneOf: [{ type: "string" }] },
      { type: "object", if: { type: "object" } },
      { type: "object", patternProperties: { "^x": { type: "string" } } },
      { type: "string", format: "email" },
      { type: "string", pattern: "[unclosed" },
    ]) {
      const res = validateSchema(bad);
      assert.equal(res.ok, false, `Expected failure for ${JSON.stringify(bad)}`);
    }
  });
});

describe("M0: schema primitives", () => {
  it("validates RFC 3339 date-times accurately", () => {
    assert.equal(isValidDateTime("2026-12-25T18:30:00Z"), true);
    assert.equal(isValidDateTime("2026-12-25T18:30:00.123+05:30"), true);
    assert.equal(isValidDateTime("2026-02-31T00:00:00Z"), false);
    assert.equal(isValidDateTime("2026-12-25"), false);
    assert.equal(isValidDateTime("not-a-date"), false);
  });

  it("enforces safe relative POSIX repo paths", () => {
    assert.equal(isSafeRepoPath("src/Orders/OrderService.cs"), true);
    assert.equal(isSafeRepoPath("src/foo..bar.ts"), true);
    assert.equal(isSafeRepoPath("../secret.txt"), false);
    assert.equal(isSafeRepoPath("src/../secret.txt"), false);
    assert.equal(isSafeRepoPath("/etc/passwd"), false);
    assert.equal(isSafeRepoPath("C:/Windows/System32"), false);
    assert.equal(isSafeRepoPath("src\\Orders\\OrderService.cs"), false);
    assert.equal(isSafeRepoPath("src/file\0.ts"), false);
    assert.equal(isSafeRepoPath(""), false);
  });
});

describe("M0: profile & role-result validation", () => {
  const profileSchema = loadJson("schemas/profile.schema.json");
  const roleResultSchema = loadJson("schemas/role-result.schema.json");

  it("rejects invalid profiles with clear messages", () => {
    const unknownField = validate(profileSchema, {
      name: "bad",
      unknownSetting: true,
    });
    assert.equal(unknownField.ok, false);
    assert.match(formatErrors(unknownField.errors), /unknownSetting/);

    const arrayModel = validate(profileSchema, {
      name: "bad-model",
      models: { reviewer: ["model-a", "model-b"] },
    });
    assert.equal(arrayModel.ok, false);
    assert.match(formatErrors(arrayModel.errors), /models\.reviewer/);

    const unsafeSolution = validate(profileSchema, {
      name: "bad-sln",
      build: { dotnet: { solution: "../outside.sln" } },
    });
    assert.equal(unsafeSolution.ok, false);
    assert.match(formatErrors(unsafeSolution.errors), /repo path/i);

    const badTimeout = validate(profileSchema, {
      name: "bad-timeout",
      build: { timeoutSec: 1 },
    });
    assert.equal(badTimeout.ok, false);
    assert.match(formatErrors(badTimeout.errors), /minimum/);
  });

  it("enforces root-object role-result schema and closed category enum", () => {
    assert.equal(validate(roleResultSchema, []).ok, false);
    assert.equal(validate(roleResultSchema, "NONE").ok, false);
    assert.equal(validate(roleResultSchema, { findings: [] }).ok, true);

    const valid = validate(roleResultSchema, {
      findings: [
        {
          category: "authorization",
          severity: "high",
          file: "src/Orders/OrderService.cs",
          line: 88,
          anchor: "var order = await repo.Get(id, ct);",
          trigger: "Tenant A passes order id of tenant B",
          fix: "Filter lookup by caller tenant id",
          evidence: "trace",
        },
      ],
    });
    assert.equal(valid.ok, true, formatErrors(valid.errors));

    const freeTextCategory = validate(roleResultSchema, {
      findings: [
        {
          category: "access-control",
          severity: "high",
          file: "src/Orders/OrderService.cs",
          line: 88,
          anchor: "var order = await repo.Get(id, ct);",
          trigger: "Tenant A passes order id of tenant B",
          fix: "Filter lookup by caller tenant id",
          evidence: "trace",
        },
      ],
    });
    assert.equal(freeTextCategory.ok, false);
    assert.match(formatErrors(freeTextCategory.errors), /category/);
  });

  it("blocks compromised Trivy versions via tools.lock.json deniedVersions", () => {
    const lock = loadJson("tools.lock.json");
    const trivy = lock.tools.find((t) => t.name === "trivy");
    assert.ok(trivy);
    assert.deepEqual(trivy.deniedVersions, ["0.69.4", "0.69.5", "0.69.6"]);
    assert.equal(trivy.minVersion, "0.69.7");
  });
});

describe("M0: CLI and validator script", () => {
  it("bin/sde.mjs handles help, version, planned commands, and unknown commands", () => {
    const help = runNode(BIN, ["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /sde-workflow/);

    const ver = runNode(BIN, ["--version"]);
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), loadJson("package.json").version);

    const planned = runNode(BIN, ["check"]);
    assert.equal(planned.status, 3);
    assert.match(planned.stderr, /M2/);

    const unknown = runNode(BIN, ["does-not-exist"]);
    assert.equal(unknown.status, 4);
    assert.match(unknown.stderr, /Unknown command/);
  });

  it("validate.mjs rejects invalid profiles and self-denied tools in paths with spaces", () => {
    const temp = mkdtempSync(join(tmpdir(), "sde validate test "));
    try {
      cpSync(join(ROOT, "schemas"), join(temp, "schemas"), { recursive: true });
      cpSync(join(ROOT, "profiles"), join(temp, "profiles"), { recursive: true });
      cpSync(join(ROOT, "tools.lock.json"), join(temp, "tools.lock.json"));

      const okRun = runNode(VALIDATE, ["--root", temp]);
      assert.equal(okRun.status, 0, okRun.stderr);

      const strictRun = runNode(VALIDATE, ["--root", temp, "--strict-assets"]);
      assert.equal(strictRun.status, 1);

      writeFileSync(
        join(temp, "profiles", "broken.json"),
        JSON.stringify({ name: "broken", bogusKey: 123 }),
        "utf8"
      );
      const badProfile = runNode(VALIDATE, ["--root", temp]);
      assert.equal(badProfile.status, 1);
      assert.match(badProfile.stderr, /bogusKey/);

      rmSync(join(temp, "profiles", "broken.json"));
      const lock = JSON.parse(readFileSync(join(temp, "tools.lock.json"), "utf8"));
      lock.tools.find((t) => t.name === "trivy").version = "0.69.5";
      writeFileSync(join(temp, "tools.lock.json"), JSON.stringify(lock), "utf8");
      const badLock = runNode(VALIDATE, ["--root", temp]);
      assert.equal(badLock.status, 1);
      assert.match(badLock.stderr, /denied version "0\.69\.5"/);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
