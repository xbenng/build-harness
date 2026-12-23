#!/usr/bin/env bash
# The release signer that runs on GitHub Actions (.github/workflows/release-sign.yml), so the edge release key is not on the
# maintainer's machine: an AWS KMS key (ECC_NIST_P256, SIGN_VERIFY) that only this repository's release-sign environment can use.
#
#   scripts/ci-sign.sh check TAG DIR      the request is well formed: prints the version; fails on anything it would not sign
#   scripts/ci-sign.sh edge-key KEYS      the one PEM in KEYS (release-keys/) the Windows app is built to trust for its updates: keys.json's
#                                         only edge key with no end date and not revoked (the release-build workflow; fails when not exactly one)
#   scripts/ci-sign.sh sign DIR OUT       OUT/<same path>.sig for every file in DIR (DER ECDSA over SHA-256, what openssl writes),
#                                         each checked at once against the key's public half; OUT/key.pem and OUT/key-id too
#
# A request is a commit tagged sign/<version> (a release) or sign/<version>-stable-<UTC stamp> (a promotion) that adds sign-request/
# with only these files, all about that version: releases.json, asset/releases.json, stable.json (channel stable, that version),
# build-<version>.tar.gz.sha256, build-windows-<version>.exe.sha256, build-macos-<version>.dmg.sha256 (each "<sha256>  <its file>").
# Only the maintainer's deploy key can push sign/* tags (a tag ruleset), and only such tags may use the release-sign environment.
# What this does not do: it cannot tell a good release from a bad one, and these checks are a guard against mistakes, not a boundary
# (the workflow and this script are the ones in the pushed commit). If keys.json gives the CI key the stable role too, a release
# index it signs can move stable (its channels.stable) and anything it signs is a stable-key signature: only a separate stable key
# keeps stable out of reach of whoever can push the tag. Whoever can push the tag chooses what is signed; the key cannot
# be copied, every signature is a run in this repository's Actions history, and the key can be disabled in AWS at once.
# Needs: aws (credentials already in the environment), openssl, node. KMS key: $RELEASE_SIGN_KEY (an ARN or alias ARN).
set -euo pipefail
die() { echo "ci-sign: $*" >&2; exit 1; }
MAX=1048576   # no request file is anywhere near 1 MB

# allowed VERSION REL: the one list of names a request may carry
allowed() {
	local v=$1 r=$2
	case $r in
		releases.json | asset/releases.json | stable.json | "build-$v.tar.gz.sha256" | "build-windows-$v.exe.sha256" | "build-macos-$v.dmg.sha256") return 0 ;;
	esac
	return 1
}

# json_ok FILE EXPR [ARG]: EXPR (JavaScript, the parsed file is j, ARG is process.argv[2]) holds
json_ok() { node -e 'let j; try { j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) } catch { process.exit(1) } process.exit((0, eval)("(j) => " + process.argv[3])(j) ? 0 : 1)' "$1" "${3:-}" "$2"; }

check() {
	local tag=$1 dir=$2 v f r n=0
	[[ $tag =~ ^sign/([0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9]+)(-stable-[0-9]{8}T[0-9]{6}Z)?$ ]] || die "not a sign tag: $tag (sign/<version> or sign/<version>-stable-<YYYYMMDDTHHMMSSZ>)"
	v=${BASH_REMATCH[1]}
	[[ -d $dir && ! -L $dir ]] || die "no $dir folder in the tagged commit"
	# every entry: a plain file (no links, no devices, no folders but asset/), small, on the list
	while IFS= read -r -d '' f; do
		r=${f#"$dir"/}
		if [[ -d $f && ! -L $f ]]; then [[ $r == asset ]] || die "unexpected folder $r"; continue; fi
		[[ -f $f && ! -L $f ]] || die "$r is not a plain file"
		allowed "$v" "$r" || die "$r may not be signed under $tag"
		(($(stat -c %s "$f") <= MAX)) || die "$r is larger than $MAX bytes"
		case $r in
			*.sha256)
				local want=${r%.sha256}; want=${want##*/}
				[[ $(cat "$f") =~ ^[0-9a-f]{64}\ \ ${want//./\\.}$ ]] || die "$r is not one line \"<sha256>  $want\""
				;;
			stable.json)
				[[ $tag == *-stable-* ]] || die "stable.json is signed only under a sign/<version>-stable-<stamp> tag"
				json_ok "$f" 'j.channel === "stable" && j.version === process.argv[2]' "$v" || die "stable.json is not the stable statement for $v"
				;;
			*.json)   # releases.json and asset/releases.json: a release index, not a stable statement or a revocation list under another name
				json_ok "$f" 'j !== null && typeof j === "object" && !Array.isArray(j) && j.channels !== null && typeof j.channels === "object" && Array.isArray(j.releases) && !["channel", "revoked", "sha256", "bundle", "version"].some((k) => k in j)' ||
					die "$r is not a release index (an object with channels and releases, and no channel, revoked, sha256, bundle or version)" ;;
		esac
		n=$((n + 1))
	done < <(find "$dir" -mindepth 1 -print0)
	((n > 0)) || die "nothing to sign in $dir"
	echo "$v"
}

sign() {
	local dir=$1 out=$2 f r dg
	[[ -n ${RELEASE_SIGN_KEY:-} ]] || die "RELEASE_SIGN_KEY (the KMS key's ARN) is not set: the release-sign environment's variable RELEASE_SIGN_KEY_ARN"
	mkdir -p "$out"
	aws kms get-public-key --key-id "$RELEASE_SIGN_KEY" --output text --query PublicKey | base64 -d >"$out/key.der" || die "could not read the KMS key's public half"
	openssl pkey -pubin -inform DER -in "$out/key.der" -out "$out/key.pem" 2>/dev/null || die "the KMS key's public half is not a key"
	openssl pkey -pubin -inform DER -in "$out/key.der" -outform DER | sha256sum | cut -c1-16 >"$out/key-id"
	rm -f "$out/key.der"
	dg=$(mktemp)
	while IFS= read -r -d '' f; do
		r=${f#"$dir"/}; mkdir -p "$out/$(dirname "$r")"
		openssl dgst -sha256 -binary "$f" >"$dg"
		aws kms sign --key-id "$RELEASE_SIGN_KEY" --message "fileb://$dg" --message-type DIGEST --signing-algorithm ECDSA_SHA_256 \
			--output text --query Signature | base64 -d >"$out/$r.sig" || die "KMS did not sign $r"
		openssl dgst -sha256 -verify "$out/key.pem" -signature "$out/$r.sig" "$f" >/dev/null || die "the signature of $r does not verify"
		echo "signed $r"
	done < <(find "$dir" -type f -print0 | sort -z)
	rm -f "$dg"
	echo "key $(cat "$out/key-id")"
}

edge_key() {
	local d=$1
	if [[ ! -e $d/keys.json ]]; then   # trees from before keys by role: the single PEM
		local -a p=("$d"/*.pem); [[ ${#p[@]} -eq 1 && -s ${p[0]} ]] || die "$d holds no single public key and no keys.json"; echo "${p[0]}"; return 0
	fi
	node -e '
		const fs = require("fs"), path = require("path"), d = process.argv[1];
		const m = JSON.parse(fs.readFileSync(path.join(d, "keys.json"), "utf8")), rev = new Set(m.revoked || []);
		const c = (m.keys || []).filter((k) => (k.roles || []).includes("edge") && k.notAfter == null && !rev.has(k.id));
		if (c.length !== 1) { console.error(`ci-sign: keys.json must have exactly one edge key with no notAfter (the Windows app trusts one key), it has ${c.length}`); process.exit(1); }
		if (!/^[A-Za-z0-9._-]+\.pem$/.test(c[0].file)) { console.error("ci-sign: bad key file name"); process.exit(1); }
		console.log(path.join(d, c[0].file));' "$d"
}

case ${1:-} in
	edge-key) [[ $# -eq 2 ]] || die "usage: edge-key KEYS"; edge_key "$2" ;;
	check) [[ $# -eq 3 ]] || die "usage: check TAG DIR"; check "$2" "$3" ;;
	sign) [[ $# -eq 3 ]] || die "usage: sign DIR OUT"; sign "$2" "$3" ;;
	*) die "usage: ci-sign.sh check TAG DIR | sign DIR OUT | edge-key KEYS" ;;
esac
