# Architecture

build is one Node process that serves a static page and runs Claude Code sessions through the
[Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview). There is no framework, no database and no build
step: the server is plain ES modules, the page is plain ES modules loaded straight by the browser, and state is a few JSON
files.

```
browser (phone or desktop)
   │  HTTPS (through your proxy) or http://localhost
   ▼
app/server.mjs ── access checks (allowlist, origin, optional passkey lock)
   │
   ├── route table: app/routes/*.mjs ──► app/lib/*.mjs (features)
   │
   ├── ChatManager (lib/chat.mjs) ──► Agent SDK query() ──► claude (one process per open chat)
   │        │                                                  │
   │        └── feed (lib/feed.mjs, SSE) ◄── events ◄──────────┘
   │
   └── static page: app/public/ (index.html, app.js, js/*.js, app.css, tokens.css)
```

## Where things are

| Path | What |
|---|---|
| `app/server.mjs` | Start-up: reads settings, builds the managers, mounts the route tables, serves `public/`, the access checks |
| `app/lib/config.mjs` | **Every** environment setting, with its default and a one-line comment. Also `LIVE`/`TEST` and `PUSH_SUBJECT` |
| `app/lib/http.mjs` | `json()`, `file()`, `sse()`, `body()`, `HttpError`, the CSP, and the `Routes` table class |
| `app/routes/<group>.mjs` | The endpoints, one file per area, each a list of rows (below) |
| `app/lib/chat.mjs` | `ChatManager`: one live view per chat, starting and resuming Claude Code sessions, the message queue |
| `app/lib/session-index.mjs` | The incremental index of transcripts the chat list is built from |
| `app/lib/protocol.mjs` | Every status key, event type and feed frame the server and page exchange |
| `app/lib/feed.mjs` | The server-sent event feed: frames that say what changed; pages refetch what they show |
| `app/lib/store.mjs` | `readJson()` / `writeJsonAtomic()` for state files under `DATA_DIR` |
| `app/lib/runner.mjs`, `lib/scope.mjs` | How a `claude` process is started: directly, in a systemd scope, or through the host runner |
| `app/public/app.js` | The page's wiring: imports, `initX()` calls in boot order, the keyboard map, view routing, the feed handler |
| `app/public/js/*.js` | Page features, one module each, behind `initX(ctx)` |
| `app/public/tokens.css`, `app.css` | Design tokens (colours, type, space, radius, motion) and component styles |
| `app/tools/` | Helper programs: the control MCP server chats use (`build-mcp.mjs`) and the jobs wrapper |
| `app/test/` | Unit tests (`*.test.mjs`), end-to-end scripts (`e2e-*.mjs`), stubbed-page checks (`*-stub.mjs`), perf (`perf/`) |
| `scripts/` | `check.sh` and the checks it runs, `arch-baseline.json` |
| `runner/` | The host-mode runner (`build-runner`, Python standard library only) and its Windows variant |
| `docker/`, `compose*.yaml`, `install.sh`, `.env.example` | Packaging: images, compose files, the installer, every setting |
| `app/office/` | The Office converter that Docker installs run in a container of its own, with no network and no mounts |
| `voice-svc/` | The optional local speech service (speech to text, text to speech) |

## Conversations are Claude Code's, not build's

build stores no conversations. Every chat is an ordinary Claude Code transcript under
`~/.claude/projects/<folder key>/<id>.jsonl` (for each configured profile), so `claude --resume <id>` opens any chat in a
terminal and a chat started in a terminal shows up in build. build's own state (pins, read marks, model picks, archive,
passkeys, push subscriptions, uploads) lives in `DATA_DIR`, one owner module per file.

## The server

- **One process for every chat.** Anything that blocks the event loop stalls every chat and every stream, which is why the
  request path is strictly async (see [rules.md](rules.md)).
- **Access** is checked before routing: the connection must come from loopback, a `DIRECT_ALLOW` peer, or the
  `TRUSTED_PROXY`; through the proxy, the client's `X-Forwarded-For` address must be in `ALLOW_IPS`. State-changing requests
  must carry an allowed `Origin`. The optional passkey lock sits on top. [SECURITY.md](../../SECURITY.md) has the model.
- **The route table.** An endpoint is a row in `app/routes/<group>.mjs`:

  ```js
  export function pinsRoutes({ chat }) {
  	return [
  		['PUT', '/api/pins', async ({ req, res }) => json(res, 200, chat.setPinOrder((await body(req)).ids))],
  		// [method, pattern, handler(ctx), { ctl, open, bearer, where }]
  	];
  }
  ```

  Patterns match decoded path segments (`/api/sessions/:id`, a trailing `**` for the rest), `where` restricts a
  parameter by regex, and the flags declare who may call it (`ctl: 'never'` = never from a chat's own tools). The group
  function receives the managers it needs and is mounted in `server.mjs`. `app/test/routes.test.mjs` pins every row
  against `routes.expected.mjs`; re-record it deliberately (`RECORD=1` prints the observed table) when you add or change one.
- **The feed.** Pages hold one server-sent event stream. Frames are small and say *what* changed (a chat's status, a list
  change, a ping); the page refetches only what it shows. New frame types and status keys go in `lib/protocol.mjs`.
- **Features get their dependencies injected** (functions, not the whole `ChatManager`), so they can be tested without a
  real `claude` (`app/test/fake-query.mjs` stands in for the SDK).

## Settings: `lib/config.mjs`

Every environment variable is read in `lib/config.mjs`, exported with its default and a comment, and imported where it is
used. Per-install values (the public URL, the user's name, host labels, folders) have a generic default, often empty,
which makes the feature hide itself. Anything that leaves the machine (a phone push) goes through the notification router (`lib/notify.mjs`),
whose senders (APNs, UnifiedPush) work only for the real service (`LIVE`), so tests and throwaway instances never push. The user-facing
list of settings is `.env.example`; keep the two in step.

Text that Claude or the user reads refers to the person through `USER_NAME` (with they/them), never a hard-coded name.

## Chats and the Agent SDK

`ChatManager` (`lib/chat.mjs`) owns one live view per open chat. Opening or sending to a chat calls the SDK's `query()`
with the chat's folder, model, effort, profile and build's own MCP tools (question cards, wake-ups, `run_script`, desktops,
and so on), then streams the SDK's messages into the transcript view and the feed. Messages sent while Claude is working
are queued and delivered at the next step. Several profiles (Claude logins) can be configured with `ACCOUNTS`; each chat
runs with its profile's config directory.

**Every `claude` start goes through the runner hooks** in `lib/runner.mjs` and `lib/scope.mjs`: SDK calls pass
`spawnClaudeCodeProcess: runnerSpawner()`, chats use `chatSpawner()`, and one-off `claude <command>` calls use `claudeExec()`.
Never spawn `claude` directly: host mode depends on these hooks.

## Run modes

| Mode | Where the server runs | Where `claude` runs | How |
|---|---|---|---|
| **Bare Node** (development) | on your machine | on your machine, as you | `node app/server.mjs`; with a systemd user session each chat gets its own scope |
| **Docker, sandboxed** (default install) | in the `build` container | in the same container | `compose.yaml`; chats see only the mounted projects folder |
| **Docker, host mode** | in the container | on the host, as you | `compose.host.yaml` + `runner/build-runner` |

In **host mode** the container cannot start host processes, so a small runner on the host listens on a Unix socket in
`$XDG_RUNTIME_DIR`, mounted into the container (`CLAUDE_RUNNER` = the socket's path). The server's runner hooks send it a request (argv, cwd, env), the runner starts
the pinned `claude` binary (copied out of the image by `install.sh`, so versions match) in its own systemd scope, and pipes
stdio back. On Windows, `runner/windows/build-runner.mjs` speaks the same protocol over TCP on loopback with a token
(`CLAUDE_RUNNER=tcp://…`, `CLAUDE_RUNNER_TOKEN`), and folders are mapped between the container and Windows with
`HOST_PATH_MAP` (`lib/host-history.mjs`).

Optional compose overlays: `compose.history.yaml` shares the host's Claude Code history with the container (macOS and
Linux), `compose.history-windows.yaml` does the same for a Windows host with path mapping. The `https` compose profile adds a Caddy TLS
proxy (`install.sh --access caddy`). The images are built for `linux/amd64` and `linux/arm64` by the maintainer's release pipeline (gated, scanned, then pushed to GHCR); this repository has no workflow that builds or pushes images.

## The page

- **No bundler.** `index.html` loads `app.js` as a module; `app.js` imports `/js/<name>.js`. Each module `app.js` imports
  has a `<link rel="modulepreload">` in `index.html`, so the browser fetches them in parallel.
- **`app.js` is wiring only.** A feature lives in `public/js/<name>.js` behind `export function initX(ctx)`: it takes
  what it needs from `ctx` and returns what other modules call. Modules do nothing when they are loaded; all listeners,
  timers and requests start inside `initX`, so the boot order is the order of the init calls.
- **The CSP allows no inline script**: no `<script>` bodies, `on*=` attributes, `eval` or `new Function`.
- **Lists repaint by keyed reconcile**, not by rebuilding a panel.
- **Pure modules shared with the server** (no DOM, no IO) live in `public/js/` and `lib/` imports them by relative path.
- Other pages (`public/voice/`, `public/desktop/`, `public/viz/`, `public/share/`, `public/terminal/`) follow the same rules.

## Where to look for a feature

Search `app/routes/` for the endpoint the page calls (the browser's network panel shows it), then follow the handler into
`app/lib/`. For a page feature, search `app/public/js/` for the element id or the visible text, and `app.js` for its
`initX`. Tests are named after what they cover (`app/test/<feature>.test.mjs`, `e2e-<feature>.mjs`, `<feature>-stub.mjs`).
