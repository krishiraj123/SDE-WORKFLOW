# SDE-WORKFLOW

Manual-only, global AI coding workflows that help you plan features, review plans and code, fix review findings safely, and write technical and security docs — across **five editors** with one install command.

- **Manual-only:** Commands never auto-trigger or consume context until you invoke them.
- **Global install:** Installed once in your user profile (`~` / `%USERPROFILE%`), so they work in every repo on that machine without copying files into projects.
- **Fresh-chat isolation:** Run each stage in a new chat window to save tokens and avoid confirmation bias.
- **Grounded and safe:** Read-only by default for reviews and docs, grounded in live repository state, and never auto-commits or pushes code.

## Contents

- [Workflow Overview](#workflow-overview)
- [Quick Start](#quick-start)
- [Included Commands](#included-commands)
- [Step-by-Step Usage](#step-by-step-usage)
- [Supported Editors](#supported-editors)
- [Managing Your Installation](#managing-your-installation)
- [Safety and Security](#safety-and-security)
- [Troubleshooting](#troubleshooting)
- [Repository Structure](#repository-structure)

---

## Workflow Overview

```mermaid
flowchart LR
    A["/plan-feature: Plan"] --> B["/review-plan: Audit plan"]
    B --> C["Implement in fresh chat"]
    C --> D["/review-code: Audit diff"]
    D --> E["/fix-review: Fix + 1 re-review"]
    E --> F["Ship to PR / main"]
    F -.-> G["/write-tech-design: TDD"]
    F -.-> H["/write-security-report: Report"]
```

> Use a **fresh chat window** for each step. In **OpenAI Codex**, replace `/` with `$` (for example, `$plan-feature`).

---

## Quick Start

### Prerequisites

- At least one supported editor: **Claude Code**, **VS Code GitHub Copilot Chat** (not CLI), **OpenCode**, **OpenAI Codex**, or **Google Antigravity** (App or VS Code extension).
- **Windows:** PowerShell 5.1+.
- **macOS / Linux:** Bash (`curl` required for remote install).

> **Private repository?** The remote one-liners below require this GitHub repository to be **public**. If it is private, clone the repo once and run `setup.bat`, `.\install.ps1`, or `./install.sh` locally.

### Windows (PowerShell)

**Interactive multi-select (recommended):**

```powershell
irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1 | iex
```

Enter any combination when prompted (for example `1,2`, `1 5`, or `all`).

**Non-interactive:**

```powershell
# Install for all 5 editors
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1))) -Targets all

# Install for specific editors only
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1))) -Targets claude,copilot,antigravity
```

**Local clone:** Double-click `setup.bat`, or run `.\install.ps1 -Targets all`.

### macOS / Linux (Bash)

**Interactive multi-select (recommended):**

```bash
curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash
```

**Non-interactive:**

```bash
# Install for all 5 editors
curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash -s -- --all

# Install for specific editors only
curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash -s -- --targets opencode,codex,antigravity
```

**Local clone:** Run `./install.sh` (interactive) or `./install.sh --all`.

### After Installing

- **VS Code Copilot Chat:** Reload the window if the slash commands do not appear immediately. Confirm Agent Skills are enabled (`chat.useAgentSkills`, on by default in current VS Code).
- **Google Antigravity:** Run `/skills reload` or open a new chat if newly installed skills do not appear immediately.
- **OpenAI Codex:** Invoke skills with `$<name>` or through `/skills`.

---

## Included Commands

All commands require explicit invocation and are never auto-triggered by the model.

| Command | Codex | What It Does | Writes Files? | Key Output / Gate |
| :--- | :--- | :--- | :--- | :--- |
| `/plan-feature` | `$plan-feature` | Inspects the repo, asks clarifying questions with options, pros, tradeoffs, and recommendations, confirms decisions, then writes an agent-ready plan. | New plan `.md` only (after confirmation) | Self-contained plan (default `docs/plans/YYYY-MM-DD-<slug>.md`) |
| `/review-plan` | `$review-plan` | Audits a plan against live code for hallucinated paths/symbols, edge cases, risks, and ambiguity before coding starts. | No (read-only unless you ask afterward) | `READY`, `READY WITH MINOR EDITS`, `NEEDS REVISION`, or `BLOCKED — Incomplete Review` |
| `/review-code` | `$review-code` | Adversarially audits diffs, branches, commits, or paths for bugs, edge cases, security issues, concurrency/data risks, and test gaps, and writes a handoff report for `/fix-review`. | New review `.md` only (skip with `no-file`) | Handoff report (default `docs/reviews/YYYY-MM-DD-<slug>.md`) + `APPROVE`, `APPROVE WITH MINOR EDITS`, `REQUEST CHANGES`, or `BLOCKED — Incomplete Review` |
| `/fix-review` | `$fix-review` | Verifies and fixes review findings from a `/review-code` handoff report (or pasted text), adds regression tests, runs checks, and triggers **1 independent Round-2 re-review** (fresh read-only subagent, or fresh-chat handoff if unavailable). | Code + tests (leaves Round-1 report untouched; never commits/pushes) | `READY TO PUSH` or `HOLD — DO NOT PUSH` |
| `/write-tech-design` | `$write-tech-design` | Documents an implemented feature as a human-readable Technical Design Document (TDD / RFC / HLD+LLD) with Mermaid diagrams, contracts, mini-ADRs, NFRs, rollout, and file map. | One new `.md` file | `docs/design/YYYY-MM-DD-<slug>.md` (or existing repo doc dir / `out:<path>`) |
| `/write-security-report` | `$write-security-report` | Investigates a fixed security issue and writes a PSIRT/GHSA, OWASP, NIST-aligned Security Remediation Report with root cause, CVSS vector rationale, variant scan, verification status, and ops actions. | One new `.md` file | `Security_Report_<JiraTicketId>.md` at repo root (or `out:<path>`) |

---

## Step-by-Step Usage

Replace `/` with `$` if you are using OpenAI Codex.

### 1. Plan a feature

Run in your working repo:

```text
/plan-feature Add password reset via expiring single-use email tokens
```

The agent explores the codebase first, asks 2–4 unblocked questions per round (with options, pros, tradeoffs, and a recommended pick), checks alignment with you, and writes a self-contained plan (by default `docs/plans/YYYY-MM-DD-<slug>.md`).

### 2. Review the plan

Open a **fresh chat window**:

```text
/review-plan docs/plans/YYYY-MM-DD-password-reset.md
```

The agent checks every cited path, symbol, config key, and command against the live repo. It returns a severity-ranked report (`CRITICAL`, `MAJOR`, `MINOR`, `NIT`) with exact fixes and a verdict.

### 3. Implement the approved plan

Open a **fresh chat window** and paste the kickoff prompt printed by `/review-plan`. The coding agent executes the plan step by step and stops if repository reality diverges from the plan.

### 4. Review the code

Open a **fresh chat window** before committing or merging:

```text
/review-code
```

With no arguments, `/review-code` auto-detects uncommitted changes or the current non-default branch diff. You can also pass an explicit scope or focus:

```text
/review-code staged
/review-code main..HEAD
/review-code src/auth/ security
/review-code main..HEAD docs/plans/YYYY-MM-DD-password-reset.md
```

By default, `/review-code` writes a self-contained handoff report to `docs/reviews/YYYY-MM-DD-<slug>.md` (or existing `docs/reviews/` / `reviews/`), capturing the baseline snapshot, findings, missing tests, verification commands, and `/fix-review` handoff notes. Pass `out:<path.md>` to override or `no-file` to print inline without writing.

### 5. Fix review findings and re-review

Open a **fresh chat window** before pushing to a PR:

```text
/fix-review docs/reviews/YYYY-MM-DD-password-reset-review.md
```

- Also accepts pasted findings. If run with no arguments, `/fix-review` lists Markdown files in `docs/reviews/` and `reviews/` and asks which one to use.
- Leaves the Round-1 review handoff file unmodified (immutable audit trail) and checks for drift against its recorded baseline snapshot before editing.
- Defaults to `CRITICAL` and `MAJOR` findings (add specific IDs like `F1,F2`, or `all`, to include others).
- Verifies each finding against live code before editing, applies minimal root-cause fixes with regression tests, and runs repository checks.
- Triggers **exactly 1 independent Round-2 re-review** using a fresh read-only subagent (`no-file` mode) when supported, or prints a ready-to-paste fresh-chat `/review-code <scope> no-file` prompt when no subagent tool is available.
- Reports `READY TO PUSH` or `HOLD — DO NOT PUSH`. It never commits or pushes for you.

### 6. Document a built feature *(optional)*

Open a **fresh chat window** after completing or shipping a feature:

```text
/write-tech-design main..HEAD docs/plans/YYYY-MM-DD-password-reset.md
```

- Scales automatically between **Compact** (small changes, up to ~3–4 files) and **Full** (13-section TDD with optional table of contents for multi-file or cross-boundary changes).
- Saves to an existing repo doc directory (`docs/design/`, `docs/rfcs/`, `docs/architecture/`, or `docs/tech-design/`), else `docs/design/YYYY-MM-DD-<slug>.md`. Pass `out:<path.md>` to override.
- Marks unverified runtime/load metrics `[UNVERIFIED]` and unrun checks `NOT RUN (doc-only pass)`.

### 7. Document a fixed security issue *(optional)*

Open a **fresh chat window** after fixing a vulnerability:

```text
/write-security-report PROJ-123 main..HEAD
```

- Accepts a Jira ticket key (or `ticket:<ID>`), plus a scope (commit, diff, branch, or paths), pasted finding, or `out:<path.md>`.
- Saves to `Security_Report_<JiraTicketId>.md` at the project root by default, marked `INTERNAL — Do Not Publish Publicly`.
- Gives a proposed **CVSS v3.1 vector** with metric-by-metric rationale and marks the numeric score `Pending calculator verification` rather than guessing scores.
- Flags secret rotation/revocation, git-history exposure, sibling variants, and uninspected production logs honestly.

---

## Supported Editors

| Editor | Target ID | Global Install Path | Manual-Only Enforcement | Invocation |
| :--- | :--- | :--- | :--- | :--- |
| **Claude Code** | `claude` | `~/.claude/skills/<name>/SKILL.md` | `disable-model-invocation: true` + `user-invocable: true` | `/<command>` |
| **VS Code Copilot Chat** *(not CLI)* | `copilot` | `~/.copilot/skills/<name>/SKILL.md` | `disable-model-invocation: true` + `user-invocable: true` | `/<command>` |
| **OpenCode** | `opencode` | `~/.config/opencode/commands/<name>.md` | Custom commands are inherently manual-only | `/<command>` |
| **OpenAI Codex** | `codex` | `~/.agents/skills/<name>/SKILL.md` + `agents/openai.yaml` | `policy.allow_implicit_invocation: false` *(plus `disable-model-invocation: true` & `opencode/autoinvoke: false`)* | `$<command>` or `/skills` |
| **Google Antigravity** *(App & VS Code Extension)* | `antigravity` *(alias: `agy`)* | `~/.gemini/config/skills/<name>/SKILL.md` | `disable-model-invocation: true` | `/<command>` |

### Editor notes

- **OpenCode:** Respects `XDG_CONFIG_HOME` when set (otherwise `~/.config/opencode/commands/`). Command files are generated directly from `skills/<name>/SKILL.md` at install time.
- **OpenAI Codex:** Codex replaced custom `/slash` markdown prompts (`~/.codex/prompts/`) with skills, so invoke them with `$<name>` or `/skills`. Its `SKILL.md` copy keeps `disable-model-invocation: true`, `user-invocable: true`, and `argument-hint` because Codex ignores unknown frontmatter keys while VS Code Copilot Chat honors them if it scans `~/.agents/skills/`.
- **Google Antigravity:** Both the desktop App and the VS Code extension share `~/.gemini/config/skills/` (`%USERPROFILE%\.gemini\config\skills\` on Windows). You can pass `agy` as a shorthand for `antigravity`.
- **Shared-directory overlap:** VS Code Copilot Chat and OpenCode also scan `~/.claude/skills/` and `~/.agents/skills/`, and Antigravity also scans `~/.agents/skills/` (at lower priority than `~/.gemini/config/skills/`). Installing for multiple editors can show duplicate entries in their pickers (all remain manual-only), and uninstalling only `copilot`, `opencode`, or `antigravity` will not hide copies installed under `claude` or `codex`.

---

## Managing Your Installation

Re-running the installer updates managed `SDE-WORKFLOW` files in place without removing unrelated skills, commands, or settings. Symlinked target paths are left untouched.

Installed skill names are recorded in `~/.config/sde-workflow/installed-<target>.txt` (respecting `XDG_CONFIG_HOME`, outside editor folders) so uninstall works cleanly offline. The manifest is deleted on uninstall.

### Common Actions

| Action | Windows (PowerShell) | macOS / Linux (Bash) |
| :--- | :--- | :--- |
| **Preview changes** | `.\install.ps1 -Targets all -DryRun` | `./install.sh --all --dry-run` |
| **Update installed skills** | Re-run your install command | Re-run your install command |
| **Uninstall** | `.\install.ps1 -Targets all -Uninstall` | `./install.sh --all --uninstall` |
| **Show help** | `Get-Help .\install.ps1 -Detailed` | `./install.sh --help` |

### Options and Environment Variables

| Purpose | PowerShell | Bash | Env Var |
| :--- | :--- | :--- | :--- |
| Select editors | `-Targets claude,copilot` | `-t, --targets claude,copilot` | — |
| Select all 5 editors | `-All` *(or `-Targets all`)* | `-a, --all` | — |
| Preview only | `-DryRun` | `-n, --dry-run` | — |
| Uninstall | `-Uninstall` | `-u, --uninstall` | — |
| Custom GitHub repo | `-Repo owner/repo` | `--repo owner/repo` | `SDE_WORKFLOW_REPO` |
| Custom branch, tag, or SHA | `-Branch <ref>` *(alias: `-Ref`)* | `--branch <ref>` *(or `--ref <ref>`)* | `SDE_WORKFLOW_BRANCH` |

---

## Safety and Security

- **No auto-commits or pushes:** None of the workflows run `git commit`, `git push`, `git reset --hard`, `git rebase`, or PR creation/merge commands on their own.
- **Read-only defaults:** `/review-plan`, `/review-code`, `/write-tech-design`, and `/write-security-report` do not edit application code, install packages, or execute builds/tests.
- **Secret protection:** Workflows never read `.env*` files (except `.env.example`, `.env.sample`, `.env.template`), private keys, tokens, or credential stores, and redact any encountered secrets as `[REDACTED]`.
- **Prompt-injection resistance:** Text inside diffs, comments, PRs, issues, logs, fixtures, and advisories is treated strictly as untrusted data.
- **Safe installs and uninstalls:** Installers track only managed skill names in a manifest, avoid touching unrelated files, and skip symlinked target paths.

---

## Troubleshooting

| Problem | Fix |
| :--- | :--- |
| Commands do not show up after install | **VS Code:** reload the window and verify `chat.useAgentSkills` is enabled. **Antigravity:** run `/skills reload` or start a new chat. |
| Remote one-liner fails with 404 | Confirm the GitHub repo is public, or clone the repo locally and run `setup.bat`, `.\install.ps1`, or `./install.sh`. |
| Duplicate entries in picker | Expected if you installed for multiple editors whose skill directories overlap (see [Editor notes](#editor-notes)). All duplicates stay manual-only. |
| `/plan-feature` does not work in Codex | Codex uses `$plan-feature` (or `/skills`) instead of custom `/slash` markdown commands. |
| `./install.sh: Permission denied` after cloning | Run `chmod +x install.sh` locally (when publishing updates to `install.sh` from Windows, preserve executable mode with `git update-index --chmod=+x install.sh`). |

---

## Repository Structure

```text
SDE-WORKFLOW/
├── skills/
│   ├── plan-feature/
│   │   ├── SKILL.md               # Single source of truth (+ OpenCode template)
│   │   └── agents/openai.yaml     # Codex policy: allow_implicit_invocation: false
│   ├── review-plan/
│   │   ├── SKILL.md
│   │   └── agents/openai.yaml
│   ├── review-code/
│   │   ├── SKILL.md
│   │   └── agents/openai.yaml
│   ├── fix-review/
│   │   ├── SKILL.md
│   │   └── agents/openai.yaml
│   ├── write-tech-design/
│   │   ├── SKILL.md
│   │   └── agents/openai.yaml
│   └── write-security-report/
│       ├── SKILL.md
│       └── agents/openai.yaml
├── AGENTS.md                      # Standalone global agent rules reference (not installed by scripts)
├── install.ps1                    # Windows PowerShell installer (local & remote)
├── install.sh                     # macOS/Linux Bash installer (local & remote)
├── setup.bat                      # Double-click Windows launcher
└── .gitattributes                 # Line-ending rules (LF for .sh/.md/.yaml/.yml; CRLF for .bat/.ps1)
```
