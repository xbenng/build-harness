#!/usr/bin/env bash
# A throwaway build instance in one command, and its cleanup in another (see docs/dev/setup-and-testing.md in the public repo).
#
#   eval "$(app/test/instance.sh start [VAR=value ...])"   # sets BASE, D, PORT; waits until /healthz answers
#   node app/test/e2e-whatever.mjs "$BASE"
#   app/test/instance.sh stop "$D"                         # stops it, removes its transcripts and $D
#
# It runs the server.mjs next to this script (so a worktree tests its own code), with the live service's
# env (HOST, TRUSTED_PROXY, ALLOW_IPS, ORIGINS, PUSH_SUBJECT, BUILD_LIVE, WALL_POWER_* so it never polls a real power meter, and the remote access
# settings REMOTE_*, ALLOWED_HOSTS, BUILD_IN_DOCKER so it never opens the live remote port) scrubbed, its own control socket, no pushes,
# rules-only triage, jobs in dry-run and Haiku as the default model. Extra VAR=value words override any of
# that (e.g. PROJECTS_DIR=$X, VOICE_CWD=..., BOARD_TRIAGE=model). TEST_PORT picks the port, else a free
# one in 3900-3959 (an inherited PORT is ignored: inside a build chat it is the running service's port). The server's output is in $D/server.log.
# A fresh worktree has no app/node_modules: start links the main checkout's, so `node --test` works too.
set -euo pipefail
APP=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

deps() {
	[[ -e $APP/node_modules ]] && return 0
	local main; main=$(cd "$APP" && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 0
	main=$(dirname "$main")/app/node_modules
	if [[ -d $main && $main != "$APP/node_modules" ]]; then ln -s "$main" "$APP/node_modules"; echo "linked $APP/node_modules -> $main" >&2; fi
}

free_port() {
	local off=$(( RANDOM % 60 )) i   # a random start, so a burst of starts (and their retries) spreads out
	for i in $(seq 0 59); do   # 3900-3959: concierge.test uses the 3970s, build-ctl.test the 3990s
		p=$(( 3900 + (off + i) % 60 ))
		(exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null || { echo "$p"; return; }
	done
	echo "no free port in 3900-3959" >&2; return 1
}

case ${1:-} in
start)
	shift; deps
	if [[ -z ${TEST_PORT:-} && -z ${INSTANCE_TRY:-} ]]; then   # lost a race for a free port: try again on the next one
		for try in 1 2 3 4 5; do INSTANCE_TRY=$try "$0" start "$@" && exit 0; done; exit 1
	fi
	port=${TEST_PORT:-$(free_port)}
	(exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && { echo "port $port is already in use" >&2; exit 1; }
	D=$(mktemp -d /tmp/build-test-XXXX); mkdir -p "$D/data" "$D/scratch"
	# projects folder: the one holding this checkout (its git common dir's parent's parent), else $HOME; PROJECTS_DIR=... overrides
	projects=$(git -C "$APP" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) && projects=$(dirname "$(dirname "$projects")") || projects=$HOME
	drop=(-u HOST -u TRUSTED_PROXY -u ALLOW_IPS -u ORIGINS -u PUSH_SUBJECT -u BUILD_PROGRESS -u BUILD_LIVE -u WALL_POWER_URL -u WALL_POWER_ENTITY -u WALL_POWER_TOKEN_FILE -u REMOTE_PORT -u REMOTE_URLS -u REMOTE_ALLOW -u REMOTE_TRUSTED_PROXY -u ALLOWED_HOSTS -u BUILD_IN_DOCKER -u BUILD_REMOTE_PORT)
	for v in $(compgen -e); do [[ $v == CLAUDE_CODE_* ]] && drop+=(-u "$v"); done   # this session's ids and sockets
	# the live unit's job settings (a chat shell inherits them): JOBS_DIR is the REAL jobs folder and JOBS_CLOCK=systemd the real units
	for v in $(compgen -e); do [[ $v == JOBS_* || $v == CJOB_* || $v == NAS_PROBE ]] && drop+=(-u "$v"); done
	env "${drop[@]}" \
		PORT="$port" HOST=127.0.0.1 DATA_DIR="$D/data" SCRATCH_DIR="$D/scratch" PROJECTS_DIR="$projects" \
		RESTRICT_CWD="$D" DEFAULT_MODEL=claude-haiku-4-5-20251001 ACCOUNTS="personal:,work:$HOME/.claude-work" \
		BUILD_TEST_INSTANCE="$D" BUILD_CTL_SOCKET="$D/ctl.sock" BOARD_TRIAGE=rules BOARD_NOTIFY=0 THOUGHT_CONCIERGE=0 VOICE_NOTIFY=0 SHARE_NOTIFY=0 RECAP_NOTIFY=0 PAIR_NOTIFY=0 RELEASE_NOTES_NOTIFY=0 STATE_NOTIFY=0 JOBS_DRYRUN=1 \
		"$@" setsid node "$APP/server.mjs" >"$D/server.log" 2>&1 </dev/null &
	pid=$!; echo "$pid" >"$D/pid"; echo "$port" >"$D/port"
	# Up = THIS server logged its listen line (another start racing for the same port would also answer /healthz) and still runs.
	for _ in $(seq 200); do
		kill -0 "$pid" 2>/dev/null || break
		if grep -q "^build on 127.0.0.1:$port " "$D/server.log" && curl -sf -o /dev/null "http://127.0.0.1:$port/healthz" && kill -0 "$pid" 2>/dev/null; then
			printf 'BASE=http://127.0.0.1:%s\nD=%s\nPORT=%s\n' "$port" "$D" "$port"; exit 0
		fi
		sleep 0.05
	done
	echo "build test instance did not come up (port $port); last lines of its log:" >&2; tail -20 "$D/server.log" >&2
	kill -- "-$pid" 2>/dev/null || true; rm -rf "$D"; exit 1
	;;
stop)
	D=${2:?usage: instance.sh stop <dir printed by start>}
	D=$(realpath -e "$D" 2>/dev/null) || { echo "no such dir: $2" >&2; exit 2; }
	[[ $D =~ ^/tmp/build-test-[A-Za-z0-9]+$ ]] || { echo "refusing $D: not a test instance dir" >&2; exit 2; }
	pid=$(cat "$D/pid" 2>/dev/null || true)
	# only if that pid is still this instance's server (it runs in its own session, so its group is it and its claudes)
	if [[ $pid =~ ^[0-9]+$ ]] && { tr '\0' '\n' <"/proc/$pid/environ"; } 2>/dev/null | grep -qx "BUILD_TEST_INSTANCE=$D"; then
		kill -- "-$pid" 2>/dev/null || true
		for _ in $(seq 60); do kill -0 "$pid" 2>/dev/null || break; sleep 0.05; done
		kill -9 -- "-$pid" 2>/dev/null || true
	fi
	(cd "$APP" && node test/cleanup.mjs "$D") || true
	# its virtual desktops (lib/desktop.mjs): units build-desktop-<port>-*, runtime folder build-desktops-<port>; never the live ones
	port=$(cat "$D/port" 2>/dev/null || true)
	if [[ $port =~ ^[0-9]+$ && $port != 3009 ]]; then
		systemctl --user stop "build-desktop-$port-*.service" 2>/dev/null || true
		# and their sound sinks (lib/desktop.mjs sinkUp: named like the units)
		pactl list short modules 2>/dev/null | awk -v p="sink_name=build-desktop-$port-" '$2 == "module-null-sink" && index($0, p) { print $1 }' | while read -r m; do pactl unload-module "$m" 2>/dev/null || true; done
		[[ -n ${XDG_RUNTIME_DIR:-} ]] && rm -rf -- "$XDG_RUNTIME_DIR/build-desktops-$port"
	fi
	enc=${D//[^a-zA-Z0-9]/-}   # how Claude Code names a project folder; cleanup.mjs only knows ~/.claude
	rm -rf "$HOME/.claude-work/projects/$enc" "$HOME/.claude-work/projects/$enc"-*
	rm -rf "$D"
	;;
deps) deps ;;
*) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
