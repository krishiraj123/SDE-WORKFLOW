---
name: sde
description: Lean 4-phase daily coding loop (Plan, Edit, Check with loop cap, Fresh-chat Review Pack). Keeps tokens low and prevents runaway AI loops.
---

# Lean Daily Coding Workflow

Follow these 4 phases strictly. Stop at every human checkpoint.

## 1. Plan (before editing anything)
- Read only the relevant files — do not scan the whole repo.
- Run `sde lessons` (or check the repo lessons shown to you) so past mistakes are avoided.
- Reply with:
  - **Files to touch:** exact minimal list
  - **Approach:** 3–5 short bullets
  - **Edge cases / tests:** 2–3 concrete cases
- **STOP** and wait for the user to say `go` (or adjust).

## 2. Edit (stay inside scope)
- Suggest running `sde start "<goal>" --files <list>` if not started yet.
- Edit **only** the approved files plus relevant unit test(s).
- Do **not** reformat untouched legacy code, change line endings/BOM, or touch config/CI/lockfiles unless approved.
- Whenever a non-obvious decision is made, record it with:
  `sde note "<short why>"`

## 3. Check (hard loop cap — max 2 fix tries)
- Run `sde check`.
- If it passes, go to Phase 4.
- If it fails:
  - Read **only** the short `--- digest ---` block. Do not ask for or dump raw build logs.
  - Fix the specific error in at most **2 attempts**.
  - If `sde check` prints `STOP` or exits `2`: **stop immediately** and ask the user whether to run `sde undo` or open a fresh chat.

## 4. Handoff to Fresh Review Chat
- For diffs larger than ~30 lines (or touching auth, tenant, SQL, money, or contracts), run `sde pack`.
- Give the user the one-liner printed by `sde pack` to paste into a **brand-new chat**:
  - Copilot: `Use the sde-reviewer agent to review "<packetPath>"`
  - Claude Code / OpenCode: `@sde-reviewer review "<packetPath>"`
- Do **not** self-review your own code in the same chat when a fresh review is requested.
- When a real recurring mistake is found, suggest:
  `sde learn "<short rule>" --tags <stack>`
