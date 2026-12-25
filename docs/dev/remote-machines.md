# Remote machines: design

Status: milestones 1–9 built on branch `feat/remote-machines` (2026-12-18). Goal: one build server runs chats whose `claude` runs on **other machines**,
including machines behind NAT or a firewall, with no shared filesystem and over connections that drop.

The UX is modelled on `code tunnel` and `claude rc`: you run one command on a machine, it shows a code, you enter the code in
build, and from then on the machine appears in build's machine picker whenever it is online.

## Pieces

```
 phone ──► build server ──wss──►  build-relay  ◄──wss── build-agent (laptop)
           (as today)             (public box)  ◄──wss── build-agent (lab PC)
                                                ◄──wss── build-agent (…)
```

| Piece | Where | What it is |
|---|---|---|
| **build-relay** | `relay/`, one small container on a publicly reachable host (`compose.relay.yaml`, behind Caddy for TLS) | Forwards **opaque, end-to-end encrypted** frames between the build server and each agent. Holds no secrets that let it read or forge traffic. Zero dependencies (Node). |
| **build-agent** | `agent/build-agent.mjs` on each machine: **Linux, macOS and Windows**. Zero dependencies; runs on a pinned Node (24.7 or newer, for ML-KEM and ML-DSA) that its installer downloads and checks against nodejs.org's signed checksums, so the machine needs no Node of its own. Runs as a systemd user service, launchd agent, Windows scheduled task (at logon), or in the foreground | Dials out to the relay and keeps reconnecting. Starts the pinned `claude`, keeps it running across disconnects, serves file operations and terminals, confined to roots the machine's owner chose. Process handling on Windows reuses the Windows runner's (`runner/windows/build-runner.mjs`: stdin EOF as the gentle stop, `taskkill /T` for the tree). |
| **server side** | `app/lib/machines.mjs` (registry), `app/lib/relay-link.mjs` (connection, secure channel, streams), `app/lib/machine.mjs` (the abstraction) | Everything in build that touches "the machine the chat runs on" goes through a `Machine` object. `local` is today's behaviour. |

Both connections are outbound WebSockets on 443, so the agent works from anywhere that can browse the web, and the build server
needs no inbound port for this feature.

## Security model

build is a remote shell; this feature extends it to every paired machine, so the design assumes the relay can be compromised.

**Post-quantum from the start.** The December 2026 NSA advisory drops EdDSA and curves other than P-384/P-521 from its approved
list, and the reading of it (words.filippo.io/nsa-advisory) is that X25519/Ed25519 may be weaker than believed, while ML-KEM and
ML-DSA are holding up. This protocol is new, so it uses no classical-only primitive for anything that matters:

| Job | Primitive | Why |
|---|---|---|
| Identity and certificate signatures | **ML-DSA-65** (FIPS 204), pure | No elliptic curve to lean on; 1952-byte keys and 3309-byte signatures are fine for a handshake and a certificate. |
| Key exchange | **X25519MLKEM768** hybrid: ML-KEM-768 (FIPS 203) encapsulation plus X25519, both shared secrets fed to the KDF | Secure if *either* holds; the hybrid the advisory now accepts (RFC 10024 style) and the one TLS stacks ship. |
| KDF | HKDF-SHA-384 | |
| Frames | AES-256-GCM (one key per direction, nonce = frame counter) | 256-bit symmetric keys are unaffected by Grover in practice. |
| Fingerprints | SHA-384 of the ML-DSA public key, shown as 12 words or 24 hex digits | |

All of it is in Node's `node:crypto` (OpenSSL 3.5) from Node 24.7: `generateKeyPair('ml-dsa-65')`, `('ml-kem-768')`,
`crypto.encapsulate/decapsulate`. No third-party crypto. The `alg` field in every key file, certificate and handshake leaves room
to move to ML-DSA-87 / ML-KEM-1024 without a flag day. TLS to the relay is whatever the relay's proxy offers (prefer
X25519MLKEM768 in Caddy); it is defence in depth only, since the channel above does not rely on it.

- **Keys.** The build server and each agent have an ML-DSA-65 identity key (generated on first run, mode 600 or the Windows
  user-only ACL, never leaves the box).
- **Pairing.** In build, Settings → Machines → Add a machine asks for the machine's name, then makes a one-time **pairing key**
  (the server key id + a 16-byte token; 10 minutes) and shows it inside ready-to-paste commands: a
  one-liner for Linux/macOS and one for Windows PowerShell that download the agent from this server through the relay
  (`GET /v1/agent.tar.gz?t=<tag>`, only while the key is valid; the same files agents update to, made into a .tar.gz by build) into
  a temp folder, check the SHA-256 the command carries (the relay is not trusted with it), and run the installer
  (which pairs and sets up the login service; the Windows one installs Node LTS with winget first if none is found), plus the bare
  `build-agent pair --relay … --key … --name …`. The name is limited to letters, digits, space and `._()-` so it sits inside
  single quotes in both shells. The agent sends the relay only the token's tag and an HMAC proving it holds the token; build
  checks it, signs a **machine certificate** (agent public key, machine id, the name chosen in build, server key id) and sends it
  with the server's public key. The agent checks that key against the key id in the pairing key, pins it, and prints its
  fingerprint to compare with Settings → Machines.
- **Removal.** Removing a machine revokes it at the relay; its agent logs why and exits 0, so systemd (`Restart=on-failure`),
  launchd (`KeepAlive SuccessfulExit=false`) and the Windows task (restart on failure) all leave it stopped.
- **Relay admission.** The relay is configured with the server public key(s) it serves (`RELAY_OWNERS`, set by
  `build-relay add-owner <key>`, printed by build). It admits a server that proves possession of an owner key (signed challenge)
  and an agent that presents a certificate signed by an owner key plus a signed challenge. Anyone else gets only the pending
  pairing queue. Revocation: build signs a revocation list the relay enforces; the server also forgets the key, so a revoked
  agent cannot complete the end-to-end handshake even on a relay that ignores the list.
- **End-to-end channel**, independent of TLS to the relay: per connection, the agent sends an ephemeral X25519 key and an
  ephemeral ML-KEM-768 encapsulation key; the server answers with its X25519 share and an ML-KEM ciphertext; each side signs the
  whole handshake transcript with its ML-DSA-65 identity key; HKDF-SHA-384 over both shared secrets and the transcript hash
  derives one AES-256-GCM key per direction; nonces are frame counters (replay or reorder = drop the connection). Ephemeral keys
  give forward secrecy. The relay sees connection metadata and sizes, never contents.
- **What the agent will do.** Only: start the pinned `claude` (arguments, cwd, env from build, as the runner does today), the
  file operations below inside its configured roots (default: the user's home), a login shell for the in-app terminal
  (`--no-shell` turns it off), and the `buildctl` bridge. No arbitrary program execution beyond what `claude` itself and the shell
  already imply. Each start is logged on the machine.
- **Claude logins and spare tokens.** A remote chat runs on the machine's own Claude sign-in (its `~/.claude`), so claude.ai
  connectors and synced skills work there as they do in a terminal; signing a machine in is guided from build (milestone 9). When a
  spare login or API key pays for a remote chat (see "Usage limits and accounts"), build sends that token in the process's environment,
  exactly as for a chat here: the channel is end-to-end encrypted, and the agent keeps it in that process only, never on disk. (A
  build server can already run anything on its machines, so keeping tokens off them would protect nothing.)
- **What a machine answers is checked before the server uses it** (`app/lib/machine-answers.mjs`). A paired machine can run
  anything on itself, but it must not reach the server: every transcript path it reports must match the agent's own rule (an
  optional `@<profile key>/`, one folder name, the session id asked for, `.jsonl`) and stay inside that machine's cache folder;
  sizes and times must be whole, non-negative and bounded; a copy is never written through a link; a copy fetched whole is at
  most 1 GiB (and the search copies' own limit holds for what the machine reports when asked, not only for what it listed);
  answers of the wrong shape are dropped, and a frame the server cannot read ends that one process. A new call that writes what
  a machine sends onto this disk goes through these checks.

## Inside the channel: streams

One secure channel per agent, multiplexing streams. Frame: `stream id (u32) | type (u8) | seq (u32) | payload`.

| Stream kind | Purpose | Notes |
|---|---|---|
| `claude` | A chat's process | Same semantics as the runner protocol (`I/E/K/W` in, `P/O/R/X/F` out), so `RunnerProcess` is reused. **Survives disconnects**: the agent keeps the process and a bounded replay buffer (default 16 MB per process); on reconnect the server sends `resume {stream, lastSeq}` and gets the missed output. A process whose buffer overflows, or that is not resumed within `AGENT_ORPHAN_MIN` (default 30), is stopped. |
| `rpc` | File and session operations | JSON request/response, one at a time per stream, many streams in flight. Timeouts are the caller's (`Machine` gives every call one). |
| `pty` | In-app terminal | A login shell in the chat's folder; resize frames; same resume rule as `claude`. |
| `ctl` | `buildctl` for a remote chat | The agent runs `build-mcp.mjs` (shipped with the agent) and carries its control requests back to the server, authenticated with the per-chat token as Windows host mode does, so the control door is never exposed on a network. |
| `blob` | Bulk bytes | Attachments up, file viewer and transcripts down, the pinned `claude` binary when needed. Chunked, flow-controlled. |

## The abstraction: `Machine`

```js
const m = machines.get(view.machine || 'local');
m.id, m.label, m.online, m.platform                     // 'local' is always online
m.spawner(scope, opts)        // for options.spawnClaudeCodeProcess (local: today's chatSpawner/runnerSpawner)
m.exec(args, opts)            // `claude ARGS` to completion (claudeExec)
m.fs.stat / readdir / readFile(path, {start, end}) / readTail / writeFile (atomic) / rename / mkdir / rm / realpath
m.claudeDir(account)          // that machine's config dir for a profile
m.sessions.list(account) / info(id, cwd) / messages(id, cwd)   // transcripts, fetched on demand
m.pty(cwd, size)              // the terminal
m.put(bytes, name) -> path    // an attachment, placed in that machine's upload folder (over 8 MiB: in pieces, upload.part)
```

`LocalMachine` wraps exactly what build does today (characterisation tests first, per the rules). `RemoteMachine` implements
the same calls over the channel. Every call takes a deadline and fails fast with `MachineOffline` when the agent is not
connected; call sites decide what to show (the rules' "async on the request path" already shapes them).

**Transcripts are fetched on demand, not synced.** The SDK's readers (`getSessionInfo`, `getSessionMessages`, `listSessions`)
read files from a directory, so `RemoteMachine` gives them a **read-through cache**: a file is fetched (whole, or head and tail
for the list) when a reader asks for it, keyed by the remote size and mtime, and revalidated on every read with one `stat`.
Nothing is pushed, nothing is written to the cache except by a fetch, and a stale entry is never served as current: when the
machine is offline, readers get `MachineOffline` and the page shows the chat list it already had, marked offline. Writes
(rename, rewind's archive, Move, fork) go to the machine through `fs` and drop the cache entry.

## What changes in build (from the call-site inventory)

In order of what a usable remote chat needs:

1. **Chats carry a machine.** `view.machine` (default `local`) next to `hostRun`; `onHost()` becomes a lookup. New-chat picker,
   task board and jobs gain a machine choice; a project list per machine (`m.fs.readdir` of its projects root).
2. **Starting a chat**: `chatSpawner` → `m.spawner`; `assertCwd` → `m.fs.stat`; wake's resume decision → `m.sessions.info`;
   `CLAUDE_CONFIG_DIR` → `m.claudeDir(account)`; attachments and share files → `m.put`; `buildctl` → the `ctl` stream.
3. **Reading chats**: history, previews, the sidebar list (`session-index.mjs` gets a per-machine source), rename, search and
   semantic index. Word and meaning search read a full copy of each listed transcript, kept in the machine's cache
   (`lib/remote-search.mjs`): fetched in the background, newest first, one at a time, only what changed; up to `MACHINE_SEARCH_MB`
   per machine (default 1024; 0 = title only), skipping transcripts over 64 MB. The copies stay while the machine is offline.
   On disk the copies are trimmed to `MACHINE_CACHE_MB` + `MACHINE_SEARCH_MB`, least recently opened first; removing a machine
   deletes its folder (`<MESH_DIR>/cache/<id>`); and `<MESH_DIR>/cache` carries a `CACHEDIR.TAG`, so backups that honour it
   (borg `--exclude-caches`) leave it out: everything there is fetched again.
4. **Tools that act on the server's disk are off for remote chats**: the vault tools (`vault_file`, `vault_run` …). Claude's own tools already act on the remote machine, so nothing is lost but the extras.
   (Silently acting on the server's disk is the failure to prevent.) **`run_script` works there** (issue #40): the script runs in
   the server's sandbox and each call is checked and carded here as for a local chat, while what the call is (its paths, against
   that machine's home and real paths) and doing it (read, write, edit, glob, grep, bash, fetch) happen on the machine
   (`agent/script.mjs` over `lib/script-ops.mjs`, the code the server uses for its own chats); MCP calls go to the chat's claude.
   **`request_secret` works there** too: the card shows here as usual, and the value goes over the encrypted link to the agent,
   which checks the path against that machine's home with the server's rules and writes the 0600 file there (`agent/secret.mjs`
   over `lib/secret-file.mjs`; `secret.check`, `secret.write`, `secret.remove`). Read and run_script refuse those files as
   they do here: they are recorded per machine (`m:<id>:<path>`) and a path is resolved on the machine (`secret.real`). A vault
   `name` and RAM-only (`ephemeral`, card) forms are refused for a remote chat, with a message saying why.
5. **Terminal** → `m.pty`; **file viewer** → `m.fs` (PDF/office previews fetch the file first); **memory explorer**, **Move**,
   **fork/rewind** → `m.fs` plus the SDK through the cache; **progress bars** → a `ctl` call instead of a server file; viz CPU/RAM
   → the agent reports its scope's usage.

## The pinned `claude`

Host mode runs exactly the `claude` the server's SDK expects. The agent does the same: build tells it the version and the npm
integrity hash of `@anthropic-ai/claude-agent-sdk-<platform>` from its own lockfile; the agent downloads that package from the
npm registry (or, offline, build sends the bytes over a `blob` stream), checks the hash, and keeps one copy per version.

## Milestones

Each lands as its own commits with tests; `scripts/check.sh` and the arch ratchets stay green.

| # | What | Done when |
|---|---|---|
| 1 | Relay, agent, pairing, secure channel, streams | Unit tests: handshake, tamper/replay rejection, pairing, revocation, a relay that drops frames. Three processes on one machine pair and exchange an `rpc` echo. |
| 2 | `Machine` abstraction, `LocalMachine` | Characterisation tests pass before and after; no behaviour change for local chats. |
| 3 | A chat on a remote machine | New chat on a paired machine: starts, streams, resumes after a server restart, `buildctl` works, attachments arrive. |
| 4 | Reading remote chats on demand | Sidebar, history, previews, rename, search for remote chats; offline machine shown as offline, no hangs. |
| 5 | Surviving disconnects | Kill the relay mid-turn for 2 minutes: the turn completes, output is replayed, nothing is duplicated. |
| 6 | Terminal, file viewer, memory, Move/fork/rewind, progress, unsafe tools gated | Each feature works on a remote chat or is visibly unavailable, never silently local. |
| 7 | UI and packaging | Settings → Machines (pair, rename, revoke, status), machine picker, badges; `compose.relay.yaml`, agent install script, README section. |
| 8 | End to end on real machines | A Linux box and a Windows machine through a relay, a full chat on each with a dropped network in the middle. **Done 2026-12-18**: Ubuntu 26.04 (WSL2) and Windows 11 installed from the bundle with the real installers; a 40 s command in each survived a 20–25 s outage and finished with every line once; existing terminal chats on both listed with their folders. |
| 9 | Signing a machine in to Claude | From build (the machine's row, or a chat that failed for want of a login): the same steps as typing `/login` in Claude Code on that machine. build runs `claude auth login` there through the agent (as Settings → Claude account does for this server, lib/login.mjs) and shows its prompts and sign-in link in a sheet; the person signs in in their browser and pastes the code back if asked. The credential is written by claude on that machine and never passes through build or the relay. Also shows each machine's login state (`claude auth status`) and offers it when a remote chat is refused for authentication. **Done 2026-12-18**: Settings → Machines → Sign in, and the chat's "Claude was signed out" card; checked against the Windows machine (link fetched, cancelled, no process left). |

## Usage limits and accounts

Usage limits belong to a Claude **account**, and several machines, and build's own profiles, usually share one (a work account and a
personal one). So build tracks limits per account, through its profiles:

- **Which account a machine uses.** build asks the machine (`claude auth status` through the agent) when it connects, after a sign-in,
  and at most every 10 minutes, and matches the email to one of its profiles (each profile's own `claude auth status`). Settings →
  Machines shows the account and the profile, or a warning when no profile uses that account.
- **A chat on a machine is that profile's chat.** Before it starts, its profile becomes the machine's account's (and its rows in the chat
  list are listed under it). Its limits, spare logins, API-key policy, fallback model and usage meter are the profile's, shared with
  every other computer on the account: a limit hit on any of them marks the account out everywhere, and the same failover carries the
  chat on (lib/spares.mjs, lib/failover.mjs), with the spare's token sent to the machine for that process.
- **An account no profile uses** is tracked on its own (`account:<email>`): its limits never touch a profile, no spare login is used for
  it, and when it runs out the chat moves to the fallback model (a one-model cap) or stops with a note and a wake at the reset
  (lib/failover.mjs machineLimit). Signing that machine in to a profile's account (milestone 9) gives it the profile's spares.
- **A profile's own Claude folder on a machine** (issue #41, step 2). Settings → Machines lists build's other profiles under each
  machine; "Give it its own sign-in" signs that profile in on the machine in a separate Claude folder, `~/.claude-build-<key>`
  (`agent/folders.mjs`; key = `profileKey(name)`, the server only ever sends the key). A new chat of that profile there then runs with
  that folder as `CLAUDE_CONFIG_DIR` (the claude stream's header `profile`) and stays the profile's chat, provided the folder is signed in
  to that profile's account; otherwise the rule above applies. A chat stays in the folder its transcript is in (`bindAccount` asks
  `session.find` first), so a resume always finds it. The agent lists, reads, moves and shelves transcripts across all its Claude
  folders; a profile folder's rels start `@<key>/`, and its rows are listed under that profile. Build's cache keeps one layout (session
  ids are unique) and writes a fork back into the folder of the chat it came from. Memory and tools on the machine still read only its
  own folder.

## Choosing a machine

Every way of starting a chat can put it on a paired machine (`lib/machine-projects.mjs`):

- **Projects per machine.** Each machine lists its own projects: its home, the folders under its projects folders (the agent's
  `projects.list`: `BUILD_AGENT_PROJECTS`, else whichever of `~/projects`, `~/src`, `~/code`, `~/dev`, `~/repos`, … exist) and the
  folders of its recent chats. build keeps the last list per machine, so an offline machine still shows its projects (marked
  offline). `GET /api/projects` returns them as `machineProjects` (each with `machine`), with `machines` and `newMachines`.
- **Default machine per profile.** Settings → "Machine for new chats" (prefs `newMachines { <account>: id }`; none = this computer).
  New chat starts on it; `POST /api/sessions { machine: "default" }` resolves it on the server. A new chat on a machine with no folder
  starts in that machine's home; `~/x` is taken in its home. Folders typed in New chat complete on the machine (`folders.complete`).
- **The concierge and the task board** pick the machine like the project: the dispatcher sees each project's machine and each recent
  chat's machine, and chooses the project's machine, else the machine of recent chats on the same topic, else the profile's default.
  A machine the concierge names (`send` with `machine`) wins. A chat on another machine is never reused for the thought.
- **Voice** "new chat in X" also finds "X on <machine>"; with no folder named it starts in Home on the profile's default machine.
- `/new` and forks stay on the chat's machine.

## Desktops on machines

Paired machines get what the build host has (`lib/desktop.mjs`): virtual desktops, screenshots, clicks and keys, a live view, and the
`desktop_*` tools. They are a fourth desktop kind, `machine`, next to own, attach and tunnel; ids `m-<machine id>` (its real screen)
and `m-<machine id>.<N>` (a virtual desktop on a Linux machine). The agent does the work on the machine (`agent/desktop.mjs`); build's
driver (`lib/machine-desk.mjs`) calls it over the end-to-end channel.

| | Linux | macOS | Windows |
|---|---|---|---|
| Virtual desktops | Xvnc + openbox, the host's own `desktop-run.sh` | no (the real screen) | no (the real screen) |
| Real screen | the logged-in X display | the main display | the console session |
| Screenshots, input | ffmpeg x11grab, xdotool (as on the host) | `screencapture`; CoreGraphics events through JXA | PowerShell: CopyFromScreen, SendInput |
| Live view | the desktop's RFB socket; x0vncserver for the real screen | Screen Sharing's VNC (127.0.0.1:5900, its password asked in the viewer) | a VNC server on 127.0.0.1:5900 if one runs |
| Setup | tigervnc, openbox, xdotool, ffmpeg | allow Screen Recording and Accessibility for the agent's node; Screen Sharing on to watch | none to control; a VNC server (e.g. TightVNC) to watch smoothly |

- **Live view.** Build serves a machine desktop's RFB on the same 0600 unix socket as every desktop (`Desktops.sock(id)`): each
  viewer that connects gets its own `desk.vnc` stream to the agent, which pipes it to the machine's RFB source. The page, share
  links and the WebSocket bridge are unchanged.
- **Screenshot fallback.** A desktop with no RFB source (`caps.vnc: false`) is shown by the page as a picture refreshed about twice a
  second; a click or typed key on it is sent as a `desktop_act` action. Claude's tools work the same either way.
- **Chats on a machine.** `desktop_start` in a chat running on a paired machine starts the desktop there (Linux) and says the
  `DISPLAY` to use on that machine; on macOS and Windows it offers the real screen. `desktop_start` takes `machine` to choose
  another machine (or "local" for the build host).
- **Input on a real screen** moves the person's own pointer and keyboard focus: it is the same trust as running commands there, and
  the tools say which screen they act on.

## Updating agents

Agents follow their build server's code (`lib/agent-update.mjs`, `agent/bundle-id.mjs`). `agent/FILES` lists the agent's files
(also what `scripts/agent-bundle.sh` packs; the build image carries them beside `app/`). Each side hashes those files into a bundle
id; the agent reports its own in `info`. When a machine connects with a different id, build sends its files over the end-to-end
channel (`agent.update`). The agent checks them against the id, writes them beside its install, swaps the folders and exits with 75,
which every service setup restarts (systemd on-failure, launchd `SuccessfulExit=false`; on Windows the scheduled task runs
`build-agent service`, a small supervisor that restarts `run` after an error exit, because Task Scheduler's own restart only covers a
task that fails to start; it logs to `%APPDATA%\build-agent\agent.log`). While a `claude` process runs on the machine the agent answers busy and build asks again every 5 minutes. An agent
running from a git checkout refuses (update it with git); one too old to report an id needs one manual update.
`MESH_AGENT_UPDATE=0` turns it off. Nothing new is trusted: build can already run any command on a paired machine.

## VS Code

A chat's settings and the file viewer have a VS Code button for folders and files on a paired machine (`public/js/machine-code.js`).
Two ways, chosen per machine in Settings, Machines, VS Code (`lib/machine-code.mjs`, kept in `<MESH_DIR>/code.json`):

- **Its VS Code tunnel.** The agent looks for the `code` command and what `code tunnel status` says (`agent/code.mjs`: `code.status`),
  so the name need not be typed. build can sign the tunnel in (GitHub's or Microsoft's page and a short code; the login stays in VS
  Code's store on the machine), start it the first time (the person names it and accepts Microsoft's licence), and start, stop or restart
  it. It installs VS Code's own user service so the tunnel is back after a restart; where that fails (a container) it runs as a process.
  Where VS Code is missing, the agent fetches only its command line from Microsoft's update service, the build for that system and
  processor, and keeps it only if it matches the SHA-256 given there and runs.
  Anyone signed in to that account can open the machine, so these routes are `ctl: 'never'`: no chat can turn a tunnel on.
- **SSH.** A host as the computer showing the page reaches it (VS Code's Remote - SSH); build only makes the link.

Automatic uses the tunnel while it runs, else SSH. A phone gets the tunnel in vscode.dev.

## Scheduled jobs

`machine = "<name or id>"` in a claude job's job.toml (or "Runs on" on the Jobs page) starts its chat on that machine; `cwd` is a path there (`lib/jobs-builtin.mjs`).

- The name must match exactly. A machine that is no longer paired makes the run fail and say so; another one is never used instead.
- Due while the machine is offline: the run waits (`jobs-state/_waiting.json`, so a restart of build keeps it) and starts within a tick of its return, once, however many times were missed. `persistent = false` skips instead. Pausing the job lets a waiting start go.
- Run now on an offline machine is refused. Commands (`type = "cmd"`) run on build's own computer only, and with `JOBS_CLOCK=systemd` the key is refused, since those runs start outside build.

## Tools and plugins

Each paired machine is a tab in Tools & connectors (`lib/machine-tools.mjs`, `public/js/tools-sheet.js`), beside this server's profiles:

- **What it has.** The agent runs the server's own `lib/tools.mjs` over that machine's Claude folder (`agent/tools.mjs`: `tools.view`,
  `tools.set`, `tools.note`, `tools.list`): MCP servers, plugins, claude.ai connectors, sign-in state, the same switches in that
  machine's `settings.json`. Names, statuses and masked addresses leave the machine, never a secret. What a chat there saw of its
  servers is noted on that machine, not on the profile the chat is listed under.
- **Skills** are those its chats named when they started (`lib/commands.mjs`), so a machine shows none before its first chat.
- **Plugins** are installed, updated and removed with Claude Code's own `claude plugin ... --json`, run there as a chat's claude is
  (`lib/plugins.mjs`; the same for this server's profiles). An install whose marketplace wants to run a command is refused by Claude
  Code until the person has seen that command. Switching and installing on a machine are `ctl: 'never'`: no chat can do either.
- A running chat keeps what it started with. **Restart Claude** (`/restart`, the chat's settings, or all running chats of a profile or
  machine from Tools & connectors; `lib/restart-chat.mjs`) gives it a new process on the same conversation, never cutting work off.
- On a Mac, `.mcp.json` files of projects in folders macOS asks about are not looked for (next section).

## Claude Code version

Settings → Machines shows which Claude Code each machine runs, beside its sign-in (issue #42). The agent asks its own `claude
--version` (`agent/claude-update.mjs`: `claude.version`); the server compares it with the claude this build's Agent SDK bundles
(`lib/claude-version.mjs` `machineVerdict`, asked at most every 10 minutes). An older one is the risky pairing (the SDK may pass a
flag it does not know) and the row says so, with **Update Claude Code**, which runs Claude Code's own `claude update` there
(`claude.update`, `ctl: 'never'`). Newer is fine. A running chat keeps its process; the next one starts the new claude.

## Memory

Each paired machine's Claude Code memory shows in the Projects page (`#/projects`) beside this server's, as one more profile named
`m:<machine id>` whose chip is the machine's name (`lib/machine-memory.mjs`, issue #39):

- **Where it runs.** The agent runs the server's own `lib/memory.mjs` over that machine's Claude folder (`agent/memory.mjs`:
  `memory.list`, `.folder`, `.note`, `.save`, `.remove`, `.undo`, `.move`, `.fix`, `.drop`, `.merge`). Each call carries the names
  this server knows for that machine's folders (its projects there, its chats' folders), so folders are named as on the server.
  On Windows and macOS the names match without regard to case (issue #149): a Windows chat started from `c:\` and one from `C:\` share
  one Claude Code folder, named by whichever ran first. On Linux they match exactly.
- **Changes** are the same as for this server's notes: edit, delete (to `memory-trash` in the agent's folder; Undo brings it back,
  its id is `m:<machine id>:<id>`), move between that machine's folders, index fixes, a leftover folder's merge or removal. Notes
  do not move between computers, and Promote (the shared notes) is for this server's notes only.
- **Offline**, a machine keeps the folders it had when last asked, marked offline and read-only; a machine never asked is left out.
  An agent from before this shows a note that it updates itself when it next connects.
- **Ask Claude** on a machine's folder starts the chat on that machine.
- On a Mac, folders macOS asks about are never looked in (next section): their CLAUDE.md is not listed and they are never called gone.

## macOS permissions

macOS ties privacy permissions to one signed program at one path, and a chat's `claude` counts as the agent's. So on a Mac the
installer always uses the agent's own Node (nodejs.org's signed build in `~/.local/share/build-agent/node`), never one on PATH:
Homebrew's is another program after every upgrade. Running `agent/install.sh` again without `--relay`/`--key` moves an older install
over and keeps its pairing; it may be run from a chat on that Mac (the restart has a session of its own).

Opening Desktop, Documents, Downloads, iCloud Drive or a network volume asks on the Mac's screen, and the read waits for the answer.
Four waiting reads are all of Node's file threads: the agent then answers nothing that touches a file (`Machines.suspect` shows such a
machine offline). Either answer "Don't Allow", or give that Node Full Disk Access, which lets every chat on the Mac read all files.
Nothing in build may list folders on a machine that nobody asked to see.

## Windows agents

In scope from milestone 1; the agent's tests run on all three platforms. What differs:

- **Paths**: `C:\…` folders, case-insensitive comparison, `\\?\` long paths; the server never maps them to its own paths (no
  `HOST_PATH_MAP` for remote machines): a remote chat's cwd is always that machine's own spelling, and `Machine` carries a
  `platform` so the page and the file viewer show and join paths the machine's way. Claude Code's transcript folder key for a
  Windows cwd (`C--Users-…`) is computed by the agent, never by the server.
- **Processes**: the Windows runner's rules (above). Signals other than stop and kill are ignored.
- **Terminal**: Node has no ConPTY binding without a native addon, so the agent ships the helper as source (`agent/conpty.cs`) and
  compiles it on first use with the C# compiler of .NET Framework 4 that every Windows 10 and 11 has (`agent/conpty.mjs`), into
  the agent's folder as `conpty-<hash>.exe`, reused until conpty.cs changes. It runs `pwsh` when it is on PATH, else Windows
  PowerShell, in a real pseudo console (Windows 10 1809 or later), so interactive programs work. Keystrokes and sizes go to it
  framed on stdin (a letter, a 4-byte length, the body); its stdout is the console's output.
- **Service**: a scheduled task at logon (`build-agent install`), so it runs in the user's session like Claude Code does.
- **Secrets on disk**: the identity key and certificate are written with a user-only ACL (`icacls`), checked at start.

## Not in scope (for now)

- Running the build **server** itself across machines, or several servers sharing a relay's machines.
- Syncing transcripts between machines, or moving a chat from one machine to another.
