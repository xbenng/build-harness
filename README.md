# Claude Code, everywhere you are

build is a self-hosted web app for [Claude Code](https://claude.com/claude-code). Start a task from your phone, pick it up
at your desk, and keep many agents going at once, by touch, keyboard or voice. Each chat is a real Claude Code session,
with its files, desktops and meetings right beside it.

<p><img src="docs/media/chats.jpg" width="72%" alt="A working chat on a desktop: progress bar, subagent and background command"> <img src="docs/media/chats-phone.jpg" width="23%" alt="The same chat on a phone"></p>

## ⚠️ Read first

**build is a remote shell.** Anyone who can open its page can make Claude run commands as the user build runs as, and
by default chats run with permission prompts skipped (you can choose a stricter mode). There is **no danger list** in
this release: in the default mode build intercepts no destructive command. Never expose port 3009; keep it on localhost. Phones use a separate login-only port with
pairing, on your LAN, your tailnet, or (the one internet path) a Cloudflare Tunnel behind an Access login: [SECURITY.md](SECURITY.md).

## What it does

### Chats that show their work

Talk to Claude Code from any screen. Replies stream in smoothly, and every turn's tool use folds into one line you can open.

- **Steps fold, details on tap.** Commands, reads, edits and subagents collapse to one summary line per turn.
- **Rewind, fork, side chats.** Go back to any message without losing what came after.
- **Model and effort per chat.** With a ring showing how full the context is, and where to auto-compact.

### See what is running, at a glance

Background commands, subagents and progress bars sit above the message box. The chat list shows which chats are working, waiting for you, or unread.

- **Activity panel.** One row per background command, subagent or workflow, with elapsed time, latest action and Stop.
- **Living chat marks.** Each chat has its own pixel identicon, which animates while it works.
- **Organised your way.** Pins, your own sections, project groups, and filters for unread, waiting and working.
- **Wake-ups.** A chat can schedule itself to come back instead of sitting and waiting.

### Questions and approvals that wait for you

When Claude needs a decision it asks with a card, with a note on any answer. Cards never hold up your other chats.

<p><img src="docs/media/questions.jpg" width="72%" alt="Picking answers on a question card"> <img src="docs/media/questions-phone.jpg" width="23%" alt="The same card on a phone"></p>

- **Question, plan and approval cards.** Permission requests show the command and an independent risk check.
- **Secret forms.** A key typed into a hidden field goes to a private file and never enters the chat.
- **Queue and stash.** Type while Claude works and send now or later.
- **Attach anything.** Pictures, PDFs or any file, from the + button, paste or drop.

### Files and documents, beside the chat

File paths in replies open a viewer next to the conversation: code, Markdown, pictures, PDFs, CSV, audio, video and 3D models.

<p><img src="docs/media/files.jpg" width="100%" alt="A README open beside the chat that wrote it"></p>

- **Files pane.** What this chat linked, read or edited, your pins, and the folder to browse.
- **Edit Markdown in place.** It formats as you type, autosaves, and Claude's edits merge in.
- **Live redraw.** When a file changes on disk, the view updates and what changed shines.

### Desktops Claude can drive

A chat can start a real Linux desktop, open apps, click, type and take screenshots, while you watch live and take over when you want.

<p><img src="docs/media/desktops.jpg" width="100%" alt="A chat's desktop docked beside its transcript"></p>

- **Beside the chat.** Docked on a computer, on top of the chat on a phone, with touch keys and a trackpad mode.
- **Remote computers.** RDP and VNC with logins you save once; Claude never sees them.

### Chats that work together

A chat can hand work to another chat and get the answer back. Messages carry the sender's mark and title.

<p><img src="docs/media/together.jpg" width="100%" alt="A message arriving from another chat"></p>

- **Chats as tools.** Search, ask, follow, start and organise other chats from inside one.
- **Concierge.** A pinned chat you can talk to that routes work and reports on the rest.
- **Other computers.** Run chats on your other machines, end-to-end encrypted through a relay you host.

### Talk to it, or let it take minutes

Conversation mode lets you talk to a chat and hear it answer. Meeting mode tells speakers apart and keeps the minutes. Speech runs locally.

<p><img src="docs/media/meetings.jpg" width="100%" alt="A meeting's minutes"></p>

- **Conversation mode and read aloud.** In any chat, hands-free.
- **Meeting mode.** Mic or call audio, a live transcript, and Claude answers when asked.
- **Minutes and transcript.** Decisions, action items and open questions, searchable later.

### And the rest

- **Search everything.** One box over chat transcripts, files and meetings, including matches by meaning.
- **Jobs and terminal.** Scheduled shell commands or Claude prompts, and a tmux-backed terminal in the page.
- **Memory and agents.** Browse and edit each project's memory, and watch which chats touch which files.
- **Notifications and profiles.** Pushes when a chat needs you; several Claude logins, with failover when a limit hits.
- **Keyboard first.** Every action has a key or is reachable by name from the shortcuts sheet.

## Design philosophy

- **It is Claude Code, not a copy of it.** Chats are ordinary Claude Code sessions on your machine. build adds a
  way to reach them and never becomes the only place your conversations live.
- **Phone first, desktop dense.** Every control works with a thumb. A wide screen gets the same parts, tighter, and
  every gesture also works by mouse, trackpad and keyboard.
- **Never make you wait.** A question waits on its card while other work goes on, messages queue, long work runs in
  the background, and you can leave and come back.
- **Fewest steps.** The common action is one tap or one key away, and labels name the real thing. A thought should
  become running work, not a form.
- **Quiet by default, loud on purpose.** Colour, motion and notifications are saved for what changed: working, unread,
  needs you, failed.
- **Never move things under you.** Scroll place, focus and the row you were looking at stay where they were.
- **Speed is a feature.** One process serves every chat, so the request path never blocks and performance budgets
  are checked before a change lands.
- **Plain code.** Plain Node and plain browser modules: no framework, no database, no build step for the page. Much
  of it was built from inside build itself.
- **Honest about safety.** It is a remote shell and says so. Access is narrow by default, and a container limits
  which folders chats see, not what they may do in them.

## Install

Needs Docker with Compose 2.24 or newer, and a Claude subscription (or an API key). The images are public on GHCR: no login.

**Linux** (Mac and Windows: see below), one line:

```bash
curl -fsSL https://github.com/xbenng/build-harness/releases/latest/download/install.sh | bash -s -- --channel edge
```

This installs the newest release (edge). The script itself is the one published with the latest stable release; without
`--channel edge` a new install gets that stable release (an existing install keeps its channel):

```bash
curl -fsSL https://github.com/xbenng/build-harness/releases/latest/download/install.sh | bash
```

It downloads the release into `~/build` (`--dir` picks another folder), then runs the installer, which asks a few
questions, writes `.env` (with `UPDATE_CHANNEL` = the channel), pulls the images and starts the stack. Add options after `bash -s --`,
for example `| bash -s -- --mode host --channel edge`. Edge is every release that passes the checks; stable is an edge release
that has run for a day without trouble. To update, run the same line again: it unpacks the new release over the folder, keeps `.env` and your data, moves the pinned image version up, and waits for running chats to finish.

**Updates by themselves.** The stack includes a small `updater` container (the only one with the Docker socket; it only pulls images and restarts this project). It reads the release list for your channel every hour and, inside the update window (01:00-06:00 local time) or after 30 quiet minutes, downloads the release, waits until no chat or job is busy (new messages wait; at most 45 minutes, then it tries again later), replaces the compose files and installers in the folder (never `.env`, your data or projects), restarts, checks the new version works, and puts the old one back if it does not. Settings → This device → Address and version → Updates shows the version, the channel (stable or edge), what is new, the history, and has Update now and Pause. `UPDATE_MODE` in `.env`: `auto` (default), `notify` (only tells you) or `off` (does nothing); delete the `updater` service to remove it. In host mode the runner is not restarted by an update: when a release changes it, Settings says so and you re-run `install.sh`.

**Releases are signed.** Each release list and each bundle's checksum has a signature (ECDSA P-256) that the one-line installer and the updater check against the public key in `release-keys/` (the installer carries a copy; it needs `openssl`, or `--insecure-no-verify` to skip the check), and the bundle names its images by digest, so what you run is what the maintainer released.

From a clone instead: `git clone https://github.com/xbenng/build-harness.git build && cd build && ./install.sh` (builds nothing by itself: it
pulls the images; add `--build` to build them here).

**Mac:** Docker Desktop runs the stack in a VM, and the installer is still Linux-only, so use the bundle by hand: download
`build-<version>.tar.gz` from the newest release on the [Releases page](https://github.com/xbenng/build-harness/releases), unpack it, copy
`.env.example` to `.env`, set `PUBLIC_ORIGIN`, and run `docker compose up -d`.
**Windows:** Docker Desktop, then `install.ps1` from the bundle in PowerShell: see [Windows](#windows) below and
[docs/windows.md](docs/windows.md), which also covers shared history and host mode (chats as Windows processes).

Then open the address it prints and sign Claude in from **Settings → Claude account**.

### Two modes

Chats are ordinary Claude Code sessions. In host mode they use your own login, `CLAUDE.md`, memory, skills and hooks, and
`claude --resume <id>` opens any of them in a terminal. The default sandboxed mode keeps its own inside the container
(chat history can be shared).

| | `--mode sandboxed` (default) | `--mode host` |
|---|---|---|
| Where Claude runs | inside the container | on this machine, as you (like a terminal) |
| What chats can touch | the mounted projects folder and the image's tools | everything your user can |
| Extra host needs | none | python3, systemd user session (`loginctl enable-linger` recommended) |

In host mode, everything except `claude` still runs in Docker: a small runner (`runner/build-runner`, a Python script
with no dependencies) listens on a Unix socket in `$XDG_RUNTIME_DIR` and starts the exact `claude` binary copied out of the
image, each chat in its own systemd scope. Re-run `./install.sh` after updating the images so the two stay in step.
The in-app terminal, file search and PDF previews still run in the container in host mode.

### Windows

Docker Desktop on Windows is supported with `install.ps1`, the counterpart of `install.sh` (same safe updates: it waits for
running chats, then checks the new version is healthy). One line in PowerShell downloads the release, checks it and installs
into `%USERPROFILE%\build`; run it again to update:

```powershell
& ([scriptblock]::Create((irm https://github.com/xbenng/build-harness/releases/latest/download/install.ps1))) -Channel edge
```

This installs the newest release (edge), and the same form takes options (`-Channel`, `-Version V`, `-Dir FOLDER`, and the
installer options below). The script itself is the one published with the latest stable release, so an option added since
then is not known to it yet: install first, then run `.\install.ps1` with that option in the install folder. The short form
installs the stable release (an existing install keeps its channel):

```powershell
irm https://github.com/xbenng/build-harness/releases/latest/download/install.ps1 | iex
```

Or extract the release bundle yourself, then:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Owner <registry owner>
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Host -History C:\Users\you\code   # host mode
```

Host mode runs each chat's Claude as a Windows process (your `claude.exe`, full access as you) through a small Node runner,
while the app stays in Docker; `-History` shares this PC's Claude Code chats with build. Everything, including storage and
troubleshooting, is in [docs/windows.md](docs/windows.md).

### Reaching it

| `--access` | For | Notes |
|---|---|---|
| `local` (default) | the browser on this machine | `http://localhost:3009` |
| `caddy --domain build.example.com` | phones on your network | bundled Caddy gets a TLS certificate; set `--allow` to your clients' IPs/CIDRs |
| `proxy --domain …` | your own reverse proxy on this machine | forward to `127.0.0.1:3009`; the proxy must **overwrite** `X-Forwarded-For` |
| `lan` | a phone on the same network, no domain needed | a second, login-only port (3011) behind Caddy with its own certificate; the phone trusts that certificate once and pairs with a code (below) |

Passkeys, Web Push and iOS "Add to Home Screen" need HTTPS, so use `caddy`, `proxy` or `lan` for phone use.

#### A phone on your network (`--access lan`)

Port 3009 has no login and stays on `127.0.0.1`: the installer never publishes it wider, and refuses an install whose compose file or `BUILD_PORT`
was edited to do so. Phones use port 3011, which serves nothing but a pairing page until a device has paired.

```bash
./install.sh --access lan     # every interface; or --bind ADDR for one address. --lan-host NAME adds a name of your own
```

The certificate and the pairing QR codes use this machine's names (its DNS name, `NAME.local`) and its current address (first: it works now), so a
phone that uses a name keeps working when the address changes (run the installer with `--access lan` again to add a new address).

1. Open build on this machine: **Settings -> Notifications & security -> Phones and other devices -> Pair a device** (QR codes and a code).
   If no phone can reach build yet (the remote port is not published), the sheet says so and how to turn it on.
2. Scan a QR code with the phone's camera (the first one that opens), or open one of the addresses the installer printed and type the code.
   The phone's browser warns once that the connection is not private (it does not know this machine's certificate yet): continue to the page
   (Advanced, then Proceed). On Android use Chrome: Firefox ignores certificates installed in Settings.
3. The pairing page on the phone offers this machine's certificate: **Download for iPhone or iPad** (a profile) or **Download the certificate**
   (Android and others), with the few steps for that device. Before you trust it, compare its SHA-256 fingerprint with the one on the
   Pair a device sheet. After that the warning is gone, and notifications and the microphone work on the phone.
   It stays paired until you remove it in Settings.

If the phone cannot open the page: the pairing page and the error page say whether build is not running (Caddy answered) or nothing answered at
all (another network, the machine asleep, or a firewall: the installer prints what to open for ufw or firewalld; on Windows it adds the rule).
`--bind ADDR` without `--access lan` is the same without the certificate (plain http: use it only on a network you trust). Running the installer
again keeps the bind address, the mode and the paired devices; `--bind` / `--access lan` also work on an existing install, which is how an
install that was published by hand is moved over. In host mode a paired phone can run commands as you: pair only your own devices. Details:
[docs/windows.md](docs/windows.md).
#### From anywhere: Tailscale or Cloudflare Tunnel (`--tailscale`, `--cloudflare`)

Two opt-in sidecars, off by default, either one beside the LAN setup or on its own. Both reach only the login-only port, and every
device still pairs with a code from this machine.

| | `--tailscale` | `--cloudflare` |
|---|---|---|
| Suggested for | personal installs | work installs |
| Cost | Tailscale's free plan is for **personal use only** | free for business use; needs a domain on Cloudflare |
| Reachable from | your tailnet only, anywhere | the internet, behind a Cloudflare Access login |
| On the phone | the Tailscale app, signed in to your tailnet | a browser: sign in with Access (your email, a one-time PIN), then pair |
| Certificate | a real `*.ts.net` one, nothing to trust | a real one for your hostname |

```bash
./install.sh --tailscale        # prints a link once to add build to your tailnet; needs MagicDNS + HTTPS certificates on
./install.sh --cloudflare --cloudflare-host build.example.com --cloudflare-team TEAM --cloudflare-aud TAG   # asks for the tunnel token
```

Cloudflare needs four things from its dashboard first (the installer prints the steps when one is missing): a tunnel and its token,
a public hostname pointing at `http://build:3011`, an Access application for that hostname that allows only your email with a one-time
PIN, and that application's audience tag plus your team name. build checks the Access login on every request through the tunnel and
refuses anything without it. The token is kept in `tunnel.env`, which only the tunnel container reads; the installer also checks that the hostname asks for the Access login first. `--no-tailscale` /
`--no-cloudflare` turn them off again.

## Configure

Everything is in `.env` (see [.env.example](.env.example) for every setting). The ones you are most likely to change:
`USER_NAME` (how prompts refer to you), `PUBLIC_ORIGIN`, `ALLOW_IPS`, `ACCOUNTS` (several Claude logins in one list),
`DEFAULT_MODEL`, and voice (`VOICE_ON=0` turns it off; `TTS_ENGINE`, `TTS_VOICE`). After editing: `docker compose up -d`.

The task board reads optional per-project notes from `DATA_DIR/projects.json`; start from
[app/projects.sample.json](app/projects.sample.json).

## Secrets vault

An optional container that keeps API keys and passwords so a chat can use them without reading them. Claude asks the vault
to run a command with a secret or type it into a virtual desktop; you approve each use with Face ID, Touch ID or a security key.

Turn it on (sandboxed mode only), in `.env`:

```
COMPOSE_FILE=compose.yaml:compose.vault.yaml
VAULT_ORIGIN=https://build.example.com
```

Then `docker compose up -d`, register a passkey in App Settings, run `docker compose exec vault vault enroll` on this computer
and enter the code on the Vault page. Without https (or `http://localhost`) there is no passkey, so only secrets you set to
`allow` from this computer (`docker compose exec vault vault policy NAME --policy allow`) can be used.

If you cannot use a passkey and accept less, set `VAULT_APPROVAL=tap`: a plain Approve on the card then counts. This stops
accidents only. A chat that means to can fake the tap and use any secret that asks, cards and bank logins included. Changing
or removing a secret still takes a passkey or a command on this computer.

What it protects: a chat cannot read a stored value, change how it is guarded, or use it without your approval. What it does
not: once you approve a use, treat the value as seen by that chat (any process in the app container can watch the command, and
a script the chat wrote runs what the chat put in it). Whoever controls Docker on this computer can read everything. The
secrets are in the `vault-data` volume and their key in `vault-key`: back up both, and keep the copies apart.

## Other machines (remote machines)

build can run chats on other computers, Linux, macOS or Windows, behind any firewall: each runs **build-agent**, and build and the
agents meet at a small **build-relay** you host on a public server. Everything between build and a machine is end-to-end encrypted
with post-quantum keys (ML-KEM-768 + X25519, ML-DSA-65); the relay cannot read or change it. A chat there uses that computer's files,
tools and Claude login; build shows it in the same list, with the machine's name on it. Design: [docs/dev/remote-machines.md](docs/dev/remote-machines.md).

1. **The relay** (a host with a public name and ports 80/443): `RELAY_DOMAIN=relay.example.com docker compose -f compose.relay.yaml up -d`.
2. **build**: set `MESH_RELAY=https://relay.example.com` in `.env` and restart. Settings → Machines shows this server's key and the
   `build-relay add-owner …` line: run it on the relay host (`docker compose -f compose.relay.yaml exec relay node relay/build-relay.mjs add-owner …`), then restart the relay.
3. **Each machine**: Settings → Machines → Add a machine asks for a name, then gives a one-line command for Linux/macOS and one
   for PowerShell on Windows, with the name and a one-time key filled in. Run it on that machine as the user the chats should run
   as: it downloads the agent from this server through the relay (checking its SHA-256), pairs it and starts it at every login (systemd user service, launchd agent, or a scheduled task;
   on Windows it installs Node with winget first if needed). Claude Code must be installed and signed in there. It also gives the bare `build-agent pair …` command, for a machine
   where the agent is already installed (`scripts/agent-bundle.sh` makes the same bundle by hand). A machine you remove in build stops its agent for good. Agents update themselves to this server's agent code when they connect
   and no chat is running there (`MESH_AGENT_UPDATE=0` turns that off).

Then New chat on a machine (Settings → Machines) starts a chat in a folder there. Chats survive a dropped connection; the terminal and
the file viewer of such a chat are on that machine. Not on another machine (yet): run_script, secret forms and the vault (they act on
build's own computer), the terminal on Windows machines. Move works within a machine (to another folder there), not to
another machine or account.

## Scheduled jobs

The **Jobs** view (sidebar → Views → Jobs) runs things on a schedule, with no cron or systemd needed: build keeps the clock
itself. Each job is a folder under `data/jobs/` (inside the container: `/data/jobs`) with a `job.toml`. Write one in the panel
(**+ New**), or describe it and let Claude write it.

```toml
description = "Morning summary of my repos"
type = "claude"                     # a build chat with this prompt; it stays in the sidebar, with its reply and cost
schedule = "Mon..Fri 08:00"         # or "daily", "*:0/15", "Sat 10:00 Europe/London", or cron "0 8 * * 1-5"; a list is allowed
prompt = """
Look at what changed in ~/projects since yesterday and summarise it in five lines.
"""
model = "sonnet"
cwd = "~"
timeout = "30min"
notify = "failure"                  # failure | always | never (a push to your phone)
persistent = true                   # if build was down at 08:00, run once when it is back
```

`type = "cmd"` runs `command = "…"` with bash in the build container instead (its last output line is the summary). Every
run keeps its log; the panel shows history, cost, next run, and has Run now, Stop, Pause and Edit. Jobs only run while build is
running.

## Operate

```bash
docker compose ps                 # status
docker compose logs -f build      # logs
docker compose down               # stop (data stays in ./data, ./home or your host folders)
curl -fsSL https://github.com/xbenng/build-harness/releases/latest/download/install.sh | bash   # update now (keeps your channel; the updater also does it by itself)
```

Locked out by the passkey lock: delete `auth.json` in the data folder and restart.

## Develop

The server is `app/server.mjs`, `app/lib/` and `app/routes/`; the page is `app/public/`. Native Mac and Windows shells
are in `apps/`, the speech service in `voice-svc/`.

```bash
cd app && npm ci && cd ..
scripts/check.sh                          # syntax, module links, architecture ratchets, unit tests
eval "$(app/test/instance.sh start)"      # a throwaway server with its own state: open $BASE
app/test/instance.sh stop "$D"
```

Contributions are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) for how a change gets in, and the
[developer guide](docs/dev/README.md) for the architecture, dev setup, testing and the rules every change keeps.

## Not included

- A danger list (see above).
- The secrets vault daemon that build can use for passwords and keys. Secret forms that save to a file work without it.

## Licence

MIT. See [LICENSE](LICENSE). Originally written by Sean Kulinski for his own server; adapted and packaged by Ben Ng.
