#!/bin/sh
# Starts an RDP or VNC client for lib/remoteconnect.mjs, in its own unit (or a detached process in tests), with the login read
# HERE, so the password is never on a command line (ps), in a unit's properties or in a log:
#   remote-run.sh rdp|vnc CREDFILE LINE -- CLIENT ARGS...
# CREDFILE is the host's mode-600 login file, or (a login in the vault, lib/remote-vault.mjs) a FIFO the vault writes the password
# into once: the read below waits for it.
# LINE is the line holding the password (2 when line 1 is the user name). RDP: that line goes to the client's stdin
# (xfreerdp3 /from-stdin:force). VNC: TigerVNC reads VNC_PASSWORD (and VNC_USERNAME, for macOS's login) from its environment,
# which only this user can read (/proc/<pid>/environ is 0400). With RC_VIA_ID set, `tunnel forward` runs first in this same
# unit (RDP through Ben's tunnel to a machine off the LAN) and ends with the client.
set -u
proto=$1 cred=$2 line=$3
shift 3
[ "${1:-}" = -- ] && shift
case $line in 1|2) ;; *) echo "remote-run: bad line $line" >&2; exit 2 ;; esac
[ -f "$cred" ] || [ -p "$cred" ] || { echo "remote-run: the login file is missing" >&2; exit 2; }

fwd=
if [ -n "${RC_VIA_ID:-}" ]; then
	"$RC_VIA_BIN" forward "$RC_VIA_ID" "$RC_VIA_PORT" "$RC_LOCAL_PORT" &
	fwd=$!
	trap 'kill $fwd 2>/dev/null' EXIT INT TERM
	i=0
	# the forward is up once something listens on the local port (at most ~10 s)
	while [ $i -lt 50 ]; do
		if (exec 3<>"/dev/tcp/127.0.0.1/$RC_LOCAL_PORT") 2>/dev/null; then break; fi
		if command -v ss >/dev/null && ss -ltn "sport = :$RC_LOCAL_PORT" | grep -q LISTEN; then break; fi
		kill -0 $fwd 2>/dev/null || { echo "remote-run: tunnel forward ended" >&2; exit 3; }
		sleep 0.2; i=$((i + 1))
	done
fi

case $proto in
	rdp)
		# one line ending in a newline (FreeRDP fails at end of input without one); printf is the shell's builtin: no process, no argv
		pw=$(sed -n "${line}p" "$cred")
		if [ -n "$fwd" ]; then printf '%s\n' "$pw" | "$@"; exit $?; fi
		printf '%s\n' "$pw" | exec "$@" ;;
	vnc)
		if [ "$line" = 2 ]; then VNC_USERNAME=$(sed -n 1p "$cred"); export VNC_USERNAME; fi
		VNC_PASSWORD=$(sed -n "${line}p" "$cred"); export VNC_PASSWORD
		if [ -n "$fwd" ]; then "$@"; exit $?; fi
		exec "$@" ;;
	*) echo "remote-run: rdp or vnc, not $proto" >&2; exit 2 ;;
esac
