#!/usr/bin/env bash
# The pre-merge check: syntax of every module and page script, that the page modules link (scripts/check-modules.mjs), the architecture ratchets
# (scripts/check-arch.mjs, check-private.mjs, check-loadtime.mjs), and the unit suite with pushes switched off, which runs alongside the quick stages.
# A pass on a clean tree writes its tree hash to <git dir>/check-ok, and the pre-push hook skips a second check of that same tree.
# Run it before landing on master (git push . HEAD:master); .githooks/pre-push runs it for you once
# `git config core.hooksPath .githooks` is set (on since 2026-11-26). Exit code is non-zero on any failure.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; cd "$ROOT/app" || exit 1
unset $(git rev-parse --local-env-vars 2>/dev/null) 2>/dev/null   # run from a git hook: tests that use git in temp folders must not see this repo
# a fresh worktree has no node_modules: link the installed runtime's (complete for the unit tests; no playwright)
if [[ ! -e node_modules ]]; then for m in "$HOME/.local/opt/build/app/node_modules" "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/app/node_modules"; do
	[[ -d $m ]] && { ln -s "$m" node_modules; echo "check: linked node_modules -> $m" >&2; break; }; done; fi
# the unit suite (the slow part) starts first, in the background, so the quick stages below run while it does; its output is printed after
# them; a quick stage that fails waits for it (see fail) and exits 1. Its own temp folders (os.tmpdir()) go under TMPDIR=$T/tmp and leave with $T (/tmp is RAM-backed
# here; 70,000 test folders had piled up).
T="$(mktemp -d /tmp/check-XXXX)"; mkdir -p "$T/bin" "$T/tmp"; printf '#!/bin/sh\nexit 0\n' >"$T/bin/notify"; chmod +x "$T/bin/notify"
unit_pid=""; trap '[[ -n $unit_pid ]] && kill -- -"$unit_pid" 2>/dev/null; rm -rf "$T"' EXIT
# the live unit's job settings a chat shell inherits since the cjob cut-over (JOBS_CLOCK=systemd, the real JOBS_DIR, JOBS_RUNNER_DEFAULT=build...):
# tests expect the defaults, and a test server must never see the real units or jobs folder (2026-12-01)
jobenv=(); for v in $(compgen -e); do [[ $v == JOBS_* || $v == CJOB_* || $v == NAS_PROBE ]] && jobenv+=(-u "$v"); done
set -m   # the suite gets a process group of its own, so a failed quick stage stops it with all its children
env -u HOST -u TRUSTED_PROXY -u ALLOW_IPS -u ORIGINS -u PUSH_SUBJECT -u PORT -u BUILD_CTL_SOCKET -u BUILD_PROGRESS -u BUILD_LIVE -u OWNER_EMAILS "${jobenv[@]}" \
	TMPDIR="$T/tmp" PATH="$T/bin:$PATH" USER_NAME=Ben BOARD_NOTIFY=0 VOICE_NOTIFY=0 SHARE_NOTIFY=0 timeout 300 node --import ./test/lib/file-limit.mjs --test --test-timeout=60000 test/*.test.mjs >"$T/unit.out" 2>&1 &
unit_pid=$!; set +m
# a quick stage failed: let the suite finish (output dropped) rather than kill it mid-test, which orphaned what tests start detached (the
# desktop test's Xvnc) and raced the rm of $T; a failure costs the suite's ~10 s, a pass costs nothing
fail() { echo "$1" >&2; wait "$unit_pid" 2>/dev/null; unit_pid=""; exit 1; }
# syntax: public/js/*.js (the page's ES modules) and public/app.js are found by the find below; app/package.json has type module, so node --check
# parses them as modules. 8 shells at once, 8 files each (one file at a time took 3.3 s, this about 0.6 s)
if ! (ls ./*.mjs lib/*.mjs routes/*.mjs tools/*.mjs 2>/dev/null; find public -name '*.js' -not -path '*/vendor/*' -not -path '*/node_modules/*') |
	xargs -P 8 -n 8 sh -c 'bad=0; for f; do node --check "$f" 2>&1 || { echo "syntax: $f" >&2; bad=1; }; done; exit $bad' _; then
	fail "check: syntax errors above"; fi
# the page modules must link: every import has its export, every file exists (node --check cannot see this; a miss blanks the page)
node --experimental-vm-modules --no-warnings "$ROOT/scripts/check-modules.mjs" "$ROOT/app/public" || fail "check: page modules do not link"
# architecture ratchets (sync IO, process.env, file sizes, raw process.exit, modulepreload), then the load-time check: scripts/check-arch.mjs against scripts/arch-baseline.json
node "$ROOT/scripts/check-arch.mjs" || fail "check: architecture ratchet failed (see above; node scripts/check-arch.mjs --update records a fall, and --update --rise \"reason\" a deliberate rise)"
# no private values (Ben's domains, LAN, NAS paths, machines) in shipped code: build is also packaged for others (docs/features/packaging.md)
if [[ -f $ROOT/scripts/check-private.mjs ]]; then node "$ROOT/scripts/check-private.mjs" || fail "check: private values in code (see above)"; fi   # not in the public export (it names them)
# the public export's own guard (every file, comments too, scripts/private-words.txt) over the working tree, as release.sh's gate runs it:
# check-private above allows comments and reads only the server and page folders, so a machine name in a comment or a new apps/ folder merged
# and then stopped every release for hours (2026-12-18). Under a second; not in the public export.
if [[ -f $ROOT/scripts/export-public.sh ]]; then
	xref=$(git -C "$ROOT" stash create 2>/dev/null); xref=${xref:-HEAD}   # the tracked working tree as a commit; nothing is stashed
	if ! bash "$ROOT/scripts/export-public.sh" "$T/export" --ref "$xref" >"$T/export.log" 2>&1; then
		grep -vE '^  ' "$T/export.log" | tail -8 >&2; fail "check: the public export refuses this tree (private strings or a secret; scripts/private-words.txt)"
	fi
fi
# page modules do nothing at load: evaluated in a vm with recording browser globals (scripts/check-loadtime.mjs)
node "$ROOT/scripts/check-loadtime.mjs" || fail "check: a page module does work at load (see above)"
# no bar that bends round a rounded corner: a thick left border or inset-shadow bar on an element rounded on its left (design guide §9)
node "$ROOT/scripts/check-bars.mjs" || fail "check: a bar bends round a rounded corner (see above; use the straight ::before bar or mark /* bar-ok: why */)"
node "$ROOT/scripts/check-spacing.mjs" || fail "check: spacing off the 4 px grid (see above; use 0, 2, 4, 6, 8, 12, 16… or mark /* sp-ok: why */)"
wait "$unit_pid"; rc=$?; unit_pid=""; cat "$T/unit.out"
[[ $rc == 0 ]] || { echo "check: unit tests failed" >&2; exit 1; }
# a passed check of a clean tree is remembered by its tree hash: the pre-push hook then skips a second check of the very same tree
if [[ -z "$(git status --porcelain 2>/dev/null)" ]]; then git rev-parse 'HEAD^{tree}' >"$(git rev-parse --git-dir)/check-ok" 2>/dev/null; fi
echo "check: ok"
