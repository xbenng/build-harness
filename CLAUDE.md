# build: notes for coding agents

build is a web app, used mostly from a phone, that drives real Claude Code sessions on the machine it is installed on. A bug
here can run commands on someone's computer, and every chat shares one server process, so safety and speed come first.

Read before you change anything:

- [CONTRIBUTING.md](CONTRIBUTING.md): how a change gets in, and what needs an issue first.
- [docs/dev/architecture.md](docs/dev/architecture.md): how the parts fit.
- [docs/dev/rules.md](docs/dev/rules.md): the rules every change keeps, and what reviewers look for. It is the full list;
  this page only repeats the ones broken most often.
- [docs/dev/setup-and-testing.md](docs/dev/setup-and-testing.md): what to install, a throwaway instance, and the checks.

Some comments in the code name notes that may not be in this repository (`docs/features/...`, `docs/research/...`). The code
and the pages above are the reference.

## Before you call a change done

1. `scripts/check.sh` passes: syntax, module links, the architecture, load-time, bar and spacing rules, and the unit tests.
   It needs `cd app && npm ci` once.
2. `node app/test/scope.mjs` (from the root; give it your base branch, e.g. `origin/main`, if you have no local `main`)
   lists the files you changed and says which browser checks and which performance run they call for.
   - Browser checks need Playwright and its Chromium (setup-and-testing.md). The stubbed-page checks cannot run in this
     repository, so expect those to fail here; run the browser end-to-end scripts for the area you touched instead.
   - Performance: run `node test/perf/run.mjs --quick --only=<groups>` from `app/` only when it prints `perf: required`,
     and put the table in the pull request. `perf: after merge` and `perf: none` mean no run.
3. A new test fails on the code before your fix. A refactor is pinned first by a test that passes before and after it.
4. A visible change comes with screenshots of both themes. A new endpoint updates `routes.expected.mjs` on purpose; a new
   setting is added to `.env.example`. Golden files change only on purpose, and the pull request says what changed in them.
5. Say in the pull request what you ran and what you could not run.

Test on a throwaway instance (`app/test/instance.sh start`), never on a running install. Tests send nothing (no pushes,
emails or messages), use temporary folders and free ports, and delete only what they made.

## Rules that are easy to break

- **Nothing personal, anywhere you write.** No real host names, addresses, domains, folders, account names, email addresses
  or people's names, and no quotes from a conversation: not in code, comments, tests, fixtures, commit messages, pull request
  text or issue comments. A value that differs per install is a setting in `app/lib/config.mjs` with a generic default;
  examples use `example.com` and the documentation address ranges. Everything pushed here is public the moment it is pushed.
- **The request path is async and does no full rescans.** No `*Sync` call on a request, feed, hook or timer path; no work per
  request that grows with the number of chats or the size of a transcript.
- **Settings through `app/lib/config.mjs`, endpoints through the route table (`app/routes/`), one owner per state file,**
  writes to a temporary file renamed into place.
- **Page code lives in `app/public/js/*.js` behind an `initX(ctx)` that does nothing at load;** `app.js` only wires modules
  together. Use the design tokens, the shared icons and the shared gesture code.
- **Never raise a baseline (`scripts/arch-baseline.json`) or a performance budget (`app/test/perf/budgets.json`) to get a
  change through.** A small, explained cost for a real feature is acceptable: a deliberate rise gives its reason and the old
  numbers in the pull request.
- **Every `claude` start goes through the runner hooks**, or host mode breaks.
- **No new dependency without a reason** in the pull request.

## Open an issue before changing these

The installers (`install.sh`, `install.ps1`), the updater (`app/updater/`), the release keys (`release-keys/`), the compose
files, the workflows under `.github/` and the git hooks (`.githooks/`). A mistake in them reaches every install or weakens a
check, so they are reviewed closely. A typo or an obvious small fix can still be a pull request by itself.

## Working alongside others

Several people and their agents work here at once. Before you start, look for an open issue or pull request on the same
thing; say in an issue what you are taking; leave other people's issues and pull requests alone unless they ask.
Security problems never go in a public issue: see [SECURITY.md](SECURITY.md).
