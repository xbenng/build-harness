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
- **Pairing** (`build-agent pair https://relay.example.com`): the agent connects as *pending* and prints an 8-character code
  plus its key fingerprint. In build, Settings → Machines → Add a machine, the user types the code; build shows the fingerprint
  to compare, then signs a **machine certificate** (agent public key, machine id, name, expiry none, server key id) and sends it
  with the server's public key. The agent pins that server key. Pending agents expire after 10 minutes and are rate-limited.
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
- **Logins stay on the machine.** A remote chat uses that machine's own Claude login (its `~/.claude`); build never sends an OAuth
  token or API key to an agent. A profile maps to a config dir per machine (default: the machine's default). Signing a machine in
  (or again, when its login expires) is guided from build (milestone 9) but happens on the machine, like `/login`.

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
m.put(bytes, name) -> path    // an attachment, placed in that machine's upload folder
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
   semantic index (indexing a remote chat reads through the cache when it is opened, not by crawling machines).
4. **Tools that act on the server's disk are off for remote chats** until they are proxied: `run_script`, `request_secret`,
   `vault_file`/`vault_run`. Claude's own tools already act on the remote machine, so nothing is lost but the extras.
   (Silently acting on the server's disk is the failure to prevent.)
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
| 10 | Spare logins on machines (planned) | "Usage limits and spare logins on machines" below: a remote chat that hits its machine's limit carries on with a spare kept on that machine; no token leaves it. |

## Usage limits and spare logins on machines

build's spare logins (lib/spares.mjs) let a chat whose login hits a usage limit carry on: build restarts its claude with another
login's `claude setup-token` token (or, where allowed, an API key) and the same folder, tools and transcript. Those tokens live on the
build server, and build sends no token to another machine, so they never pay for a remote chat.

**What happens now** (2026-12-18, `lib/failover.mjs` machineLimit): a remote chat's process is paid by its machine's own login, named
`machine:<id>` wherever build tracks limits, so a refusal there is recorded against that machine, never against the chat's profile
on this server (before this, Lab PC running out would have marked this server's "personal" login out and moved local chats to spares).
When only one model's weekly cap is used up, the chat moves to the fallback model on the same machine login (the profile's
modelFallback, as locally). Otherwise it stops with a note naming the machine and its reset time, and build wakes it then. No spare
or API key is offered, and an idle remote process is never restarted to change who pays.

### Planned: spare logins kept on the machine

The same failover for remote chats, with every token staying on the machine it pays for.

- **Adding one.** Settings → Machines → the machine → Add a spare login. build runs `claude setup-token` *on the machine* through the
  agent, the way milestone 9 runs `claude auth login`: the sheet shows the sign-in link, the person approves in their browser and pastes
  the code back. setup-token is a terminal screen, so the agent runs it in a pseudo-terminal (`pty-helper.py` on Linux and macOS; on
  Windows once the ConPTY helper exists, see "Windows agents"). The agent reads the token from the output itself, stores it in its own
  folder (`spares.json`: mode 600 / user-only ACL, beside its identity key) and answers build with only a name and a fingerprint (the
  first 12 hex digits of its SHA-256). The token never crosses the channel.
- **API keys** are typed on the machine (`build-agent spare add-key <name>`, reading the key from stdin), not in build's page: a key
  typed into build would pass through the server's memory. build lists them like any other spare.
- **Using one.** A `claude` stream's header gains `pay: { spare: "<name>" }`. The agent sets that spare's `CLAUDE_CODE_OAUTH_TOKEN` (or
  `ANTHROPIC_API_KEY`) for that one process, over the machine's own config folder, exactly as build does locally; an unknown name is
  refused (F), never silently ignored. `spares.list` returns names, kinds and fingerprints; `spares.remove {name}` deletes one.
- **Choosing who pays.** Spares gains machine scope: the own login is `machine:<id>`, its spares `machine:<id>/spare:<name>`, with
  limits, `seen` usage and the per-profile policy (apiAll, apiModel, modelFallback) kept per machine. choosePayer and failover use that
  machine's spares for its chats and never mix machines: a server spare never pays for a remote chat and a machine's spare never pays for
  a local or another machine's chat. Everything else in failover (the hidden "carry on" message, background-work guard, limit wakes, the
  return to the own login when it has room) is the existing code, scoped by machine.
- **Usage meters.** The machine's own windows come from the rate-limit events of its chats (as for spares here); the agent can also
  run the usage query on the machine for a fresh reading.
- **What a compromised build server could do**: make the agent *use* a spare (spend its quota), which it can already do by running claude
  there. It cannot read a token. Removing a machine in build does not delete its spares (build cannot reach a removed machine);
  `build-agent spare remove` or deleting the agent's folder does, and the installers' uninstall will.

Rough size: 3–4 days. 10a the agent's store, setup-token in a pty, `build-agent spare` commands; 10b machine-scoped Spares, choosePayer
and failover; 10c the Settings → Machines spare list and Add sheet, and the chat notes; tests with a fake `claude setup-token`, as
test/spares.test.mjs has.

## Windows agents

In scope from milestone 1; the agent's tests run on all three platforms. What differs:

- **Paths**: `C:\…` folders, case-insensitive comparison, `\\?\` long paths; the server never maps them to its own paths (no
  `HOST_PATH_MAP` for remote machines): a remote chat's cwd is always that machine's own spelling, and `Machine` carries a
  `platform` so the page and the file viewer show and join paths the machine's way. Claude Code's transcript folder key for a
  Windows cwd (`C--Users-…`) is computed by the agent, never by the server.
- **Processes**: the Windows runner's rules (above). Signals other than stop and kill are ignored.
- **Terminal**: Node has no ConPTY binding without a native addon. Milestone 6 ships the terminal on Linux/macOS first; on Windows
  the agent spawns `pwsh`/`powershell` through a small ConPTY helper (a vetted prebuilt, checksum-pinned like `claude`), or the
  terminal shows as unavailable on that machine until it lands. Never a fake pipe-based shell that breaks interactive programs.
- **Service**: a scheduled task at logon (`build-agent install`), so it runs in the user's session like Claude Code does.
- **Secrets on disk**: the identity key and certificate are written with a user-only ACL (`icacls`), checked at start.

## Not in scope (for now)

- Running the build **server** itself across machines, or several servers sharing a relay's machines.
- Syncing transcripts between machines, or moving a chat from one machine to another.
