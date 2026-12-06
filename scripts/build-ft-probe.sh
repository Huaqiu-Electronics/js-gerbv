#!/usr/bin/env bash
# Optional FreeType glyph-outline helper for Altium TTF hinting (AD silk).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cc "$ROOT/scripts/ft-glyph-outline.c" $(pkg-config --cflags --libs freetype2) \
  -o "$ROOT/scripts/ft-glyph-outline"
echo "ok $ROOT/scripts/ft-glyph-outline"
