#!/usr/bin/env bash
# Packs build-agent (docs/dev/remote-machines.md) into one archive for the machines it runs on: the agent, the mesh code it shares with
# build, the terminal helper, the control-tools script, and its installers, at the same relative paths as in the repository (the agent
# imports ../app/lib/mesh/... and finds ../runner/windows/build-mcp.mjs and ../app/lib/pty-helper.py beside itself).
#   scripts/agent-bundle.sh [OUT_DIR]     -> OUT_DIR/build-agent.tar.gz (default dist/)
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
OUT=${1:-$ROOT/dist}
# the agent's files are listed in agent/FILES (also what build sends an agent to update it, agent/bundle-id.mjs)
FILES=($(grep -v '^#' "$ROOT/agent/FILES" | tr -d '\r') LICENSE)
for f in "${FILES[@]}"; do [[ -f $ROOT/$f ]] || { echo "agent-bundle: missing $f" >&2; exit 1; }; done
mkdir -p "$OUT"
export COPYFILE_DISABLE=1 # macOS: no AppleDouble/xattr entries for other tars to warn about
tar -C "$ROOT" -czf "$OUT/build-agent.tar.gz" --transform 's,^,build-agent/,' "${FILES[@]}" 2>/dev/null \
	|| tar -C "$ROOT" --no-xattrs -czf "$OUT/build-agent.tar.gz" -s ',^,build-agent/,' "${FILES[@]}" # bsdtar (macOS)
echo "$OUT/build-agent.tar.gz"
