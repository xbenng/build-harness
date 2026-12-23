#!/usr/bin/env bash
# build installer: writes .env, prepares folders, gets the images and starts the stack.
#
#   ./install.sh [options]
#
#   --mode sandboxed|host  sandboxed (default): Claude runs inside the container and sees only the mounted projects folder.
#                          host: everything runs in Docker except claude, which a small runner starts on this machine
#                          (full access as your user, like a terminal). Needs systemd --user and python3.
#   --access local|caddy|proxy|lan
#                          local (default): only this machine's browser, http://localhost:PORT.
#                          lan: local, plus a phone or computer on your network through Caddy with its own certificate. Listens
#                          on every interface (or only on --bind ADDR); the certificate and the pairing QR codes use this
#                          machine's names (its DNS name, NAME.local) and its current address. Refuses a public address
#                          unless --bind is given. Every device must be paired first
#                          (Settings -> Phones and other devices); the pairing page offers the certificate.
#                          caddy: the bundled Caddy gets a TLS certificate for --domain (ports 80/443 must reach it).
#                          proxy: your own reverse proxy on this machine forwards to 127.0.0.1:PORT.
#   --domain NAME          hostname for --access caddy/proxy (build.example.com)
#   --allow LIST           client IPs/CIDRs allowed through a proxy (e.g. 192.168.1.0/24,100.64.0.0/10)
#   --bind ADDR            publish build's login-only remote port (3011) only on this machine's address ADDR (its LAN or VPN address),
#                          or 0.0.0.0 for every interface (the --access lan default), so a phone can reach it. Port 3009 stays on
#                          127.0.0.1 whatever this says. Without --access lan the remote port is plain http: fine on a network you
#                          trust, not on public Wi-Fi. Applies to a kept .env too. --bind 127.0.0.1 turns remote access off again.
#   --tailscale            also reach build from anywhere on your tailnet: a Tailscale sidecar joins it (you approve it once in the
#                          browser) and serves https://<name>.<tailnet>.ts.net with a real certificate. Free for PERSONAL use only.
#                          Needs MagicDNS and HTTPS certificates on in the tailnet's admin console. Devices still pair.
#                          --no-tailscale removes it. --tailscale-name NAME: its machine name (default build-<this machine's name>).
#   --cloudflare           also reach build from the internet through a Cloudflare Tunnel behind a Cloudflare Access login (free for
#                          business use). Needs --cloudflare-host NAME, --cloudflare-team TEAM, --cloudflare-aud TAG and the tunnel
#                          token (asked for, or TUNNEL_TOKEN in the environment; kept in tunnel.env, which only the tunnel container
#                          reads); the dashboard steps are printed when something is missing. build refuses anything through the tunnel that Access did not sign. Devices still pair.
#                          --no-cloudflare removes it.
#   --lan-host HOST        --access lan: one more name for the certificate and the QR codes, listed first (kept for later runs), or the
#                          address to use this time (--lan-host none forgets the name). With --bind ADDR: the one name or address the phone opens.
#   --projects DIR         folder chats may work in (default: ./workspace sandboxed, ~/projects host)
#   --data DIR             host mode: where build keeps its state (default ~/.local/state/build)
#   --name NAME            your name, as prompts refer to you (default "the user")
#   --history shared|none  sandboxed mode: share this computer's Claude Code chats (~/.claude/projects) with build, both ways
#                          (asked when that folder exists; default shared). Not for Windows paths. See compose.history.yaml.
#   --port N               host port on 127.0.0.1 (default 3009)
#   --build                build the images here instead of pulling them from GHCR
#   --owner OWNER          GHCR owner to pull from (default: the one in .env.example)
#   --tag TAG              image tag (default latest; the release bundle sets its own version)
#   --channel stable|edge  update channel written to .env as UPDATE_CHANNEL (default stable). When this script is run on its own
#                          (curl ... | bash), it first downloads the matching release bundle: stable = the latest release, edge = the
#                          newest release including the pre-releases; --version V picks one release; --dir DIR is where it unpacks
#                          (default ~/build). Running it again from there is an update.
#   --local-images         use the images already on this machine: no pull, no build
#   --yes                  don't ask; use options and defaults
#   --insecure-no-verify   one-line install only: skip checking the release's signature (needed when openssl is missing; releases made before
#                          signing began have none). Not recommended: the checksum then only shows the download is intact, not who made it.
#   --force                overwrite an existing .env (a backup is kept as .env.bak.<time>)
#   --dry-run              print what would happen; change nothing
#   --now                  an update: don't wait for running chats (they are cut short)
#   --wait MIN             an update: wait at most MIN minutes for running chats and jobs to finish (default 45), then give up
set -euo pipefail
# ---------- one-line install: when this file is not inside a release bundle (curl ... | bash), fetch the bundle and run its install.sh ----------
# Everything is in one function, called on one line, and ends with exec: when bash reads the script from a pipe it never reads past it.
# BUILD_RELEASE_BASE / BUILD_RELEASE_RAW override the download addresses (tests, mirrors).
# Releases are signed (ECDSA P-256 / SHA-256, scripts/release.sh): releases.json and build-<v>.tar.gz.sha256 each have a .sig next to them, checked here
# with openssl against the public keys below (release-keys/ in the repo has the same PEMs and keys.json their roles; a test keeps them in step). Each key's
# file name carries its roles (key-N.edge.stable.pem): the stable channel takes a version only from stable.json signed by a stable key (version and the
# bundle's sha256), or from releases.json while a stable key signs it. BUILD_RELEASE_PUBKEY (a PEM file, both roles; or a folder of key-N.<roles>.pem) replaces them for a test, and only
# when an address is overridden, so it cannot weaken a real install.
bootstrap() {
	local base=${BUILD_RELEASE_BASE:-https://github.com/xbenng/build-harness/releases} raw=${BUILD_RELEASE_RAW:-https://raw.githubusercontent.com/xbenng/build-harness/main}
	local dir=$HOME/build channel= version= a args=() n v url insecure=0 stsha= ckrole=any
	set -- "$@"
	while (($#)); do a=$1; case $a in
		--dir) dir=${2:?--dir needs a folder}; shift 2 ;; --channel) channel=${2:?}; args+=(--channel "$channel"); shift 2 ;;
		--version) version=${2:?}; shift 2 ;; --insecure-no-verify) insecure=1; shift ;; *) args+=("$a"); shift ;; esac; done
	# no --channel: an existing install keeps the channel in its .env, a new one is stable (the installer's own default)
	[[ -n $channel || ! -f $dir/.env ]] || channel=$(sed -n 's/^UPDATE_CHANNEL=//p' "$dir/.env" | tail -1)
	channel=${channel:-stable}
	[[ $channel == stable || $channel == edge ]] || { echo "install: --channel must be stable or edge" >&2; exit 1; }
	# HTTPS only, unless an address was overridden on purpose (a test's local site, a mirror)
	local tls=(--proto '=https' --tlsv1.2); [[ -z ${BUILD_RELEASE_BASE:-}${BUILD_RELEASE_RAW:-} ]] || tls=()
	fetch() { if command -v curl >/dev/null; then curl ${tls[@]+"${tls[@]}"} -fsSL "$1"; elif command -v wget >/dev/null; then wget -qO- "$1"; else echo "install: curl or wget is needed" >&2; return 1; fi; }
	command -v tar >/dev/null || { echo "install: tar is needed" >&2; exit 1; }
	local t; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
	# the signature check: succeeds when SIG is a valid signature of FILE by one of the trusted keys (the PEMs are written to $t first)
	if ((insecure)); then echo "install: WARNING: --insecure-no-verify: the release signature is NOT checked" >&2
	else
		command -v openssl >/dev/null || { echo "install: openssl is needed to check the release signature. Install it, or pass --insecure-no-verify to skip the check (not recommended)." >&2; exit 1; }
		if [[ -n ${BUILD_RELEASE_PUBKEY:-} && -n ${BUILD_RELEASE_BASE:-}${BUILD_RELEASE_RAW:-} ]]; then { if [[ -d $BUILD_RELEASE_PUBKEY ]]; then cp "$BUILD_RELEASE_PUBKEY"/key-*.pem "$t/"; else cp "$BUILD_RELEASE_PUBKEY" "$t/key-0.edge.stable.pem"; fi; } || { echo "install: cannot read BUILD_RELEASE_PUBKEY" >&2; exit 1; }
		else
			cat >"$t/key-1.edge.stable.pem" <<'PEM'
# key 89d9d4a31937a1f0 (release-2026)
-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEK5G2O3CE+cH/FpmUSR4Myr0ZvK57
psVBp22JIzVKSjNJu6EXebNJpTSIInwh75FKG5rEZHUcjoWf1Luj1USF5A==
-----END PUBLIC KEY-----
PEM
		fi
	fi
	verify_sig() { # verify_sig FILE SIG [ROLE]: ROLE stable = only keys whose file name says .stable.
		local k; ((insecure)) && return 0
		[[ -s $2 ]] || return 1
		for k in "$t"/key-*.pem; do [[ ${3:-any} == any || ${k##*/} == *".$3."* ]] || continue; openssl dgst -sha256 -verify "$k" -signature "$2" "$1" >/dev/null 2>&1 </dev/null && return 0; done
		return 1
	}
	if [[ -z $version ]]; then
		# releases.json and stable.json are written pretty-printed by release-lib.mjs (one "key": "value" per line), which this reads without jq
		jv() { sed -n "s/^ *\"$1\": *\"\([^\"]*\)\".*/\1/p" "$2" | head -1; }
		# stable: a stable key's stable.json first (it names the bundle's sha256; it needs nothing the edge key signed, so revoking that key
		# does not stop stable), else releases.json when a stable key signed it
		if [[ $channel == stable ]] && ((insecure == 0)); then
			fetch "$raw/stable.json" >"$t/stable.json" 2>/dev/null || : >"$t/stable.json"
			fetch "$raw/stable.json.sig" >"$t/stable.json.sig" 2>/dev/null || : >"$t/stable.json.sig"
			if [[ -s $t/stable.json ]] && verify_sig "$t/stable.json" "$t/stable.json.sig" stable; then
				local exp iso='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$'
				version=$(jv version "$t/stable.json"); stsha=$(jv sha256 "$t/stable.json"); exp=$(jv expires "$t/stable.json")
				[[ $(jv channel "$t/stable.json") == stable && $stsha =~ ^[0-9a-f]{64}$ && $(jv bundle "$t/stable.json") == "build-$version.tar.gz" && $exp =~ $iso && $(jv issued "$t/stable.json") =~ $iso ]] || { echo "install: stable.json is signed but not readable: not installing from it" >&2; exit 1; }
				[[ $(date -u +%Y-%m-%dT%H:%M:%S) < "${exp:0:19}" ]] || { echo "install: the stable release statement expired on $exp: not installing from it" >&2; exit 1; }
			fi
		fi
		if [[ -z $stsha ]]; then
			# one signed index on main for both channels (stable = channels.stable; releases are immutable once published, 2026-12-18)
			local iurl=$raw/releases.json
			fetch "$iurl" >"$t/releases.json" 2>/dev/null || { echo "install: could not read the release list at $iurl" >&2; exit 1; }
			# a missing signature file is as bad as a wrong one
			fetch "$iurl.sig" >"$t/releases.json.sig" 2>/dev/null || : >"$t/releases.json.sig"
			verify_sig "$t/releases.json" "$t/releases.json.sig" || { echo "install: the release list $iurl is not signed by a trusted release key: not installing from it" >&2; exit 1; }
			if [[ $channel == edge ]]; then version=$(jv edge "$t/releases.json")
			elif verify_sig "$t/releases.json" "$t/releases.json.sig" stable; then version=$(jv stable "$t/releases.json"); ckrole=stable
			else echo "install: the stable channel is not signed by a stable release key: not installing from it" >&2; exit 1; fi
		fi
		[[ -n $version ]] || { if [[ $channel == stable ]]; then echo "install: the stable channel has no release yet (try --channel edge)" >&2; else echo "install: the $channel channel has no release yet" >&2; fi; exit 1; }
	fi
	[[ $version =~ ^[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9]+$ ]] || { echo "install: odd version '$version'" >&2; exit 1; }
	n=build-$version.tar.gz; url=$base/download/v$version
	echo "install: downloading build $version ($channel) into $dir"
	fetch "$url/$n" >"$t/$n" || { echo "install: could not download $url/$n" >&2; exit 1; }
	# no checksum = no install (install.ps1 and the updater refuse the same way)
	have=$( (sha256sum "$t/$n" 2>/dev/null || shasum -a 256 "$t/$n") | cut -d' ' -f1)
	if [[ -n $stsha ]]; then
		# a stable key's statement fixed the bundle's hash itself: the download must be exactly that (no .sha256 needed)
		[[ $stsha == "$have" ]] || { echo "install: the download does not match the stable release statement" >&2; exit 1; }
	else
		fetch "$url/$n.sha256" >"$t/$n.sha256" 2>/dev/null || { echo "install: could not download $url/$n.sha256: not installing an unchecked download" >&2; exit 1; }
		want=$(cut -d' ' -f1 "$t/$n.sha256")
		fetch "$url/$n.sha256.sig" >"$t/$n.sha256.sig" 2>/dev/null || : >"$t/$n.sha256.sig"
		verify_sig "$t/$n.sha256" "$t/$n.sha256.sig" "$ckrole" || { echo "install: the checksum $url/$n.sha256 is not signed by a trusted release key (releases made before signing began have no signature; --insecure-no-verify skips this check)" >&2; exit 1; }
		[[ -n $want && $want == "$have" ]] || { echo "install: the download does not match its checksum" >&2; exit 1; }
		# the signed checksum names the file it is for: an older signed checksum replayed under this version's address is refused
		local named _h; read -r _h named _ <"$t/$n.sha256" || true; named=${named#\*}
		[[ $named == "$n" ]] || { echo "install: the checksum file is for '${named:-?}', not $n" >&2; exit 1; }
	fi
	mkdir -p "$dir" && tar -xzf "$t/$n" -C "$dir" --strip-components=1 || { echo "install: could not unpack into $dir" >&2; exit 1; }
	rm -rf "$t"; trap - EXIT   # (the exec below replaces this shell, so the trap would never run)
	# a terminal for the questions, when there is one (stdin is the script itself here)
	if (: </dev/tty) 2>/dev/null; then exec "$dir/install.sh" ${args[@]+"${args[@]}"} </dev/tty; fi
	exec "$dir/install.sh" ${args[@]+"${args[@]}"} </dev/null
}
_self=${BASH_SOURCE[0]:-}
if [[ -z $_self || ! -f $_self || ! -f $(dirname "$_self")/compose.yaml ]]; then bootstrap "$@"; fi
cd "$(dirname "${BASH_SOURCE[0]}")"
HERE=$PWD INSTALL_DIR=$(pwd -P)
REL_BASE=${BUILD_RELEASE_BASE:-https://github.com/xbenng/build-harness/releases} REL_RAW=${BUILD_RELEASE_RAW:-https://raw.githubusercontent.com/xbenng/build-harness/main}   # where the updater looks for releases (written to .env)

TS=0 TSNAME= CF=0 CFHOST= CFTEAM= CFAUD= BIND= LANHOST= MODE=sandboxed ACCESS=local DOMAIN= ALLOW= PROJECTS= DATA= NAME= PORT=3009 BUILD=0 OWNER= TAG=latest YES=0 FORCE=0 DRY=0 NOW=0 WAIT_MIN=45 HISTORY= LOCAL=0 CHANNEL=stable CHANNEL_SET=0
die() { echo "install: $*" >&2; rm -f .env.new .env.tmp; exit 1; }
say() { printf '\033[1m%s\033[0m\n' "$*"; }
run() { if ((DRY)); then echo "+ $*"; else "$@"; fi; }
usage() { sed -n '2,/^set -euo pipefail/{/^set -euo pipefail/!p}' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
while (($#)); do
	case $1 in
		--mode) MODE=${2:?}; shift 2 ;;
		--access) ACCESS=${2:?}; shift 2 ;;
		--domain) DOMAIN=${2:?}; shift 2 ;;
		--allow) ALLOW=${2:?}; shift 2 ;;
		--bind) BIND=${2:?}; shift 2 ;;
		--lan-host) LANHOST=${2:?}; shift 2 ;;
		--tailscale) TS=1; shift ;;
		--no-tailscale) TS=-1; shift ;;
		--tailscale-name) TSNAME=${2:?}; shift 2 ;;
		--cloudflare) CF=1; shift ;;
		--no-cloudflare) CF=-1; shift ;;
		--cloudflare-host) CFHOST=${2:?}; shift 2 ;;
		--cloudflare-team) CFTEAM=${2:?}; shift 2 ;;
		--cloudflare-aud) CFAUD=${2:?}; shift 2 ;;
		--projects) PROJECTS=${2:?}; shift 2 ;;
		--data) DATA=${2:?}; shift 2 ;;
		--name) NAME=${2:?}; shift 2 ;;
		--history) HISTORY=${2:?}; [[ $HISTORY == shared || $HISTORY == none ]] || die "--history must be shared or none"; shift 2 ;;
		--port) PORT=${2:?}; shift 2 ;;
		--build) BUILD=1; shift ;;
		--owner) OWNER=${2:?}; shift 2 ;;
		--tag) TAG=${2:?}; shift 2 ;;
		--channel) CHANNEL_SET=1; CHANNEL=${2:?}; [[ $CHANNEL == stable || $CHANNEL == edge ]] || die "--channel must be stable or edge"; shift 2 ;;
		--local-images) LOCAL=1; shift ;;
		--yes|-y) YES=1; shift ;;
		--force) FORCE=1; shift ;;
		--dry-run) DRY=1; shift ;;
		--now) NOW=1; shift ;;
		--wait) WAIT_MIN=${2:?}; [[ $WAIT_MIN =~ ^[0-9]+$ ]] || die "--wait takes whole minutes"; shift 2 ;;
		-h|--help) usage ;;
		*) echo "unknown option: $1" >&2; usage 2 ;;
	esac
done

ask() { # ask VAR "question" default
	local var=$1 q=$2 def=$3 ans
	if ((YES)) || [[ ! -t 0 ]]; then printf -v "$var" '%s' "$def"; return; fi
	read -r -p "$q [${def}]: " ans || true
	printf -v "$var" '%s' "${ans:-$def}"
}

setvar() { # setvar KEY VALUE: set KEY=VALUE in .env.new (uncommenting a "#KEY=" line, else appending)
	awk -v k="$1" -v v="$2" 'BEGIN { done = 0 }
		!done && ($0 ~ "^" k "=" || $0 ~ "^#" k "=") { print k "=" v; done = 1; next } { print }
		END { if (!done) print k "=" v }' .env.new > .env.tmp && mv .env.tmp .env.new
}

# ---------- checks ----------
[[ $(uname -s) == Linux ]] || die "Linux only for now (the app and its runner expect Linux)."
command -v docker >/dev/null || die "Docker is not installed: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing (the 'docker compose' plugin)."
cv=$(docker compose version --short 2>/dev/null | sed 's/^v//')
[[ $(printf '%s\n2.24.0\n' "$cv" | sort -V | head -1) == 2.24.0 ]] || die "Docker Compose $cv is too old; 2.24 or newer is needed."
docker info >/dev/null 2>&1 || die "Can't talk to the Docker daemon as $(id -un) (add yourself to the docker group, or start Docker)."
case $MODE in sandboxed|host) ;; *) die "--mode must be sandboxed or host" ;; esac
case $ACCESS in local|caddy|proxy|lan) ;; *) die "--access must be local, caddy, proxy or lan" ;; esac
# ---------- remote access: what is checked before anything is written ----------
is_ipv4() { local IFS=.; local -a o=($1); [[ $1 =~ ^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$ ]] || return 1; local x; for x in "${o[@]}"; do ((10#$x <= 255)) || return 1; done; }
is_loopback() { [[ $1 == 127.* ]]; }
if [[ -n $BIND ]]; then
	is_ipv4 "$BIND" || die "--bind takes one IPv4 address of this machine (for example 192.168.1.20), not '$BIND'. 0.0.0.0 means every interface."
	[[ $ACCESS == caddy || $ACCESS == proxy ]] && die "--bind is for the remote port (--access local or lan). --access $ACCESS already puts a proxy in front of port 3009; leave --bind out."
	# a re-run over a kept https (Caddy) install defaults to local: a plain-http remote port beside the https one would be a mixed setup
	[[ $ACCESS == local && -e .env ]] && grep -qE '^COMPOSE_PROFILES=([^#]*,)?https(,|$|[[:space:]])' .env && die "--bind: this install uses the https profile (Caddy in front of port 3009). Leave --bind out, or add a phone with --access lan --bind ADDR."
fi
[[ -z $LANHOST || $LANHOST =~ ^[A-Za-z0-9.-]+$ ]] || die "--lan-host takes an address or a host name, not '$LANHOST'"
if [[ $MODE == host ]]; then
	command -v python3 >/dev/null || die "host mode needs python3 on this machine (the runner is a small Python script)."
	systemctl --user show-environment >/dev/null 2>&1 || die "host mode needs a systemd user session (systemctl --user)."
	[[ -n ${XDG_RUNTIME_DIR:-} ]] || die "XDG_RUNTIME_DIR is not set (log in through a normal session, or loginctl enable-linger $(id -un))."
fi

if [[ -e .env && $FORCE == 0 ]]; then
	say "Keeping the existing .env (use --force to write a new one)."
	[[ -n $HISTORY ]] && echo "  note: --history is only applied to a new .env (--force), or by hand: COMPOSE_FILE, HOST_CLAUDE_PROJECTS, BUILD_PROJECTS_DIR (see compose.history.yaml)" >&2
	KEEP_ENV=1
	# an update from a newer bundle: a version-pinned BUILD_TAG moves to the bundle's version, and an explicit --channel is applied
	# (a tag chosen by hand, such as latest or test-2, is left alone)
	if ((DRY == 0)) && [[ -f VERSION ]]; then
		new=$(tr -d '[:space:]' < VERSION); cur=$(sed -n 's/^BUILD_TAG=//p' .env | tail -1); verpin='^[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9]+$'
		if [[ $cur =~ $verpin && $cur != "$new" ]] || ((CHANNEL_SET)); then
			cp -p .env ".env.bak.$(date +%Y%m%d-%H%M%S)"; cp .env .env.new
			if [[ $cur =~ $verpin && $cur != "$new" ]]; then setvar BUILD_TAG "$new"; echo "  BUILD_TAG: $cur -> $new" >&2; fi
			if ((CHANNEL_SET)); then setvar UPDATE_CHANNEL "$CHANNEL"; fi
			mv .env.new .env; chmod 600 .env
		fi
	fi
	# Caddy (the https profile) moved from 172.29.88.2 to .251 (12-15: .2 is handed to build or voice when they start first)
	if ((DRY == 0)) && grep -q '^TRUSTED_PROXY=172\.29\.88\.2$' .env; then
		cp -p .env ".env.bak.proxy.$(date +%Y%m%d-%H%M%S)"; sed -i 's/^TRUSTED_PROXY=172\.29\.88\.2$/TRUSTED_PROXY=172.29.88.251/' .env
		echo "  TRUSTED_PROXY: 172.29.88.2 -> 172.29.88.251 (Caddy's new address)" >&2
	elif grep -qE '^TRUSTED_PROXY=.*172\.29\.88\.2([^0-9]|$)' .env; then
		echo "  note: TRUSTED_PROXY in .env names 172.29.88.2; the bundled Caddy is now at 172.29.88.251: change it by hand" >&2
	fi
else
	KEEP_ENV=0
	ask NAME "Your name, as Claude's prompts refer to you" "${NAME:-the user}"
	if [[ $MODE == host ]]; then ask PROJECTS "Projects folder chats may work in" "${PROJECTS:-$HOME/projects}"
	else ask PROJECTS "Projects folder chats may work in (mounted at /workspace)" "${PROJECTS:-./workspace}"; fi
	# this computer's Claude Code history: sandboxed mode only (host mode runs claude here, so it already uses it)
	HOST_PROJECTS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"
	if [[ $MODE == sandboxed && -d $HOST_PROJECTS && $HISTORY != none ]]; then
		n=$(find "$HOST_PROJECTS" -mindepth 2 -maxdepth 2 -name '*.jsonl' 2>/dev/null | wc -l | tr -d ' ')
		# without questions (--yes, or no terminal) sharing is never assumed: real chats get mounted read-write only when asked for
		if [[ -z $HISTORY ]] && { ((YES)) || [[ ! -t 0 ]]; }; then HISTORY=none; echo "  note: not sharing this computer's Claude Code history ($n chats); --history shared does" >&2; fi
		[[ -n $HISTORY ]] || ask HISTORY "Found $n Claude Code chats in $HOST_PROJECTS. Share them with build, both ways (shared/none)" shared
		[[ $HISTORY == shared || $HISTORY == none ]] || die "please answer shared or none"
	else
		[[ $HISTORY == shared ]] && echo "  note: --history shared ignored: $( [[ $MODE == host ]] && echo "host mode already uses this computer's Claude Code history" || echo "no Claude Code history at $HOST_PROJECTS")" >&2
		HISTORY=none
	fi
	if [[ $ACCESS == caddy || $ACCESS == proxy ]]; then
		ask DOMAIN "Hostname people will open" "${DOMAIN:-build.example.com}"
		ask ALLOW "Client IPs/CIDRs allowed in (comma-separated; empty = nobody)" "$ALLOW"
		[[ -n $ALLOW ]] || echo "  note: ALLOW_IPS is empty, so the proxy will be refused until you set it in .env." >&2
	fi
fi

# ---------- remote access in .env: --bind and --access lan (works on .env.new, a copy of the real file) ----------
envval() { [[ -f $1 ]] || return 0; sed -n "s/^$2=//p" "$1" | tail -1; }   # envval FILE KEY (a missing file is empty, not a pipefail exit)
cf_list() { local v; v=$(envval .env.new COMPOSE_FILE); echo "${v:-compose.yaml}"; }
cf_add() { local l; l=$(cf_list); [[ :$l: == *:$1:* ]] || setvar COMPOSE_FILE "$l:$1"; }
cf_del() { local l; l=$(cf_list); [[ :$l: == *:$1:* ]] || return 0; l=:$l:; l=${l//:$1:/:}; l=${l#:}; l=${l%:}; setvar COMPOSE_FILE "$l"; }
prof_set() { # prof_set NAME on|off: COMPOSE_PROFILES keeps its other entries
	local cur new="" x; cur=$(envval .env.new COMPOSE_PROFILES)
	for x in ${cur//,/ }; do [[ $x == "$1" ]] || new+=${new:+,}$x; done
	[[ $2 == on ]] && new+=${new:+,}$1
	setvar COMPOSE_PROFILES "$new"
}
# the tunnels' own compose files follow their profiles (2026-12-18): compose.tailscale.yaml / compose.cloudflare.yaml are in COMPOSE_FILE exactly
# when the tailscale / cloudflare profile is on. They are kept out of compose.yaml because the updaters up to 2026.12.17-x refuse every image
# but ours and caddy in the files of COMPOSE_FILE (and read no other file), so an install that never turned a tunnel on keeps updating.
# Also brings an install from 2026.12.18-2/-3 (sidecars in compose.yaml, profile only) to the new layout. Prints "changed" when it changed .env.new.
tunnel_files() {
	local pr x f out=""; pr=,$(envval .env.new COMPOSE_PROFILES),
	for x in tailscale cloudflare; do
		f=compose.$x.yaml
		if [[ $pr == *,$x,* ]]; then
			if [[ :$(cf_list): != *:$f:* ]]; then cf_add "$f"; out=changed; fi
		elif [[ :$(cf_list): == *:$f:* ]]; then cf_del "$f"; out=changed; fi
	done
	echo "$out"
}
# this machine's address and names for --access lan on every interface (phone pairing plan, 2026-12-16). ONE address, the default route's,
# comes first: it works now (a name may also resolve to an unreachable address, e.g. a VM or container bridge), and only LAN_HOST's address
# can get a matching certificate (a browser that opens an address sends no name; in Docker Caddy cannot tell which was dialled). Then the
# NAMES, which keep working when the address changes: its DNS name (when it has a domain), NAME.local (mDNS, when avahi runs).
pc_names() { # one per line, lower case
	local short fq
	{
		fq=$(hostname -f 2>/dev/null || true); [[ $fq == *.* && $fq != *.local && $fq != localhost* ]] && echo "$fq"
		short=$(uname -n); short=${short%%.*}
		systemctl is-active --quiet avahi-daemon 2>/dev/null && echo "$short.local"
	} | tr 'A-Z' 'a-z' | grep -E '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' | awk '!seen[$0]++' || true
}
pc_address() { ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1 || true; }
is_private_ipv4() { [[ $1 =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.) ]]; }   # RFC 1918 and CGNAT
# ---------- REMOTE_URLS / REMOTE_TRUSTED_PROXY shared by the LAN setup and the tunnels (2026-12-18): LAN addresses first, then the tunnels' ----------
is_tunnel_url() { local cf; cf=$(envval .env.new CF_HOSTNAME); [[ $1 =~ ^https://[^/]+\.ts\.net(:[0-9]+)?$ || ( -n $cf && $1 == "https://$cf" ) ]]; }
set_urls() { # set_urls "a,b": the LAN part of REMOTE_URLS; tunnel URLs already there are kept after it
	local out=$1 u; local IFS=,
	for u in $(envval .env.new REMOTE_URLS); do is_tunnel_url "$u" && [[ ,$out, != *,$u,* ]] && out+=${out:+,}$u; done
	setvar REMOTE_URLS "$out"
}
set_tunnel_url() { # set_tunnel_url OLD NEW: replace (or add, or drop) one tunnel URL
	local out="" u; local IFS=,
	for u in $(envval .env.new REMOTE_URLS); do [[ -n $u && $u != "$1" && $u != "$2" ]] && out+=${out:+,}$u; done
	[[ -n $2 ]] && out+=${out:+,}$2
	setvar REMOTE_URLS "$out"
}
add_proxy() { # add_proxy IP [first]: into REMOTE_TRUSTED_PROXY (the lan Caddy first: build reads its CA from the first entry)
	local out="" x; local IFS=,
	for x in $(envval .env.new REMOTE_TRUSTED_PROXY); do [[ -n $x && $x != "$1" ]] && out+=${out:+,}$x; done
	if [[ ${2:-} == first ]]; then out=$1${out:+,}$out; else out+=${out:+,}$1; fi
	setvar REMOTE_TRUSTED_PROXY "$out"
}
del_proxy() { local out="" x; local IFS=,; for x in $(envval .env.new REMOTE_TRUSTED_PROXY); do [[ -n $x && $x != "$1" ]] && out+=${out:+,}$x; done; setvar REMOTE_TRUSTED_PROXY "$out"; }

# ---------- Tailscale and Cloudflare Tunnel (Ben, 2026-12-18: "Both, as options"; neither on by default) ----------
# Both carry phones to build's login-only remote port (3011) only; devices still pair (Ben's card, 2026-12-18). Tailscale: free for personal
# use only; Cloudflare: free for business use, on the internet behind an Access login that build itself checks (lib/cf-access.mjs).
CF_STEPS="  Cloudflare Tunnel setup (Cloudflare dashboard, Zero Trust):
    1. Networks -> Tunnels -> Create a tunnel -> Cloudflared, name it, pick Docker, and copy the token (the long text after --token).
    2. In the tunnel: Public hostname -> your hostname (e.g. build.example.com) -> Service: HTTP, URL: build:3011 (build's login-only port).
    3. Access -> Applications -> Add -> Self-hosted, for that hostname. Policy: Allow, Include: Emails, your email address; login
       method: One-time PIN. Copy the application's \"Application Audience (AUD) Tag\".
    4. Your team name is the TEAM in TEAM.cloudflareaccess.com (Settings -> Custom Pages, or the Access login page's address).
  Then: ./install.sh --cloudflare --cloudflare-host <hostname> --cloudflare-team <team> --cloudflare-aud <tag>   (it asks for the token)"
apply_tunnels() { # reads TS, TSNAME, CF, CFHOST, CFTEAM, CFAUD; works on .env.new
	local n h t a tok old u
	if ((TS == 1)); then
		n=${TSNAME:-$(envval .env.new TS_HOSTNAME)}; [[ -n $n ]] || { n=$(uname -n); n=build-${n%%.*}; }
		n=$(printf '%s' "$n" | tr 'A-Z' 'a-z' | sed 's/[^a-z0-9-]/-/g; s/^-*//; s/-*$//' | cut -c1-63)
		[[ -n $n ]] || die "--tailscale-name: give a machine name of letters, digits and dashes"
		setvar TS_HOSTNAME "$n"; prof_set tailscale on; add_proxy 172.29.88.249
		echo "  note: Tailscale: build joins your tailnet as '$n' after it starts (free for personal use only)." >&2
	elif ((TS == -1)); then
		prof_set tailscale off; del_proxy 172.29.88.249
		for u in $(envval .env.new REMOTE_URLS | tr ',' ' '); do [[ $u =~ \.ts\.net(:[0-9]+)?$ ]] && set_tunnel_url "$u" ""; done
		echo "  note: Tailscale: off (its login stays in the tailscale-state volume; remove the machine in the Tailscale admin console too)." >&2
	fi
	if ((CF == 1)); then
		old=$(envval .env.new CF_HOSTNAME)
		h=${CFHOST:-$old}; h=$(printf '%s' "$h" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##')
		t=${CFTEAM:-$(envval .env.new CF_ACCESS_TEAM)}; t=$(printf '%s' "$t" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#\.cloudflareaccess\.com.*$##')
		a=${CFAUD:-$(envval .env.new CF_ACCESS_AUD)}
		if [[ -z $h || -z $t || -z $a ]]; then echo "$CF_STEPS" >&2; die "--cloudflare needs$([[ -z $h ]] && echo ' --cloudflare-host')$([[ -z $t ]] && echo ' --cloudflare-team')$([[ -z $a ]] && echo ' --cloudflare-aud') (steps above)"; fi
		[[ $h =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "--cloudflare-host takes the tunnel's public hostname (build.example.com), not '$h'"
		[[ $t =~ ^[a-z0-9-]{1,63}$ ]] || die "--cloudflare-team takes the team name (the TEAM in TEAM.cloudflareaccess.com), not '$t'"
		[[ $a =~ ^[A-Za-z0-9]{16,128}$ ]] || die "--cloudflare-aud takes the Access application's Application Audience (AUD) tag, not '$a'"
		# the token lives in tunnel.env (mode 600), read by the cloudflared container only: never in .env, which build's own container gets (review, 2026-12-18)
		tok=${TUNNEL_TOKEN:-$(envval tunnel.env TUNNEL_TOKEN)}; tok=${tok:-$(envval .env.new TUNNEL_TOKEN)}   # the last: an earlier test build kept it in .env
		if [[ -z $tok ]] && ((DRY == 0)); then
			[[ -t 0 ]] || die "--cloudflare needs the tunnel token: set TUNNEL_TOKEN in the environment (not shown in the process list) or run in a terminal"
			read -rsp "Cloudflare tunnel token (from step 1; it is not shown): " tok; echo >&2
		fi
		if ((DRY == 0)) && ! [[ $tok =~ ^[A-Za-z0-9+/=_-]{40,}$ ]]; then echo "$CF_STEPS" >&2; die "that does not look like a tunnel token (the long text after --token in step 1)"; fi
		setvar CF_HOSTNAME "$h"; setvar CF_ACCESS_TEAM "$t"; setvar CF_ACCESS_AUD "$a"; [[ -n $(envval .env.new TUNNEL_TOKEN) ]] && setvar TUNNEL_TOKEN ""
		if ((DRY)); then echo "+ write tunnel.env (TUNNEL_TOKEN, hidden; read only by the cloudflared container)"
		elif [[ -n $tok ]]; then (umask 077; printf 'TUNNEL_TOKEN=%s\n' "$tok" > tunnel.env); fi
		setvar CLOUDFLARE_PROXY 172.29.88.248; prof_set cloudflare on; add_proxy 172.29.88.248
		set_tunnel_url "${old:+https://$old}" "https://$h"
		echo "  note: Cloudflare Tunnel: https://$h, on the internet behind your Access login (build checks it on every request; devices still pair)." >&2
	elif ((CF == -1)); then
		old=$(envval .env.new CF_HOSTNAME); [[ -n $old ]] && set_tunnel_url "https://$old" ""
		prof_set cloudflare off; del_proxy 172.29.88.248; setvar CLOUDFLARE_PROXY ""; setvar CF_HOSTNAME ""; [[ -n $(envval .env.new TUNNEL_TOKEN) ]] && setvar TUNNEL_TOKEN ""
		((DRY)) || rm -f tunnel.env
		echo "  note: Cloudflare Tunnel: off. Delete the tunnel in the Cloudflare dashboard too." >&2
	fi
	tunnel_files >/dev/null
	return 0
}
# after the start: join the tailnet (the login link once), turn on `tailscale serve` to build:3011, add the *.ts.net name to REMOTE_URLS;
# for Cloudflare, check the tunnel is connected and that Access answers before build
# the first "KEY": "string" in a JSON text (tailscale status --json; no python3 or jq needed: neither is required in sandboxed mode)
jfield() { grep -o "\"$1\": *\"[^\"]*\"" | head -1 | sed -E 's/^"[^"]*": *"(.*)"$/\1/' || true; }
start_tunnels() {
	local pr st state auth name url out i code loc h
	pr=,$(envval .env COMPOSE_PROFILES),
	if [[ $pr == *,tailscale,* ]] && { ((TS == 1)) || [[ $(envval .env REMOTE_URLS) != *.ts.net* ]]; }; then
		if ((DRY)); then echo "+ docker compose exec tailscale tailscale status --json; tailscale serve --bg http://build:3011"
		else
			local said=0 t0=$SECONDS
			while ((SECONDS - t0 < 600)); do
				st=$(docker compose exec -T tailscale tailscale status --json 2>/dev/null || true)
				state=$(jfield BackendState <<< "$st")
				[[ $state == Running ]] && break
				auth=$(jfield AuthURL <<< "$st")
				if [[ -n $auth ]] && ((said == 0)); then printf '\nTailscale: open this link once to add build to your tailnet (waiting up to 10 minutes):\n    %s\n' "$auth"; said=1; fi
				sleep 3
			done
			if [[ $state != Running ]]; then echo "install: Tailscale: build did not join the tailnet (state: ${state:-no answer}). Run ./install.sh --tailscale again to get a new link." >&2
			elif ! out=$(docker compose exec -T tailscale tailscale serve --bg http://build:3011 2>&1); then
				echo "install: Tailscale: could not turn on https for build. Turn on MagicDNS and HTTPS certificates for your tailnet (https://login.tailscale.com/admin/dns), then run ./install.sh --tailscale again." >&2
				printf '%s\n' "$out" | head -6 | sed 's/^/    /' >&2
			else
				name=$(sed -n '/"Self"/,$p' <<< "$st" | jfield DNSName | tr 'A-Z' 'a-z'); name=${name%.}
				if ! [[ $name =~ ^[a-z0-9.-]+\.ts\.net$ ]]; then echo "install: Tailscale: build joined, but its tailnet name is '$name' (not a *.ts.net name): add it to REMOTE_URLS in .env by hand." >&2
				else
					url=https://$name
					if [[ ,$(envval .env REMOTE_URLS), != *,$url,* ]]; then
						cp .env .env.new
						for u in $(envval .env.new REMOTE_URLS | tr ',' ' '); do [[ $u =~ \.ts\.net(:[0-9]+)?$ ]] && set_tunnel_url "$u" ""; done
						set_tunnel_url "" "$url"; mv .env.new .env; chmod 600 .env
						docker compose up -d build >/dev/null 2>&1 || true   # build reads REMOTE_URLS at start (the QR codes and the Host check)
					fi
					echo "  Tailscale: $url serves build on your tailnet."
				fi
			fi
		fi
	fi
	if [[ $pr == *,cloudflare,* ]]; then
		h=$(envval .env CF_HOSTNAME)
		if ((DRY)); then echo "+ check the tunnel is connected (docker compose logs cloudflared) and that https://$h asks for the Access login first"; return 0; fi
		local logs=""   # captured first: `logs | grep -q` under pipefail fails when grep stops early (SIGPIPE; review, 2026-12-18)
		for i in $(seq 1 20); do logs=$(docker compose logs cloudflared 2>&1 || true); [[ $logs == *'Registered tunnel connection'* ]] && break; sleep 3; done
		if [[ $logs != *'Registered tunnel connection'* ]]; then echo "install: Cloudflare Tunnel: not connected yet. Check the token: docker compose logs cloudflared" >&2; return 0; fi
		out=$(curl -s -o /dev/null -m 15 -w '%{http_code} %{redirect_url}' "https://$h/pair/" 2>/dev/null || echo "000 ")
		code=${out%% *}; loc=${out#* }
		if [[ $code == 3* && $loc == *cloudflareaccess.com* ]]; then echo "  Cloudflare Tunnel: https://$h asks for the Access login first, as it should."
		elif [[ $code == 403 ]]; then echo "install: Cloudflare Tunnel: https://$h reached build WITHOUT an Access login (build refused it). Add the Access application for that hostname (step 3):" >&2; echo "$CF_STEPS" >&2
		elif [[ $code == 000 ]]; then echo "install: Cloudflare Tunnel: this machine could not open https://$h (no answer, or its name does not resolve yet). Check the public hostname (step 2), then run ./install.sh --cloudflare again." >&2
		else echo "install: Cloudflare Tunnel: https://$h answered $code${loc:+ -> $loc}. Check the public hostname (step 2) and the Access application (step 3)." >&2; fi
	fi
	return 0
}
apply_remote() { # reads BIND, ACCESS, LANHOST; changes only what was asked for, so a re-run with no flags keeps everything
	local rport bport bind lan=0 host oldbind oldhost
	rport=$(envval .env.new BUILD_REMOTE_PORT); rport=${rport:-3011}; bport=$(envval .env.new BUILD_PORT); bport=${bport:-3009}
	[[ $rport =~ ^[0-9]+$ ]] || die "BUILD_REMOTE_PORT in .env must be a port number, not '$rport'"
	[[ $rport != "$bport" ]] || die "BUILD_REMOTE_PORT and BUILD_PORT are both $rport: the remote port needs its own number (default 3011)"
	oldbind=$(envval .env.new BUILD_BIND); oldhost=$(envval .env.new LAN_HOST)
	[[ -n $BIND ]] && setvar BUILD_BIND "$BIND"
	bind=${BIND:-$(envval .env.new BUILD_BIND)}; bind=${bind:-127.0.0.1}
	[[ $ACCESS == lan || ,$(envval .env.new COMPOSE_PROFILES), == *,lan,* ]] && lan=1
	if ((lan)); then
		# where it listens: --bind, else what .env has, else every interface (phone pairing plan, 2026-12-16: a bind to one DHCP address
		# broke when the lease changed)
		if [[ -z $BIND ]] && { [[ -z $oldbind ]] || is_loopback "$oldbind"; }; then setvar BUILD_BIND 0.0.0.0; bind=0.0.0.0; fi
		if [[ $bind == 0.0.0.0 ]]; then
			# a --lan-host NAME is kept in LAN_EXTRA, so a later --access lan (to pick up a new address) keeps it; an ADDRESS is for this run only
			# (kept, it would pin an old address for good); --lan-host none forgets the name (reviews, 2026-12-16)
			local xname xip="" x others="" urls="" ip="" all
			local -a names=()
			xname=$(envval .env.new LAN_EXTRA)
			if [[ -z $xname && $oldbind == 0.0.0.0 && -n $oldhost ]] && ! is_ipv4 "$oldhost"; then xname=$oldhost; fi   # an older install's --lan-host
			if [[ $LANHOST == none ]]; then xname=""; elif [[ -n $LANHOST ]] && is_ipv4 "$LANHOST"; then xip=$LANHOST; elif [[ -n $LANHOST ]]; then xname=$LANHOST; fi
			setvar LAN_EXTRA "$xname"
			if [[ -n $xip ]]; then ip=$xip; else ip=$(pc_address); fi
			all=$( { [[ -n $xname ]] && echo "$xname"; pc_names; } | awk 'NF && !seen[$0]++')
			while IFS= read -r x; do [[ -n $x ]] && names+=("$x"); done <<< "$all"
			[[ -n $ip || ${#names[@]} -gt 0 ]] || die "could not find this machine's name or address: give the name or address the phone will open with --lan-host"
			# a public address: every interface would put the pairing page on the internet (review, 2026-12-16); --bind says so on purpose
			if [[ -n $ip && -z $BIND ]] && ! is_private_ipv4 "$ip"; then die "this machine's address $ip is a public one: --access lan on every interface would put build's pairing page on the internet. Give --bind <a private address of this machine>, or --bind 0.0.0.0 to publish on every interface anyway."; fi
			# LAN_HOST is the certificate a browser that opens an ADDRESS gets (it sends no name, and in Docker Caddy cannot tell which address
			# was dialled), so the address when there is one; names get their own certificates by the name they send (docker/Caddyfile.lan)
			if [[ -n $ip ]]; then host=$ip; else host=${names[0]}; fi
			for x in $ip ${names[@]+"${names[@]}"}; do   # the address first (it works now), then the names
				[[ $x == "$host" ]] || others+=${others:+ }$x
				urls+=${urls:+,}https://$x:$rport
			done
			setvar LAN_HOST "$host"; setvar LAN_NAMES "$others"; set_urls "$urls"
		else
			# one address (--bind ADDR): the certificate and the QR code are for it (or --lan-host); a new --bind moves them, unless LAN_HOST was set apart by hand
			host=$LANHOST; [[ $host == none ]] && host=""
			if [[ -z $host && -n $BIND && ( -z $oldhost || $oldhost == "$oldbind" || $oldbind == 0.0.0.0 ) ]]; then host=$BIND; fi
			host=${host:-$oldhost}; host=${host:-$bind}
			setvar LAN_HOST "$host"; setvar LAN_NAMES ""; set_urls "https://$host:$rport"
		fi
		prof_set lan on; cf_del compose.remote.yaml
		add_proxy 172.29.88.250 first
	elif [[ -n $BIND ]]; then
		cf_add compose.remote.yaml
		if [[ $BIND == 0.0.0.0 ]]; then echo "  note: --bind 0.0.0.0 listens on every interface; REMOTE_URLS is left as it is. Type the phone's address in the pairing sheet, or set REMOTE_URLS in .env." >&2
		else set_urls "http://$BIND:$rport"; fi
	fi
	if [[ -n $BIND || $lan == 1 ]]; then
		is_loopback "$bind" || echo "  note: the remote port is published on $bind:$rport. It serves only the pairing page to a device that has not paired; pair from Settings -> Phones and other devices on this machine." >&2
		[[ $(envval .env.new COMPOSE_FILE) == *compose.host.yaml* && -n $BIND ]] && echo "  warning: host mode: a paired phone can run commands on this machine as $(id -un). Pair only your own devices." >&2
	fi
	return 0
}
# ---------- port 3009 must not be published wider than this machine ----------
# 3009 has no login of its own (only a client address list); Docker Desktop and Linux alike hand it every network client as the gateway.
# An earlier install may have had its compose ports line (or BUILD_PORT) edited by hand to reach it from a phone. Read what compose
# will publish, not the file: an overlay or .env can change it too. The remote port (3011) is the supported way; it has a login.
exposed_3009() { # stdin: `docker compose config`; prints what makes the app (service build) reachable beyond this machine except its login-only port
	awk '
		function flush() { if (inp && t != "3011" && h != "127.0.0.1" && h != "::1") print (h == "" ? "all interfaces" : h) ":" p " -> " t; inp = 0; t = ""; h = ""; p = "" }
		/^[a-z]/ { flush(); insvc = ($0 ~ /^services:/); next }
		insvc && /^  [a-z]/ { flush(); svc = $1; sub(/:$/, "", svc); next }
		svc == "build" && /^    network_mode: *host/ { print "network_mode: host" }
		svc == "build" && /^      - mode:/ { flush(); inp = 1; next }
		svc == "build" && inp && /^ +host_ip:/ { h = $2 } svc == "build" && inp && /^ +target:/ { t = $2 } svc == "build" && inp && /^ +published:/ { p = $2; gsub(/"/, "", p) }
		END { flush() }'
}
check_exposed() {
	[[ -e .env ]] && ((DRY == 0 || KEEP_ENV)) || return 0
	local bp wide cfg
	bp=$(envval .env BUILD_PORT)
	cfg=$(docker compose config 2>&1) || die "the compose files do not load, so what they publish cannot be checked (nothing was started):
$(head -5 <<<"$cfg")"
	if [[ -n $bp && ! $bp =~ ^[0-9]+$ ]]; then wide="BUILD_PORT=$bp in .env"; else wide=$(exposed_3009 <<<"$cfg" | head -1 || true); fi
	if [[ -n $wide ]]; then
		die "build would be published beyond this machine ($wide). The app's own port (3009) has no login: anyone on that network who reaches it controls this computer.
  Put compose.yaml's line back to  \"127.0.0.1:\${BUILD_PORT:-3009}:3009\"  (no network_mode: host, BUILD_PORT a plain number, no PORT in .env), then reach build from a phone the supported way:
    ./install.sh --access lan --bind <this machine's LAN address>     (local TLS)    or    ./install.sh --bind <that address>     (plain http)
  Both use a separate login-only port (3011): pair the phone from Settings -> Phones and other devices. README.md, \"A phone on your network\""
	fi
}

((KEEP_ENV)) && check_exposed   # before anything is changed
# a kept .env: apply --bind / --access lan to it (the way a hand-edited all-interfaces install is migrated)
if ((KEEP_ENV)) && [[ -n $BIND || $ACCESS == lan || $TS != 0 || $CF != 0 ]]; then
	if ((DRY)); then say "--dry-run: an existing .env would get:"; fi
	cp .env .env.new; [[ -n $BIND || $ACCESS == lan ]] && apply_remote; apply_tunnels
	if ((DRY)); then diff <(grep -vE '^\s*(#|$)' .env) <(grep -vE '^\s*(#|$)' .env.new) | sed -n 's/^> /  + /p' | sed -E 's/^(  \+ TUNNEL_TOKEN=).+/\1(hidden)/' >&2 || true; rm -f .env.new
	else cp -p .env ".env.bak.$(date +%Y%m%d-%H%M%S)"; mv .env.new .env; chmod 600 .env; say "Updated .env (remote access)"; fi
fi

# ---------- .env ----------
if ((KEEP_ENV == 0)); then
	# --force over an existing install: keep its channel unless --channel says otherwise (an edge install stays edge)
	if ((CHANNEL_SET == 0)) && [[ -f .env ]]; then old=$(sed -n 's/^UPDATE_CHANNEL=//p' .env | tail -1); [[ $old == stable || $old == edge ]] && CHANNEL=$old; fi
	cp .env.example .env.new
	setvar BUILD_PORT "$PORT"; setvar BUILD_TAG "$TAG"; setvar UPDATE_CHANNEL "$CHANNEL"; [[ -n $OWNER ]] && setvar GHCR_OWNER "${OWNER,,}"
	setvar BUILD_UID "$(id -u)"; setvar BUILD_GID "$(id -g)"
	tz=$(timedatectl show -p Timezone --value 2>/dev/null || true); [[ -n $tz ]] || tz=$(readlink /etc/localtime 2>/dev/null | sed -n "s#.*zoneinfo/##p")
	[[ -n $tz ]] && setvar TZ "$tz"   # schedules and times in the container follow this machine's clock, not UTC
	setvar HOST_LABEL "$(uname -n)"   # the meters name this machine, not the container's random id
	[[ $NAME == "the user" ]] || setvar USER_NAME "$NAME"
	case $ACCESS in
		local|lan) setvar PUBLIC_ORIGIN "http://localhost:$PORT"; setvar DIRECT_ALLOW 172.29.88.1; setvar TRUSTED_PROXY ""; setvar ALLOW_IPS "" ;;
		caddy) setvar PUBLIC_ORIGIN "https://$DOMAIN"; setvar DOMAIN "$DOMAIN"; setvar DIRECT_ALLOW ""; setvar TRUSTED_PROXY 172.29.88.251; setvar ALLOW_IPS "$ALLOW"
			setvar COMPOSE_PROFILES https ;;
		proxy) setvar PUBLIC_ORIGIN "https://$DOMAIN"; setvar DIRECT_ALLOW ""; setvar TRUSTED_PROXY 172.29.88.1; setvar ALLOW_IPS "$ALLOW" ;;
	esac
	if [[ $MODE == host ]]; then
		PROJECTS=$(realpath -m "${PROJECTS/#\~/$HOME}")
		DATA=$(realpath -m "${DATA:-$HOME/.local/state/build}")
		setvar BUILD_PROJECTS_DIR "$PROJECTS"; setvar BUILD_DATA_DIR "$DATA"; setvar BUILD_SCRATCH_DIR "$DATA/scratch"
		setvar COMPOSE_FILE "compose.yaml:compose.host.yaml"
		setvar BUILD_HOME "$HOME"; setvar BUILD_RUNTIME_DIR "$XDG_RUNTIME_DIR"   # the updater's compose has neither in its environment
	else
		setvar PROJECTS_HOST_DIR "$PROJECTS"
		if [[ $HISTORY == shared ]]; then
			# the projects folder by its absolute path: compose.history.yaml mounts it there inside too, so chat folders match
			run mkdir -p "${PROJECTS/#\~/$HOME}"; PROJECTS_ABS=$(cd "${PROJECTS/#\~/$HOME}" 2>/dev/null && pwd -P || realpath -m "${PROJECTS/#\~/$HOME}")
			setvar HOST_CLAUDE_PROJECTS "$(cd "$HOST_PROJECTS" && pwd -P)"; setvar BUILD_PROJECTS_DIR "$PROJECTS_ABS"
			setvar COMPOSE_FILE "compose.yaml:compose.history.yaml"
			echo "  Sharing Claude Code history: $HOST_PROJECTS <-> build; projects folder at $PROJECTS_ABS on both sides." >&2
			echo "  Sign in to Claude once in build (Settings): the login is never shared." >&2
			echo "  Chats whose folder is outside $PROJECTS_ABS are listed, but resume only once that folder is mounted the same way." >&2
		fi
	fi
	[[ -n $BIND || $ACCESS == lan ]] && apply_remote   # after the mode and history blocks: they set COMPOSE_FILE, this adds to it
	apply_tunnels
	if ((DRY)); then echo "--- .env would be:"; grep -vE '^\s*(#|$)' .env.new | sed -E 's/^(TUNNEL_TOKEN=).+/\1(hidden)/'; ENVFILE=.env.new; trap 'rm -f .env.new' EXIT
	else [[ -e .env ]] && cp -p .env ".env.bak.$(date +%Y%m%d-%H%M%S)"; mv .env.new .env; chmod 600 .env; say "Wrote .env"; fi
fi

# ---------- the updater sidecar's settings (compose.yaml "updater"; docs/features/packaging.md "Updates") ----------
# A new .env gets them; an existing one is filled in where they are missing (BUILD_INSTALL_DIR follows the folder if it moved). The token is
# shared by the app and the updater and never leaves .env. UPDATE_MODE: auto (default) | notify (only tell) | off (nothing).
if ((DRY == 0)) && [[ -e .env ]]; then
	cp .env .env.new; chg=0
	have() { [[ -n $(sed -n "s/^$1=//p" .env | tail -1) ]]; }
	put() { setvar "$1" "$2"; chg=1; }
	have UPDATER_TOKEN || put UPDATER_TOKEN "$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
	[[ $(sed -n 's/^BUILD_INSTALL_DIR=//p' .env | tail -1) == "$INSTALL_DIR" ]] || put BUILD_INSTALL_DIR "$INSTALL_DIR"
	[[ $(sed -n 's/^BUILD_INSTALL_MOUNT=//p' .env | tail -1) == "$INSTALL_DIR" ]] || put BUILD_INSTALL_MOUNT "$INSTALL_DIR"
	have UPDATE_MODE || put UPDATE_MODE auto
	have BUILD_RELEASE_BASE || put BUILD_RELEASE_BASE "$REL_BASE"
	have BUILD_RELEASE_RAW || put BUILD_RELEASE_RAW "$REL_RAW"
	# host mode: the updater runs compose with a clean environment, so HOME / XDG_RUNTIME_DIR must come from .env
	if [[ $(sed -n 's/^COMPOSE_FILE=//p' .env | tail -1) == *compose.host.yaml* ]]; then
		have BUILD_HOME || put BUILD_HOME "$HOME"
		[[ -n ${XDG_RUNTIME_DIR:-} ]] && { have BUILD_RUNTIME_DIR || put BUILD_RUNTIME_DIR "$XDG_RUNTIME_DIR"; }
		have BUILD_RUNTIME_DIR || echo "  warning: host mode needs BUILD_RUNTIME_DIR in .env and XDG_RUNTIME_DIR is not set here (run install.sh from your own login, not sudo), so compose will refuse to start" >&2
	fi
	# an install from 2026.12.18-2/-3 with a tunnel on: its sidecar moved out of compose.yaml into its own file (2026-12-18)
	[[ -n $(tunnel_files) ]] && chg=1
	if ((chg)); then cp -p .env ".env.bak.upd.$(date +%Y%m%d-%H%M%S)"; mv .env.new .env; chmod 600 .env; else rm -f .env.new; fi
fi

# read back what compose will use
envget() { [[ -e ${ENVFILE:-.env} ]] && sed -n "s/^$1=//p" "${ENVFILE:-.env}" | tail -1; }
if ((DRY == 0)) || [[ -e .env ]]; then
	[[ $(envget COMPOSE_FILE) == *compose.host.yaml* ]] && MODE=host
fi


if ((DRY == 0)); then check_exposed; fi   # again with the .env that was just written (new or changed), before anything is pulled or started

# ---------- folders (created as you, so the container can write them) ----------
if [[ $MODE == host ]]; then
	dirs=("$(envget BUILD_PROJECTS_DIR || true)" "$(envget BUILD_DATA_DIR || true)" "$HOME/.claude")
else
	dirs=("$(envget PROJECTS_HOST_DIR || echo ./workspace)" "$(envget DATA_HOST_DIR || echo ./data)" "$(envget HOME_HOST_DIR || echo ./home)")
	# shared history mounts over ~/.claude/projects inside the home folder: made here, as you, or Docker makes that mountpoint (and so
	# ~/.claude, where the Claude login is saved) as root and the container can't write it
	[[ $(envget COMPOSE_FILE || true) == *compose.history.yaml* ]] && dirs+=("$(envget HOME_HOST_DIR || echo ./home)/.claude/projects")
fi
for d in "${dirs[@]}"; do [[ -n $d ]] && run mkdir -p "$d"; done

# ---------- images ----------
if ((LOCAL)); then
	say "Using the images already on this machine (no pull, no build)."
elif ((BUILD)); then
	say "Building the images (the voice image downloads CPU PyTorch; a few minutes)…"
	run docker compose build
else
	say "Pulling the images…"
	if ! run docker compose pull build voice; then
		say "Pull failed; building locally instead."
		run docker compose build
	fi
fi

# ---------- an update: wait until no chat is working (as deploy/deploy.sh does on the maintainer's server) ----------
# Before the host runner is (re)installed: restarting the runner ends every claude it started (host mode).
# `docker compose up -d` recreates a changed container at once, which ends every running chat. So, when build is already running,
# first write DATA_DIR/restart-pending.json inside it (the server then starts no NEW turn; messages wait as "After the update restart"
# and go out by themselves afterwards: lib/restart-hold.mjs) and poll its /healthz busy list from inside the container (a loopback
# caller, so the list is shown) until nothing is busy twice in a row. "Halt everything and restart now" in the page stops the wait.
# The file stays through the recreate, so the new server starts no turn either until it answers; then it is removed.
PENDING_SET=0
# NOTE: install.ps1 has the same hold and busy logic in PowerShell (its $JsPending and $JsBusy): keep the two in step.
pending() { # pending write [going] | pending clear: the restart-hold file, written by node inside the container (its own DATA_DIR)
	docker compose exec -T build node -e '
		const fs = require("fs"), f = require("path").join(process.env.DATA_DIR, "restart-pending.json");
		if (process.argv[1] === "clear") { try { fs.unlinkSync(f); } catch {} process.exit(0); }
		const now = Date.now(), going = process.argv[2] === "going";
		// waiting: as long as the wait may take + 10 min; going (the recreate is seconds away): 15 min, as deploy.sh, so a hold a failed
		// update leaves behind blocks new turns for 15 min at most (lib/restart-hold.mjs ignores it after "until")
		const until = now + (going ? 15 * 60000 : Number(process.argv[3]) * 60000 + 600000);
		fs.writeFileSync(f + ".tmp", JSON.stringify({ until, since: now, by: process.argv[4], from: "", ...(going ? { going: true } : {}) }) + "\n");
		fs.renameSync(f + ".tmp", f);' "${1}" "${2:-}" "$WAIT_MIN" "$HERE/install.sh" >/dev/null 2>&1
}
pending_clear() { # from inside the container; if that fails (container gone or restarting), the file on the host side of the data folder
	pending clear && return 0
	local d; if [[ $MODE == host ]]; then d=$(envget BUILD_DATA_DIR || true); else d=$(envget DATA_HOST_DIR || true); d=${d:-./data}; fi
	[[ -n $d ]] && rm -f "$d/restart-pending.json" 2>/dev/null || true
}
busy() { # prints what is busy (one line each), or NOW when the page asked to restart now. Exit 2: no answer; 3: not healthz JSON
	docker compose exec -T build node -e '
		(async () => {
			try { if (JSON.parse(require("fs").readFileSync(require("path").join(process.env.DATA_DIR, "restart-pending.json"), "utf8")).now) { console.log("NOW"); return; } } catch {}
			// one slow answer is not "down" (a server busy with chats can take seconds): three tries, 10 s each, as deploy.sh
			let j = null;
			for (let t = 0; t < 3 && j === null; t++) { try { j = await (await fetch(`http://127.0.0.1:${process.env.PORT || 3009}/healthz`, { signal: AbortSignal.timeout(10000) })).text(); } catch { if (t < 2) await new Promise((r) => setTimeout(r, 2000)); } }
			if (j === null) process.exit(2);
			let h; try { h = JSON.parse(j); } catch { process.exit(3); }
			if (!Array.isArray(h.busy)) { if (h.working) console.log(`${h.working} session(s) working`); return; }
			for (const b of h.busy) console.log(`${b.title || String(b.id || "").slice(0, 8)}: ${b.why}`);
		})();' 2>/dev/null
}
if ((DRY == 0 && NOW == 0)) && [[ -n $(docker compose ps -q --status running build 2>/dev/null) ]]; then
	trap '((PENDING_SET)) && pending_clear' EXIT
	pending write && PENDING_SET=1 || echo "  note: could not write the restart hold; new turns are not held while waiting" >&2
	say "build is running: waiting until no chat or job is busy (up to $WAIT_MIN min; --now skips this)…"
	t0=$(date +%s) quiet=0 last="" odd=0
	while :; do
		set +e; now=$(busy); rc=$?; set -e
		if [[ $rc == 2 ]]; then echo "  build is not answering (3 tries): updating now"; break; fi
		if [[ $rc == 3 ]]; then die "cannot tell what is busy (/healthz did not answer with its JSON); run again with --now to update anyway"; fi
		# any other failure (docker exec failed, the container restarting, the check itself crashed) tells nothing: never count it as quiet
		if [[ $rc != 0 ]]; then
			quiet=0 odd=$((odd + 1))
			((odd >= 3)) && die "cannot check what is busy (docker compose exec failed $odd times, exit $rc); run again, or with --now to update anyway"
			sleep 5; continue
		fi
		odd=0
		if [[ $now == NOW ]]; then echo "  restart now asked for in the page: not waiting for the running work"; break; fi
		if [[ -z $now ]]; then quiet=$((quiet + 1)); ((quiet >= 2)) && break
		else quiet=0; [[ $now != "$last" ]] && { echo "  waiting for:"; sed 's/^/    /' <<<"$now"; }; last=$now; fi
		if (( $(date +%s) - t0 >= WAIT_MIN * 60 )); then
			die "gave up after $WAIT_MIN min without updating; still busy: $(head -3 <<<"$now" | paste -sd ';' -). Run ./install.sh again when it is quiet, or with --now."
		fi
		sleep 5
	done
	((PENDING_SET)) && pending write going || true
fi

# ---------- host mode: the runner and the pinned claude ----------
if [[ $MODE == host ]]; then
	img=$(docker compose config --images 2>/dev/null | grep -E -- '-app[:@]' | head -1)
	[[ -n $img ]] || die "could not work out the app image name (docker compose config --images)"
	say "Installing the host runner (claude pinned from $img)…"
	# the pinned claude lives in the install folder, so the updater can replace it with each new image's claude (and put it back on a rollback)
	run "$HERE/runner/install-runner.sh" --bin-dir "$INSTALL_DIR/runner/bin" "$img"
	if [[ $(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null) != yes ]]; then
		echo "  tip: 'loginctl enable-linger $(id -un)' keeps the runner (and so build) working while you are logged out." >&2
	fi
fi

# ---------- start ----------
say "Starting build…"
run docker compose up -d
if ((DRY == 0)); then
	for _ in $(seq 1 30); do
		st=$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q build)" 2>/dev/null || echo starting)
		[[ $st == healthy ]] && break; sleep 2
	done
	[[ ${st:-} == healthy ]] || { docker compose logs --tail 40 build >&2; die "build did not become healthy; logs above."; }
	((PENDING_SET)) && { pending_clear; PENDING_SET=0; }   # the new server answers: held messages go out now
fi
start_tunnels
origin=$(envget PUBLIC_ORIGIN || echo "http://localhost:$PORT")
cat <<EOF

build is running: $origin
Next:
  1. Open it and sign Claude in: Settings → Claude account (or in a terminal: $( [[ $MODE == host ]] && echo "$INSTALL_DIR/runner/bin/claude, then /login" || echo "docker compose exec build claude, then /login")).
  2. Read SECURITY.md: whoever can open this page can run commands as $( [[ $MODE == host ]] && echo "$(id -un) on this machine" || echo "the container user, in the mounted folders").
Manage: docker compose ps | logs -f build | down    Update: git pull && ./install.sh
EOF
rb=$(envval .env BUILD_BIND); islan=0; [[ ,$(envval .env COMPOSE_PROFILES), == *,lan,* ]] && islan=1
rpo=$(envval .env BUILD_REMOTE_PORT); rpo=${rpo:-3011}; remote_on=0; [[ -n $rb ]] && ! is_loopback "$rb" && remote_on=1
tunnels=$(tr ',' '\n' <<< "$(envval .env COMPOSE_PROFILES)" | grep -xE 'tailscale|cloudflare' | tr '\n' ' ' || true)
if ((remote_on == 0)) && [[ -z $tunnels ]] && [[ $islan == 1 || -n $BIND ]]; then
	echo; echo "Phones: the remote port is published on this machine only (${rb:-127.0.0.1}), so no phone can reach build. ./install.sh --access lan opens it to your network."
fi
if ((remote_on)) || [[ -n $tunnels ]]; then
	echo
	echo "Phone or other device$([[ -z $tunnels ]] && echo ' on your network'):"
	if [[ -n $(envval .env REMOTE_URLS) ]]; then tr ',' '\n' <<< "$(envval .env REMOTE_URLS)" | sed 's|$|/pair/|; s|^|    |'
	else echo "    (no address set: type this machine's address in the pairing sheet, or set REMOTE_URLS in .env)"; fi
	echo "  Pair it from Settings -> Phones and other devices -> Pair a device (open build on THIS machine): scan a QR code there with the"
	echo "  phone's camera (the first that opens), or open one of these addresses on the phone and type the code."
	if ((islan)); then
		ca=build-local-ca.crt; ok=0
		if ((DRY == 0)); then for _ in $(seq 1 15); do docker compose cp caddy-lan:/data/caddy/pki/authorities/local/root.crt "$ca" >/dev/null 2>&1 && { ok=1; break; }; sleep 2; done; fi
		echo "  The phone trusts this machine's own certificate once: the pairing page on the phone offers it (one tap, then the steps it shows)."
		if ((ok)); then
			chmod 644 "$ca"
			echo "    Its fingerprint (the Pair a device sheet shows it too; compare before trusting): $(openssl x509 -in "$ca" -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2)"
			echo "    Also saved here: $HERE/$ca (a public certificate)"
		fi
		if [[ $rb == 0.0.0.0 ]]; then echo "  The names keep working when this machine's address changes; an address QR code does not. Run ./install.sh --access lan again to add a new address."
			echo "  The address is the one on this machine's default route. If that is a VPN's, give the network's address once: ./install.sh --access lan --lan-host <address>."
		else echo "  Listening on $rb only: if this machine's address changes, phones lose it. ./install.sh --access lan --bind 0.0.0.0 follows it on every address."; fi
	elif ((remote_on)); then echo "  This is plain http: anyone on the network can read it. --access lan adds a certificate."; fi
	[[ " $tunnels " == *" tailscale "* ]] && echo "  Tailscale (the *.ts.net address): works from anywhere on a phone with the Tailscale app signed in to your tailnet. Free for personal use only."
	[[ " $tunnels " == *" cloudflare "* ]] && echo "  Cloudflare (https://$(envval .env CF_HOSTNAME)): on the internet; the phone signs in with Cloudflare Access (your email, a one-time PIN), then pairs."
	# a firewall on this machine (phone pairing plan, 2026-12-16): say what to open, never change it from here (only the published LAN port needs it)
	if ((remote_on == 0)); then :
	elif systemctl is-active --quiet ufw 2>/dev/null || grep -qs '^ENABLED=yes' /etc/ufw/ufw.conf; then
		echo "  ufw is on. Docker usually publishes ports past ufw's rules, so phones may reach port $rpo already; if one cannot: sudo ufw allow $rpo/tcp"
	elif systemctl is-active --quiet firewalld 2>/dev/null; then
		echo "  firewalld is on. If a phone cannot reach port $rpo: sudo firewall-cmd --permanent --add-port=$rpo/tcp && sudo firewall-cmd --reload"
	fi
fi
