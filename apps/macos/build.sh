#!/bin/sh
# Build the Mac app. Run ON A MAC with Xcode and xcodegen, inside a logged-in desktop session (codesign needs the login keychain;
# from another machine, start it through launchd in the gui/<uid> domain: see docs/features/macos-app.md "Building").
#   ./build.sh check     the Swift table checks only (swiftc, no Xcode project)
#   ./build.sh debug     a Debug build, signed for development, copied to ~/Applications/Build.app
#   ./build.sh keys      make (once) or print the Sparkle update key; writes Config/Sparkle.xcconfig
#   ./build.sh release   archive, sign with Developer ID, notarise, staple; writes build/out/<version>/: Build-<version>.dmg,
#                        Build-<version>.zip (Sparkle's archive), appcast.xml (signed with the Sparkle key), release.json
# Settings: Config/Base.xcconfig + Config/Local.xcconfig. Apple credentials: an App Store Connect API key (Admin) in
# ~/.appstoreconnect/asc.env (ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID) for development signing and notarisation; release signs
# with the Developer ID certificate in the login keychain and the Developer ID profile DEVID_PROFILE (docs/features/macos-app.md,
# "Building and releasing"). Sparkle's private key lives in the login keychain (Sparkle's generate_keys puts it there).
# Environment: BUILD_VERSION (default from the date, 2026.12.17-1 style), FEED_BASE (the address the appcast's download links point
# at; default the server's /app/mac/).
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:$PATH"
cd "$(dirname "$0")" || exit 1
MODE=${1:-debug}
set -e

say() { printf '%s\n' "$*"; }
fail() { say "BUILD FAILED: $*"; exit 1; }

if [ "$MODE" = check ]; then
	swiftc -o /tmp/build-mac-serveraddr Sources/ServerAddress.swift Tests/ServerAddressCheck/main.swift && /tmp/build-mac-serveraddr
	swiftc -o /tmp/build-mac-keys Sources/LinkPolicy.swift Tests/LinkPolicyCheck/main.swift && /tmp/build-mac-keys
	swiftc -o /tmp/build-mac-panelplace Sources/PanelPlace.swift Tests/PanelPlaceCheck/main.swift && /tmp/build-mac-panelplace
	say "CHECK DONE"; exit 0
fi

AUTH=""
if [ -f "$HOME/.appstoreconnect/asc.env" ]; then
	. "$HOME/.appstoreconnect/asc.env"
	AUTH="-authenticationKeyPath $ASC_KEY_PATH -authenticationKeyID $ASC_KEY_ID -authenticationKeyIssuerID $ASC_ISSUER_ID"
fi
xcodegen generate --quiet || fail "xcodegen"
setting() { xcodebuild -project Build.xcodeproj -scheme Build -derivedDataPath build/dd -showBuildSettings 2>/dev/null | awk -v k="$1" '$1 == k { sub(/^[^=]*= /, ""); print; exit }'; }
TEAM=$(setting DEVELOPMENT_TEAM)

if [ "$MODE" = debug ]; then
	rm -rf build/Debug
	ok=0; xcodebuild -project Build.xcodeproj -scheme Build -configuration Debug -derivedDataPath build/dd -allowProvisioningUpdates $AUTH \
		CONFIGURATION_BUILD_DIR="$PWD/build/Debug" build > build/debug.log 2>&1 || ok=1
	grep -E "error:|warning: .*(provision|sign)|BUILD (SUCCEEDED|FAILED)" build/debug.log | sort -u
	[ $ok = 0 ] && [ -x build/Debug/Build.app/Contents/MacOS/Build ] || fail "no app was built (build/debug.log)"
	mkdir -p "$HOME/Applications"; pkill -x Build 2>/dev/null || true
	rm -rf "$HOME/Applications/Build.app"; cp -R build/Debug/Build.app "$HOME/Applications/Build.app"
	codesign -dv "$HOME/Applications/Build.app" 2>&1 | grep -E "Authority=|TeamIdentifier" | head -3
	say "BUILD DONE: $HOME/Applications/Build.app"; exit 0
fi

if [ "$MODE" = keys ]; then
	# Sparkle's EdDSA key: made once, kept in the login keychain (generate_keys); prints the public half for Config/Sparkle.xcconfig
	GK=$(find build/dd/SourcePackages/artifacts -type f -name generate_keys -path '*/bin/*' 2>/dev/null | head -1)
	[ -n "$GK" ] || fail "generate_keys not found (build once first)"
	key() { "$GK" -p 2>/dev/null | grep -E '^[A-Za-z0-9+/]{43}=$' | head -1; }
	PUB=$(key)
	[ -n "$PUB" ] || { "$GK" > build/keys.log 2>&1 || true; PUB=$(key); }
	[ -n "$PUB" ] || fail "no Sparkle key (build/keys.log)"
	printf '// Sparkle EdDSA public key (the private half: the build Mac login keychain)\nSPARKLE_PUBLIC_KEY = %s\n' "$PUB" > Config/Sparkle.xcconfig
	say "SPARKLE_PUBLIC_KEY = $PUB"; say "BUILD DONE: keys"; exit 0
fi
[ "$MODE" = release ] || fail "unknown mode $MODE (check | debug | keys | release)"
[ -n "$AUTH" ] || fail "no App Store Connect key (~/.appstoreconnect/asc.env): needed for the archive and notarisation"
N=$(date +%y%m%d%H%M)
V=${BUILD_VERSION:-$(date +%Y.%m.%d)-$(date +%H%M)}
OUT="build/out/$V"; A="build/Build.xcarchive"; E="build/export"
rm -rf "$A" "$E" "$OUT"; mkdir -p "$OUT"
say "archiving $V ($N)"
xcodebuild -project Build.xcodeproj -scheme Build -configuration Release -derivedDataPath build/dd -archivePath "$A" \
	-allowProvisioningUpdates $AUTH BUILD_VERSION="$V" BUILD_NUMBER="$N" archive > build/archive.log 2>&1 || fail "archive: $(grep -E 'error:' build/archive.log | sort -u | head -5)"
[ -d "$A" ] || fail "archive (build/archive.log)"
# Developer ID signing: with the certificate + key in the login keychain (made by the Account Holder; an Admin API key cannot use the
# cloud-managed one) export manually with the Developer ID profile DEVID_PROFILE (needed for push; made with the API, see
# docs/features/macos-app.md). Without a local identity, fall back to automatic (cloud-managed) signing.
DEVID=$(security find-identity -v -p codesigning | awk -F'"' '/Developer ID Application/ { print $2; exit }')
if [ -n "$DEVID" ]; then
	BUNDLE=$(setting PRODUCT_BUNDLE_IDENTIFIER); PROF=${DEVID_PROFILE:-Build Developer ID}
	[ -n "$BUNDLE" ] || fail "no bundle id (xcodebuild -showBuildSettings)"
	found=""; for f in "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"/*.provisionprofile "$HOME/Library/MobileDevice/Provisioning Profiles"/*.provisionprofile "$HOME/Library/MobileDevice/Provisioning Profiles"/*.mobileprovision; do
		[ -f "$f" ] && [ "$(security cms -D -i "$f" 2>/dev/null | plutil -extract Name raw -o - - 2>/dev/null)" = "$PROF" ] && { found=1; break; }
	done
	[ -n "$found" ] || fail "Developer ID profile '$PROF' is not installed on this Mac (make or download it: ~/.config/build-mac/asc.py, docs/features/macos-app.md)"
	SIGNING="<key>signingStyle</key><string>manual</string><key>signingCertificate</key><string>Developer ID Application</string>
<key>provisioningProfiles</key><dict><key>$BUNDLE</key><string>$PROF</string></dict>"
	EXPORT_AUTH=""; say "signing with $DEVID, profile $PROF"
else
	SIGNING="<key>signingStyle</key><string>automatic</string>"; EXPORT_AUTH="-allowProvisioningUpdates $AUTH"
fi
cat > build/ExportOptions.plist <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>developer-id</string><key>teamID</key><string>$TEAM</string>
$SIGNING<key>destination</key><string>export</string>
</dict></plist>
PL
xcodebuild -exportArchive -archivePath "$A" -exportPath "$E" -exportOptionsPlist build/ExportOptions.plist $EXPORT_AUTH \
	> build/export.log 2>&1 || { grep -iE "error" build/export.log | sort -u | head -8; fail "export (full log: build/export.log)"; }
APP="$E/Build.app"
[ -d "$APP" ] || fail "export made no app"
codesign --verify --deep --strict "$APP" || fail "the exported app's signature does not verify"
codesign -dv "$APP" 2>&1 | grep -E "Authority=Developer ID|TeamIdentifier" | head -2

# notarise the app (zip), staple it, then make the DMG from the stapled app and notarise + staple the DMG too
NOTARY="--key $ASC_KEY_PATH --key-id $ASC_KEY_ID --issuer $ASC_ISSUER_ID"
ditto -c -k --keepParent "$APP" build/notarize.zip
say "notarising the app (a few minutes)"
xcrun notarytool submit build/notarize.zip $NOTARY --wait > build/notary-app.log 2>&1 || true
grep -q "status: Accepted" build/notary-app.log || { cat build/notary-app.log | tail -8; fail "notarisation of the app"; }
xcrun stapler staple "$APP" > /dev/null || fail "staple app"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$OUT/Build-$V.zip"

STAGE=build/dmg; rm -rf "$STAGE"; mkdir -p "$STAGE"; cp -R "$APP" "$STAGE/"; ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname "Build" -srcfolder "$STAGE" -ov -format UDZO "$OUT/Build-$V.dmg" || fail "hdiutil"
IDENT=$(security find-identity -v -p codesigning | awk -F'"' '/Developer ID Application/ { print $2; exit }')
[ -n "$IDENT" ] && codesign --sign "$IDENT" --timestamp "$OUT/Build-$V.dmg"
say "notarising the DMG"
xcrun notarytool submit "$OUT/Build-$V.dmg" $NOTARY --wait > build/notary-dmg.log 2>&1 || true
grep -q "status: Accepted" build/notary-dmg.log || { tail -8 build/notary-dmg.log; fail "notarisation of the DMG"; }
xcrun stapler staple "$OUT/Build-$V.dmg" > /dev/null || fail "staple dmg"
spctl -a -t open --context context:primary-signature -v "$OUT/Build-$V.dmg" 2>&1 | head -2

# Sparkle: the appcast lists the zip, signed with the EdDSA key in the login keychain
SP=$(find build/dd/SourcePackages/artifacts -type f -name generate_appcast -path '*/bin/*' 2>/dev/null | head -1)
if [ -n "$SP" ] && [ -n "$(setting SPARKLE_PUBLIC_KEY)" ]; then
	FEED=${FEED_BASE:-$(setting BUILD_DEFAULT_SERVER)/app/mac/}
	# from a folder holding only the zip: Sparkle refuses two archives of one version ("Duplicate updates"), and the DMG is one too
	rm -rf build/appcast-in; mkdir -p build/appcast-in; cp "$OUT/Build-$V.zip" build/appcast-in/
	"$SP" --download-url-prefix "$FEED" -o "$OUT/appcast.xml" build/appcast-in > build/appcast.log 2>&1 || { tail -5 build/appcast.log; fail "generate_appcast"; }
else
	say "no Sparkle key set (Config SPARKLE_PUBLIC_KEY): no appcast"
fi
printf '{"version":"%s","build":"%s","dmg":"Build-%s.dmg","zip":"Build-%s.zip","made":"%s"}\n' "$V" "$N" "$V" "$V" "$(date -u +%FT%TZ)" > "$OUT/release.json"
ls -la "$OUT"
say "BUILD DONE: $PWD/$OUT"
