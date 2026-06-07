#!/usr/bin/env bash
# Validate a feature's blackboard files before implementation.
# The contract is prose (no JSON Schema yet), so this checks structure and
# negotiation status only: required files/sections exist, both domain specs are
# `agreed` with zero open objections, and feature.md is agreed/validated.
set -euo pipefail

fail=0
ok()  { printf '  \033[32m✓\033[0m %s\n' "$1"; }
err() { printf '  \033[31m✗\033[0m %s\n' "$1" >&2; fail=1; }

# Read a key's value from the YAML frontmatter (first --- ... --- block).
fm() { # fm <file> <key>
  awk -v k="$2:" '
    NR==1 && $0=="---" { infm=1; next }
    infm && $0=="---"  { exit }
    infm && $1==k      { $1=""; sub(/^[ \t]+/,""); sub(/[ \t]+#.*$/,""); print; exit }
  ' "$1"
}

echo "Validating blackboard files…"

for f in feature.md esp32_spec.md ui_spec.md negotiation.log; do
  if [ -f "$f" ]; then ok "found $f"; else err "missing $f"; fi
done
[ "$fail" -eq 0 ] || { echo "Aborting: required blackboard files are missing." >&2; exit 1; }

# feature.md must declare the shared contract and be agreed/validated.
if grep -qE '^##[[:space:]]+2\.[[:space:]]+Shared Contract' feature.md; then
  ok "feature.md has the '## 2. Shared Contract' section"
else
  err "feature.md is missing the '## 2. Shared Contract' section"
fi

feat_status="$(fm feature.md status || true)"
case "$feat_status" in
  agreed|validated) ok "feature.md status=$feat_status" ;;
  "")               err "feature.md has no 'status:' in frontmatter" ;;
  *)                err "feature.md status='$feat_status' (expected: agreed or validated)" ;;
esac

# Each domain spec must be agreed with zero open objections, and carry an
# implementation plan + commit plan that implement-feature can execute.
for spec in esp32_spec.md ui_spec.md; do
  s="$(fm "$spec" status || true)"
  c="$(fm "$spec" objection_count || true)"
  if [ "$s" = "agreed" ]; then ok "$spec status=agreed"; else err "$spec status='${s:-<none>}' (expected: agreed)"; fi
  if [ "$c" = "0" ];      then ok "$spec objection_count=0"; else err "$spec objection_count='${c:-<none>}' (expected: 0)"; fi
  if grep -qE '^##[[:space:]]+4\.[[:space:]]+Implementation Plan' "$spec"; then
    ok "$spec has the '## 4. Implementation Plan' section"
  else
    err "$spec is missing the '## 4. Implementation Plan' section"
  fi
  if grep -qE '^##[[:space:]]+5\.[[:space:]]+Commit Plan' "$spec"; then
    ok "$spec has the '## 5. Commit Plan' section"
  else
    err "$spec is missing the '## 5. Commit Plan' section"
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "✗ Feature validation FAILED." >&2
  exit 1
fi
echo "✓ Feature validation passed."
