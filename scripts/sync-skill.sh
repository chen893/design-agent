#!/usr/bin/env bash
# Sync the archived solo-design snapshot from the research repo.
# Usage:
#   ./scripts/sync-skill.sh
#   SOLO_DESIGN_SRC=/path/to/base-skill-local ./scripts/sync-skill.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${SOLO_DESIGN_SRC:-$ROOT/../trae-design-research/base-skill-local}"
DEST="$ROOT/skills/_archive/solo-design"

if [[ ! -d "$SRC" ]]; then
  echo "Source skill not found: $SRC" >&2
  echo "Set SOLO_DESIGN_SRC to the base-skill-local directory." >&2
  exit 1
fi

mkdir -p "$DEST"
rsync -a --delete \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude '.DS_Store' \
  "$SRC/" "$DEST/"

echo "Synced archived solo-design → $DEST"
