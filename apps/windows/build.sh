#!/usr/bin/env bash
# build's Windows app (docs/features/windows-app.md): built on Linux (or any OS with the .NET 10 SDK), no Windows needed to build.
#   build.sh check                       the logic tests (tests/, net10.0: ServerAddress, LinkPolicy, HotKeySpec, UpdateManifest, LoginCrypto)
#   build.sh debug                       out/Build.exe, no update key (never updates itself)
#   build.sh release VERSION [--serve DIR]
#                                        out/release/VERSION/: Build-VERSION.exe + latest.json, signed with the update key;
#                                        --serve copies them into DIR (build's DATA_DIR/windows-app: the feed at <server>/app/windows/)
# The update key: UPDATE_KEY_FILE (default ~/.config/build/windows-update-key.pem, an ECDSA P-256 private key, mode 600, never in git);
# its public half is built into the exe. Make one with:
#   (umask 077; openssl ecparam -genkey -name prime256v1 -noout -out ~/.config/build/windows-update-key.pem)
# Nothing here signs the exe itself (Authenticode) or publishes anything: both wait for the owner.
set -euo pipefail
cd "$(dirname "$0")"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
KEY=${UPDATE_KEY_FILE:-$HOME/.config/build/windows-update-key.pem}
cmd=${1:-debug}; shift || true

case "$cmd" in
check)
	dotnet run --project tests/Checks.csproj -c Release
	;;
debug)
	dotnet publish Build.csproj -c Release -o out | grep -E "error|warn.*CS|->" || true
	ls -la out/Build.exe
	;;
release)
	V=${1:?usage: build.sh release VERSION [--serve DIR]}; shift
	[[ $V =~ ^[0-9]+(\.[0-9]+){1,3}$ ]] || { echo "VERSION must be numbers and dots (e.g. 2026.12.18.1): $V" >&2; exit 2; }
	SERVE=""; [[ ${1:-} == --serve ]] && SERVE=${2:?--serve needs a folder}
	[[ -r $KEY ]] || { echo "no update key at $KEY (see the top of this file)" >&2; exit 2; }
	PUB=$(openssl ec -in "$KEY" -pubout -outform DER 2>/dev/null | base64 -w0)
	OUT=out/release/$V; rm -rf "$OUT"; mkdir -p "$OUT"
	dotnet publish Build.csproj -c Release -o "$OUT/bin" -p:Version="$V" -p:UpdateKey="$PUB" | grep -E "error|->" || true
	FILE=Build-$V.exe
	mv "$OUT/bin/Build.exe" "$OUT/$FILE"; rm -rf "$OUT/bin"
	SHA=$(sha256sum "$OUT/$FILE" | cut -d' ' -f1)
	SIG=$(printf 'build-windows-update\n%s\n%s\n%s' "$V" "$FILE" "$SHA" | openssl dgst -sha256 -sign "$KEY" | base64 -w0)
	SIZE=$(stat -c %s "$OUT/$FILE")
	printf '{"version":"%s","file":"%s","size":%s,"sha256":"%s","sig":"%s"}\n' "$V" "$FILE" "$SIZE" "$SHA" "$SIG" > "$OUT/latest.json"
	cat "$OUT/latest.json"
	if [[ -n $SERVE ]]; then
		mkdir -p "$SERVE"
		cp "$OUT/$FILE" "$SERVE/$FILE.tmp" && mv "$SERVE/$FILE.tmp" "$SERVE/$FILE"
		cp "$OUT/latest.json" "$SERVE/latest.json.tmp" && mv "$SERVE/latest.json.tmp" "$SERVE/latest.json" # the manifest last: never names a file not there yet
		# keep the newest three exes
		ls -1t "$SERVE"/Build-*.exe 2>/dev/null | tail -n +4 | xargs -r rm -f
		echo "served from $SERVE"
	fi
	;;
*) echo "usage: build.sh check | debug | release VERSION [--serve DIR]" >&2; exit 2 ;;
esac
