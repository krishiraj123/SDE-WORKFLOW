#!/usr/bin/env bash
set -euo pipefail

REPO="${SDE_WORKFLOW_REPO:-krishiraj123/SDE-WORKFLOW}"
BRANCH="${SDE_WORKFLOW_BRANCH:-main}"
KNOWN_TARGETS=(claude copilot opencode codex antigravity)
DEFAULT_SKILLS=(plan-feature review-plan review-code fix-review write-tech-design write-security-report)

RAW_TARGETS=()
INSTALL_ALL=0
UNINSTALL=0
DRY_RUN=0
TMP_DIR=""
SKIPPED_ANY=0

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Options:
  -t, --targets LIST       Comma-separated editors: claude,copilot,opencode,codex,antigravity,all
  -a, --all                Select all supported editors
  -u, --uninstall          Remove installed SDE-WORKFLOW user-level commands/skills
  -n, --dry-run            Show what would change without modifying any files
      --repo SLUG          GitHub repo slug (default: krishiraj123/SDE-WORKFLOW)
      --branch, --ref REF  Git branch, tag, or commit SHA for remote mode (default: main)
  -h, --help               Show this help message

Remote 1-line setup:
  curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash
  curl -fsSL https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.sh | bash -s -- --all
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -t|--targets)
      [[ $# -ge 2 ]] || { echo "Error: $1 requires a value." >&2; exit 1; }
      RAW_TARGETS+=("$2")
      shift 2
      ;;
    --targets=*)
      RAW_TARGETS+=("${1#*=}")
      shift
      ;;
    -a|--all)
      INSTALL_ALL=1
      shift
      ;;
    -u|--uninstall)
      UNINSTALL=1
      shift
      ;;
    -n|--dry-run)
      DRY_RUN=1
      shift
      ;;
    --repo)
      [[ $# -ge 2 ]] || { echo "Error: --repo requires a value." >&2; exit 1; }
      REPO="$2"
      shift 2
      ;;
    --repo=*)
      REPO="${1#*=}"
      shift
      ;;
    --branch|--ref)
      [[ $# -ge 2 ]] || { echo "Error: $1 requires a value." >&2; exit 1; }
      BRANCH="$2"
      shift 2
      ;;
    --branch=*|--ref=*)
      BRANCH="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown option '$1'." >&2
      usage >&2
      exit 1
      ;;
  esac
done

CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}"
OPENCODE_CONFIG_DIR="$CONFIG_ROOT/opencode"
MANIFEST_DIR="$CONFIG_ROOT/sde-workflow"

is_valid_skill_name() {
  local name="$1"
  [[ -n "$name" && "$name" != "." && "$name" != ".." && "$name" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]]
}

manifest_path() {
  printf '%s' "$MANIFEST_DIR/installed-$1.txt"
}

read_manifest_skills() {
  local path line
  path="$(manifest_path "$1")"
  [[ -f "$path" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if is_valid_skill_name "$line"; then
      printf '%s\n' "$line"
    fi
  done < "$path"
}

save_manifest_skills() {
  local target="$1"
  shift
  local path tmp_file skill
  path="$(manifest_path "$target")"
  mkdir -p "$MANIFEST_DIR"
  tmp_file="$(mktemp "$MANIFEST_DIR/.installed-$target.XXXXXX")"
  if ! {
    read_manifest_skills "$target"
    for skill in "$@"; do
      if is_valid_skill_name "$skill"; then
        printf '%s\n' "$skill"
      fi
    done
  } | LC_ALL=C sort -u > "$tmp_file"; then
    rm -f "$tmp_file"
    return 1
  fi
  if ! (chmod 644 "$tmp_file" && mv -f "$tmp_file" "$path"); then
    rm -f "$tmp_file"
    return 1
  fi
}

remove_manifest() {
  local path
  path="$(manifest_path "$1")"
  [[ -f "$path" ]] && rm -f "$path"
  if [[ -d "$MANIFEST_DIR" ]]; then
    rmdir "$MANIFEST_DIR" 2>/dev/null || true
  fi
}

target_label() {
  case "$1" in
    claude)      printf '%s' "Claude Code" ;;
    copilot)     printf '%s' "VS Code GitHub Copilot Chat (not CLI)" ;;
    opencode)    printf '%s' "OpenCode" ;;
    codex)       printf '%s' "OpenAI Codex" ;;
    antigravity) printf '%s' "Google Antigravity (App & VS Code Extension)" ;;
  esac
}

target_base_dir() {
  case "$1" in
    claude)      printf '%s' "$HOME/.claude/skills" ;;
    copilot)     printf '%s' "$HOME/.copilot/skills" ;;
    opencode)    printf '%s' "$OPENCODE_CONFIG_DIR/commands" ;;
    codex)       printf '%s' "$HOME/.agents/skills" ;;
    antigravity) printf '%s' "$HOME/.gemini/config/skills" ;;
  esac
}

target_detected() {
  case "$1" in
    claude)      [[ -d "$HOME/.claude" ]] ;;
    copilot)     [[ -d "$HOME/.copilot" ]] ;;
    opencode)    [[ -d "$OPENCODE_CONFIG_DIR" ]] ;;
    codex)       [[ -d "$HOME/.agents" || -d "$HOME/.codex" ]] ;;
    antigravity) [[ -d "$HOME/.gemini/config" || -d "$HOME/.gemini/antigravity" ]] ;;
  esac
}

contains_item() {
  local needle="$1"
  shift || true
  local item
  for item in "$@"; do
    [[ "$item" == "$needle" ]] && return 0
  done
  return 1
}

SELECTED=()
normalize_targets() {
  local raw token normalized
  SELECTED=()
  for raw in "$@"; do
    raw="${raw//,/ }"
    for token in $raw; do
      normalized="$(printf '%s' "$token" | tr '[:upper:]' '[:lower:]')"
      case "$normalized" in
        all|a)
          SELECTED=("${KNOWN_TARGETS[@]}")
          return 0
          ;;
        1|claude)          normalized="claude" ;;
        2|copilot)         normalized="copilot" ;;
        3|opencode)        normalized="opencode" ;;
        4|codex)           normalized="codex" ;;
        5|antigravity|agy) normalized="antigravity" ;;
        *)
          echo "Invalid selection '$token'. Choose 1-5, claude, copilot, opencode, codex, antigravity (or agy), or all." >&2
          return 1
          ;;
      esac
      if ! contains_item "$normalized" "${SELECTED[@]+"${SELECTED[@]}"}"; then
        SELECTED+=("$normalized")
      fi
    done
  done
  return 0
}

prompt_for_targets() {
  local has_tty=0
  if ( : < /dev/tty ) 2>/dev/null; then
    has_tty=1
  fi

  if [[ "$has_tty" -eq 0 ]]; then
    echo "No interactive terminal detected. Re-run with --targets <list> or --all." >&2
    exit 1
  fi

  printf '\n'
  printf 'SDE-WORKFLOW User-Level Setup (manual-only across all projects)\n'
  printf '===============================================================\n'
  printf 'Select one or more editors (comma/space separated, or '\''all'\''):\n\n'

  local i=1 t tag
  for t in "${KNOWN_TARGETS[@]}"; do
    tag=""
    if target_detected "$t"; then
      tag=" [detected]"
    fi
    printf '  [%d] %s%s\n' "$i" "$(target_label "$t")" "$tag"
    i=$((i + 1))
  done
  printf '  [A] All of the above\n\n'

  local choice
  while true; do
    printf 'Your choice (e.g. 1,2 or all; press Enter to cancel): ' > /dev/tty
    IFS= read -r choice < /dev/tty || choice=""
    if [[ -z "${choice//[[:space:]]/}" ]]; then
      SELECTED=()
      return 0
    fi
    if normalize_targets "$choice"; then
      if [[ "${#SELECTED[@]}" -gt 0 ]]; then
        return 0
      fi
    fi
  done
}

list_repo_skills() {
  local dir="$1"
  local skills_root="$dir/skills"
  [[ -d "$skills_root" ]] || return 0
  local entry base
  for entry in "$skills_root"/*; do
    [[ -d "$entry" && -f "$entry/SKILL.md" ]] || continue
    base="$(basename "$entry")"
    if is_valid_skill_name "$base"; then
      printf '%s\n' "$base"
    fi
  done | LC_ALL=C sort
}

is_valid_repo_root() {
  local dir="$1"
  [[ -n "$dir" ]] || return 1
  local first
  first="$(list_repo_skills "$dir" | head -n 1 || true)"
  [[ -n "$first" ]]
}

local_script_dir() {
  local script_path="${BASH_SOURCE[0]-}"
  if [[ -n "$script_path" && -e "$script_path" ]]; then
    (cd "$(dirname "$script_path")" && pwd)
  fi
}

get_uninstall_skills() {
  local target="$1"
  local script_dir skill
  script_dir="$(local_script_dir || true)"
  {
    read_manifest_skills "$target"
    if [[ -n "$script_dir" ]] && is_valid_repo_root "$script_dir"; then
      list_repo_skills "$script_dir"
    fi
    for skill in "${DEFAULT_SKILLS[@]}"; do
      printf '%s\n' "$skill"
    done
  } | LC_ALL=C sort -u
}

resolve_source_root() {
  local script_dir
  script_dir="$(local_script_dir || true)"
  if [[ -n "$script_dir" ]] && is_valid_repo_root "$script_dir"; then
    SOURCE_ROOT="$script_dir"
    return 0
  fi

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sde-workflow-XXXXXX")"
  local archive="$TMP_DIR/repo.tar.gz"
  local url="https://github.com/$REPO/archive/$BRANCH.tar.gz"

  printf 'Downloading %s (%s) from GitHub...\n' "$REPO" "$BRANCH"
  if command -v curl >/dev/null 2>&1; then
    if ! curl -fsSL "$url" -o "$archive"; then
      echo "Failed to download $url. If the repo is private, clone it first and run ./install.sh." >&2
      exit 1
    fi
  elif command -v wget >/dev/null 2>&1; then
    if ! wget -qO "$archive" "$url"; then
      echo "Failed to download $url. If the repo is private, clone it first and run ./install.sh." >&2
      exit 1
    fi
  else
    echo "Error: curl or wget is required for remote setup." >&2
    exit 1
  fi

  tar -xzf "$archive" -C "$TMP_DIR"

  local candidate parent
  while IFS= read -r candidate; do
    parent="$(dirname "$candidate")"
    if is_valid_repo_root "$parent"; then
      SOURCE_ROOT="$parent"
      return 0
    fi
  done < <(find "$TMP_DIR" -mindepth 2 -maxdepth 3 -type d -name skills)

  echo "Downloaded archive did not contain any valid skills/<name>/SKILL.md directory." >&2
  exit 1
}

render_opencode_command() {
  local src_md="$1"
  local dst_md="$2"
  local dst_dir tmp_file
  dst_dir="$(dirname "$dst_md")"
  tmp_file="$(mktemp "$dst_dir/.sde-workflow.XXXXXX")"

  if ! awk '
    function trim(s) {
      sub(/^[[:space:]]+/, "", s)
      sub(/[[:space:]]+$/, "", s)
      return s
    }
    function unescape_double(s,    out, i, len, ch, nxt) {
      out = ""
      len = length(s)
      for (i = 1; i <= len; i++) {
        ch = substr(s, i, 1)
        if (ch == "\\" && i < len) {
          nxt = substr(s, i + 1, 1)
          if (nxt == "\"" || nxt == "\\") {
            out = out nxt
            i++
            continue
          }
        }
        out = out ch
      }
      return out
    }
    function escape_double(s,    out, i, len, ch) {
      out = ""
      len = length(s)
      for (i = 1; i <= len; i++) {
        ch = substr(s, i, 1)
        if (ch == "\\" || ch == "\"") {
          out = out "\\" ch
        } else {
          out = out ch
        }
      }
      return out
    }
    function emit_header(    clean) {
      clean = trim(desc)
      if (clean == "") {
        print "Missing description in SKILL.md frontmatter" > "/dev/stderr"
        exit 3
      }
      clean = escape_double(clean)
      print "---"
      print "description: \"" clean "\""
      print "---"
      print ""
    }
    {
      sub(/\r$/, "")
    }
    NR == 1 {
      if ($0 != "---") {
        print "Invalid SKILL.md (missing YAML frontmatter)" > "/dev/stderr"
        exit 2
      }
      state = 1
      next
    }
    state == 1 {
      if (in_block) {
        if ($0 == "---") {
          in_block = 0
        } else if ($0 ~ /^[[:space:]]*$/) {
          next
        } else if ($0 ~ /^[[:space:]]+/) {
          piece = trim($0)
          desc = (desc == "" ? piece : desc " " piece)
          next
        } else {
          in_block = 0
        }
      }
      if ($0 == "---") {
        emit_header()
        state = 2
        next
      }
      if (!got_desc && $0 ~ /^description:[[:space:]]*/) {
        got_desc = 1
        val = $0
        sub(/^description:[[:space:]]*/, "", val)
        val = trim(val)
        if (val ~ /^[|>][+-]?$/) {
          in_block = 1
          desc = ""
        } else if (length(val) >= 2 && substr(val, 1, 1) == "\"" && substr(val, length(val), 1) == "\"") {
          desc = unescape_double(substr(val, 2, length(val) - 2))
        } else if (length(val) >= 2 && substr(val, 1, 1) == "\047" && substr(val, length(val), 1) == "\047") {
          val = substr(val, 2, length(val) - 2)
          gsub(/\047\047/, "\047", val)
          desc = val
        } else {
          desc = val
        }
      }
      next
    }
    state == 2 {
      if (!started && $0 ~ /^[[:space:]]*$/) {
        next
      }
      started = 1
      print $0
    }
    END {
      if (state != 2) {
        print "Invalid SKILL.md (unclosed YAML frontmatter)" > "/dev/stderr"
        exit 4
      }
    }
  ' "$src_md" > "$tmp_file"; then
    rm -f "$tmp_file"
    return 1
  fi

  if ! (chmod 644 "$tmp_file" && mv -f "$tmp_file" "$dst_md"); then
    rm -f "$tmp_file"
    return 1
  fi
}

write_lf_file_atomic() {
  local src_file="$1"
  local dst_file="$2"
  local dst_dir tmp_file
  dst_dir="$(dirname "$dst_file")"
  tmp_file="$(mktemp "$dst_dir/.sde-workflow.XXXXXX")"
  if ! tr -d '\r' < "$src_file" > "$tmp_file"; then
    rm -f "$tmp_file"
    return 1
  fi
  if ! (chmod 644 "$tmp_file" && mv -f "$tmp_file" "$dst_file"); then
    rm -f "$tmp_file"
    return 1
  fi
}

copy_file_atomic() {
  local src_file="$1"
  local dst_file="$2"
  local dst_dir tmp_file
  dst_dir="$(dirname "$dst_file")"
  tmp_file="$(mktemp "$dst_dir/.sde-workflow.XXXXXX")"
  if ! cp "$src_file" "$tmp_file"; then
    rm -f "$tmp_file"
    return 1
  fi
  if ! (chmod 644 "$tmp_file" && mv -f "$tmp_file" "$dst_file"); then
    rm -f "$tmp_file"
    return 1
  fi
}

list_codex_agent_files() {
  local src_dir="$1"
  local src_agents="$src_dir/agents"
  [[ -d "$src_agents" ]] || return 0
  local file rel
  while IFS= read -r file; do
    rel="${file#"$src_agents/"}"
    printf '%s\n' "$rel"
  done < <(find "$src_agents" -type f | LC_ALL=C sort)
}

find_nested_symlink() {
  local target_path="$1"
  local hit="" entry
  if [[ -L "$target_path" ]]; then
    printf '%s' "$target_path"
    return 0
  fi
  if [[ -d "$target_path" ]]; then
    while IFS= read -r entry; do
      if [[ -z "$hit" && -n "$entry" ]]; then
        hit="$entry"
      fi
    done < <(find -P "$target_path" -type l 2>/dev/null || true)
    if [[ -n "$hit" ]]; then
      printf '%s' "$hit"
      return 0
    fi
  fi
  return 1
}

find_symlink_in_rel_path() {
  local base_dir="$1"
  local rel_path="$2"
  local current="$base_dir"
  local IFS='/'
  local part
  for part in $rel_path; do
    [[ -n "$part" ]] || continue
    current="$current/$part"
    if [[ -L "$current" ]]; then
      printf '%s' "$current"
      return 0
    fi
  done
  return 1
}

copy_codex_agent_files() {
  local src_dir="$1"
  local dst_dir="$2"
  local src_agents="$src_dir/agents"
  local dst_agents="$dst_dir/agents"
  local rel src_file dst_file
  while IFS= read -r rel; do
    [[ -n "$rel" ]] || continue
    src_file="$src_agents/$rel"
    dst_file="$dst_agents/$rel"
    mkdir -p "$(dirname "$dst_file")"
    copy_file_atomic "$src_file" "$dst_file"
  done < <(list_codex_agent_files "$src_dir")
}

print_overlap_notice() {
  local mode="$1"
  shift
  local claude_base codex_base has_claude=0 has_agents=0 has_shared=0 skill
  claude_base="$(target_base_dir claude)"
  codex_base="$(target_base_dir codex)"

  for skill in "$@"; do
    if [[ -e "$claude_base/$skill" || -L "$claude_base/$skill" ]]; then
      has_claude=1
    fi
    if [[ -e "$codex_base/$skill" || -L "$codex_base/$skill" ]]; then
      has_agents=1
    fi
  done
  if [[ "$has_claude" -eq 1 || "$has_agents" -eq 1 ]]; then
    has_shared=1
  fi

  if [[ "$mode" == "uninstall" ]]; then
    if (contains_item "copilot" "${SELECTED[@]}" || contains_item "opencode" "${SELECTED[@]}") && [[ "$has_shared" -eq 1 ]]; then
      printf '\nNote: VS Code Copilot Chat and OpenCode also scan ~/.claude/skills and ~/.agents/skills.\n'
      printf 'Remaining copies there stay visible until you also uninstall the '\''claude'\'' and/or '\''codex'\'' targets.\n'
    fi
    if contains_item "antigravity" "${SELECTED[@]}" && [[ "$has_agents" -eq 1 ]]; then
      printf '\nNote: Antigravity also scans ~/.agents/skills.\n'
      printf 'Remaining copies there stay visible until you also uninstall the '\''codex'\'' target.\n'
    fi
  else
    local touches_consumer=0 touches_shared=0
    if contains_item "copilot" "${SELECTED[@]}" || contains_item "opencode" "${SELECTED[@]}"; then
      touches_consumer=1
    fi
    if contains_item "claude" "${SELECTED[@]}" || contains_item "codex" "${SELECTED[@]}"; then
      touches_shared=1
    fi
    if [[ "$touches_consumer" -eq 1 && ( "$touches_shared" -eq 1 || "$has_shared" -eq 1 ) ]]; then
      printf '\nNote: VS Code Copilot Chat and OpenCode also scan ~/.claude/skills and ~/.agents/skills.\n'
      printf 'Duplicate listings may appear when multiple editors are installed; all copies remain manual-only.\n'
    fi
    if contains_item "antigravity" "${SELECTED[@]}" && (contains_item "codex" "${SELECTED[@]}" || [[ "$has_agents" -eq 1 ]]); then
      printf '\nNote: Antigravity also scans ~/.agents/skills (~/.gemini/config/skills takes priority).\n'
      printf 'All installed copies remain manual-only.\n'
    fi
  fi
}

if [[ "$INSTALL_ALL" -eq 1 ]]; then
  SELECTED=("${KNOWN_TARGETS[@]}")
elif [[ "${#RAW_TARGETS[@]}" -gt 0 ]]; then
  normalize_targets "${RAW_TARGETS[@]}"
else
  prompt_for_targets
fi

if [[ "${#SELECTED[@]}" -eq 0 ]]; then
  echo "No editors selected. Exiting without making changes."
  exit 0
fi

if [[ "$UNINSTALL" -eq 1 ]]; then
  printf '\n'
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[DRY RUN] Uninstalling SDE-WORKFLOW user-level skills/commands...\n'
  else
    printf 'Uninstalling SDE-WORKFLOW user-level skills/commands...\n'
  fi

  CHECKED_SKILLS=()
  SKIPPED_UNINSTALL=0
  for target in "${SELECTED[@]}"; do
    base_dir="$(target_base_dir "$target")"
    printf '\n-> %s\n' "$(target_label "$target")"

    while IFS= read -r skill; do
      [[ -n "$skill" ]] || continue
      if ! contains_item "$skill" "${CHECKED_SKILLS[@]+"${CHECKED_SKILLS[@]}"}"; then
        CHECKED_SKILLS+=("$skill")
      fi

      if [[ "$target" == "opencode" ]]; then
        target_path="$base_dir/$skill.md"
      else
        target_path="$base_dir/$skill"
      fi

      if [[ -e "$target_path" || -L "$target_path" ]]; then
        if linked_path="$(find_nested_symlink "$target_path")"; then
          SKIPPED_UNINSTALL=1
          if [[ "$linked_path" == "$target_path" ]]; then
            if [[ "$DRY_RUN" -eq 1 ]]; then
              printf '   [DRY RUN] Would skip symlinked path (leaving link and target intact): %s\n' "$target_path"
            else
              printf '   [SKIPPED] Leaving symlinked path untouched: %s\n' "$target_path"
            fi
          else
            if [[ "$DRY_RUN" -eq 1 ]]; then
              printf '   [DRY RUN] Would skip directory containing symlinked path (leaving links and targets intact): %s (found: %s)\n' "$target_path" "$linked_path"
            else
              printf '   [SKIPPED] Leaving directory containing symlinked path untouched: %s (found: %s)\n' "$target_path" "$linked_path"
            fi
          fi
        elif [[ "$DRY_RUN" -eq 1 ]]; then
          printf '   [DRY RUN] Would remove: %s\n' "$target_path"
        else
          rm -rf "$target_path"
          printf '   Removed: %s\n' "$target_path"
        fi
      else
        printf '   Not present: %s\n' "$target_path"
      fi
    done < <(get_uninstall_skills "$target")

    mpath="$(manifest_path "$target")"
    if [[ "$DRY_RUN" -eq 1 ]]; then
      if [[ -f "$mpath" ]]; then
        printf '   [DRY RUN] Would remove manifest: %s\n' "$mpath"
      fi
    else
      remove_manifest "$target"
    fi
  done

  if [[ "$SKIPPED_UNINSTALL" -eq 1 ]]; then
    printf '\nOne or more symlinked paths were left untouched. Remove the symlink manually if you want to remove it.\n'
  fi
  print_overlap_notice "uninstall" "${CHECKED_SKILLS[@]+"${CHECKED_SKILLS[@]}"}"
  printf '\nDone.\n'
  exit 0
fi

SOURCE_ROOT=""
resolve_source_root

SKILLS_ROOT="$SOURCE_ROOT/skills"
SKILLS=()
while IFS= read -r s; do
  [[ -n "$s" ]] && SKILLS+=("$s")
done < <(list_repo_skills "$SOURCE_ROOT")

if [[ "${#SKILLS[@]}" -eq 0 ]]; then
  echo "Error: No skills found under $SKILLS_ROOT" >&2
  exit 1
fi

printf '\n'
if [[ "$DRY_RUN" -eq 1 ]]; then
  printf '[DRY RUN] Installing user-level skills: %s\n' "${SKILLS[*]}"
else
  printf 'Installing user-level skills: %s\n' "${SKILLS[*]}"
fi

SUMMARY_LINES=()
for target in "${SELECTED[@]}"; do
  base_dir="$(target_base_dir "$target")"
  printf '\n-> %s\n' "$(target_label "$target")"
  installed_for_target=()

  for skill in "${SKILLS[@]}"; do
    src_skill_dir="$SKILLS_ROOT/$skill"
    src_skill_md="$src_skill_dir/SKILL.md"

    if [[ "$target" == "opencode" ]]; then
      dst_file="$base_dir/$skill.md"
      verb="Would install"
      action="Installed"
      if [[ -e "$dst_file" || -L "$dst_file" ]]; then
        verb="Would update"
        action="Updated"
      fi

      if [[ -L "$dst_file" ]]; then
        printf '   [SKIPPED] Refusing to overwrite symlinked file: %s\n' "$dst_file"
        SKIPPED_ANY=1
        continue
      fi

      if [[ "$DRY_RUN" -eq 1 ]]; then
        printf '   [DRY RUN] %s: %s\n' "$verb" "$dst_file"
      else
        mkdir -p "$base_dir"
        render_opencode_command "$src_skill_md" "$dst_file"
        printf '   %s: %s\n' "$action" "$dst_file"
        installed_for_target+=("$skill")
      fi
    else
      dst_skill_dir="$base_dir/$skill"
      dst_skill_md="$dst_skill_dir/SKILL.md"
      verb="Would install"
      action="Installed"
      if [[ -e "$dst_skill_dir" || -L "$dst_skill_dir" ]]; then
        verb="Would update"
        action="Updated"
      fi

      if [[ -L "$dst_skill_dir" ]]; then
        printf '   [SKIPPED] Refusing to overwrite symlinked directory: %s\n' "$dst_skill_dir"
        SKIPPED_ANY=1
        continue
      fi

      linked_target=""
      if [[ -L "$dst_skill_md" ]]; then
        linked_target="$dst_skill_md"
      fi

      agent_rels=()
      if [[ "$target" == "codex" ]]; then
        while IFS= read -r rel; do
          [[ -n "$rel" ]] && agent_rels+=("$rel")
        done < <(list_codex_agent_files "$src_skill_dir")
        if [[ -z "$linked_target" && "${#agent_rels[@]}" -gt 0 ]]; then
          if [[ -L "$dst_skill_dir/agents" ]]; then
            linked_target="$dst_skill_dir/agents"
          else
            for rel in "${agent_rels[@]}"; do
              if hit="$(find_symlink_in_rel_path "$dst_skill_dir/agents" "$rel")"; then
                linked_target="$hit"
                break
              fi
            done
          fi
        fi
      fi

      if [[ -n "$linked_target" ]]; then
        printf '   [SKIPPED] Refusing to overwrite symlinked path: %s\n' "$linked_target"
        SKIPPED_ANY=1
        continue
      fi

      if [[ "$DRY_RUN" -eq 1 ]]; then
        printf '   [DRY RUN] %s: %s\n' "$verb" "$dst_skill_md"
        for rel in "${agent_rels[@]+"${agent_rels[@]}"}"; do
          printf '   [DRY RUN] %s: %s/agents/%s\n' "$verb" "$dst_skill_dir" "$rel"
        done
      else
        mkdir -p "$dst_skill_dir"
        write_lf_file_atomic "$src_skill_md" "$dst_skill_md"
        if [[ "${#agent_rels[@]}" -gt 0 ]]; then
          copy_codex_agent_files "$src_skill_dir" "$dst_skill_dir"
        fi
        printf '   %s: %s\n' "$action" "$dst_skill_dir"
        installed_for_target+=("$skill")
      fi
    fi
  done

  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '   [DRY RUN] Would record manifest: %s\n' "$(manifest_path "$target")"
  elif [[ "${#installed_for_target[@]}" -gt 0 ]]; then
    save_manifest_skills "$target" "${installed_for_target[@]}"
  fi

  if [[ "${#installed_for_target[@]}" -eq 0 ]]; then
    SUMMARY_LINES+=("  - $(target_label "$target"): none installed (symlinked paths skipped)")
  else
    prefix="/"
    [[ "$target" == "codex" ]] && prefix='$'
    hint=""
    for skill in "${installed_for_target[@]}"; do
      [[ -n "$hint" ]] && hint="$hint, "
      hint="${hint}${prefix}${skill}"
    done
    [[ "$target" == "codex" ]] && hint="$hint (or /skills)"
    SUMMARY_LINES+=("  - $(target_label "$target"): $hint")
  fi
done

printf '\n'
if [[ "$DRY_RUN" -eq 1 ]]; then
  printf 'Dry run complete. No files were changed.\n'
else
  printf 'Setup complete! Installed at user level (available across all projects, manual-only):\n'
  for line in "${SUMMARY_LINES[@]}"; do
    printf '%s\n' "$line"
  done
  if [[ "$SKIPPED_ANY" -eq 1 ]]; then
    printf '\nOne or more symlinked paths were left untouched. Remove the symlink first if you want this installer to manage it.\n'
  fi
  print_overlap_notice "install" "${SKILLS[@]}"
  if contains_item "copilot" "${SELECTED[@]}"; then
    printf '\nVS Code tip: If the commands do not appear right away, reload the VS Code window\n'
    printf 'and confirm Agent Skills are enabled (setting: chat.useAgentSkills).\n'
  fi
  if contains_item "codex" "${SELECTED[@]}"; then
    printf '\nCodex tip: Codex replaced custom /slash markdown files with skills.\n'
    printf 'Invoke them explicitly via $<name> (e.g. $plan-feature / $review-plan / $review-code / $fix-review / $write-tech-design / $write-security-report) or the /skills menu.\n'
  fi
  if contains_item "antigravity" "${SELECTED[@]}"; then
    printf '\nAntigravity tip: Both the Antigravity App and VS Code extension share ~/.gemini/config/skills/.\n'
    printf 'Run /skills reload or start a new chat if the slash commands do not appear immediately.\n'
  fi
fi
