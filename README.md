# SDE-WORKFLOW

On-demand, **manual-only**, **user-level (global)** slash commands and skills for turning vague feature ideas into production-grade, agent-ready implementation plans, reviewing plans, adversarially reviewing code, and fixing review findings with a 1-round re-review gate — each in a fresh chat window to save tokens and eliminate bias.

Installed once in your user profile (`~` / `%USERPROFILE%`), so they work across **every project and repository** on that device — no copying files into individual repos.

Works across **Claude Code**, **VS Code GitHub Copilot Chat** (not CLI), **OpenCode**, **OpenAI Codex**, and **Google Antigravity** (both the **Antigravity App** and the **VS Code extension**). You can install for **one or multiple** editors in a single command on any device.

---

## Included Workflows

| Command | Purpose | Never Auto-Triggered? |
| :--- | :--- | :--- |
| **`/plan-feature`** (`$plan-feature` in Codex) | Explores the real codebase first, relentlessly grills you on unclear decisions (inspired by `grill-me`) with **pros, tradeoffs, and a recommended option for every choice**, then writes a self-contained, agent-ready implementation plan. | Yes — explicit invocation only |
| **`/review-plan`** (`$review-plan` in Codex) | Run in a **fresh chat window** to audit a saved plan against the actual repo for hallucinated paths/symbols, edge cases, security/migration/concurrency risks, and ambiguity before coding starts. Read-only by default. | Yes — explicit invocation only |
| **`/review-code`** (`$review-code` in Codex) | Run in a **fresh chat window** to adversarially audit diffs, branches, commits, or files for logic/state bugs, edge cases, security vulnerabilities, concurrency/data/resource/performance risks, contract breaks, and test gaps. Read-only by default. | Yes — explicit invocation only |
| **`/fix-review`** (`$fix-review` in Codex) | Run in a **fresh chat window** to verify and fix `/review-code` findings, add regression tests, run verification checks, and trigger **1 independent Round-2 re-review** (fresh read-only subagent, or fresh-chat handoff if unavailable) before pushing to a PR. Never auto-commits/pushes. | Yes — explicit invocation only |

---

## 1-Click Setup (Any Device)

> **Note:** Remote one-liners require this GitHub repository to be **public**. If it is private, clone the repo once and run `setup.bat`, `.\install.ps1`, or `./install.sh` locally.

### Windows (PowerShell — Interactive Multi-Select)

```powershell
irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1 | iex
```

Select any combination in the prompt (e.g., `1,2`, `1 3`, or `all`).

**Non-interactive (install specific editors or all):**

```powershell
# All 5 editors
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1))) -Targets all

# Only Claude Code + VS Code Copilot Chat + Antigravity
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1))) -Targets claude,copilot,antigravity
```

**Local double-click:** If you clone this repo on Windows, double-click **`setup.bat`**.

### macOS / Linux (Bash — Interactive Multi-Select)

```bash
curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash
```

**Non-interactive (install specific editors or all):**

```bash
# All 5 editors
curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash -s -- --all

# Only OpenCode + Codex + Antigravity
curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash -s -- --targets opencode,codex,antigravity
```

---

## Supported Editors & User-Level (Global) Install Paths

All targets install at the **user level** under your home directory (`~` / `%USERPROFILE%`), making them available globally across all projects:

| Editor (`--targets` id) | Global Install Location | How Manual-Only Is Enforced | How to Invoke |
| :--- | :--- | :--- | :--- |
| **Claude Code** (`claude`) | `~/.claude/skills/<name>/SKILL.md` | `disable-model-invocation: true` + `user-invocable: true` | `/plan-feature ...` / `/review-plan ...` / `/review-code ...` / `/fix-review ...` |
| **VS Code Copilot Chat** (`copilot`, not CLI) | `~/.copilot/skills/<name>/SKILL.md` | `disable-model-invocation: true` + `user-invocable: true` | `/plan-feature ...` / `/review-plan ...` / `/review-code ...` / `/fix-review ...` |
| **OpenCode** (`opencode`) | `~/.config/opencode/commands/<name>.md` | Custom commands are inherently manual-only (never auto-invoked) | `/plan-feature ...` / `/review-plan ...` / `/review-code ...` / `/fix-review ...` |
| **OpenAI Codex** (`codex`) | `~/.agents/skills/<name>/SKILL.md` + `agents/openai.yaml` | `policy.allow_implicit_invocation: false` (plus `disable-model-invocation: true` & `opencode/autoinvoke: false` so other tools scanning `~/.agents/skills` also never auto-invoke it) | `$plan-feature ...` / `$review-plan ...` / `$review-code ...` / `$fix-review ...` (or `/skills`) |
| **Google Antigravity** (`antigravity` or `agy`, App & VS Code Extension) | `~/.gemini/config/skills/<name>/SKILL.md` | `disable-model-invocation: true` | `/plan-feature ...` / `/review-plan ...` / `/review-code ...` / `/fix-review ...` |

**Editor & cross-discovery notes:**
- **VS Code Copilot Chat:** Reload the VS Code window after first install if the slash commands do not appear immediately. Confirm Agent Skills are enabled (`chat.useAgentSkills`, enabled by default in current VS Code).
- **OpenCode:** Respects `XDG_CONFIG_HOME` when set (otherwise `~/.config/opencode/commands/`). Commands are generated directly from `skills/<name>/SKILL.md` at install time so there is a single source of truth.
- **OpenAI Codex:** Codex deprecated and removed custom `/slash` markdown files (`~/.codex/prompts/`) in favor of skills, so invoke them explicitly with `$plan-feature` / `$review-plan` / `$review-code` / `$fix-review` or via `/skills`. Note that Codex's `SKILL.md` copy intentionally keeps `disable-model-invocation: true`, `user-invocable: true`, and `argument-hint`: Codex CLI ignores unknown frontmatter keys, while VS Code Copilot Chat reads them when scanning `~/.agents/skills/` (preventing unintended auto-invocation).
- **Google Antigravity (App & VS Code Extension):** Both the desktop **Antigravity App** and the **Antigravity VS Code extension** share the same global user-level directory `~/.gemini/config/skills/` (`%USERPROFILE%\.gemini\config\skills\` on Windows). Antigravity natively honors `disable-model-invocation: true` (keeping the skills hidden from autonomous invocation while still exposing `/plan-feature`, `/review-plan`, `/review-code`, and `/fix-review`). Run `/skills reload` or open a new chat if newly installed skills do not appear immediately.
- **Shared-directory overlap:** Both VS Code Copilot Chat and OpenCode also scan `~/.claude/skills/` and `~/.agents/skills/`, and Antigravity also scans `~/.agents/skills/` (at lower priority than `~/.gemini/config/skills/`). If you install multiple editors, duplicate entries may appear in their pickers (all remain manual-only), and uninstalling only `copilot`/`opencode` (or only `antigravity`) will not hide copies still installed under `claude` or `codex`.

---

## Daily Workflow

1. **Plan (in your working repo):**
   ```text
   /plan-feature Add password reset via expiring single-use email tokens
   ```
   The agent inspects the codebase first, grills you round-by-round with options, pros, tradeoffs, and recommendations, confirms decisions, and writes the plan (e.g., `docs/plans/YYYY-MM-DD-password-reset.md`).

2. **Review (open a fresh chat window to save tokens and avoid bias):**
   ```text
   /review-plan docs/plans/YYYY-MM-DD-password-reset.md
   ```
   Verifies cited paths/symbols/commands against the real repo and returns a severity-ranked report (`READY`, `READY WITH MINOR EDITS`, or `NEEDS REVISION`) with exact fixes.

3. **Implement (in a fresh chat window):**
   Paste the kickoff prompt printed by `/review-plan` so the coding agent executes the approved plan step-by-step and stops if repo reality diverges.

4. **Review Code (in a fresh chat window before committing/merging):**
   ```text
   /review-code
   ```
   *(Or scope it explicitly, e.g., `/review-code staged`, `/review-code main..HEAD`, `/review-code src/auth/ security`, or `/review-code main..HEAD docs/plans/YYYY-MM-DD-password-reset.md`.)*
   Traces edge cases, failure paths, concurrency, and security boundaries against the actual repo and returns a severity-ranked verdict (`APPROVE`, `APPROVE WITH MINOR EDITS`, `REQUEST CHANGES`, or `BLOCKED — Incomplete Review`).

5. **Fix Review Findings & Re-Review (in a fresh chat window before pushing to PR):**
   ```text
   /fix-review <paste findings or path/to/review.md>
   ```
   *(Optionally add `F1,F2` or `all`; defaults to `CRITICAL` + `MAJOR` findings.)*
   Verifies each finding against live code, applies minimal root-cause fixes + regression tests, runs verification checks, and triggers **exactly 1 independent Round-2 re-review** (via a fresh read-only subagent, or prints a fresh-chat `/review-code` handoff if no subagent tool is available) before reporting `READY TO PUSH` or `HOLD — DO NOT PUSH`. Never auto-commits or auto-pushes.

*(In Codex, replace `/` with `$`.)*

---

## Update, Preview, and Uninstall

Re-running the setup command updates managed `SDE-WORKFLOW` files in place without wiping unrelated custom files or touching any other skills, commands, or settings. Symlinked target paths are left untouched.

Installed skill names are tracked in `~/.config/sde-workflow/installed-<target>.txt` (respecting `XDG_CONFIG_HOME`, outside all editor folders) so adding new skills under `skills/` also uninstalls cleanly offline. The manifest is deleted automatically on uninstall.

| Action | Windows (PowerShell) | macOS / Linux (Bash) |
| :--- | :--- | :--- |
| **Preview changes** | `.\install.ps1 -Targets all -DryRun` | `./install.sh --all --dry-run` |
| **Update** | Re-run the install command | Re-run the install command |
| **Uninstall** | `.\install.ps1 -Targets all -Uninstall` | `./install.sh --all --uninstall` |
| **Custom repo/ref** | `-Repo owner/repo -Ref main` *(or `-Branch`)* | `--repo owner/repo --ref main` *(or `--branch`; accepts branch, tag, or commit SHA)* |

> **Repo publishing note (Windows):** Before pushing `install.sh` from Windows for the first time, mark it executable so `./install.sh` works after cloning on macOS/Linux:
> `git update-index --chmod=+x install.sh`

---

## Repository Structure

```text
SDE-WORKFLOW/
├── skills/
│   ├── plan-feature/
│   │   ├── SKILL.md               # Single source of truth (Claude, Copilot, Codex, Antigravity, & OpenCode template)
│   │   └── agents/openai.yaml     # Codex policy: allow_implicit_invocation: false
│   ├── review-plan/
│   │   ├── SKILL.md               # Single source of truth
│   │   └── agents/openai.yaml     # Codex policy: allow_implicit_invocation: false
│   ├── review-code/
│   │   ├── SKILL.md               # Single source of truth
│   │   └── agents/openai.yaml     # Codex policy: allow_implicit_invocation: false
│   └── fix-review/
│       ├── SKILL.md               # Single source of truth
│       └── agents/openai.yaml     # Codex policy: allow_implicit_invocation: false
├── install.ps1                    # Windows PowerShell installer (local & remote)
├── install.sh                     # macOS/Linux Bash installer (local & remote)
├── setup.bat                      # Double-click Windows launcher
└── .gitattributes                 # Line-ending rules (LF for .sh/.md/.yaml/.yml; CRLF for .bat/.ps1)
```
