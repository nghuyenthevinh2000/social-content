#!/usr/bin/env bash
set -euo pipefail

# Download music tracks or playlists from Spotify URLs or search queries via spotDL.
# Usage:
#   bash .agents/skills/video-editing/scripts/download_music.sh <OUT_DIR> <QUERY_OR_SPOTIFY_URL>...

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <OUT_DIR> <QUERY_OR_SPOTIFY_URL>..." >&2
  exit 1
fi

OUT_DIR="$1"
shift

if ! command -v spotdl >/dev/null 2>&1; then
  echo "[spotdl] Installing via uv tool..."
  uv tool install spotdl
fi

if [ ! -x "$HOME/.spotdl/deno" ] && ! command -v deno >/dev/null 2>&1; then
  echo "[spotdl] Downloading Deno runtime..."
  spotdl --download-deno
fi

mkdir -p "$OUT_DIR"
cd "$OUT_DIR"
spotdl download "$@"
