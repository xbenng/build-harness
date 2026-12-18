# Remote machines: design

Status: proposal (branch `feat/remote-machines`). Goal: one build server runs chats whose `claude` runs on **other machines**,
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
| **build-agent** | `agent/build-agent.mjs` on each machine (Node 22+, zero dependencies), run as a systemd user service / launchd agent / foreground | Dials out to the relay and keeps reconnecting. Starts the pinned `claude`, keeps it running across disconnects, serves file operations and terminals, confined to roots the machine's owner chose. |
| **server side** | `app/lib/machines.mjs` (registry), `app/lib/relay-link.mjs` (connection, secure channel, streams), `app/lib/machine.mjs` (the abstraction) | Everything in build that touches "the machine the chat runs on" goes through a `Machine` object. `local` is today's behaviour. |

Both connections are outbound WebSockets on 443, so the agent works from anywhere that can browse the web, and the build server
needs no inbound port for this feature.

## Security model

build is a remote shell; this feature extends it to every paired machine, so the design assumes the relay can be compromised.

- **Keys.** The build server and each agent have an Ed25519 identity key (generated on first run, mode 600, never leaves the box).
- **Pairing** (`build-agent pair https://relay.example.com`): the agent connects as *pending* and prints an 8-character code
  plus its key fingerprint. In build, Settings → Machines → Add a machine, the user types the code; build shows the fingerprint
  to compare, then signs a **machine certificate** (agent public key, machine id, name, expiry none, server key id) and sends it
  with the server's public key. The agent pins that server key. Pending agents expire after 10 minutes and are rate-limited.
- **Relay admission.** The relay is configured with the server public key(s) it serves (`RELAY_OWNERS`, set by
  `build-relay add-owner <key>`, printed by build). It admits a server that proves possession of an owner key (signed challenge)
  and an agent that presents a certificate signed by an owner key plus a signed challenge. Anyone else gets only the pending
  pairing queue. Revocation: build signs a revocation list the relay enforces; the server also forgets the key, so a revoked
  agent cannot complete the end-to-end handshake even on a relay that ignores the list.
- **End-to-end channel**, independent of TLS to the relay: per connection, X25519 ephemeral keys, each side signs the handshake
  transcript with its identity key, HKDF-SHA256 derives one ChaCha20-Poly1305 key per direction, nonces are frame counters
  (replay or reorder = drop the connection). The relay sees connection metadata and sizes, never contents.
- **What the agent will do.** Only: start the pinned `claude` (arguments, cwd, env from build, as the runner does today), the
  file operations below inside its configured roots (default: the user's home), a login shell for the in-app terminal
  (`--no-shell` turns it off), and the `buildctl` bridge. No arbitrary program execution beyond what `claude` itself and the shell
  already imply. Each start is logged on the machine.
- **Logins stay on the machine.** A remote chat uses that machine's own Claude login (its `~/.claude`); build never sends an OAuth
  token or API key to an agent. A profile maps to a config dir per machine (default: the machine's default).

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
| 8 | End to end on a real second machine | A Linux test box through a relay, a full chat with a dropped network in the middle. |

## Not in scope (for now)

- Running the build **server** itself across machines, or several servers sharing a relay's machines.
- Windows agents (the agent is POSIX-first; Windows needs its own pty and service handling, as the Windows runner did).
- Syncing transcripts between machines, or moving a chat from one machine to another.
