#!/usr/bin/env bash
# Packs build-agent (docs/dev/remote-machines.md) into one archive for the machines it runs on: the agent, the mesh code it shares with
# build, the terminal helper, the control-tools script, and its installers, at the same relative paths as in the repository (the agent
# imports ../app/lib/mesh/... and finds ../runner/windows/build-mcp.mjs and ../app/lib/pty-helper.py beside itself).
#   scripts/agent-bundle.sh [OUT_DIR]     -> OUT_DIR/build-agent.tar.gz (default dist/)
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
OUT=${1:-$ROOT/dist}
FILES=(
	agent/agent.mjs agent/build-agent.mjs agent/claude-proc.mjs agent/handlers.mjs agent/pty.mjs agent/install.sh agent/install.ps1
	app/lib/mesh/channel.mjs app/lib/mesh/keys.mjs app/lib/mesh/mux.mjs app/lib/mesh/relay-client.mjs app/lib/mesh/ws.mjs
	app/lib/wsbridge.mjs app/lib/pty-helper.py runner/windows/build-mcp.mjs LICENSE
)
for f in "${FILES[@]}"; do [[ -f $ROOT/$f ]] || { echo "agent-bundle: missing $f" >&2; exit 1; }; done
mkdir -p "$OUT"
export COPYFILE_DISABLE=1 # macOS: no AppleDouble/xattr entries for other tars to warn about
tar -C "$ROOT" -czf "$OUT/build-agent.tar.gz" --transform 's,^,build-agent/,' "${FILES[@]}" 2>/dev/null \
	|| tar -C "$ROOT" --no-xattrs -czf "$OUT/build-agent.tar.gz" -s ',^,build-agent/,' "${FILES[@]}" # bsdtar (macOS)
echo "$OUT/build-agent.tar.gz"
