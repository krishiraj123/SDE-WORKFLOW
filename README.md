# sde-workflow

A tiny CLI that keeps AI-assisted coding **simple, cheap on tokens, and out of endless loops**.

Works with **GitHub Copilot**, **Claude Code**, and **OpenCode**. Requires **Node.js 22+** and **Git**.

```text
1. Start   →  sde start "fix login bug" --files src/auth.ts
2. Code    →  AI plans first, you say "go", AI edits only those files
3. Check   →  sde check   (0 AI tokens · stops after 2 failed tries)
4. Review  →  sde pack    (open a NEW chat, paste 1 line — zero old history!)
```

---

## Quick Setup (2 minutes, one time)

### 1. Download this repo

```powershell
git clone https://github.com/krishiraj123/SDE-WORKFLOW.git "$HOME\sde-workflow"
```

### 2. Add the `sde` shortcut

**PowerShell** — add this line to your `$PROFILE`:
```powershell
function sde { node "$HOME\sde-workflow\bin\sde.mjs" @args }
```

**Git Bash / macOS / Linux** — add this line to `~/.bashrc` or `~/.zshrc`:
```bash
alias sde='node "$HOME/sde-workflow/bin/sde.mjs"'
```

### 3. Install the skill + reviewer

```powershell
sde setup
```

This installs the workflow skill and a **read-only** `sde-reviewer` agent for Copilot, Claude Code, and OpenCode.
Want only specific tools? Pass `--tools`, like `sde setup --tools claude,opencode`.

*(Windows tip: run `git config --global core.longpaths true` once for large .NET / Angular repos.)*

### 4. Initialize each coding repo once

`cd` into your project folder and run:

```powershell
sde init
```

It auto-detects .NET, Angular, or Node, shows the detected build/test/lint commands, and saves a small config **outside** your repo (so `git status` stays clean).

---

## Daily Ticket Flow

### 1. Start the ticket
```powershell
sde start "Fix duplicate order retry" --files src/Orders/OrderService.cs,tests/OrderTests.cs
```
Saves a restore point and starts a clean log for this ticket.

### 2. Plan & code with AI
- Ask AI to **plan first** (files to touch + short steps + edge cases).
- Reply **`go`** when it looks right, then let it edit only those files.
- Made an important choice in chat? Save 1 line so the reviewer knows *why*:
  ```powershell
  sde note "Used idempotency header instead of DB lock"
  ```

### 3. Run checks (0 AI tokens)
```powershell
sde check
```
Checks for:
- Leaked secrets (including new untracked files)
- Accidental edits to unplanned or protected files, or changed line endings
- Lint, build, and unit tests

If something fails, it prints **only the short error summary** to paste into AI.
If it fails **more than 2 times** (or repeats the same broken state), it prints **`STOP`** so you don't burn tokens looping:
- Run `sde undo` to roll back safely, **or**
- Run `sde pack` and switch to a fresh chat.

### 4. Review in a brand-new chat (saves tokens!)
```powershell
sde pack
```
Creates one small `review-packet.md` with your ticket goal, notes, changed files, last check result, matching lessons, and git diff.

Open a **new chat** and paste the 1-liner `sde pack` prints:
- **Copilot:** `Use the sde-reviewer agent to review "<path>"`
- **Claude Code:** `@sde-reviewer review "<path>"`
- **OpenCode:** `@sde-reviewer review "<path>"`

No need to copy-paste your old coding chat!

---

## Avoid Repeat Mistakes (`lessons.json`)

Save short rules for bugs you never want AI to repeat:

```powershell
sde learn "Always filter Order queries by TenantId" --tags dotnet,auth
sde lessons              # list saved rules
sde lessons --rm L-001   # delete one
```

Relevant rules are automatically included inside every `review-packet.md`.

---

## Command Cheat Sheet

| Command | What it does |
| --- | --- |
| `sde setup [--tools list] [--dry-run]` | Install skill + read-only reviewer (`copilot`, `claude`, `opencode`) |
| `sde init [--yes] [--force]` | Detect build/test/lint commands for a repo |
| `sde start "<goal>" [--files a,b]` | Save snapshot + start ticket log |
| `sde note "<why>"` | Save a decision for the fresh review chat |
| `sde check [--skip-build] [--skip-tests]` | Run secrets, scope, line-ending, lint, build & tests |
| `sde pack [--max-tokens N]` | Build compact `review-packet.md` for a new chat |
| `sde undo` | Roll back to `sde start` (keeps your staged files safe) |
| `sde learn "<rule>" [--tags a,b]` | Save a mistake/rule to `lessons.json` |
| `sde lessons [--rm L-001]` | View or remove saved rules |
| `sde log [--tail N]` | View recent ticket log entries |

Exit codes: `0` ok · `1` check failed · `2` **STOP / needs you** · `3` error · `4` bad command.

---

## Where Files Are Stored

Nothing is added to your project repo. Everything lives in `~/.sde-workflow/state/<repo-id>/`:

- `config.json` — your build, test, lint commands, and `maxFixAttempts` (default `2`)
- `lessons.json` — saved repo rules (max 20)
- `worktrees/<id>/dev-log.jsonl` — compact log of notes, checks, and undos
- `worktrees/<id>/review-packet.md` — ready-to-review packet for a new chat

---

## Quick Troubleshooting

- **`sde check` says `STOP`:** Intentional! Run `sde undo` to start clean, or `sde pack` to switch to a fresh chat.
- **Line-ending warning on an old file:** Restore its original CRLF/LF (or run `sde undo`).
- **Duplicate `sde` skill in OpenCode:** OpenCode also reads `~/.agents/skills/` and `~/.claude/skills/`. If you installed all 3, delete `~/.config/opencode/skills/sde/SKILL.md`.
- **Older OpenCode (v1):** If the OpenCode reviewer frontmatter fails to load, replace `permissions:` in `~/.config/opencode/agents/sde-reviewer.md` with `tools: { write: false, edit: false, bash: false }`.
- **Want stronger secret scanning?** Install [Betterleaks v2](https://github.com/betterleaks/betterleaks) — `sde check` uses it automatically when installed (otherwise it falls back to built-in regex checks).

---

## Optional: Customize `config.json`

Edit `~/.sde-workflow/state/<repo-id>/config.json` if `sde init` needs tweaking:

```json
{
  "name": "my-app",
  "buildCmd": ["dotnet", "build", "MyApp.slnx", "--no-restore"],
  "testCmd": ["dotnet", "test", "tests/Unit.Tests/Unit.Tests.csproj", "--no-build"],
  "lintCmd": ["npm", "run", "lint"],
  "secretScan": true,
  "allowEnv": ["KENDO_UI_LICENSE"],
  "maxFixAttempts": 2,
  "reviewMaxTokens": 6000
}
```

- Point `testCmd` at **unit tests only** (not tests that hit real databases).
- Env vars in `allowEnv` are passed **only** to `buildCmd`, never to tests or packets.
- Set any command to `null` to skip it.

---

## Run Tests (for contributors)

```powershell
npm ci
npm test
```

No runtime dependencies — `yaml` is installed only for tests. More quick examples: [docs/LEAN-GUIDE.md](docs/LEAN-GUIDE.md).
