# Lean Daily Kit — Quick Guide

A simple, low-token, loop-safe workflow for daily SDE tickets. All state lives outside your repo under `~/.sde-workflow/state/<repo-id>/` so `git status` stays clean.

## One-Time Setup

1. Install the skill + read-only reviewer for **Copilot, Claude Code, and OpenCode** (pick any subset with `--tools`):
   ```powershell
   node "<path-to-sde-workflow>\bin\sde.mjs" setup --dry-run
   node "<path-to-sde-workflow>\bin\sde.mjs" setup --tools copilot,claude,opencode
   ```
   | Host | Skill | Reviewer Agent (read-only) |
   | --- | --- | --- |
   | Copilot | `~/.agents/skills/sde/SKILL.md` | `~/.copilot/agents/sde-reviewer.agent.md` |
   | Claude Code | `~/.claude/skills/sde/SKILL.md` | `~/.claude/agents/sde-reviewer.md` |
   | OpenCode | `~/.config/opencode/skills/sde/SKILL.md` | `~/.config/opencode/agents/sde-reviewer.md` |
2. Enable long paths on Windows (recommended for .NET/Angular repos):
   ```powershell
   git config --global core.longpaths true
   ```
3. Inside any coding repo, run once:
   ```powershell
   node "<path-to-sde-workflow>\bin\sde.mjs" init
   ```
   *(Optionally add a tiny `sde.cmd` shim on your `PATH`, or a PowerShell function: `function sde { node "C:\Users\krish\Downloads\SDE WORKFLOW\bin\sde.mjs" @args }`.)*

## Every Ticket (4 Steps)

```powershell
# 1. Start ticket (takes safe snapshot + starts dev log + checks lessons)
sde start "Fix duplicate order retry on timeout" --files src/Orders/OrderService.cs,tests/OrderTests.cs

#    → Ask AI for a short PLAN (files + 3-5 bullets + 2-3 edge cases), say "go", let it edit.

# 2. Whenever you make a key decision in chat, save 1 line so the review chat knows WHY:
sde note "Used idempotency key header instead of DB lock because Redis already caches it"

# 3. Check deterministically (0 AI tokens! max 2 fix tries!)
sde check

# 4. Build tiny redacted review packet & paste the 1-liner into a BRAND-NEW chat:
sde pack
```

If `sde check` prints `STOP` (failed >2 times or repeated the exact same broken state), do **not** keep prompting in the same chat:
- `sde undo` safely rolls back to the `sde start` snapshot (leaving your real `.git/index` untouched), **or**
- `sde pack` lets you hand the short digest + diff to a fresh chat with zero wasted history.

## Avoiding Repeat Mistakes (`lessons.json`)

```powershell
sde learn "Always filter Order queries by caller TenantId" --tags dotnet,auth,mssql
sde lessons
sde lessons --rm L-001
```

Matching lessons (up to 8 entries, ~150 tokens) are automatically embedded in `review-packet.md` so the fresh reviewer catches repeat bugs with zero extra explaining. `sde check` also auto-adds short template lessons on secret hits, protected-path edits, and BOM/EOL flips.

## Where Your Files Live

| File | Purpose |
| --- | --- |
| `config.json` | Repo build/test/lint commands, protected paths, `maxFixAttempts` |
| `lessons.json` | Capped mistake diary (max 20 entries × 140 chars, deduped, redacted) |
| `worktrees/<wt-id>/snapshot.json` | `sde start` snapshot hash & loop-cap attempt counter |
| `worktrees/<wt-id>/dev-log.jsonl` | Compact redacted timeline (`start`, `note`, `check`, `undo`) |
| `worktrees/<wt-id>/review-packet.md` | Self-contained redacted bundle for a fresh review chat (default cap ~6k tokens) |

> **Full v2 reference:** The original enterprise M0–M8 plan remains archived in [implementation-plan.md](implementation-plan.md) if you ever need team mode, mutation testing, or multi-host drivers later.
