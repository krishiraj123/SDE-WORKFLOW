# sde-workflow (Lean Daily Kit)

A lightweight, zero-runtime-dependency CLI and multi-host skill/reviewer setup (**GitHub Copilot, Claude Code, and OpenCode**) that keeps daily AI-assisted coding **simple, low-token, and loop-free**.

- **Breaks every ticket into 4 short phases:** Plan → Edit → Deterministic Check → Fresh-Chat Review.
- **Stops runaway AI loops:** `sde check` caps failed attempts (default `2`) and halts immediately if the exact same broken state repeats.
- **Saves tokens across chats:** `sde pack` builds one compact, redacted `review-packet.md` containing your goal, decisions, check summary, matching repo lessons, and tight diff — so a brand-new review chat needs **zero prior chat history**.
- **Remembers recurring mistakes:** `lessons.json` keeps a small capped diary of repo rules that automatically appear in your review packets.
- **Protects legacy repos:** Zero files added to your target repo (all state lives under `~/.sde-workflow/state/<repo-id>/`), guards protected paths and BOM/CRLF/LF flips, and provides `sde undo` without touching your real `.git/index`.

> Looking for the original full enterprise v2 roadmap (M0–M8)? It is archived in [docs/implementation-plan.md](docs/implementation-plan.md). You do **not** need it to use the Lean Daily Kit daily.

---

## Prerequisites

- **Node.js `>= 22`** (`node -v`)
- **Git** (`git --version`)
- **Windows recommended:** enable long paths for large .NET/Angular repos:
  ```powershell
  git config --global core.longpaths true
  ```
- **Optional:** [Betterleaks v2](https://github.com/betterleaks/betterleaks) on your `PATH` for stronger secret scanning. If it is not installed, `sde check` transparently uses its built-in regex fallback and tells you in the output.

---

## One-Time Setup

### 1. Clone and verify (optional)

```powershell
git clone <your-repo-url> "C:\Users\you\sde-workflow"
cd "C:\Users\you\sde-workflow"
npm ci
npm run validate
npm test
```

*(There are **no runtime dependencies** — `npm ci` installs only `yaml` and `smol-toml` for repo validation/tests.)*

### 2. Make `sde` easy to run from any repo

**PowerShell** (add to `$PROFILE`):
```powershell
function sde { node "C:\Users\you\sde-workflow\bin\sde.mjs" @args }
```

**Windows `cmd.exe` / global `PATH`:** create `sde.cmd` in a folder on your `PATH` (for example `%LOCALAPPDATA%\sde-workflow\bin\sde.cmd`):
```bat
@echo off
node "C:\Users\you\sde-workflow\bin\sde.mjs" %*
```

**Linux / macOS / Git Bash** (add to `~/.bashrc` or `~/.zshrc`):
```bash
alias sde='node "$HOME/sde-workflow/bin/sde.mjs"'
```

Verify with:
```powershell
sde --help
```

### 3. Install the skill + read-only reviewer (Copilot, Claude Code & OpenCode)

Run `sde setup` once to install the shared `SKILL.md` and each host's native read-only `sde-reviewer` agent (preview first with `--dry-run`):

```powershell
# Preview all three hosts
sde setup --dry-run

# Install all three (or pass a subset, e.g. --tools claude,opencode)
sde setup --tools copilot,claude,opencode
```

What gets copied (nothing is modified inside your coding repos):

| Host | Source | Skill Destination | Reviewer Destination (read-only) |
| --- | --- | --- | --- |
| **GitHub Copilot** | `assets/lean/copilot/sde-reviewer.agent.md` | `~/.agents/skills/sde/SKILL.md` | `~/.copilot/agents/sde-reviewer.agent.md` (`tools: ["read", "search"]`) |
| **Claude Code** | `assets/lean/claude/sde-reviewer.md` | `~/.claude/skills/sde/SKILL.md` | `~/.claude/agents/sde-reviewer.md` (`tools: Read, Grep, Glob`) |
| **OpenCode** | `assets/lean/opencode/sde-reviewer.md` | `~/.config/opencode/skills/sde/SKILL.md` | `~/.config/opencode/agents/sde-reviewer.md` (`mode: subagent`, denies `edit` & `shell`) |

> **Notes:**
> - OpenCode also checks `~/.agents/skills/` and `~/.claude/skills/` as compatibility fallbacks. If you install multiple hosts and see a duplicate `sde` skill in OpenCode, delete `~/.config/opencode/skills/sde/SKILL.md`.
> - The OpenCode reviewer uses the **OpenCode v2 `permissions:` list syntax**. If you are still on OpenCode v1, replace `permissions:` with `tools: { write: false, edit: false, bash: false }`.

---

## Per-Repo Setup (Run Once per Coding Repo)

Inside your target coding repository:

```powershell
sde init
```

- Auto-detects `.sln` / `.slnx` / `.csproj` (.NET), `angular.json` (Angular + Kendo), and `package.json` (`npm` / `pnpm` / `yarn`) **without executing any repo scripts**.
- Shows the proposed `config.json` and asks for confirmation (`--yes` skips the prompt; `--force` overwrites an existing config).
- Saves it **outside** the repo at `~/.sde-workflow/state/<repo-id>/config.json` — your `git status` stays clean.
- Note for **Angular 19**: `sde init` reminds you that official support ended on `2026-05-19` so you don't accidentally upgrade it inside routine tickets.

### Customizing `config.json`

Edit `~/.sde-workflow/state/<repo-id>/config.json` anytime. Every command is a plain argv array (never passed through a shell):

```json
{
  "name": "my-dotnet-angular-app",
  "stacks": ["dotnet", "angular", "kendo"],
  "buildCmd": ["dotnet", "build", "MyApp.slnx", "--no-restore"],
  "testCmd": ["dotnet", "test", "tests/Unit.Tests/Unit.Tests.csproj", "--no-build"],
  "lintCmd": ["npm", "run", "lint"],
  "secretScan": true,
  "protectedPaths": [
    ".editorconfig",
    "Directory.Build.props",
    "Directory.Packages.props",
    "package-lock.json",
    ".github/**"
  ],
  "allowEnv": ["KENDO_UI_LICENSE"],
  "maxFixAttempts": 2,
  "reviewMaxTokens": 6000
}
```

- **`testCmd` tip:** Point it strictly at your **unit test** project(s), not integration tests that hit real databases or cloud services.
- **`allowEnv` tip:** Listed variables (like `KENDO_UI_LICENSE`) are passed **only** to `buildCmd` (`build-only` env profile) — never to `testCmd`, `lintCmd`, logs, or `review-packet.md`.
- **`lintCmd` / `buildCmd` / `testCmd`:** Set any one to `null` to skip that gate.

---

## Daily Ticket Workflow (4 Simple Steps)

### Step 1 — Start the ticket (takes a safe snapshot)
```powershell
sde start "Fix duplicate order retry on timeout" --files src/Orders/OrderService.cs,tests/OrderTests.cs
```
- Captures a temp-index snapshot (including untracked files) without touching your real `.git/index`.
- Saves your goal and planned file list (globs like `src/Orders/**` work too).
- Starts a fresh compact `dev-log.jsonl` and resets the fix-attempt counter.

### Step 2 — Plan & edit with AI (human says "go")
1. In your coding chat, invoke the `sde` skill (or ask AI for a short plan first):
   - AI checks `sde lessons`, reads only relevant files, lists **Files to touch**, **3–5 bullet approach**, and **2–3 edge cases**.
2. You reply `go` (or tweak the list).
3. AI edits **only** the planned files and adds/updates unit test(s).
4. Whenever you make an important decision in chat, record **1 short line** so the review chat knows *why* without reading your chat history:
   ```powershell
   sde note "Used idempotency header instead of DB lock because Redis already caches it"
   ```

### Step 3 — Run deterministic checks (0 AI tokens, hard loop cap)
```powershell
sde check
```
Gates run cheapest-first:
1. **Secrets** — scans added lines (including untracked files). Uses `betterleaks stdin --git-diff --redact` if installed (never passes live-validation flags `-v`/`--validate`/`-a`/`--analyze`), else built-in regex fallback. **Any hit exits `2` immediately** without printing the raw secret.
2. **Scope & legacy integrity** — checks planned files, `protectedPaths`, newly added symlinks/submodules, and BOM/CRLF/LF encoding flips on modified files. Binary changes are skipped and flagged for manual review.
3. **Lint** (`lintCmd`, `base` env)
4. **Build** (`buildCmd`, `build-only` env)
5. **Test** (`testCmd`, `base` env)

If a gate fails:
- `sde check` strips boilerplate and prints **only a short digested error** (`--- digest ---`) — paste just that small block into AI instead of raw logs.
- **Hard loop cap:** if you fail more than `maxFixAttempts` (default `2`) **or** the exact same broken file state repeats, `sde check` exits **`2`** and prints `STOP:`. Stop prompting in that chat:
  - Run `sde undo` to roll back cleanly to the `sde start` snapshot, **or**
  - Run `sde pack` and hand the problem to a fresh chat.

### Step 4 — Fresh-chat review (zero prior context needed!)
For diffs larger than ~30 lines (or touching auth, tenant, SQL, money, or contracts):
```powershell
sde pack
```
This builds one self-contained, redacted `review-packet.md` (capped at `reviewMaxTokens`, default `6000`) containing:
1. Ticket goal
2. Your `sde note` decisions
3. Changed vs planned files
4. Last `sde check` summary & digest
5. Up to **8 matching lessons** from `lessons.json`
6. Tight unified diff (redacted, untracked-inclusive)

Then open a **brand-new chat** and paste the exact 1-liner printed by `sde pack`:
```text
Copilot:     Use the sde-reviewer agent to review "<path-to-review-packet.md>"
Claude Code: @sde-reviewer review "<path-to-review-packet.md>"
OpenCode:    @sde-reviewer review "<path-to-review-packet.md>"
```
You get back concise bullets (`HIGH|MED|LOW path:line | trigger | fix`) or `LGTM — no blocking issues found.` Skim, fix anything real, and commit.

---

## Managing Lessons (`lessons.json`)

```powershell
# Save a rule you never want repeated
sde learn "Always filter Order queries by caller TenantId" --tags dotnet,auth,mssql

# View saved lessons (includes auto-added template lessons)
sde lessons

# Delete a lesson once enforced by lint/tests or no longer relevant
sde lessons --rm L-001
```
- Capped at **20 entries × 140 chars**, deduplicated by text/template ID, locked for safe concurrent access, and redacted before writing.
- User lessons are **never** auto-evicted (only oldest low-count `auto` lessons are evicted when full).
- `sde check` automatically logs concise template lessons for secret hits, protected-path edits, and BOM/EOL flips.
- Tagged lessons load when changed paths/extensions or the ticket goal match; untagged lessons always load as global rules.

---

## Complete Command Reference

| Command | Description |
| --- | --- |
| `sde setup [--tools copilot,claude,opencode] [--dry-run]` | Install `SKILL.md` + read-only `sde-reviewer` for Copilot, Claude Code, and/or OpenCode |
| `sde init [--yes] [--force] [--repo <dir>]` | Detect stack/commands and save `config.json` outside the repo |
| `sde start "<goal>" [--files a,b]` | Take safe snapshot, save planned files/globs, start fresh `dev-log.jsonl` |
| `sde note "<decision>"` | Append a 1-line redacted decision to `dev-log.jsonl` |
| `sde check [--files a,b] [--skip-build] [--skip-tests] [--json]` | Run secrets, scope/EOL guard, lint, build, test with digest & loop cap |
| `sde pack [--max-tokens N] [--json]` | Generate compact redacted `review-packet.md` for a fresh review chat |
| `sde undo` | Roll back modified files & delete only newly added untracked files (keeps `.git/index` safe) |
| `sde learn "<rule>" [--tags a,b]` | Save or bump a rule in `lessons.json` |
| `sde lessons [--rm L-001] [--json]` | List or remove saved lessons |
| `sde log [--tail N] [--json]` | View recent compact `dev-log.jsonl` events |
| `sde stats [--json]` | View recorded metrics (if any) |
| `sde --help` / `sde --version` | Help and version |

**Exit codes:**
- `0` — OK / all active checks passed
- `1` — Blocked / check failed (or cancelled `init`, or missing lesson/snapshot)
- `2` — **STOP / needs human** (secret hit, loop cap reached, or repeated broken state)
- `3` — Engine, config, or tool error (e.g., Node `< 22` or invalid `config.json`)
- `4` — Usage error (unknown command or missing required argument)

---

## Where State Lives (Zero Git Noise)

State lives under `~/.sde-workflow/state/<repo-id>/` (override with `SDE_WORKFLOW_HOME`):

| File | Purpose |
| --- | --- |
| `config.json` | Repo build/test/lint commands, protected paths, `allowEnv`, `maxFixAttempts` |
| `lessons.json` | Capped repo mistake diary (shared across linked worktrees) |
| `worktrees/<wt-id>/snapshot.json` | `sde start` tree hash, planned files, attempt counter, last check summary |
| `worktrees/<wt-id>/dev-log.jsonl` | Compact redacted timeline (`start`, `note`, `check`, `undo`) |
| `worktrees/<wt-id>/review-packet.md` | Self-contained redacted packet for fresh-chat review |

---

## Troubleshooting

- **`sde check` flags `EOL crlf -> lf` on a legacy file:** Run `sde undo` or restore that file's original line endings (Windows Visual Studio `.cs` files are often CRLF or UTF-8 with BOM).
- **`sde check` says `No buildCmd configured` / `skipped`:** Open `~/.sde-workflow/state/<repo-id>/config.json` and fill in `buildCmd` or `testCmd`.
- **`sde check` hits `STOP` on attempt 3:** That's intentional. Run `sde undo` to reset cleanly, or `sde pack` to switch to a fresh chat with only the diff and digest.
- **No `sde start` run before `sde check`:** It still works — it diffs against `HEAD` and prints a reminder to use `sde start` next time for scope checks, dev logging, and `sde undo`.
- **Paths with spaces or long Windows paths:** Supported everywhere via argv-only execution (`exec.mjs`) and `-c core.quotepath=false`; enable `git config --global core.longpaths true` for deep `.NET`/Angular trees.
- **Using a `.cmd` tool shim on Windows (e.g. `npm`):** `exec.mjs` resolves npm-style `.cmd` shims to their underlying JS entrypoint via `node` (`shell: false`), avoiding Windows `EINVAL` issues. Standalone opaque `.cmd`/`.bat` shims are refused by design.

---

## Repository Layout & Development

```text
bin/sde.mjs                   CLI entrypoint (Node >= 22)
src/core/                     Zero-dep core: exec, git, state, redact, digest, schema, config, metrics
src/lean/                     Lean Daily Kit: config, lessons, devlog, check, pack
src/commands/                 CLI handlers (lean.mjs, stats.mjs)
assets/lean/                  SKILL.md + copilot/ claude/ opencode/ read-only reviewers
docs/LEAN-GUIDE.md            1-page quick reference
docs/implementation-plan.md   Archived full enterprise v2 roadmap (optional future reference)
test/unit/                    m0, m1, and lean test suites (node:test)
```

Run checks inside this repository:
```powershell
npm run validate
npm test
```

> Note: `schemas/`, `profiles/`, `tools.lock.json`, and `scripts/validate.mjs` remain from the M0/M1 foundation so the repo stays contract-validated and ready if you ever want to expand later.
