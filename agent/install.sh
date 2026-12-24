#!/usr/bin/env bash
# Installs build-agent on this Linux or macOS computer (docs/dev/remote-machines.md) from an unpacked bundle (scripts/agent-bundle.sh),
# for this user only, and starts it at login: a systemd user service on Linux, a launchd agent on macOS.
#
#   ./agent/install.sh [--relay URL --key KEY [--name NAME]] [--no-service] [--prefix DIR]
#
# --relay/--key: pair right away (build: Settings, Machines, Add a machine shows them). Without them, pair later with
# `build-agent pair ...` and start it with `build-agent run` (or re-run this with --relay/--key).
# Node: the agent needs 24.7 or newer (post-quantum keys in node:crypto). A node on PATH that new is used; otherwise the current
# Node 24 build for this platform is downloaded from nodejs.org into the agent's folder and checked against nodejs.org's SHA-256 list.
# On macOS it is always the agent's own: privacy permissions (Full Disk Access, Screen Recording) belong to one signed program at one
# path, and Homebrew's node is another program after every upgrade, so they would lapse without a word.
# Run again without --relay/--key (from a bundle, or ~/.local/share/build-agent/app/agent/install.sh) it keeps the pairing.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PREFIX=$HOME/.local/share/build-agent
BIN_DIR=$HOME/.local/bin
RELAY= KEY= NAME= SERVICE=1
die() { echo "install: $*" >&2; exit 1; }
while (($#)); do
	case $1 in
		--relay) RELAY=${2:?}; shift 2 ;;
		--key) KEY=${2:?}; shift 2 ;;
		--name) NAME=${2:?}; shift 2 ;;
		--no-service) SERVICE=0; shift ;;
		--prefix) PREFIX=${2:?}; shift 2 ;;
		-h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
		*) die "unknown option $1" ;;
	esac
done
[[ -f $HERE/agent/build-agent.mjs ]] || die "run this from an unpacked build-agent bundle"
[[ -n $RELAY && -z $KEY || -z $RELAY && -n $KEY ]] && die "--relay and --key go together"

node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>24||(a===24&&b>=7)?0:1)' 2>/dev/null; }
NODE= MAC=0; [[ $(uname -s) == Darwin ]] && MAC=1
if ((!MAC)) && command -v node >/dev/null && node_ok "$(command -v node)"; then NODE=$(command -v node)
elif [[ -x $PREFIX/node/bin/node ]] && node_ok "$PREFIX/node/bin/node"; then NODE=$PREFIX/node/bin/node
else
	case "$(uname -s)-$(uname -m)" in
		Linux-x86_64) PLAT=linux-x64 ;; Linux-aarch64|Linux-arm64) PLAT=linux-arm64 ;;
		Darwin-x86_64) PLAT=darwin-x64 ;; Darwin-arm64) PLAT=darwin-arm64 ;; *) die "no Node build for $(uname -sm): install Node 24.7+ yourself" ;;
	esac
	BASE=https://nodejs.org/dist/latest-v24.x
	TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
	echo "Downloading Node 24 for $PLAT from nodejs.org..."
	curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
	FILE=$(grep -oE "node-v[0-9.]+-$PLAT\.tar\.gz" "$TMP/SHASUMS256.txt" | head -1) || die "no $PLAT build listed"
	curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
	WANT=$(grep " $FILE\$" "$TMP/SHASUMS256.txt" | cut -d' ' -f1)
	GOT=$( (command -v sha256sum >/dev/null && sha256sum "$TMP/$FILE" || shasum -a 256 "$TMP/$FILE") | cut -d' ' -f1)
	[[ $WANT == "$GOT" ]] || die "the Node download does not match nodejs.org's checksum"
	rm -rf "$PREFIX/node"; mkdir -p "$PREFIX/node"
	tar -xzf "$TMP/$FILE" -C "$PREFIX/node" --strip-components 1
	NODE=$PREFIX/node/bin/node
	node_ok "$NODE" || die "the downloaded Node is older than 24.7"
fi
echo "Node: $NODE ($("$NODE" --version))"

# the agent's files, replaced as a whole (its state is elsewhere: ~/.config/build-agent or ~/Library/Application Support/build-agent)
mkdir -p "$PREFIX/app"
# (run from the install itself, they are in place already)
[[ $HERE == "$(cd "$PREFIX/app" && pwd)" ]] || for d in agent app runner tools; do rm -rf "$PREFIX/app/$d"; cp -R "$HERE/$d" "$PREFIX/app/$d"; done
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/build-agent" <<EOF
#!/bin/sh
exec "$NODE" "$PREFIX/app/agent/build-agent.mjs" "\$@"
EOF
chmod 755 "$BIN_DIR/build-agent"
echo "Installed: $BIN_DIR/build-agent"
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) echo "Note: $BIN_DIR is not on PATH; add it, or call it by its full path." ;; esac

if [[ -n $RELAY ]]; then "$BIN_DIR/build-agent" pair --relay "$RELAY" --key "$KEY" ${NAME:+--name "$NAME"}; fi

if ((SERVICE)); then
	if ((MAC)); then
		PLIST=$HOME/Library/LaunchAgents/dev.build.agent.plist
		mkdir -p "$(dirname "$PLIST")" "$HOME/Library/Logs"
		cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
	<key>Label</key><string>dev.build.agent</string>
	<key>ProgramArguments</key><array><string>$NODE</string><string>$PREFIX/app/agent/build-agent.mjs</string><string>run</string></array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
	<key>StandardOutPath</key><string>$HOME/Library/Logs/build-agent.log</string>
	<key>StandardErrorPath</key><string>$HOME/Library/Logs/build-agent.log</string>
</dict></plist>
EOF
		# In a session of its own: run from a chat on this Mac, this script ends with the old agent, and the new one must still start.
		# bootstrap fails while launchd is still putting the old one away, so it is tried for 30 s.
		rm -f "$PREFIX/.restarted"
		"$NODE" -e 'require("child_process").spawn("/bin/sh", ["-c", process.argv[1], "sh", ...process.argv.slice(2)], { detached: true, stdio: "ignore" }).unref()' \
			'launchctl bootout "$1/dev.build.agent"; i=0; while [ $i -lt 30 ]; do launchctl bootstrap "$1" "$2" && { : > "$3"; exit 0; }; i=$((i+1)); sleep 1; done; exit 1' \
			"gui/$(id -u)" "$PLIST" "$PREFIX/.restarted"
		for _ in $(seq 35); do [[ -f $PREFIX/.restarted ]] && break; sleep 1; done
		[[ -f $PREFIX/.restarted ]] || die "launchd did not start the agent; try: launchctl bootstrap gui/$(id -u) $PLIST"
		rm -f "$PREFIX/.restarted"
		echo "Started at login (launchd: dev.build.agent); log: ~/Library/Logs/build-agent.log"
		cat <<EOF

Desktop, Documents, Downloads, iCloud Drive and network volumes: macOS asks on this Mac's screen before the agent or a chat here may
open them, and whatever asked waits until someone answers. Settle it once, either way:
  - "Don't Allow" on the prompts: those folders stay closed to build, and it is told so at once.
  - Full Disk Access, if chats here should work in them: System Settings > Privacy & Security > Full Disk Access > + > Cmd-Shift-G >
      $NODE
    then: launchctl kickstart -k gui/$(id -u)/dev.build.agent
    It lets the agent and every chat on this Mac read all your files, Mail and Messages included.
EOF
	elif [[ ! -d /run/systemd/system ]] || ! systemctl --user show-environment >/dev/null 2>&1; then # not booted with systemd (sd_booted), or no user manager; a container's stand-in systemctl may still exit 0
		# no systemd user manager (a container, a devcontainer, WSL without systemd): `build-agent service` supervises and restarts
		# the agent itself (after an error or an update) and logs to agent.log in its state folder; started now, detached. Nothing
		# starts it again after the container or machine restarts: that is printed for the person to add where it fits.
		STATE_DIR=${BUILD_AGENT_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/build-agent}
		pkill -f "$PREFIX/app/agent/build-agent.mjs" 2>/dev/null || true # an older one of this install (exact path: nothing else)
		if "$BIN_DIR/build-agent" status >/dev/null 2>&1; then
			nohup "$NODE" "$PREFIX/app/agent/build-agent.mjs" service >/dev/null 2>&1 &
			echo "Started (no systemd here, so build-agent supervises itself); log: $STATE_DIR/agent.log"
		else echo "Installed; pair this machine (build-agent pair ...), then start it: nohup build-agent service >/dev/null 2>&1 &"; fi
		echo "It does not start by itself after a restart of this machine or container. To make it, run this at start-up:"
		echo "  nohup $BIN_DIR/build-agent service >/dev/null 2>&1 &"
		echo "(a devcontainer: put that in \"postStartCommand\" in devcontainer.json; elsewhere: your shell profile or cron @reboot)"
	else
		UNIT=$HOME/.config/systemd/user/build-agent.service
		mkdir -p "$(dirname "$UNIT")"
		cat > "$UNIT" <<EOF
[Unit]
Description=build-agent: runs build's chats on this computer
After=network-online.target

[Service]
ExecStart=$NODE $PREFIX/app/agent/build-agent.mjs run
Restart=on-failure
RestartSec=5
# a machine removed from its build server exits 0, so it stays stopped

[Install]
WantedBy=default.target
EOF
		systemctl --user daemon-reload
		systemctl --user enable build-agent >/dev/null
		if "$BIN_DIR/build-agent" status >/dev/null 2>&1; then systemctl --user restart build-agent; echo "Started (systemd --user build-agent); log: journalctl --user -u build-agent"
		else echo "Installed the service; it starts once this machine is paired (build-agent pair ..., then: systemctl --user start build-agent)."; fi
		loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q yes || echo "Tip: loginctl enable-linger $USER keeps it running when you are logged out."
	fi
fi
