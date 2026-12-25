# sde-workflow v2 — Audit Findings & Ready-to-Implement Plan

> [!IMPORTANT]
> **Status:** Ready to implement starting at **M0**. All blocker/high/medium bugs, contradictions, Windows traps, MSBuild traps, and structured-output incompatibilities from the v1 draft have been resolved below. Every milestone is gated by a concrete validation command and keeps humans in control via explicit phase checkpoints—no fully autonomous runaway loops.

---

## 1. Audit of Issues Found & Fixed (v1 → v2)

### Blockers (would fail or break at runtime)

| # | Area | Bug / Gap in v1 | Fix in v2 |
| --- | --- | --- | --- |
| B1 | MSBuild / Analyzers | Injecting Roslyn NuGet analyzers (`Meziantou`, `Roslynator`, `xunit`) via `CustomAfterMicrosoftCommonTargets` fails: `CustomAfterMicrosoftCommonTargets` runs after `Microsoft.Common.targets`, so `Restore` never runs on injected `<PackageReference>`s and `--no-restore` ignores them (or pollutes `obj/project.assets.json`). | Pre-stage pinned analyzer DLLs in `~/.sde-workflow/tools/analyzers/<name>/<ver>/` (outside target repos). Inject strictly as `<Analyzer Include="..." />` with `Condition="'$(DesignTimeBuild)' != 'true' AND '$(MSBuildProjectExtension)' == '.csproj'"`. Write `<ErrorLog>` to a temp dir outside the repo, keyed by `$(MSBuildProjectName)_$(TargetFramework)` (multi-target safe). |
| B2 | Structured outputs | Reviewer contract specifies *"JSON array or `NONE`"*. Both `claude -p --json-schema` and `codex exec --output-schema` require a root JSON object (`type: "object"`), not an array or bare string. | All role outputs are strict root JSON objects (`additionalProperties: false`). Reviewers return `{ "findings": [] }` (empty array = none). |
| B3 | Secrets gate | `git diff \| betterleaks stdin --git-diff --redact` **omits untracked files** completely. Also `betterleaks` exit codes and v1 vs v2 validation wording ("Reject v1 unless validation is explicitly off") were muddled (in v1/Gitleaks `-v` meant `--verbose`; in v2 `-v`/`--validate` triggers live HTTP validation). | Build unified patch using a temp index (`GIT_INDEX_FILE=<tmp>` + `git add -A` on respected files, or `git diff --no-index` for untracked text files, treating exit `1` as diff-present) with `-c core.quotepath=false -c diff.noprefix=false`. Probe `betterleaks --version` + `--help`; never pass `-v`, `--validate`, `-a`, `--analyze`. Distinguish exit `0` (clean), `1` (leak), `>1` (tool error). |
| B4 | Test-authoring fail-first | Step 5 requires *"New tests fail on unchanged code"*, but does not handle **brand-new APIs** that fail to compile (`CS0117`/`TS2339`) on unchanged code—causing tester loops or fake production stubs. | Add `kind` to `acceptance.json` (`bugfix \| behavior \| new-api \| characterization`). Run fail-first check in-place on unchanged prod code for `bugfix`/`behavior` (must fail by assertion, not unrelated error); pass-first for `characterization`; for `new-api`, allow compile failure **only** on symbols declared in `plan.json#newPublicSymbols` (deferred check runs in Gate 6 after implementation). |
| B5 | Windows `exec.mjs` | Node 22 `spawn(cmd, args, { shell: false })` throws `EINVAL` on `.cmd`/`.bat` shims (`npm`, `npx`, `eslint`, `prettier`, npm-installed CLIs) without resolving the underlying JS entry or executable. Also missing tree-kill on timeout. | Resolve native exe or invoke `process.execPath` on the package JS bin entry directly—never `shell: true` for untrusted args. On timeout: `taskkill /PID <pid> /T /F` on Windows, negative-PID process group kill (`SIGTERM`→`SIGKILL`) on POSIX. Cap stdout/stderr via head+tail buffer (2 MB max). |
| B6 | Zero-runtime-deps mismatch | `package.json` puts `yaml` and `smol-toml` in `devDependencies`, yet installed `~/.sde-workflow/engine/<ver>/` needs to emit YAML frontmatter and Codex TOML agents with zero runtime deps. | Keep `src/` 100% dependency-free using tiny strict serializers for our controlled frontmatter/TOML shapes. Use `yaml`/`smol-toml` in `scripts/validate.mjs` and `test/` to verify every emitted file parses cleanly. |
| B7 | Missing `plan.json` & scope contract | `scope.mjs` (Gate 2) depends on machine-readable scope files, new files, test projects, and new symbols, but v1 only specifies prose `plan.md`. | Add `plan.json` (`schemas/plan.schema.json`) as the machine-readable source of truth; render `plan.md` deterministically for human review. |
| B8 | Chat mode token doubling | If `sde next` prints a 12k-token packet to stdout, the main chat loads all 12k tokens *and* passes them to the subagent (24k+ tokens burned per step). | File-pointer protocol: `sde next` writes packet to `rounds/<n>/packets/<step>.md` and prints only a ~150-token JSON pointer (`packetPath`, `schemaPath`, `resultPath`, `stepId`). Subagent reads file, writes/returns JSON only; `sde submit --from <path> --step-id <nonce>` advances idempotently. |
| B9 | Call budget math broken for Tier 2 | Default budget = `12` AI calls. A Tier 2 task with 1 chunk + 1 fix round + delta review + final full review uses **exactly 12 calls** (`plan + test + impl + 2 rev + tri + fix + 2 delta + tri + 2 final`), leaving 0 margin for a 2nd chunk or gate fix. | Scale budgets by tier and chunk count with hard ceilings: `quick` = 5, Tier 0 = 4 (0 for `check`), Tier 1 = 10, Tier 2 = 16 (+2 per extra chunk, hard cap 24). Skip `triager` when deterministic dedup suffices. |

### High Severity (silent defects, loops, or security holes)

| # | Area | Bug / Gap in v1 | Fix in v2 |
| --- | --- | --- | --- |
| H1 | Risk / recon ordering & removed lines | Planner receives "recon hints" in step 2, *before* step 4 `recon` runs. Also `risk.mjs` must scan **removed (`-`) lines** too (e.g. deleting `[Authorize]` or a tenant filter). | Split recon: lightweight `repo-map.mjs` runs at `intake` (for planner); full `recon.mjs` runs at step 4 using `plan.json` + baseline diff, scanning both `+` and `-` lines, renames, deletions, and binary changes. |
| H2 | Baseline timing & dirty tree | Running full `--no-incremental` build/tests on unchanged tree at step 4 doubles every task's wall time. Dirty working tree at start is undefined. | Default requires clean tree; `--allow-dirty` records `startTreeHash` (snapshot of working tree + untracked via temp index) as diff base. Use **lazy baseline**: run gates on changed tree first; only spin up cached ephemeral `git worktree` at `startTreeHash` if a gate reports failures/findings. |
| H3 | Secrets sent to AI `fixer` | Gate 1 failure routes to `fixing`, which would feed a leaked credential to the LLM host. | Gate 1 (secrets) failure skips AI `fixer` and transitions straight to `needs-human` (exit `2`) with redacted location only. |
| H4 | `fixer` vs tests contradiction | Guard bans deleting/skipping/weakening tests, yet mutation survivors become test findings—unclear whether `fixer` can touch tests. | Split fix capabilities: `code-fixer` edits production files only (never tests); `test-fixer` (invoked only for mutation/coverage findings) may **add** new tests in declared test files and never modify/delete/skip existing tests. |
| H5 | Floor bypass via free-text `category` | Engine sets `High` floor by category (`authorization`, `tenant`, etc.). Free-text strings (`access-control`, `multi-tenancy`, `sqli`) bypass it silently. | Enforce closed `category` enum in `schemas/findings.schema.json` + deterministic pattern floors in `risk.mjs` (so floor holds regardless of reviewer label). |
| H6 | Redaction breaks anchor check | Redacting artifacts before verifying `anchor` exists in the source file causes real security findings on secret lines to fail anchor check and drop silently. | Compute `anchorHash` and verify `anchor` against raw in-memory file text **before** redacting; write only redacted snippet + `anchorHash` to disk. |
| H7 | Allowlist env scrub & Kendo key | "Env scrub" + "respect proxy" lacks an allowlist (denylists always leak custom corporate secrets). Also Angular/Kendo builds may need `KENDO_UI_LICENSE` while tests/agents must never see it. | Strict **allowlist** env profiles: `base` (OS, PATH, locale, proxy, CA certs, SDK roots), `build-only` (`base` + explicitly opted-in build keys like `KENDO_UI_LICENSE`), `host-cli` (`base` + host auth vars only). Telemetry opt-outs always forced. |
| H8 | Agent shell permissions | Writer roles (`tester`, `implementer`, `fixer`) permissions were unspecified—giving shell access invites `git push`, real DB hits, and runaway loops. | Explicit tool matrix: read-only roles = read/search only; writer roles = read/search/edit only (**no shell, no network**). The **engine** executes all builds/tests/git and feeds back compact digested errors. |
| H9 | Missing state-machine exits & `scope` loop | Missing `needs-human`, `blocked`, `awaiting-scope`, `aborted`, plan-reject loop, and `test-authoring` retry cap. No escape hatch when a real fix needs 1 extra file (e.g. DI registration). | Full state machine (§4) with distinct terminal codes (`done`=0, `blocked`=1, `needs-human`/`escalated`=2), `sde approve scope <path>`, `sde resolve <id>`, `sde task abort`, `sde task rollback`, and crash recovery via `stepStatus`. |
| H10 | Windows paths, repo IDs, rollbacks | Relative/mixed-case `git-common-dir` produces different `<repo-id>` hashes between main repo and worktrees. Rollback using `git clean` can delete developer untracked files. | Normalize paths via `fs.realpathSync.native` + lowercase Windows drive letter. Rollback compares `preStepTree` vs `postStepTree` and deletes **only** newly created untracked files absent in `preStepTree` (never touches ignored files). Detect newly added symlinks/submodules (`mode 120000`/`160000`). |
| H11 | Host CLI flag/output differences | Copilot CLI emits **JSONL** (add `--silent`); Claude Code puts validated JSON in **`.structured_output`** (not `.result`); Codex needs `--sandbox workspace-write` for writers; `Stop` hooks loop infinitely if `stop_hook_active` is ignored. | Document exact adapter contracts (§10). Enforce `stop_hook_active` check + max 1 block + `<250ms` latency + fail-open in `sde hook`. |
| H12 | Undefined `weighted score`, `waivers`, & `lessons` concurrency | Loop stopper references undefined "weighted score". Waivers lack storage/expiry schema. Parallel worktrees can corrupt shared `lessons.json`. | Define deterministic score formula (§8), `waivers.json` schema with auto-reopen on expiry, and per-repo lockfile + atomic rename + template-ID dedup for `lessons.json`. |

### Medium Severity & Factual Corrections

| # | Area | Correction |
| --- | --- | --- |
| M1 | **Factual:** Stryker.NET 5.1.0 MTP | MTP support moved from preview (v4.13) to **GA in 5.1.0**. Still verify per repo: xUnit v2 uses VSTest; xUnit v3 / MSTest / NUnit / TUnit support MTP. Keep explicit `mutate` targets rather than `--since`. |
| M2 | **Factual:** Semgrep licensing | Semgrep Rules License v1.0 **allows internal company use** on private repos (prohibits redistribution/bundling/SaaS). Still ship only your own rules inside `sde-workflow/rules/semgrep/`; optionally support `config.sast.extraRulePaths` pointing to external internal rules. |
| M3 | **Factual:** OpenCode hooks | OpenCode supports TypeScript/JS plugins (`.opencode/plugins/*.ts`, registered in `opencode.jsonc`) with `tool.execute.before` hooks—not zero hooks. Keep deferred to M7/M8 so M7 stays lean. |
| M4 | **Factual:** Trivy 0.69.4–0.69.6 | Confirmed compromised malicious supply-chain releases (March 2026 infostealer). Upgrade from a doc note to a **hard runtime denylist** in `deps.mjs` and `doctor.mjs`. |
| M5 | **Factual:** Angular 19 EOL | Confirmed EOL **19 May 2026**. Keep profile warning in `doctor`, never auto-upgrade during tasks; flag EOL CVEs separately from task diff findings in M8. |
| M6 | ESLint 9 external config | Clarify tool resolution order (target repo `node_modules` if compatible, else managed `~/.sde-workflow/tools/js/` outside core zero-dep runtime), `tsconfigRootDir`, and Angular HTML template parser. |
| M7 | Incremental build vs SARIF | Running `--no-incremental` on every fix round explodes build time on large .NET solutions. Use incremental build by default; force `--no-incremental` only on changed projects whose SARIF file is missing/stale after build. Also support **`.slnx`** (.NET 10 solution format). |
| M8 | Fixer hunk guard too rigid | Strict changed-hunk-only guard rejects legitimate fixes that add a `using`/`import` line. Allow `import`/`using` block + ±10 lines padding inside the enclosing method (constructor/signature changes still trigger `sde approve scope`). |
| M9 | Milestone ordering bugs | `validate.mjs` (M0) checked assets from M5/M7; `sde check` (M2) needed `report.mjs` (M3); M4 stub tests needed `assets/` (M5). Fixed with `--strict-assets`, minimal gate formatter in M2, and fixture assets in M4. |
| M10 | Missing schemas & `schema.mjs` subset | Add `plan`, `acceptance`, `decisions`, `waivers`, `gates`, `role-result` schemas. Document the exact JSON Schema subset enforced by `schema.mjs` and self-validate schemas in `validate.mjs`. |
| M11 | Stable `sde` CLI on `PATH` & atomic pointer | Add `sde.cmd` / `sde` PATH shim (space-safe quoting). Switch engine version via atomic `current.json` write+rename (not Windows symlink), keep `previous` for rollback, never prune locked versions. |
| M12 | `fingerprint` edge case | Compute `occurrence` relative to the **enclosing symbol body** (not whole file) with `<root>` fallback for SQL/HTML/config. Normalize repo-relative POSIX path + collapsed whitespace. |
| M13 | Protected paths & binary files | Protect `.editorconfig`, `Directory.Build.props`, `Directory.Packages.props`, `global.json`, `nuget.config`, `angular.json`, `tsconfig*.json`, `package.json`/lockfiles (unless planned), `AGENTS.md`, `CLAUDE.md`, `.github/`, `.sde*`. Skip binary files in text gates and flag them `needs-human` in `report.md`. |
| M14 | `sde init` location & safety | In `local` mode, write profile to `~/.sde-workflow/state/<repo-id>/profile.json` (zero git diff!). Only write `<repo>/.sde/profile.json` in `team` mode. Detect `global.json`, `.slnx`/`.sln`, Karma/Jest/Vitest, xUnit v2 vs v3, `pnpm`/`yarn`/`npm`; always ask confirmation before writing. |
| M15 | Static DB connection-string pre-flight | Add zero-cost check in `test.mjs` scanning test project `appsettings*.json` / `*.runsettings` / `.env` for non-localhost/non-empty connection strings before running unit tests. |
| M16 | `eval/` blind spots | Include removed-line Tier 2 planted bugs (deleted `[Authorize]`, removed tenant filter). Record host, model, prompt hash, and engine version with every eval run. |

---

## 2. High-Impact Add-Ons Included in v2 (Efficiency, Token Spend & Anti-Loop)

| Add-on | Impact | Token / Wall-Time Effect |
| --- | --- | --- |
| **1. File-pointer chat protocol** (`--out` / `--step-id`) | Main chat stores ~150-token pointers instead of full packets | **−80 to −90% orchestrator context** |
| **2. Compact error/test digester** (`digest.mjs`) | Strips MSBuild/ng boilerplate, keeps errors + new warnings + first 15 stack lines, caps at 1,500 tokens | **−70 to −90% fixer input tokens** |
| **3. Tree-hash-cached `repo-map.json`** | Deterministic `git ls-files` + symbol outline (0 AI calls) fed to `planner` | **−2 to −4 exploration turns/task** |
| **4. Lazy baseline via ephemeral worktree cache** | Only builds/tests baseline when changed tree fails; cached by `(startTreeHash, toolVer, configHash, projectId)` | **−40 to −55% gate wall time** |
| **5. Task-size fast paths** (`check`, `quick`, `standard`, `review`) | Stops spending 12 calls on a 10-line typo; auto-upgrades if `risk.mjs` flags Tier 2 or >80 lines | **−50 to −75% calls on small tasks** |
| **6. Smart `triager` bypass + deterministic dedup** | `reconcile.mjs` merges overlapping findings by file/±3 lines/category; skips `triager` when undisputed | **−1 to −2 AI calls/task (−15 to −25%)** |
| **7. Tiered per-role model routing** (single string) | Fast/cheap model for `triager`, bounded `tester`/`fixer`; strong model for Tier 2 `security` & `planner` | **−30 to −50% model credit spend** |
| **8. Enclosing-member context slicing** | Sends changed hunks + enclosing method + referenced DTO/interface signatures instead of whole legacy files | **−40 to −60% reviewer packet size** |
| **9. Scoped Tier 2 final review** | Runs full second pass only if fix touched Tier 2 hunks, >50 lines, or >1 fix round | **Saves 2 full-diff AI calls on clean fixes** |
| **10. Configurable phase checkpoints** (`--pause-after`) | Lets dev pause cleanly after `planning`, `test-authoring`, `implementing`, or `review` | **Prevents runaway automation by design** |
| **11. `sde approve scope <file>` escape hatch** | Unblocks legitimate 1-file DI/mapper additions without rollback-retry thrashing | **Eliminates #1 loop/abandonment cause** |
| **12. Deterministic `pr-summary.md`** | Renders PR description from `plan.json` + `decisions.jsonl` + `gates.json` + `report.md` | **0 AI calls; saves ~5 min/task** |
| **13. Token & loop ledger (`metrics.jsonl` + `sde stats`)** | Tracks `reported` vs `estimated` tokens, calls, rollbacks, wall time, and escape rate | **Enables evidence-based budget tuning** |
| **14. Prompt-prefix hash stability** | Orders fixed role rules → lens → schema → task data → nonce-fenced diff | **Maximizes host prompt-cache hits** |

---

## 3. Architecture & Repository Tree

### Core Principles
- **Engine owns control flow.** Agents never choose the next state, downgrade a risk tier, lower a severity floor, or declare green.
- **No agent runs shell commands.** Engine runs all git, build, lint, SAST, test, and mutation tools; agents only read/search (or edit for writer roles).
- **Phase-gated by default.** Human approves plan before code is written; optional `--pause-after` checkpoints break work into safe inspectable stages.
- **Runtime:** Node 22+, ESM (`.mjs`), **zero runtime dependencies** in `src/`.
- **Stable entry point:** `~/.sde-workflow/bin/sde.mjs` reads `~/.sde-workflow/current.json` (atomic JSON swap; keeps `previous` for rollback). User `PATH` wrapper (`sde.cmd` / `sde`) quotes all paths safely for spaces.
- **State root:** `~/.sde-workflow/state/<repo-id>/` where `repo-id = sha256(normalizedRealpath(gitCommonDir)).slice(0, 16)`. Runs are isolated under `worktrees/<worktree-id>/tasks/<task-id>/`. Shared per-repo files (`profile.json`, `lessons.json`, `waivers.json`, `metrics.jsonl`, `baseline-cache/`) use a PID-checked per-repo lockfile + atomic write-and-rename.

### Repository Layout

```text
sde-workflow/
  install.ps1  install.sh          shims: verify Node >= 22, invoke CLI
  package.json                     devDependencies only (yaml, smol-toml)
  bin/sde.mjs                      CLI entry, lazy command loader, exit mapping
  src/core/
    exec.mjs        argv-only runner, Windows .cmd avoidance, tree-kill, env allowlist, 2 MB cap
    git.mjs         temp-index snapshot, untracked unified diff, realpath IDs, scoped rollback, symlink/submodule check
    state.mjs       repo/worktree IDs, PID locks, atomic writes, pointer swap
    config.mjs      layered profile merge (defaults < stack < repo < cli), validation
    schema.mjs      strict JSON Schema subset validator (closed keyword set)
    redact.mjs      secret/conn-string/PII/Kendo redaction; pre-redaction anchor hashing
    digest.mjs      compact boilerplate-stripping output digester (build/lint/test/SAST)
    metrics.mjs     metrics.jsonl writer (reported vs estimated tokens) + sde stats
  src/task/
    machine.mjs     states, legal transitions, stepStatus crash recovery, phase checkpoints
    packet.mjs      role packet builder, cache-stable ordering, nonce fences, slicing, budgets
    plan.mjs        plan.json <-> plan.md sync
    decisions.mjs   decisions.jsonl append/filter/supersede + decisions.md renderer
    lessons.mjs     capped repo mistake diary (locked, template-only, deduped)
    pr-summary.mjs  deterministic pr-summary.md renderer (0 AI calls)
  src/init/
    detect.mjs      stack/framework/.slnx/test-runner detector (read-only, no exec)
  src/recon/
    repo-map.mjs    tree-hash-cached lightweight repo map for planner
    symbols.mjs     changed symbols across + and - hunks (C#, TS, Angular, SQL)
    callers.mjs     git grep (-w for symbols, -i for contracts), capped hits + total count
    contracts.mjs   routes, DTOs, SQL, Mongo, Redis, Kafka, BigQuery contract detector
    risk.mjs        tier 0/1/2 classifier (+ and - lines, deletions, config, binaries)
  src/gates/
    scope.mjs       plan.json + protected paths + symlink/submodule + encoding/BOM/EOL guard
    secrets.mjs     betterleaks v2/v1 + gitleaks fallback (untracked-inclusive diff)
    lint.mjs        ESLint 9 (external/repo resolution), Prettier & dotnet format whitespace (new files only)
    build.mjs       incremental build + pre-staged Roslyn <Analyzer> DLLs + temp ErrorLog SARIF
    sast.mjs        semgrep CE (rules/semgrep + optional extraRulePaths, metrics off)
    test.mjs        conn-string pre-flight + declared unit test projects + flaky rerun-once + zero-test guard
    mutation.mjs    Stryker.NET 5.1+ / StrykerJS on changed business-logic files, changed-line survivors
    deps.mjs        Trivy offline (hard denylist for 0.69.4-0.69.6; M8)
  src/findings/
    normalize.mjs   convert SARIF/Semgrep/ESLint/Stryker/role JSON to unified records
    fingerprint.mjs repo-relative POSIX path + enclosing symbol + normalized anchor + symbol-local occurrence
    severity.mjs    closed category enum, floor enforcement, concrete-trigger validation
    reconcile.mjs   deterministic dedup, anchor relocation, regression & baseline matching
    waivers.mjs     waivers.json CRUD + expiry auto-reopen
    report.mjs      report.md + compact terminal summary
  src/loop/
    guard.mjs       post-step invariants (no deleted/skipped/weakened tests, no suppressions, imports+padding hunks)
    limits.mjs      weighted score, seenTreeHashes (A-B-A), regression, call budgets, retry caps
  src/drivers/
    base.mjs        version/--help probe cache, stdin packet delivery, timeout/kill
    copilot.mjs     copilot -p --silent --output-format json (JSONL parser)
    claude.mjs      claude -p --output-format json --json-schema (.structured_output)
    codex.mjs       codex exec --output-schema --json (read-only vs workspace-write)
    opencode.mjs    opencode run --agent --format json
  src/install/
    plan.mjs  apply.mjs  manifest.mjs  merge.mjs  githooks.mjs  serialize.mjs (zero-dep YAML/TOML)
  src/commands/     one lazy-loaded file per CLI command
  assets/
    skill/SKILL.md
    roles/          planner tester implementer reviewer-correctness reviewer-security
                    triager code-fixer test-fixer (.md)
    lenses/         core angular19 kendo dotnet10 mssql mongo redis kafka bigquery (.md)
    adapters/       per-host frontmatter & hook templates
  profiles/         defaults  legacy-large  legacy-small  strict  stacks/angular19  stacks/dotnet10 (.json)
  config/           eslint.config.mjs  prettierrc.json  analyzers.targets  stryker.net.json  stryker.js.json
  rules/semgrep/    own rules + one test file each
  schemas/          profile plan acceptance decisions task findings waivers gates
                    manifest packet role-result tools-lock (.schema.json)
  tools.lock.json
  scripts/validate.mjs
  eval/             planted cases (incl. removed-line bugs), expected.json, scoring.mjs
  test/             unit/  integration/  installer/  fixtures/  stubs/
  .github/workflows/ci.yml
  README.md  SECURITY.md  docs/adding-a-stack.md
```

### CLI Commands & Exit Codes

| Command | Purpose |
| --- | --- |
| `sde install \| update \| uninstall` | `--tools`, `--mode local\|team`, `--scope user\|repo`, `--profile`, `--dry-run`, `--force`, `--link`, `--git-hooks`, `--rollback` |
| `sde init` | Read-only stack/runner detection; confirms commands; writes profile to state dir (local) or `.sde/` (team) |
| `sde doctor` | Node/Git/longpaths/proxy, tool versions, denied versions (Trivy), Angular 19 EOL warn, driver `--help` probes |
| `sde task start \| status \| resume \| abort \| rollback` | `--mode quick\|standard\|review\|check`, `--allow-dirty`, `--pause-after <states>`, `--from <state>` |
| `sde approve plan` | Human gate before test/code edits; `--revise "<note>"` sends back to `planning` |
| `sde approve scope <path...>` | Approve extra unplanned file(s) and resume without losing prior rounds |
| `sde decide "<text>"` | Append structured invariant to `decisions.jsonl` (`--scope <glob>`, `--supersedes <id>`) |
| `sde resolve <finding-id>` | Human disposition for `needs-human`: `--action fix\|dismiss\|waive --reason "..."` |
| `sde next` / `sde submit` | Chat-mode file-pointer protocol (`--out`, `--from <file> \| --stdin`, `--step-id <nonce>`) |
| `sde run --driver <host>` | Driver mode: fresh headless process per step, honors checkpoints & call caps |
| `sde check` | Deterministic gates only (`0` AI calls); terminal + JSON report |
| `sde review` | Review existing diff (`--base <ref>` or working tree), no edits/fixes |
| `sde report` | Human review list (`report.md`) + `pr-summary.md` path |
| `sde waive <id> --reason "..."` | Recorded, expiring waiver (default 14 days, max 90 days) |
| `sde learn` / `sde lessons` | Manage template/user mistake diary |
| `sde stats` | Token, call, rollback, wall-time, and escape-rate summary from `metrics.jsonl` |
| `sde hook <host> stop` | Fast (`<250ms`), read-only, fail-open hook (`stop_hook_active` aware) |
| `sde eval --driver <host>` | Manual live reviewer accuracy benchmark (3x repeat) |

**Exit codes:** `0` green (`done`), `1` blocked (gate failure / invalid transition), `2` needs human (`awaiting-approval`, `awaiting-scope`, `needs-human`, `escalated`), `3` engine/tool error, `4` usage error.

---

## 4. Task Modes, State Machine & Crash Recovery

### Task Modes (prevents overkill on trivial tasks)

| Mode | When to use | Flow | Call budget |
| --- | --- | --- | --- |
| `check` | Pre-push, CI, quick sanity | Gates 1–6 only | `0` |
| `quick` | ≤3 files, ≤80 changed lines, Tier 0/1 | `intake → planning (inline criteria) → awaiting-approval → implementing → gates → review (1) → done/needs-human` | `5` (auto-upgrades to `standard` if Tier 2 or >80 lines) |
| `standard` | Default day-to-day task | Full lifecycle below | Tier 0: `4` · Tier 1: `10` · Tier 2: `16` (+2/extra chunk, cap `24`) |
| `review` | Hand-written or PR diff | `intake → recon → gates (non-mutating) → review → reconcile → report` | `1–4` (Tier 2: 2 reviewers/chunk) |

### Full State Machine (`standard` mode)

```mermaid
stateDiagram-v2
    [*] --> intake
    intake --> planning
    planning --> awaiting_approval: "plan.json + acceptance.json valid"
    awaiting_approval --> planning: "approve --revise"
    awaiting_approval --> aborted: "task abort"
    awaiting_approval --> recon: "sde approve plan"
    recon --> test_authoring: "unit-testable"
    recon --> implementing: "waived (no unit tests)"
    test_authoring --> implementing: "fail-first / char pass / new-api symbol check"
    test_authoring --> escalated: "2 failed retries"
    implementing --> gates: "scope + guards pass"
    implementing --> awaiting_scope: "unplanned file needed"
    awaiting_scope --> implementing: "sde approve scope"
    awaiting_scope --> aborted: "rejected"
    gates --> escalated: "Gate 1 secrets hit"
    gates --> code_fixing: "lint/build/sast/test fail"
    gates --> mutation: "gates pass (Tier 1/2 logic)"
    gates --> review: "gates pass (no mutation)"
    mutation --> review: "survivors recorded"
    review --> reconcile: "schema + anchor ok"
    reconcile --> triage: "ambiguous H/C or dupes left"
    reconcile --> decide_next: "undisputed"
    triage --> decide_next
    decide_next --> code_fixing: "open prod C/H"
    decide_next --> test_fixing: "open mutation/test H"
    decide_next --> needs_human: "needs-human / waiver / Tier 2 hunk"
    decide_next --> done: "0 blocking & 0 needs-human & 0 skipped req gate"
    code_fixing --> gates: "guards pass, round++"
    test_fixing --> gates: "guards pass, round++"
    code_fixing --> escalated: "limit / A-B-A / regression / no score drop"
    test_fixing --> escalated: "limit / guard fail twice"
    needs_human --> code_fixing: "sde resolve --action fix"
    needs_human --> done: "all resolved/waived"
```

### Crash Recovery (`stepStatus`)
Before invoking any agent, `task.json` atomically records: `{ state, stepId, stepStatus: "running", preStepTreeHash, startedAt }`.
On `sde task resume`:
- If `stepStatus === "running"`, compare live working-tree hash against `preStepTreeHash`.
  - Unchanged → safely re-issue the step.
  - Changed → pause with `step-interrupted`, printing changed file list; developer chooses `rollback` (restore to `preStepTreeHash`, removing only new untracked files) or `keep-and-check` (run scope+guards then advance).
- Default pause checkpoints: `awaiting-approval`, `awaiting-scope`, `needs-human`, `escalated`. Optional `--pause-after test-authoring,implementing,gates,review`.

---

## 5. Artifact Contracts & JSON Schemas

### `src/core/schema.mjs` Exact Supported Subset
Supported keywords only: `type`, `properties`, `required`, `additionalProperties`, `enum`, `const`, `items`, `minItems`, `maxItems`, `minLength`, `maxLength`, `minimum`, `maximum`, `pattern`, `format` (`date-time` | `uri` | `repo-path`). Reject any unknown keyword (no silent `$ref`, `if/then`, `oneOf` surprises) in `scripts/validate.mjs`.

### Task Folder (`~/.sde-workflow/state/<repo-id>/worktrees/<wt-id>/tasks/<task-id>/`)

| File | Schema / Format | Owner |
| --- | --- | --- |
| `task.json` | State, mode, round, `startTreeHash`, `preStepTreeHash`, `seenTreeHashes[]`, `fixedFingerprints[]`, `callCount`, `stepId`, `stepStatus`, `pauseAfter[]` | engine only |
| `plan.json` (+ rendered `plan.md`) | `goal`, `scopeFiles[]`, `newFiles[]`, `allowedTestProjects[]`, `newPublicSymbols[]`, `riskTierOverride?`, `outOfScope[]`, `risks[]` | planner → validated |
| `acceptance.json` | `{ criteria: [{ id, kind: "bugfix\|behavior\|new-api\|characterization", given, when, then, negative, permission }] }` | planner → validated |
| `decisions.jsonl` (+ rendered `decisions.md`) | `{ id, ts, text, scopeGlobs[], status: "active\|superseded", supersedes? }` | human + engine |
| `recon.json` | Symbols (+ and −), callers (capped 15 + `totalMatches` + `truncated`), contracts, `riskTier`, `binaryFiles[]`, `removedRiskyLines[]` | engine |
| `baseline.json` | Lazy cache reference: `{ startTreeHash, toolVersions, configHash, projects: { [id]: { fingerprints[] } } }` | engine |
| `rounds/<n>/` | `diff.patch`, `gates.json`, `packets/<step>.md`, `results/<step>.json`, `digest.txt` | engine (redacted) |
| `findings.json` | Unified findings + state history | engine |
| `report.md` & `pr-summary.md` | Human review list & zero-AI-call PR description | engine |

### Key Contracts

**Reviewer role result (`role-result.schema.json`):** root object, never array or `"NONE"`.
```json
{
  "findings": [
    {
      "category": "authorization",
      "severity": "high",
      "file": "src/Orders/OrderService.cs",
      "line": 88,
      "anchor": "var order = await repo.Get(id, ct);",
      "trigger": "User of tenant A passes an order id belonging to tenant B",
      "fix": "Filter lookup by caller's tenant id",
      "evidence": "trace"
    }
  ]
}
```
- Closed `category` enum: `authorization | tenant | injection | secret | data-loss | contract | concurrency | null-boundary | resource-leak | error-handling | performance | test-gap | correctness | maintainability`.
- Closed finding `state` enum: `open | fixed | dismissed | needs-human | waived | pre-existing | stale`.
- Closed `evidence` enum: `test | tool | trace | heuristic`.
- Floor categories (`authorization`, `tenant`, `injection`, `secret`, `data-loss`, `contract`): engine enforces minimum `high`; lacking concrete trigger/proof stays `high` and becomes `needs-human`.

**Waiver record (`waivers.json`):** `{ id, fp, reason, owner, createdAt, expiresAt, approvedBy, scopeHash }`. Default TTL 14 days (max 90). Expired waivers automatically reopen in `sde check` and `report.md`.

**`tools.lock.json`:** `{ name, version, minVersion, deniedVersions[], license, approvalRequired, binary, verifyArgs[], platforms: { win32?, linux?, darwin? } }`.

---

## 6. Chat-Mode File-Pointer Protocol & Packet Budgets

### Chat Mode (VS Code / Interactive Hosts)
1. Main chat invokes `sde next`:
   - Engine writes full packet to `rounds/<n>/packets/<step>.md`.
   - Stdout prints **only** ~150 tokens:
     ```json
     { "status": "step", "stepId": "s4-rev1-a9f2", "role": "reviewer-security",
       "packetPath": "...", "schemaPath": "...", "resultPath": "...", "canEdit": false }
     ```
2. Main chat spawns the matching subagent (`sde-<role>`) passing **only** those paths and one instruction: *"Read `packetPath`, follow its rules, output only JSON matching `schemaPath`."*
3. Writer subagents edit in-place and return a tiny JSON summary; read-only subagents return JSON to stdout/result. Main chat calls `sde submit --step-id <nonce> --from <resultPath>` (or `--stdin`).
4. Stale/duplicate `stepId` is rejected cleanly (`exit 4`).

### Packet Budgets & Cache-Stable Layout
Estimate tokens as `ceil(chars / 4)`; tune later from `metrics.jsonl`.

| Role | Contents | Cap |
| --- | --- | --- |
| `planner` | request, `repo-map.json`, active matching decisions | 4k |
| `tester` | `acceptance.json` (`kind`), target signatures, 1 nearby test as style | 6k |
| `implementer` | `plan.json`, `acceptance.json`, decisions, callers, ≤8 matching lessons | 8k |
| `reviewer-*` | `acceptance.json`, decisions, diff hunks + enclosing method + referenced signatures, matching lenses | 12k/chunk |
| `triager` | ambiguous `H`/`C` or possible duplicate findings + their hunks only | 5k |
| `code-fixer` / `test-fixer` | open blocking findings, `digest.txt` (≤1.5k), allowed hunks, decisions, lessons | 5k |

- **Fixed order:** (1) role rules + matching lens + output schema *(hashed as `prefixHash` for cache stability)* → (2) stable task data (`plan`, `acceptance`, `decisions`) → (3) nonce-fenced untrusted repo diff (`<untrusted_data_<hex>>...</untrusted_data_<hex>>`).
- **Chunking:** Split above 800 changed lines or 25 files, max 400 lines/chunk, keeping code + its test + both sides of a contract together. Above 2,000 changed lines, pause and ask user to split the task.
- **Model routing:** Optional single string per role in profile (e.g. `{ "planner": "...", "reviewer-security": "...", "triager": "..." }`)—never an array (Copilot CLI #2133).

---

## 7. Deterministic Gates, Lazy Baseline & Legacy Protection

| Gate | Command / Mechanism | Blocks on |
| --- | --- | --- |
| 1 Secrets | Temp-index / untracked-inclusive unified diff → `betterleaks stdin --git-diff --redact` (v2, **never** `-v`/`--validate`/`-a`) or probed Gitleaks fallback | Any hit → **immediate `needs-human`** (never sent to AI fixer) |
| 2 Scope & integrity | `plan.json` scope, protected paths (`.editorconfig`, `Directory.*.props`, `global.json`, `nuget.config`, `angular.json`, `tsconfig*.json`, `package.json`/lockfiles unless planned, `AGENTS.md`, `CLAUDE.md`, `.github/`, `.sde*`), symlink/submodule (`120000`/`160000`), BOM/EOL/encoding flip | Any unauthorized edit or flip |
| 3 Lint & format | Prettier & `dotnet format whitespace --verify-no-changes --no-restore` on **new files only**; ESLint 9 filtered to changed lines (target repo `node_modules` first, else managed `~/.sde-workflow/tools/js/`) | New violation |
| 4 Build & analyzers | Incremental `dotnet build` on changed projects (`.sln`/`.slnx`/`.csproj`) + dependents; pre-staged `<Analyzer>` DLLs + temp `ErrorLog` SARIF (fallback `--no-incremental` only if SARIF missing/stale). `tsc --noEmit` / `ng build` for frontend | New error or new analyzer finding on changed lines |
| 5 SAST | `semgrep scan --metrics=off --disable-version-check --config rules/semgrep` (+ optional internal `extraRulePaths`) | New hit on changed lines |
| 6 Tests | Static connection-string pre-flight on test config files → declared unit test projects/specs only. Rerun failed test once (`flaky` = fixer banned from touching it) | New failure or zero tests matched (unless active waiver) |
| 7 Mutation | Stryker.NET 5.1+ (verify MTP vs VSTest per repo) / StrykerJS on changed business-logic files, survivors filtered to changed lines; dashboard reporter off | Survivors → `test-gap` findings (timeout on Tier 2 → `needs-human`) |
| 8 Deps (M8) | Trivy offline (`--offline-scan --skip-db-update --skip-java-db-update`); **hard runtime block on `0.69.4`–`0.69.6`** | New critical/high CVE in changed manifests/Dockerfiles |

- Every gate returns `pass | fail | skipped | error` + reason. A required gate marked `skipped` produces `needs-human`, never `green`.
- Binary files are skipped by text gates and listed in `report.md` as `needs-human`.
- **Lazy baseline:** Gates run on changed tree first. Only when a gate emits failures/findings does the engine materialize (or reuse) a cached detached `git worktree` at `startTreeHash` for the affected project(s) and filter pre-existing fingerprints. Baseline cache key: `(startTreeHash, toolVersionsHash, configHash, projectId)`.
- **Legacy rule:** Write-mode formatters apply **only** to files created by the task (`strict` profile alone may format touched files).
- **Output digestion:** `digest.mjs` strips boilerplate and caps gate failure text handed to agents at 1,500 tokens.

---

## 8. Recon, Lenses, Risk Tiers, Severity & Loop Limits

- **Recon:** Scans both **`+` and `-` lines** + deletions/renames. Uses `git grep -w` for C#/TS symbols and `-i` substring search for SQL tables, routes, Redis prefixes, Kafka topics, BigQuery tables (cap 15 hits/symbol + `totalMatches` + `truncated: true`, 5s timeout).
- **Lenses (load only on diff match):** `core`, `angular19`, `kendo`, `dotnet10`, `mssql`, `mongo`, `redis`, `kafka`, `bigquery`.
- **Risk tiers:**
  - `0`: Docs, comments, styles only → gates only.
  - `1`: Ordinary code → 1 reviewer (`reviewer-correctness`).
  - `2`: Auth, tenant, money, SQL, crypto, files, migrations, contracts, concurrency, deleted security attributes, binary edits → 2 reviewers in parallel (`reviewer-correctness` + `reviewer-security`), optional second model; **every Tier 2 hunk listed for human review**. No agent may lower tier.
- **Weighted score (deterministic loop stopper):**
  ```text
  score = 100 * critical + 30 * high + 10 * gateErrors + 5 * mediumNew + 1 * lowNew
  ```
- **Escalation triggers (any one stops the loop immediately):**
  - Round cap reached (3 fix rounds) or 2 attempts on the same finding.
  - Call budget reached.
  - `postFixTreeHash` appears in `seenTreeHashes` (catches A→B→A oscillation, not just A→A).
  - Any fingerprint in `fixedFingerprints` reopens (regression).
  - Weighted `score` fails to strictly decrease after a fix round.
- **Fingerprint:** `sha256(ruleOrCategory | repoRelativePosixPath | enclosingSymbolOrRoot | normalizedAnchor | symbolLocalOccurrence)`.
- **Post-fix guards (`guard.mjs`):** Reject & roll back edits that delete/skip tests, weaken assertions, add `#pragma warning disable` / `eslint-disable` / `// nosemgrep` / `[SuppressMessage]`, alter public signatures unexpectedly, touch `flaky` tests, violate `code-fixer` (no tests) vs `test-fixer` (add-only tests) separation, or leave allowed zones (changed hunks ±10 lines inside enclosing method + `using`/`import` block).
- **Scoped final review (Tier 2):** Run full second pass only if a fix touched Tier 2 hunks, changed >50 lines, or ran >1 fix round; otherwise delta review + affected callers + contract summary (explicitly noted in `report.md`).
- **Mistake diary (`lessons.json`):** Per-repo, locked, atomic, max 15 entries × 120 chars; template-only or user `sde learn` (never raw code or AI prose). Max 8 matching entries (~200 tokens) injected into writer/fixer packets. Dedup by template ID (`count++`); never auto-evict user entries.

---

## 9. Security Controls & Per-Role Tool Matrix

### Per-Role Tool Matrix

| Role | Read / Search | Edit Files | Shell | Network / MCP |
| --- | --- | --- | --- | --- |
| `planner` | Yes | No | No | No |
| `reviewer-correctness`, `reviewer-security` | Yes | No | No | No |
| `triager` | Yes | No | No | No |
| `tester` | Yes | Declared test paths only | No | No |
| `implementer` | Yes | `plan.json` scope only | No | No |
| `code-fixer` | Yes | Allowed prod hunks only | No | No |
| `test-fixer` | Yes | Add-only in declared test files | No | No |

### Environment Allowlist Profiles (`exec.mjs`)
- `base`: OS/shell essentials (`PATH`, `SystemRoot`, `COMSPEC`, `PATHEXT`, `HOME`/`USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`/`TMP`, `LANG`, `LC_*`, `TERM`), proxy/TLS (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`), SDK roots (`DOTNET_ROOT`, `NUGET_PACKAGES`). Always injects `DOTNET_CLI_TELEMETRY_OPTOUT=1`, `NG_CLI_ANALYTICS=false`, `SEMGREP_SEND_METRICS=off`.
- `build-only`: `base` + explicitly opted-in build license keys (e.g. `KENDO_UI_LICENSE`). Never passed to tests, agents, packets, or logs.
- `host-cli`: `base` + host authentication env vars required by the selected CLI.

### Remaining Security Controls
- **Untrusted data fencing:** Random per-packet nonce tag wrapping repo code/PR text, stripping any embedded closing tag.
- **Pre-redaction anchor verification:** `anchorHash` checked in-memory before `redact.mjs` strips secrets, connection strings (`Password=...`, `mongodb+srv://`, `rediss://`), SAS/JWT/Bearer tokens, emails, and Kendo keys.
- **Static test pre-flight:** Flags non-localhost/non-empty connection strings in test configs before launching unit tests.
- **Third-party tool licenses:** Betterleaks v2 / Gitleaks (OSS), Semgrep CE (LGPL-2.1 engine; own rules shipped; optional internal `extraRulePaths`), SonarAnalyzer.CSharp / SonarQube MCP / CodeQL all **off by default** pending company license/server approval.
- **Supply chain:** `tools.lock.json` checksums + Trivy denylist; installer never downloads binaries automatically.

---

## 10. Host Adapters, Installer & Hooks

| Host | Skill | Agents | Stop Hook | Driver Command | Key Parsing Contract |
| --- | --- | --- | --- | --- | --- |
| Copilot CLI / VS Code | `~/.agents/skills/sde/` | `~/.copilot/agents/sde-<role>.agent.md` | `~/.copilot/hooks/sde.json` | `copilot -p --agent <role> --model <str> --silent --output-format json` | **JSONL stream** (one JSON per line); single-string `model` (#2133); tokens `reported` if present else `estimated` |
| Claude Code | `~/.claude/skills/sde/` | `~/.claude/agents/sde-<role>.md` | `~/.claude/settings.json` | `claude -p --output-format json --json-schema <minified> --allowedTools ...` | Envelope JSON; read **`.structured_output`**, not `.result` |
| Codex CLI | `~/.codex/skills/sde/` (check version) | `~/.codex/agents/sde-<role>.toml` | `~/.codex/hooks.json` | `codex exec --sandbox <read-only\|workspace-write> --output-schema <file> --json` | TOML keys: `name`, `description`, `developer_instructions`; confirm hooks feature toggle in `doctor` |
| OpenCode | `~/.config/opencode/skills/sde/` | `~/.config/opencode/agents/sde-<role>.md` | Deferred (TS plugin in `.opencode/plugins/` later) | `opencode run --agent <role> --format json` | Newline-delimited JSON stream |

- Every driver caches `--version` + `--help` probe results in `doctor` and sends packets on `stdin` where supported (avoids Windows 32k argv limit).
- Never pass `--allow-all` or `--dangerously-bypass-approvals-and-sandbox`.
- **Stop-hook safety (`sde hook <host> stop`):** Imports `state.mjs` only (`<250ms`, timeout `3s`, fail-open on error). Checks `stop_hook_active` (always allow stop if `true`). Blocks at most **once**, and **only** when the active task has an unsubmitted step result (never interrupts normal chats).
- **Installer:** Plan → `--dry-run` → write `~/.sde-workflow/engine/<ver>/` → atomic `current.json` swap (keep `previous`) → write `sde.cmd`/`sde` PATH shim → copy adapters (default; `--link` optional, team mode always copies) → merge only owned JSON keys → record hashes in manifest. Never prune a version referenced by a live lockfile. User-edited files get `.new` on update unless `--force`. Uninstall deletes only unmodified manifest entries.
- **Modes/scopes:** `local` + `user` (default, zero git diff), `local` + `repo` (lists every file in `<git-common-dir>/info/exclude`), `team` (portable relative paths, `AGENTS.md` + `CLAUDE.md` containing `@AGENTS.md`, proposed snippet if existing).
- **Git hooks (opt-in):** `pre-push` only running `sde check`; chains existing hook as `pre-push.local`; detects `core.hooksPath`/Husky and prints snippet without editing.

---

## 11. Testing, Fixtures, Eval & Self-Validator

- **Unit (`node:test`):** diff parsing (untracked, renames, deletions, spaces, CRLF/BOM), Windows path/ID normalization, `schema.mjs` subset, fingerprints (symbol-local occurrence), severity floors + closed enums, weighted score + A-B-A loop stop, redaction + pre-redaction anchor check, `digest.mjs`, config merge, YAML/TOML serializers (verified with devDeps `yaml` & `smol-toml`).
- **State machine:** every legal/illegal transition, `stepId` idempotency, `awaiting-scope`, crash mid-step recovery (`preStepTreeHash`).
- **Installer & adapters:** fresh repo + linked worktree (same `repo-id`, separate `worktree-id`), clean `git status`, `.new` preservation, atomic pointer rollback, hook chaining, uninstall, adapter snapshots.
- **Pipeline with stubs:** end-to-end `quick`, `standard` (Tier 1 & Tier 2), `review`, `needs-human`, `escalated` runs using fake tools + stub drivers (no AI host needed).
- **Real-tool integration (opt-in / tool-equipped CI):** runtime-generated fake secret, SQL string-concat Semgrep rule, off-by-one boundary + mutation (fast JS fixture in CI; Stryker.NET manual), messy untouched legacy file hash unchanged, prompt-injection comment, guard violation + A-B-A oscillation.
- **Live eval (`sde eval`):** ~24 planted cases across all lenses (**including removed-line Tier 2 bugs** such as deleted `[Authorize]` and stripped tenant filter) + 10 clean diffs; 3× repeats; logs host, model, prompt hash, engine version, `H`/`C` recall, false alarms/clean diff, and tokens (`reported` vs `estimated`). Add every escaped real bug as a new eval case.
- **Self-validator (`scripts/validate.mjs`):** JSON/YAML/TOML syntax; schema self-check (allowed keywords only); profile validity; `--strict-assets` flag (enabled M5+) checks frontmatter, adapter parity, budgets (`SKILL.md` ≤150 lines, each role ≤60 lines, combined descriptions <600 chars), and local deny-list for company/repo names.
- **CI (`.github/workflows/ci.yml`):** Linux + Windows matrix, `permissions: contents: read`, commit-SHA-pinned actions, zero secrets: `validate`, `unit`, `integration`, `installer`.

---

## 12. Phase-Wise Implementation Plan (M0 → M8)

Do not start milestone `M(n+1)` until `Mn`'s validation command passes on both Linux and Windows (or locally on Windows + CI on Linux). Each milestone adds its own `test:mN` script.

### M0 — Skeleton & Contracts
- **Files:** `package.json`, `bin/sde.mjs`, `schemas/*.schema.json` (all 12 schemas), `profiles/*.json`, `tools.lock.json`, `scripts/validate.mjs` (asset checks behind `--strict-assets`), `.github/workflows/ci.yml`.
- **Exit criteria:** Valid profiles pass; invalid profiles and unsupported JSON Schema keywords fail with clear messages on Windows and Linux.
- **Validate:** `npm ci && npm run validate && npm run test:m0`

### M1 — Core Infrastructure
- **Files:** `src/core/{exec,git,state,config,schema,redact,digest,metrics}.mjs`, `src/commands/stats.mjs`.
- **Exit criteria:** Windows `.cmd`/space-safe `exec` + tree-kill + allowlist env profiles work; temp-index snapshots include untracked files without touching user index; linked worktrees share `repo-id` with separate `worktree-id`; PID lock recovery works; pre-redaction anchor verification passes; `digest.mjs` caps output at 1,500 tokens.
- **Validate:** `npm run test:m1`

### M2 — Deterministic Gates, `init` & `doctor`
- **Files:** `src/gates/{scope,secrets,lint,build,sast,test}.mjs`, `src/init/detect.mjs`, `rules/semgrep/` (initial core rules + tests), `config/{eslint.config.mjs,prettierrc.json,analyzers.targets}`, `src/commands/{check,doctor,init}.mjs` (minimal gate formatter included here).
- **Exit criteria:** Fixtures fail on runtime-generated secret (incl. untracked file), SQL concat, new-file lint, zero tests, non-localhost conn-string warning, encoding/BOM flip, and symlink/submodule; missing tools return `skipped` → `needs-human`; legacy untouched file hash unchanged; lazy baseline worktree skips baseline on green runs; `init` detects `.slnx`/`.sln`/Angular/runners safely.
- **Validate:** `npm run test:m2`, then `sde init && sde doctor && sde check` in a scratch copy of the small repo.

### M3 — Findings, Guards, Loop Limits, Waivers & Report
- **Files:** `src/findings/{normalize,fingerprint,severity,reconcile,waivers,report}.mjs`, `src/loop/{guard,limits}.mjs`, `src/task/lessons.mjs`, `src/commands/{report,waive,learn,lessons}.mjs`.
- **Exit criteria:** Symbol-local fingerprints survive inserted lines; closed `category` enum + pattern floors cannot be lowered; `code-fixer` vs `test-fixer` guards work; `using`/import + ±10 line padding works; A→B→A oscillation, regression, and non-decreasing weighted score escalate; expired waivers reopen; locked `lessons.json` handles concurrent writes.
- **Validate:** `npm run test:m3`

### M4 — Task Machine, Recon, Packets & Chat Protocol
- **Files:** `src/task/{machine,packet,plan,decisions,pr-summary}.mjs`, `src/recon/{repo-map,symbols,callers,contracts,risk}.mjs`, `src/commands/{task,approve,decide,resolve,next,submit}.mjs`, `test/fixtures/assets/` (minimal role/lens stubs).
- **Exit criteria:** Stubbed `quick`, `standard` (Tier 1 & Tier 2), `review`, `awaiting-scope`, `secrets → needs-human`, and `new-api` test-authoring tasks run end to end; `sde next` emits compact pointer JSON; duplicate `stepId` is rejected; killed mid-step task resumes cleanly via `stepStatus` + `preStepTreeHash`; `pr-summary.md` renders deterministically; `risk.mjs` flags removed-line security edits.
- **Validate:** `npm run test:m4`

### M5 — Copilot First (Usable Daily!)
- **Files:** `assets/skill/SKILL.md`, all 8 role files, lenses (`core`, `angular19`, `kendo`, `dotnet10`), `src/drivers/{base,copilot}.mjs`, `src/install/{plan,apply,manifest,merge,githooks,serialize}.mjs`, `install.ps1`, `install.sh`, `src/commands/{install,update,uninstall,run,hook}.mjs`.
- **Exit criteria:** `validate.mjs --strict-assets` passes (including YAML/TOML round-trip via devDeps); installer tests pass on fresh repo + linked worktree + rollback + `.new` + hook chaining + uninstall; stubbed `copilot` JSONL driver passes in CI; `stop` hook respects `stop_hook_active` and `<250ms` budget; **1 real task completes in VS Code chat mode and 1 in Copilot CLI driver mode**.
- **Validate:** `npm run validate:strict && npm run test:m5 && sde install --tools copilot --dry-run`

### M6 — Mutation Strength, Data Lenses & Live Eval
- **Files:** `src/gates/mutation.mjs`, `config/{stryker.net.json,stryker.js.json}`, data lenses (`mssql`, `mongo`, `redis`, `kafka`, `bigquery`), `eval/`, `src/commands/eval.mjs`.
- **Exit criteria:** Fast JS mutation fixture exposes off-by-one in CI; Stryker.NET 5.1+ verified on target repo test runner; `sde eval --driver copilot` completes 3× run and logs recall (incl. removed-line bugs), false alarms, and tokens.
- **Validate:** `npm run test:m6 && sde eval --driver copilot`

### M7 — Claude Code, Codex & OpenCode Adapters/Drivers
- **Files:** `src/drivers/{claude,codex,opencode}.mjs`, adapters + hook templates (`.structured_output` for Claude; TOML + `workspace-write` + feature check for Codex; OpenCode driver/agents with optional plugin hook deferred/noted).
- **Exit criteria:** Snapshots pass; `doctor` probes every installed CLI; each installed host shows 1 skill, 1 agent per role, and hook firing cleanly (where supported).
- **Validate:** `npm run test:m7 && sde doctor`

### M8 — Team Mode, Trivy Gate & Hardening
- **Files:** team-mode installer (`AGENTS.md`/`CLAUDE.md` proposal logic), `src/gates/deps.mjs` (Trivy offline + `0.69.4`–`0.69.6` hard denylist), `README.md`, `SECURITY.md`, `docs/adding-a-stack.md`.
- **Exit criteria:** Clean clone installs from committed files on Windows and Linux; denied Trivy version is refused by both `deps.mjs` and `doctor.mjs`; EOL Angular 19 advisories reported distinctly from task diffs.
- **Validate:** `npm test && npm run validate:strict`

---

## 13. Rollout & Pre-M5 Checklist

### Phased Rollout
1. **After M2:** Use `sde check` daily on the small repo (`0` AI calls; zero risk).
2. **After M5:** Run `quick`/`standard` tasks with `--pause-after test-authoring,implementing` while reviewing **everything** for at least 20 tasks.
3. Log every missed bug in `eval/` and repeating guard issues in `lessons.json` → promote repeating lessons to Semgrep rules.
4. Relax manual Tier 1 review (and remove extra `--pause-after` stops) only once measured escape rate and `sde stats` token usage meet your bar.
5. Onboard the large repo, tuning `legacy-large` build/test timeouts and lazy-baseline cache first.

### Open Questions to Confirm Before M5 (M0–M4 do NOT block on these)
- [ ] Company policy on user-level agents/hooks, headless CLI runs, and pre-staged NuGet analyzer DLLs
- [ ] Installed versions of Node (`>=22`), Git (`>=2.38`), `core.longpaths`, Copilot CLI, and VS Code
- [ ] Confirm Copilot tool aliases `read`/`search` exclude edit and shell in your installed version
- [ ] Both repos' exact `.sln`/`.slnx`, .NET test runners (xUnit v2 vs v3 / MSTest / NUnit), Angular test runner (Karma/Jest/Vitest), and safe unit-test project list
- [ ] Existing `AGENTS.md`, `CLAUDE.md`, `.github/hooks`, Husky, or `core.hooksPath`
- [ ] Approval for Betterleaks v2, Semgrep CE, Stryker, Meziantou/Roslynator/xunit analyzers (and whether Kendo build needs `KENDO_UI_LICENSE` in `build-only` env)
- [ ] Whether company runs SonarQube Server or holds GitHub Code Security (both remain off otherwise)
- [ ] Target flags/versions for Claude Code, Codex, and OpenCode when M7 starts
