#!/usr/bin/env bash
# The Docker part of the release gate: install a tree with its own install.sh (built from source, sandboxed, local access) and check that
# the stack works. Run by scripts/pkg-check.sh on the export (the maintainer's release pipeline), and by the public repo's release-gate workflow on its checkout
# (.github/workflows/gate.yml, GitHub-hosted Ubuntu): the same checks in both places (2026-12-18).
#
#   app/test/docker-smoke.sh DIR [--port 3975] [--project buildpkgcheck] [--out LOGDIR]
#
# Checks: page, /api/site, /api/me's site, claude --version, the SDK handshake, voice /health and a voice round trip (voice-svc/roundtrip.py),
# /api/voice/state, a cmd job saved and run, the control socket, build-wake, the memory cap, a virtual desktop (start, screenshot, Firefox
# page on it, the Desktop view's noVNC, a stop that leaves nothing), remote_connect to a VNC server inside the container, and install.sh
# again on the running stack (waits for idle, lifts its hold). The stack is left up: the caller takes it down (docker compose down -v in DIR).
# Needs docker compose, curl, python3, node, and Playwright with its headless Chromium (PLAYWRIGHT_DIR, default app/node_modules).
# Prints one line "PASS docker (...)" or "FAIL docker <why>"; exit code 0 only on PASS.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
DIR= P=3975 PROJ=buildpkgcheck OUT=
while (($#)); do case $1 in --port) P=${2:?}; shift 2 ;; --project) PROJ=${2:?}; shift 2 ;; --out) OUT=${2:?}; shift 2 ;; -*) echo "docker-smoke: unknown option $1" >&2; exit 2 ;; *) DIR=$1; shift ;; esac; done
[[ -n $DIR && -x $DIR/install.sh ]] || { echo "FAIL docker no install.sh in ${DIR:-(no DIR given)}"; exit 1; }
DIR=$(cd "$DIR" && pwd); [[ -n $OUT ]] || OUT=$(mktemp -d /tmp/docker-smoke-XXXX); mkdir -p "$OUT"
PW=${PLAYWRIGHT_DIR:-$HERE/app/node_modules}
DENV=(env -i HOME="$HOME" PATH="$PATH" USER="${USER:-$(id -un)}" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-}" LANG=C.UTF-8 COMPOSE_PROJECT_NAME=$PROJ)
RC=1
pass() { echo "PASS $*"; RC=0; }
fail() { echo "FAIL docker $*"; RC=1; }
if docker network ls --format '{{.Name}}' | grep -v "^${PROJ}_" | xargs -r docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' 2>/dev/null | grep -q '^172.29.88.0/24$'; then
	fail "another stack holds 172.29.88.0/24 (a test stack left up?)"
elif (cd "$DIR" && "${DENV[@]}" ./install.sh --yes --build --port $P --name Tester --history none) >"$OUT/docker.log" 2>&1 < /dev/null; then
	B=http://localhost:$P H=(-H 'content-type: application/json' -H "Origin: http://localhost:$P")
	why=()
	[[ $(curl -s -o /dev/null -w '%{http_code}' $B/) == 200 ]] || why+=("page")
	curl -s $B/api/site | grep -q '"userName":"Tester"' || why+=("api/site")
	curl -s $B/api/me | grep -q '"site":{' || why+=("api/me site")
	(cd "$DIR" && "${DENV[@]}" docker compose exec -T build claude --version >/dev/null 2>&1) || why+=("claude in container")
	(cd "$DIR" && "${DENV[@]}" docker compose exec -T build node tools/sdk-handshake.mjs >/dev/null 2>&1) || why+=("SDK handshake in container")
	# a fresh voice container downloads its models first (a few hundred MB): give it up to 5 minutes
	for _ in $(seq 1 100); do (cd "$DIR" && "${DENV[@]}" docker compose exec -T build curl -sf http://voice:8110/health >/dev/null 2>&1) && break; sleep 3; done
	(cd "$DIR" && "${DENV[@]}" docker compose exec -T build curl -sf http://voice:8110/health >/dev/null 2>&1) || why+=("voice service")
	# voice round trip in the voice container (voice-svc/roundtrip.py): Pocket /tts makes a WAV, /stt (Parakeet) must read the sentence
	# back, /turn (Smart Turn) must score its end as finished, /tts/stream must stream; then the app sees the engines and their version
	if (cd "$DIR" && "${DENV[@]}" docker compose exec -T voice python3 roundtrip.py http://127.0.0.1:8110) >"$OUT/voice.json" 2>&1; then
		VOICE_RT=$(python3 -c 'import json,sys; d=json.loads(open(sys.argv[1]).read().strip().splitlines()[-1]); print("voice {audio_s} s in {tts_ms} ms, stt {stt_ms} ms, turn {turn} in {turn_ms} ms, stream first {stream_first_ms} ms".format(**d))' "$OUT/voice.json" 2>/dev/null)
	else why+=("voice round trip: $(tail -c 200 "$OUT/voice.json")"); fi
	curl -s "${H[@]}" $B/api/voice/state | grep -q '"engines":true' || why+=("api/voice/state engines")
	curl -s "${H[@]}" $B/api/voice/state | grep -q '"service":{"version":' || why+=("api/voice/state voice version")
	curl -s "${H[@]}" -X POST -d '{"toml":"type = \"cmd\"\ncommand = \"echo pkg-check-ok\"\ncwd = \"/tmp\"\nnotify = \"never\"\n"}' $B/api/jobs/pkgcheck/save | grep -q '"ok":true' || why+=("job save")
	curl -s "${H[@]}" -X POST -d '{}' $B/api/jobs/pkgcheck/run >/dev/null
	for _ in $(seq 1 30); do curl -s $B/api/jobs/pkgcheck | grep -q '"summary":"pkg-check-ok"' && break; sleep 1; done
	curl -s $B/api/jobs/pkgcheck | grep -q '"summary":"pkg-check-ok"' || why+=("job run")
	dx() { (cd "$DIR" && "${DENV[@]}" docker compose exec -T build "$@"); }
	# the control socket in the runtime tmpfs (buildctl, new_chat, the concierge, build-wake) and build-wake in the image
	dx sh -c 'curl -s --unix-socket "$BUILD_CTL_SOCKET" http://ctl/healthz' 2>/dev/null | grep -q '"ok":true' || why+=("control socket")
	dx build-wake --help >/dev/null 2>&1 || why+=("build-wake")
	# Office previews: the converter service makes a page of each kind, and is shut in (no network, nothing mounted but its socket)
	WS=$(cd "$DIR" && "${DENV[@]}" docker compose config --format json | python3 -c 'import json,sys; print(next(v["source"] for v in json.load(sys.stdin)["services"]["build"]["volumes"] if v["target"]=="/workspace"))')
	for f in doc.docx deck.pptx sheet.xlsx; do
		cp "$HERE/app/test/fixtures/office/$f" "$WS/pkgcheck-$f"
		for _ in $(seq 1 10); do oout=$(curl -s "$B/api/file?path=/workspace/pkgcheck-$f"); [[ $oout == *'"kind":"office"'* && $oout != *'"error"'* ]] && break; sleep 2; done
		[[ $oout == *'"kind":"office"'* && $oout != *'"error"'* ]] || why+=("office preview of $f: ${oout:0:200}")
		rm -f "$WS/pkgcheck-$f"
	done
	ocid=$(cd "$DIR" && "${DENV[@]}" docker compose ps -q office)
	[[ $(docker inspect -f '{{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{range .Mounts}}{{.Destination}} {{end}}' "$ocid" 2>/dev/null) == "none true /run/office " ]] || why+=("office container is not shut in")
	# the caps on the app container (every chat runs in it: no per-chat scopes in Docker)
	cid=$(cd "$DIR" && "${DENV[@]}" docker compose ps -q build)
	[[ $(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.Init}}' "$cid" 2>/dev/null) =~ ^[1-9][0-9]*\ true$ ]] || why+=("memory cap / init")
	# virtual desktops and remote_connect inside the container (no systemd there: desktops are detached process groups). Pictures
	# of what the checks saw go to $PKG_SHOTS (default $OUT/shots).
	SH=${PKG_SHOTS:-$OUT/shots}; mkdir -p "$SH"
	jq1() { python3 -c "import sys,json; d=json.load(sys.stdin)
for k in sys.argv[1].split('.'): d=d.get(k) if isinstance(d,dict) else None
print('' if d is None else d)" "$1"; }
	# the colour of one pixel of a picture on stdin ("r g b"), decoded by the container's own ffmpeg
	px() { dx ffmpeg -loglevel error -i pipe:0 -vf "crop=1:1:$1:$2" -f rawvideo -pix_fmt rgb24 - 2>/dev/null | od -An -tu1 | tr -s ' ' | sed 's/^ //'; }
	near() { python3 -c "import sys; a=list(map(int,sys.argv[1].split())); b=list(map(int,sys.argv[2:5])); sys.exit(0 if len(a)==3 and all(abs(x-y)<=int(sys.argv[5]) for x,y in zip(a,b)) else 1)" "$@"; }
	curl -s $B/api/desktop | grep -q '"ok":true' || why+=("desktop: /api/desktop not available")
	dout=$(curl -s "${H[@]}" -X POST -d '{"label":"pkg-check","width":1024,"height":700}' $B/api/desktop); did=$(echo "$dout" | jq1 desktop.id)
	cid2=$(cd "$DIR" && "${DENV[@]}" docker compose ps -q build)
	if [[ -z $did ]]; then why+=("desktop: start failed ${dout:0:120}")
	else
		curl -s "$B/api/desktop/$did/shot?w=1024" -o "$SH/desktop-blank.jpg"
		near "$(px 500 400 <"$SH/desktop-blank.jpg")" 36 38 43 24 || why+=("desktop: empty desktop is not the openbox grey")
		# Firefox opens a local page in it (as the non-root user under Docker's default seccomp: no extra settings)
		dx sh -c 'printf "<html><body style=\"background:#fc0\"><h1 style=\"font-size:90px\">pkg-check desktop</h1></body></html>" > /tmp/pkgcheck.html'
		docker exec -d "$cid2" sh -c "DISPLAY=:$did XAUTHORITY=/run/build/build-desktops/$did.xauth GDK_BACKEND=x11 MOZ_ENABLE_WAYLAND=0 exec firefox-esr --new-instance --profile \$(mktemp -d) file:///tmp/pkgcheck.html >/tmp/pkgcheck-ff.log 2>&1"
		seen=0; for _ in $(seq 1 40); do
			curl -s "$B/api/desktop/$did/shot?w=1024" -o "$SH/desktop-firefox.jpg"
			near "$(px 700 500 <"$SH/desktop-firefox.jpg")" 255 204 0 28 && { seen=1; break; }; sleep 1.5
		done
		((seen)) || why+=("desktop: Firefox page not on its screenshot")
		# the page's Desktop view connects (noVNC over the container's WebSocket) and draws
		cat >"$OUT/novnc.mjs" <<'NOVNC'
const { chromium } = await import(process.env.PW + '/playwright/index.mjs');
import { readdirSync } from 'node:fs';
const base = process.env.HOME + '/.cache/ms-playwright/', d = readdirSync(base).filter((x) => x.startsWith('chromium_headless_shell-')).sort().pop();
const exe = base + d + '/' + readdirSync(base + d).find((x) => x.startsWith('chrome-')) + '/chrome-headless-shell';
const b = await chromium.launch({ executablePath: exe });
const p = await b.newPage({ viewport: { width: 1100, height: 800 } });
await p.goto(`${process.argv[2]}/desktop/?id=${process.argv[3]}`, { waitUntil: 'load' });
await p.waitForFunction(() => { const c = document.querySelector('#screen canvas'); return c && c.width > 0 && document.querySelector('#ctl') && !document.querySelector('#ctl').hidden; }, null, { timeout: 20000 });
await p.waitForTimeout(1500);
const px = await p.evaluate(() => { const c = document.querySelector('#screen canvas'); return Array.from(c.getContext('2d').getImageData(700, 500, 1, 1).data.slice(0, 3)).join(' '); }).catch(() => '');
await p.screenshot({ path: process.argv[4] }); await b.close();
console.log(px);
NOVNC
		npx_px=$(PW="$PW" node "$OUT/novnc.mjs" "http://localhost:$P" "$did" "$SH/desktop-view.png" 2>&1 | tail -1)
		near "$npx_px" 255 204 0 28 || why+=("desktop: the Desktop view did not show the page (${npx_px:0:60})")
		curl -s "${H[@]}" -X DELETE $B/api/desktop/$did >/dev/null
		gonep=0; for _ in $(seq 1 20); do dx sh -c "! pgrep -f '[X]vnc :$did' >/dev/null && ! pgrep -f '[p]kgcheck.html' >/dev/null && [ ! -e /tmp/.X11-unix/X$did ] && [ ! -e /run/build/build-desktops/$did.sock ]" && { gonep=1; break; }; sleep 1; done
		((gonep)) || why+=("desktop: stopping it left processes or sockets behind")
	fi
	# remote_connect: a second Xvnc in the container is the "remote machine" (VNC password, red screen), reached with the VNC viewer
	dx sh -c 'echo pkg-Secret-1 | vncpasswd -f > /tmp/rvncpw && chmod 600 /tmp/rvncpw' 2>/dev/null
	docker exec -d "$cid2" sh -c 'exec Xvnc :90 -rfbport 5990 -localhost -SecurityTypes VncAuth -PasswordFile /tmp/rvncpw -geometry 800x600 -ac >/tmp/rvnc.log 2>&1'
	for _ in $(seq 1 20); do dx sh -c 'DISPLAY=:90 xsetroot -solid "#d01010"' 2>/dev/null && break; sleep 0.5; done
	curl -s "${H[@]}" -X POST -d '{"name":"pkgvnc","protocol":"vnc","address":"127.0.0.1","port":5990,"password":"pkg-Secret-1"}' $B/api/remote | grep -q '"login":"saved"' || why+=("remote: host not saved")
	rout=$(curl -s "${H[@]}" -X POST -d '{}' $B/api/remote/pkgvnc/connect); rid=$(echo "$rout" | jq1 desktop.id)
	if [[ -z $rid ]]; then why+=("remote: connect failed ${rout:0:160}")
	else
		rok=0; for _ in $(seq 1 20); do
			curl -s "$B/api/desktop/$rid/shot?w=800" -o "$SH/remote-vnc.jpg"
			near "$(px 400 300 <"$SH/remote-vnc.jpg")" 208 16 16 30 && { rok=1; break; }; sleep 1.5
		done
		((rok)) || why+=("remote: the VNC viewer did not show the remote screen")
		curl -s "${H[@]}" -X DELETE $B/api/desktop/$rid >/dev/null
	fi
	curl -s "${H[@]}" -X DELETE "$B/api/remote/pkgvnc?forget=1" >/dev/null
	dx sh -c 'pkill -f "Xvnc :90"; rm -f /tmp/rvncpw' >/dev/null 2>&1
	# an update on a running stack waits for idle chats (install.sh's restart hold), comes back healthy and lifts the hold
	# (BUILD_PIDS_LIMIT differs from .env, so compose really recreates the container: the hold must survive that and be lifted by the new server)
	if (cd "$DIR" && "${DENV[@]}" BUILD_PIDS_LIMIT=4095 ./install.sh --yes --build --port $P --name Tester --history none --wait 2) >"$OUT/docker-update.log" 2>&1 < /dev/null; then
		grep -q 'waiting until no chat or job is busy' "$OUT/docker-update.log" || why+=("update did not wait")
		[[ $(cd "$DIR" && "${DENV[@]}" docker compose ps -q build) != "$cid" ]] || why+=("update did not recreate the container")
		dx sh -c 'test ! -e "$DATA_DIR/restart-pending.json"' || why+=("restart hold left behind")
	else why+=("update (install.sh again) failed"); fi
	((${#why[@]})) && fail "smoke: ${why[*]}" || pass "docker (${VOICE_RT:-voice}; install, page, settings, claude, voice, job, control socket, office previews, caps, desktops + Firefox + Desktop view + remote VNC, update waits)"
else fail "install.sh failed: $(grep -iE 'error|fail|denied' "$OUT/docker.log" | tail -3 | tr '\n' ' ')"; fi
exit $RC
