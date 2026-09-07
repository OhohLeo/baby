#!/usr/bin/env bash
#
# One git worktree per feature, so features can be developed in parallel.
#
# Worktrees live in .claude/worktrees/<feature-name> on branch features/<feature-name>.
# `create` also provisions what a bare worktree lacks: a .env symlink, a hardlinked
# node_modules, and a docker-compose override with shifted host ports.
#
# Usage:
#   ./worktree.sh create <feature-name> [--from <ref>] [--with-build-caches]
#   ./worktree.sh path   <feature-name>     # print the path, exit 1 if there is none
#   ./worktree.sh list                      # feature worktrees and their state
#   ./worktree.sh remove <feature-name> [--force] [--delete-branch]
#   ./worktree.sh prune  [--dry-run]        # remove the ones already merged into main
#   ./worktree.sh --help
#
# `remove` refuses to destroy uncommitted work or commits missing from main;
# --force overrides both. Feature names are validated by ./features.sh check-name.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WT_ROOT="$SCRIPT_DIR/.claude/worktrees"

info()    { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error()   { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

usage() {
    sed -n '3,18p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

wt_path()   { echo "$WT_ROOT/$1"; }
wt_branch() { echo "features/$1"; }

branch_exists() { git -C "$SCRIPT_DIR" show-ref --verify --quiet "refs/heads/$1"; }

# The compose override is ours, not the user's work — never let it read as dirty,
# whatever the committed .gitignore happens to say.
wt_status() { git -C "$1" status --porcelain -- . ':(exclude)docker-compose.override.yml'; }
wt_dirty()  { [[ -n "$(wt_status "$1")" ]]; }
branch_merged() { [[ -z "$(git -C "$SCRIPT_DIR" log --oneline "main..$1" 2>/dev/null)" ]]; }

# A deterministic per-worktree port offset, so two checkouts can run `./run.sh start`
# at once. The compose *project* name already comes from the directory name, so
# containers, network and volumes are namespaced without our help — only the
# published host ports collide.
port_offset() {
    local sum
    sum="$(printf '%s' "$1" | cksum | cut -d' ' -f1)"
    echo $(( sum % 90 + 1 ))
}

# --- create ---------------------------------------------------------------
cmd_create() {
    local name="" from="main" caches=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --from) from="${2:?--from needs a ref}"; shift 2 ;;
            --with-build-caches) caches=1; shift ;;
            -*) error "Unknown option: $1"; usage 1 ;;
            *) name="$1"; shift ;;
        esac
    done
    [[ -n "$name" ]] || { error "create needs a feature name"; usage 1; }
    "$SCRIPT_DIR/features.sh" check-name "$name" || exit 1

    local path branch
    path="$(wt_path "$name")"
    branch="$(wt_branch "$name")"

    if [[ -e "$path" ]]; then
        error "$path already exists — use './worktree.sh remove $name' first"
        exit 1
    fi

    mkdir -p "$WT_ROOT"
    if branch_exists "$branch"; then
        info "Branch $branch exists — checking it out into a worktree."
        git -C "$SCRIPT_DIR" worktree add "$path" "$branch"
    else
        info "Creating branch $branch from $from."
        git -C "$SCRIPT_DIR" worktree add -b "$branch" "$path" "$from"
    fi

    provision "$name" "$path" "$caches"

    success "Worktree ready: $path"
    echo "$path"
}

provision() {
    local name="$1" path="$2" caches="$3"

    # .env — a symlink, so the token and Wi-Fi credentials keep a single home.
    if [[ -f "$SCRIPT_DIR/.env" && ! -e "$path/.env" ]]; then
        ln -s "$SCRIPT_DIR/.env" "$path/.env"
        info "Linked .env"
    fi

    # node_modules — hardlink copy: near-instant, near-zero disk, and independent
    # (a later `yarn install` here replaces files instead of mutating the main tree).
    if cmp -s "$SCRIPT_DIR/yarn.lock" "$path/yarn.lock"; then
        local linked=0 d
        for d in node_modules contracts/node_modules; do
            if [[ -d "$SCRIPT_DIR/$d" && ! -e "$path/$d" ]]; then
                cp -al "$SCRIPT_DIR/$d" "$path/$d"
                linked=1
            fi
        done
        [[ $linked -eq 1 ]] && info "Hardlinked node_modules from the main checkout"
    else
        info "yarn.lock differs from the main checkout — running yarn install."
        ( cd "$path" && yarn install )
    fi

    if [[ "$caches" -eq 1 ]]; then
        local d
        for d in esp32-s3/.pio ui/android; do
            if [[ -d "$SCRIPT_DIR/$d" && ! -e "$path/$d" ]]; then
                cp -al "$SCRIPT_DIR/$d" "$path/$d"
                info "Hardlinked $d"
            fi
        done
    fi

    # Local permission allowlist — pure convenience, regenerable by re-approving.
    if [[ -f "$SCRIPT_DIR/.claude/settings.local.json" ]]; then
        mkdir -p "$path/.claude"
        cp "$SCRIPT_DIR/.claude/settings.local.json" "$path/.claude/"
    fi

    write_compose_override "$name" "$path"

    # A worktree only receives what is committed. Say so plainly rather than
    # copying the tooling in and creating a second, diverging copy of it.
    local missing=()
    [[ -f "$path/features.sh"    ]] || missing+=("features.sh")
    [[ -d "$path/.claude/skills" ]] || missing+=(".claude/skills/")
    [[ -f "$path/.mcp.json"      ]] || missing+=(".mcp.json")
    if [[ ${#missing[@]} -gt 0 ]]; then
        error "Missing in the worktree: ${missing[*]}"
        error "  These are untracked in the main checkout — commit them, then re-create"
        error "  this worktree. Without features.sh the pre-commit hook fails on a features/ branch."
    fi
}

write_compose_override() {
    local name="$1" path="$2" offset ui_port mock_port
    offset="$(port_offset "$name")"
    ui_port=$(( 8081 + offset ))
    mock_port=$(( 3001 + offset ))
    cat > "$path/docker-compose.override.yml" <<EOF
# Generated by worktree.sh — host ports shifted so this worktree can run alongside
# the main checkout. Untracked; delete it to fall back to the default ports.
services:
  ui:
    ports:
      - "$ui_port:8081"
  esp32:
    ports:
      - "$mock_port:3001"
EOF
    info "Host ports for this worktree: Expo $ui_port, mock $mock_port"
}

# --- path / list ----------------------------------------------------------
cmd_path() {
    local name="${1:?path needs a feature name}" path
    path="$(wt_path "$name")"
    [[ -d "$path" ]] || exit 1
    echo "$path"
}

cmd_list() {
    if [[ ! -d "$WT_ROOT" ]]; then
        info "No feature worktrees."
        return 0
    fi
    local path name branch dirty ahead found=0
    for path in "$WT_ROOT"/*; do
        [[ -d "$path" ]] || continue
        found=1
        name="$(basename "$path")"
        branch="$(wt_branch "$name")"
        dirty="clean"
        wt_dirty "$path" 2>/dev/null && dirty="DIRTY"
        ahead="$(git -C "$SCRIPT_DIR" rev-list --count "main..$branch" 2>/dev/null || echo '?')"
        printf '%-46s %-8s %s commit(s) ahead of main\n' "$name" "$dirty" "$ahead"
    done
    [[ $found -eq 0 ]] && info "No feature worktrees."
    return 0
}

# --- remove ---------------------------------------------------------------
cmd_remove() {
    local name="" force=0 delete_branch=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --force) force=1; shift ;;
            --delete-branch) delete_branch=1; shift ;;
            -*) error "Unknown option: $1"; usage 1 ;;
            *) name="$1"; shift ;;
        esac
    done
    [[ -n "$name" ]] || { error "remove needs a feature name"; usage 1; }

    local path branch
    path="$(wt_path "$name")"
    branch="$(wt_branch "$name")"
    [[ -d "$path" ]] || { error "No worktree at $path"; exit 1; }

    if [[ $force -eq 0 ]]; then
        if wt_dirty "$path"; then
            error "$name has uncommitted changes — commit them, or pass --force:"
            wt_status "$path" >&2
            exit 1
        fi
        if ! branch_merged "$branch"; then
            error "$branch has commits that are not in main — merge it, or pass --force:"
            git -C "$SCRIPT_DIR" log --oneline "main..$branch" >&2
            exit 1
        fi
    fi

    # Provisioned trees are hardlinks; removing them here never touches the main checkout.
    rm -rf "$path/node_modules" "$path/contracts/node_modules" "$path/esp32-s3/.pio" "$path/ui/android"
    git -C "$SCRIPT_DIR" worktree remove --force "$path"
    info "Removed $path"

    if branch_merged "$branch"; then
        git -C "$SCRIPT_DIR" branch -d "$branch" && info "Deleted merged branch $branch"
    elif [[ $delete_branch -eq 1 ]]; then
        git -C "$SCRIPT_DIR" branch -D "$branch" && info "Force-deleted branch $branch"
    else
        info "Kept branch $branch (not merged; --delete-branch to drop it)"
    fi
    success "Worktree $name removed"
}

# --- prune ----------------------------------------------------------------
cmd_prune() {
    local dry=0
    [[ "${1:-}" == "--dry-run" ]] && dry=1
    [[ -d "$WT_ROOT" ]] || { info "No feature worktrees."; return 0; }

    local path name branch found=0
    for path in "$WT_ROOT"/*; do
        [[ -d "$path" ]] || continue
        name="$(basename "$path")"
        branch="$(wt_branch "$name")"
        branch_merged "$branch" || continue
        if wt_dirty "$path"; then
            info "Skipping $name — merged but has uncommitted changes"
            continue
        fi
        found=1
        if [[ $dry -eq 1 ]]; then
            echo "would remove: $name"
        else
            cmd_remove "$name"
        fi
    done
    [[ $found -eq 0 ]] && info "Nothing to prune."
    return 0
}

cmd="${1:-}"
shift || true
case "$cmd" in
    create) cmd_create "$@" ;;
    path)   cmd_path "$@" ;;
    list)   cmd_list "$@" ;;
    remove) cmd_remove "$@" ;;
    prune)  cmd_prune "$@" ;;
    ""|-h|--help|help) usage ;;
    *) error "Unknown command: $cmd"; usage 1 ;;
esac
