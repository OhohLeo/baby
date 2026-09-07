#!/usr/bin/env bash
# Blackboard feature helper: generate ids, report state, enforce the state machine.
# The state machine itself is documented in AGENTS.md — this script is what checks it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  cat <<'EOF'
Usage: ./features.sh <command> [feature-name]

  new-id            print a fresh <YYYY-MM-DD-HHmm>-<8hex> branch prefix
  check-name <name> validate a feature name (the branch name minus `features/`)
  status [name]     report the state of a feature (defaults to the current branch)
  check [name]      validate branch name, file set and status machine; exit 1 on error

With no [name], the feature is derived from the current branch. Outside a
features/ branch, status and check are a no-op.
EOF
}

current_features_branch() {
  local branch
  branch="$(git -C "$ROOT" branch --show-current 2>/dev/null || true)"
  [[ "$branch" == features/* ]] && printf '%s' "$branch"
}

feature_from_branch() {
  local branch
  branch="$(git -C "$ROOT" branch --show-current 2>/dev/null || true)"
  [[ "$branch" == features/* ]] && printf '%s' "${branch#features/}"
}

changed_paths() {
  # Everything this branch touches: committed since main, plus staged.
  local base
  base="$(git -C "$ROOT" merge-base main HEAD 2>/dev/null || true)"
  {
    [[ -n "$base" ]] && git -C "$ROOT" diff --name-only "$base" HEAD
    git -C "$ROOT" diff --cached --name-only
  } 2>/dev/null | sort -u
}

run_py() {
  local mode="$1" feature="$2" explicit="${3:-}"
  MODE="$mode" FEATURE="$feature" EXPLICIT="$explicit" ROOT="$ROOT" \
  BRANCH="$(current_features_branch || true)" \
  CHANGED="$(changed_paths || true)" \
  python3 - <<'PY'
import os, re, sys, pathlib

mode    = os.environ["MODE"]
feature = os.environ["FEATURE"]
root    = pathlib.Path(os.environ["ROOT"])
branch  = os.environ["BRANCH"]
changed = [p for p in os.environ.get("CHANGED", "").splitlines() if p]

BRANCH_RE = re.compile(r"^features/\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-f]{8}-[a-z0-9]+(-[a-z0-9]+)*$")
STATUSES  = {"under_review", "objection_raised", "agreed", "validated", "blocked"}
FULL_SET  = ["feature.md", "esp32_spec.md", "ui_spec.md", "negotiation.log"]

errors, warnings = [], []
def err(m):  errors.append(m)
def warn(m): warnings.append(m)

def frontmatter(path):
    """Return (dict, raw) for a YAML frontmatter block, or (None, '') if absent."""
    if not path.exists():
        return None, ""
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---"):
        return {}, ""
    end = text.find("\n---", 3)
    if end == -1:
        return {}, ""
    raw = text[3:end]
    data = {}
    for line in raw.splitlines():
        if ":" not in line or line.lstrip().startswith("#"):
            continue
        k, _, v = line.partition(":")
        data[k.strip()] = v.split("#", 1)[0].strip().strip('"').strip("'")
    return data, raw

if branch and not BRANCH_RE.match(branch):
    print(f"error: branch '{branch}' does not match "
          f"features/<YYYY-MM-DD-HHmm>-<8hex>-<slug> (see AGENTS.md)", file=sys.stderr)
    sys.exit(1)
if branch and branch[len("features/"):] != feature:
    warn(f"feature directory '{feature}' does not match branch '{branch}'")

d = root / "features" / feature
if not d.is_dir():
    # Derived from the branch, the directory may simply not be scaffolded yet — that is not a
    # failure (the hook fires on the first commit of a branch). An explicit name is a typo.
    if os.environ.get("EXPLICIT"):
        print(f"error: features/{feature}/ does not exist", file=sys.stderr)
        sys.exit(1)
    print(f"features/{feature}/ not scaffolded yet — run /feature new", file=sys.stderr)
    sys.exit(0)

fm, raw = frontmatter(d / "feature.md")
if fm is None:
    err(f"features/{feature}/feature.md is missing")
    fm, raw = {}, ""

light = fm.get("mode") == "light"
specs = {}
for name in ("esp32_spec.md", "ui_spec.md"):
    specs[name] = frontmatter(d / name)[0]

# ---------- status ----------
if mode == "status":
    print(f"feature: {feature}" + ("  [light]" if light else ""))
    print(f"  feature.md      {fm.get('status', '—')}")
    if not light:
        for name in ("esp32_spec.md", "ui_spec.md"):
            s = specs[name]
            if s is None:
                print(f"  {name:<15} (absent)")
            else:
                print(f"  {name:<15} {s.get('status', '—')}  objections={s.get('objection_count', '—')}")
    sys.stdout.flush()

# ---------- shared validations ----------

expected = ["feature.md"] if light else FULL_SET
for name in expected:
    if not (d / name).exists():
        err(f"features/{feature}/{name} is missing" + (" (light mode expects feature.md only)" if light else ""))

for name in ("feature.md", "esp32_spec.md", "ui_spec.md"):
    p = d / name
    if p.exists() and "$(" in frontmatter(p)[1]:
        err(f"features/{feature}/{name}: unexpanded $(...) left in the frontmatter")

for field in ("id", "title", "status", "created"):
    if not fm.get(field):
        err(f"features/{feature}/feature.md: frontmatter field '{field}' is missing")
if fm.get("id") and fm["id"] != feature:
    err(f"features/{feature}/feature.md: id '{fm['id']}' must equal the feature/branch name")
if fm.get("status") and fm["status"] not in STATUSES:
    err(f"features/{feature}/feature.md: unknown status '{fm['status']}'")

if light:
    if any(p.startswith("contracts/") for p in changed):
        err("light mode touches contracts/ — the shared contract needs the full cycle "
            "(create esp32_spec.md / ui_spec.md and drop `mode: light`)")
else:
    agreed = []
    for name in ("esp32_spec.md", "ui_spec.md"):
        s = specs[name] or {}
        if s.get("status") and s["status"] not in STATUSES:
            err(f"features/{feature}/{name}: unknown status '{s['status']}'")
        try:
            count = int(s.get("objection_count", "0"))
        except ValueError:
            err(f"features/{feature}/{name}: objection_count '{s.get('objection_count')}' is not a number")
            count = -1
        agreed.append(s.get("status") == "agreed" and count == 0)
    if fm.get("status") == "validated" and not all(agreed):
        err("feature.md is `validated` but both specs are not `agreed` with objection_count: 0")
    if all(agreed) and fm.get("status") == "under_review":
        warn("both specs are `agreed` with no objections — feature.md is still `under_review` "
             "and should move to `validated`")

# In `status` the findings are the report, so they go to stdout; in `check` they are
# diagnostics on stderr. This lets the SessionStart hook show drift and stay quiet otherwise.
stream = sys.stdout if mode == "status" else sys.stderr
for w in warnings:
    print(("\u26a0 " if mode == "status" else "warning: ") + w, file=stream)
for e in errors:
    print(("\u2717 " if mode == "status" else "error: ") + e, file=stream)

if mode == "check":
    if errors:
        sys.exit(1)
    print(f"ok: features/{feature} is consistent" + (" (with warnings)" if warnings else ""))
PY
}

cmd="${1:-}"
case "$cmd" in
  check-name)
    # The one place the feature-name shape is defined; worktree.sh calls this
    # instead of copying the pattern.
    name="${2:-}"
    if [[ -z "$name" ]]; then
      echo "usage: ./features.sh check-name <feature-name>" >&2
      exit 2
    fi
    if [[ ! "$name" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}-[0-9a-f]{8}-[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
      echo "error: '$name' does not match <YYYY-MM-DD-HHmm>-<8hex>-<slug> (see AGENTS.md)" >&2
      exit 1
    fi
    ;;
  new-id)
    python3 -c "import datetime, uuid; print(f'{datetime.datetime.now():%Y-%m-%d-%H%M}-{uuid.uuid4().hex[:8]}')"
    ;;
  status|check)
    explicit="${2:-}"
    feature="${explicit:-$(feature_from_branch || true)}"
    if [[ -z "$feature" ]]; then
      echo "not on a features/ branch — nothing to $cmd" >&2
      exit 0
    fi
    run_py "$cmd" "$feature" "$explicit"
    ;;
  ""|-h|--help|help) usage ;;
  *) echo "unknown command: $cmd" >&2; usage >&2; exit 2 ;;
esac
