# Dev setup and testing

## What you need

- **Linux** (macOS works for most of it; the virtual desktops and per-chat systemd scopes are Linux only).
- **Node 24 or newer**, `git`, `bash`, `curl`.
- **Claude Code signed in** (`claude` on your `PATH`, or the SDK's bundled binary) if you want to talk to real chats.
  Most tests do not need it.
- For browser checks: Playwright's headless Chromium (`npx playwright install chromium-headless-shell` from `app/`). The
  checks look for one particular Playwright build; if yours differs, point them at it with
  `CHROME_EXE=~/.cache/ms-playwright/chromium_headless_shell-<n>/chrome-headless-shell-linux64/chrome-headless-shell`.
- For host mode: `python3` and a systemd user session (`loginctl enable-linger` recommended).
- For images: Docker with Compose 2.24 or newer (`buildx` for multi-arch builds).

## Clone and install

```bash
git clone https://github.com/xbenng/build-harness.git build && cd build
git config core.hooksPath .githooks     # pre-push: runs scripts/check.sh when you push to main (or master)
cd app && npm ci && cd ..
```

There is no build step. Edit a file under `app/public/` and reload the page; edit server code and restart the server.

## A throwaway instance

Never develop against an install you use: a test chat is a real Claude Code session and lands in your real history.
`app/test/instance.sh` starts a server with its own temporary state and stops it cleanly:

```bash
eval "$(app/test/instance.sh start)"            # sets BASE, D (its folder), PORT; ready in about half a second
echo "$BASE"                                    # http://127.0.0.1:39xx - open it in a browser
node app/test/e2e-whatever.mjs "$BASE"          # run a check against it
app/test/instance.sh stop "$D"                  # stops it, deletes its test chats' transcripts (both profiles) and $D
```

What it does: picks a free port in 3900-3959, puts `DATA_DIR` and `SCRATCH_DIR` in a fresh `/tmp/build-test-*` folder,
restricts chats to that folder (`RESTRICT_CWD`), sets Haiku as the default model, turns off every push and notification,
puts scheduled jobs in dry-run, and logs to `$D/server.log`. Its projects folder (`PROJECTS_DIR`) defaults to the folder
that contains your checkout, and it configures two profiles, `personal` (`~/.claude`) and `work` (`~/.claude-work`, fine if
missing); pass `ACCOUNTS=personal:` for one. Add `VAR=value` words to override any setting:

```bash
eval "$(app/test/instance.sh start USER_NAME=Alex ACCOUNTS=personal: PROJECTS_DIR=$HOME/code)"
```

Several instances can run at once. Requests from loopback without `X-Forwarded-For` count as local and are allowed, so
`curl "$BASE/api/sessions"` works with no sign-in.

By hand, without the script:

```bash
D=$(mktemp -d /tmp/build-test-XXXX); mkdir -p "$D/data" "$D/scratch"
PORT=3999 DATA_DIR=$D/data SCRATCH_DIR=$D/scratch RESTRICT_CWD=$D node app/server.mjs
# afterwards: node app/test/cleanup.mjs "$D"; rm -rf "$D"
```

## Docker

```bash
docker compose build                    # builds build-app and build-voice from this tree
./install.sh --build                    # or: the installer, building instead of pulling
docker buildx build --platform linux/arm64 -f docker/Dockerfile .   # another architecture (needs QEMU binfmt)
```

Host mode (`./install.sh --mode host`) also installs `runner/build-runner` as a systemd user service. To work on the
runner, run it by hand against a socket in a temporary folder and point a bare-Node server at it with
`CLAUDE_RUNNER=<socket path>`; `app/test/runner-*.test.mjs` show how with a fake `claude`.

## The checks

### `scripts/check.sh`: before every PR

```bash
scripts/check.sh
```

About 10 to 20 seconds. It runs, in parallel where it can:

- `node --check` on every server module and page script;
- `scripts/check-modules.mjs`: every page import resolves to a real file and export, and no top-level name is declared twice;
- `scripts/check-arch.mjs`: the ratchets in `scripts/arch-baseline.json` (see [rules.md](rules.md));
- `scripts/check-loadtime.mjs`: page modules evaluated in a sandbox that fails on any effect at load;
- `scripts/check-bars.mjs` and `scripts/check-spacing.mjs`: design-guide rules for the stylesheets;
- the unit tests, with pushes switched off.

The pre-push hook runs it for you once `core.hooksPath` is set.

#### In a container

`check.sh` needs Linux with GNU tools (macOS's own bash is too old for it) and the programs the tests call. This image has what the `checks`
workflow installs, plus `git`, `tmux` and `procps`; it works on x64 and arm64, so also in Docker Desktop on a Mac:

```bash
docker build -t build-check - <<'EOF'
FROM node:24-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git libvips-tools poppler-utils procps ripgrep tmux \
 && install -d -o node -g node /work /home/node/.npm
USER node
WORKDIR /work
RUN git config --global user.name check && git config --global user.email check@example.com
EOF
```

Then, from the root of your checkout or worktree (uncommitted and new files are included; nothing is written back):

```bash
git ls-files -co --exclude-standard | COPYFILE_DISABLE=1 tar -cf - -T - |
  docker run --rm -i --init -v build-check-npm:/home/node/.npm build-check bash -c '
    tar xf - 2>/dev/null && git init -q && git add -A && git commit -qm check &&
    (cd app && npm ci --no-audit --no-fund) && scripts/check.sh'
```

- The files are copied in rather than mounted: a worktree's `.git` points outside the folder, and a Mac's `node_modules` does not run
  on Linux. A tracked file you deleted must be staged (`git rm`), or `tar` stops at it.
- The virtual desktop tests are skipped, as in the workflow. Do not add Xvnc or `systemd-run` to get them running: some of them, and the
  Office conversion tests, then expect a systemd user session, which a plain container lacks, and fail. Run those on a Linux host.
- Browser checks need Chromium as well: `npx playwright install --with-deps chromium-headless-shell`, run as root.
- Clean up with `docker rmi build-check` and `docker volume rm build-check-npm`.

### Unit tests

```bash
cd app && npm test                         # all of them, in parallel, a few seconds
node --test test/store.test.mjs            # one file
```

Unit tests use `node:test`. Keep them fast and independent: no fixed sleeps (wait for a log line or a condition), no fixed
ports (ask the OS for one: `freePort()` in `test/lib/envprobe.mjs`), temporary folders from `mkdtemp`, and never touch
your real `~/.claude`. Use `test/fake-query.mjs` instead of a real `claude`.

`npm test` and `scripts/check.sh` stop a test file that is still running after 3 minutes and say what it left open
(`test/lib/file-limit.mjs`; `TEST_FILE_LIMIT_MS` changes the limit), and fail a single test after 1 minute. Close a server in the
same `t.after` hook that removes its folder, server first: a hook that fails skips the ones after it, and the file then never ends.

### End-to-end scripts

`app/test/e2e-*.mjs` drive a real server over HTTP (and some a headless browser). Most take the instance's `BASE`:

```bash
eval "$(app/test/instance.sh start)"; node app/test/e2e-<name>.mjs "$BASE"; app/test/instance.sh stop "$D"
```

Some start their own instance or need extra settings on the instance; the header comment of each script says how to run it. End a script with `end(code)`
(`test/lib/end.mjs`) or `summary()` (`test/lib/browser.mjs`), not `process.exit()`.

### Browser checks (smoke)

The page is checked by stubbed-page scripts (`app/test/*-stub.mjs`, a page booted against a scripted backend, some with
recorded goldens) and browser e2e scripts. From `app/`: `node test/scope.mjs` prints which of them the files you changed
need (compared with `main`, or a branch you name) and the perf group to run; `npm run smoke -- --changed` runs just those,
`SMOKE_ONLY=a,b npm run smoke` picks by name, and `npm run smoke` runs everything. Some of these checks rely on fixtures that are not published in this repository yet, so the
maintainer runs the full browser suite when applying your PR. The stubbed-page checks need a shared fixture
(`app/test/page-stub.mjs`) that is not in this repository yet, so expect those to fail here; run the browser e2e scripts
for the area you touched, and say in the PR which you ran.

### Performance

```bash
cd app
node test/perf/run.mjs --quick --only=api     # a server change (app/lib, app/routes, server.mjs): about 20 s
node test/perf/run.mjs --quick --only=page    # a page change: about a minute (phone-sized, CPU slowed 4x)
node test/perf/run.mjs                        # the full run, about 5 minutes: for request-path or page-boot refactors
```

It builds a synthetic 600-chat fixture, measures list latency, event-loop stalls, response sizes, page requests and time
to first row, and compares each with its limit in `app/test/perf/budgets.json`. Exit 0 = within budget, 1 = over budget,
2 = not judged (the machine was busy; run it again on a quiet machine). Paste the final table into your PR for any change
to the request path, the chat list, opening a chat or page boot. One run at a time per machine.

## Cleaning up

`app/test/instance.sh stop` removes what an instance made. If a test crashed: `node app/test/cleanup.mjs <its folder>`
removes the transcripts its chats left in `~/.claude/projects/`, then delete the folder.
