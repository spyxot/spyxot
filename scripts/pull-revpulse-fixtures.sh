#!/usr/bin/env bash
# Pulls real Revpulse screenshots from two commits of its git history into
# test/fixtures/revpulse/{a,b}. Read-only on the Revpulse repo (git show only).
set -euo pipefail

REPO="${REVPULSE_DIR:-$HOME/Projects/revpulse}"
REV_A="${REV_A:-7e83107}"   # "feat(design): Glow design system, dark-only app and live Drive screen"
REV_B="${REV_B:-ae274d6}"   # "feat(design): reference-grade Glow pass across the app"
OUT="$(cd "$(dirname "$0")/.." && pwd)/test/fixtures/revpulse"

# Portrait 1206x2622, landscape coach, 1080x1080 share card, plus a few more.
FILES=(
  app/coach-portrait.png
  app/coach-landscape.png
  app/coach-ax3.png
  share/card-1x1-dark.png
  share/card-9x16-dark.png
  share/photo-1x1.png
  share/video-1.png
  share/composer-card-dark.png
)

rm -rf "$OUT/a" "$OUT/b"
for pair in "a:$REV_A" "b:$REV_B"; do
  set_name="${pair%%:*}"; rev="${pair#*:}"
  for f in "${FILES[@]}"; do
    mkdir -p "$OUT/$set_name/$(dirname "$f")"
    git -C "$REPO" show "$rev:docs/screens/$f" > "$OUT/$set_name/$f"
  done
done

{
  echo "# Revpulse fixtures"
  echo
  echo "Real screenshots pulled by scripts/pull-revpulse-fixtures.sh with \`git show\` (read-only)."
  echo
  echo "- a/ : commit $(git -C "$REPO" log -1 --format='%H %s' "$REV_A")"
  echo "- b/ : commit $(git -C "$REPO" log -1 --format='%H %s' "$REV_B")"
  echo
  echo "Files (same relative paths in a/ and b/, taken from docs/screens/ in the Revpulse repo):"
  for f in "${FILES[@]}"; do echo "- $f"; done
} > "$OUT/README.md"
echo "fixtures written to $OUT"
