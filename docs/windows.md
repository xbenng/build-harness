# build on Windows (Docker Desktop), and host mode

build's app runs in Docker Desktop on Windows. Claude Code runs either inside the container (sandboxed, the default) or, in
**host mode**, as a normal Windows process on this PC.

## Install

**One line.** `install.ps1` on its own (not inside an unpacked bundle) downloads the release bundle, checks its signature (an ECDSA signature of the checksum list, against the key built into the script; `-InsecureNoVerify` skips it) and its SHA-256, unpacks it
into `%USERPROFILE%\build` (`-Dir FOLDER` picks another; an existing `.env` and your data are kept) and runs the `install.ps1`
inside, with your other options. Nothing in an existing install is touched until the download has been checked.

```powershell
& ([scriptblock]::Create((irm https://github.com/xbenng/build-harness/releases/latest/download/install.ps1))) -Channel edge
```

This installs the newest release (edge), and the same form takes options (`-Channel`, `-Version V`, `-Dir FOLDER`, and every
installer options below). The script itself is the one published with the latest stable release, so an option added since
then is not known to it yet: install first, then run `.\install.ps1` with that option in the install folder. The short form
installs the stable release (an existing install keeps its channel):

```powershell
irm https://github.com/xbenng/build-harness/releases/latest/download/install.ps1 | iex
```

`-Channel stable|edge` is written to `.env` as `UPDATE_CHANNEL`; without it a new install is stable and an existing one keeps
its channel. `-Version V` installs one release. A stable channel with no release yet stops with a message to use `-Channel edge`. The SHA-256 file published next to each bundle is required: a download without one is not installed. With no `-Dir`, an install already made by hand in another folder (found through its running or stopped containers) is updated in place, not duplicated. `-DryRun` stops after the download is checked and says what it would do; `-Down` needs no download.
**Running the same line again is the update** (it waits for running chats, see Updating).

**By hand**, from a downloaded bundle:

1. Install Docker Desktop (WSL 2 backend, the default) and start it. Docker Compose 2.24 or newer (any recent Docker Desktop).
2. Download the release bundle (`build-<version>.tar.gz`) and extract it into a folder of its own. The archive has one top folder
   (`build-<version>/`), which `--strip-components=1` removes, so the files land directly in your install folder (Windows 10 and
   later have `tar`):
   ```
   mkdir C:\build
   tar -xzf build-<version>.tar.gz --strip-components=1 -C C:\build
   cd C:\build
   ```
3. If the images are in a private registry, sign in once: `docker login ghcr.io -u <github user>` with a token that has `read:packages`.
4. In the extracted folder:
   ```
   powershell -ExecutionPolicy Bypass -File .\install.ps1 -Owner <registry owner>
   ```
5. Open http://localhost:3009 and sign Claude in from **Settings -> Claude account** (your own subscription or an API key).

`-Owner` is only needed the first time, and only when the bundle does not already carry it (`.env` has `GHCR_OWNER`).
`.\install.ps1 -DryRun` shows what it would write and do. `.\install.ps1 -Down` stops build (data stays).

## Options

| Option | What it does |
|---|---|
| `-Host` | host mode (below); needs `-History` |
| `-Sandboxed` | back from host mode: Claude inside the container again; removes the runner's scheduled task |
| `-History C:\Users\you\code` | your projects folder: chats work there, and this PC's Claude Code chats under it are shared with build, both ways (`claude --resume` finds chats started in build). Without it chats work in `.\workspace` and nothing is shared |
| `-Voice` | not needed any more: voice (speech recognition and synthesis) runs by default, up to 3 GB of memory and about 1 GB of models downloaded on first start. `VOICE_ON=0` in `.env` turns it off |
| `-Access caddy -Domain NAME -Allow LIST` / `-Access proxy ...` | reach build from phones: bundled Caddy with a certificate, or your own reverse proxy (see the README's "Reaching it") |
| `-Access lan -Bind ADDR` | a phone on your network, over HTTPS with a certificate Caddy makes itself (below). `ADDR` is this PC's LAN or VPN address |
| `-Bind ADDR` | the same without the certificate: plain http on that address. Only on a network you trust |
| `-Name`, `-Port`, `-Tag`, `-Owner` | your name for prompts, the port on 127.0.0.1, the image tag, the registry owner |
| `-Build`, `-LocalImages` | build the images here / use the ones already on this PC |
| `-Now`, `-Wait MIN` | on an update: do not wait for running chats / wait at most MIN minutes (default 45) |
| `-Force` | write a new `.env` (the old one is kept as `.env.bak`, and the one before that as `.env.bak.1`; a backup is made only when `.env` actually changes) |

On a new `.env` the tag is the release you downloaded. An existing `.env` is kept: `-Tag`, `-Owner`, `-History`, `-Host`, `-Sandboxed` and
`-Voice` change it, and so do `-Bind` and `-Access lan` (they add the remote port; see below). `-Port`, `-Name`, `-Access caddy|proxy`, `-Domain`
and `-Allow` only apply to a new one (`-Force`). Running the installer again with none of these keeps your `.env` as it is: the bind address, the
access mode and the paired phones all stay.

## Using it from your phone

Port 3009 (`http://localhost:3009`) has no login. It is published on 127.0.0.1 only, and the installer will not publish it any wider: it
refuses to run when an earlier install had its `ports:` line (or `BUILD_PORT`) edited to reach it from the network, and says how to move
to the setup below. (Someone who reaches 3009 can run commands as the container user, or as you in host mode.)

For a phone, build has a second port, 3011, that needs a login:

```powershell
.\install.ps1 -Access lan      # every network adapter; -Bind <address> for one only; -LanHost <name> adds a name of your own
```

1. The installer starts Caddy beside build. Caddy makes its own certificate authority and certificates for this PC's names (its domain name
   when it is in one, `<pcname>.local`) and its current addresses, and answers on `https://<name or address>:3011`. The installer prints those
   addresses, the address first (it works now), then the names: a name keeps working when the PC's address changes (a DHCP lease), if the
   phone's network finds it (it can also resolve to Hyper-V or WSL adapters the phone cannot reach); an address does not (run
   `.\install.ps1 -Access lan` again to add the new one). Nothing on that port answers before a device has paired, except the pairing page.
2. **Windows Firewall:** the installer asks for administrator rights once (a Windows prompt) to add two rules: allow TCP 3011 on Domain
   and Private networks, and block it on Public ones (a cafe or hotel Wi-Fi). If you decline, it prints the one command to run in an
   administrator PowerShell. If your home or office network shows as Public, the installer says so: make it Private
   (**Settings -> Network & internet -> the connection -> Network profile type -> Private**). To remove the rules later:
   `Get-NetFirewallRule -DisplayName 'build remote access*' | Remove-NetFirewallRule` (as administrator), or run `.\install.ps1 -Bind 127.0.0.1`.
3. Open build **on this PC** -> **Settings -> Security & sharing -> Phones and other devices -> Pair a device**. It shows a QR code per
   address, an 8-character code, and the certificate's SHA-256 fingerprint. If no phone can reach build yet (remote access not turned on), it
   says so instead.
4. On the phone, scan a QR code (the first one that opens), or open one of the printed addresses and type the code. The first time, the
   browser warns that the connection is not private (it does not know this PC's certificate yet): continue to the page.
5. The pairing page offers the certificate with the steps for the phone you are on:
   - iPhone or iPad: **Download for iPhone or iPad** -> Allow -> **Settings -> Profile Downloaded -> Install**; then **Settings -> General ->
     About -> Certificate Trust Settings** and switch the certificate on. Compare the fingerprint (**Settings -> General -> VPN & Device
     Management -> the profile -> More Details**) with the one on the PC first.
   - Android: **Download the certificate**, then **Settings -> search "CA certificate" -> Install anyway** and pick `build-local-ca.crt`.
     Use Chrome: it trusts the certificate for web pages, while Firefox on Android ignores certificates installed in Settings and keeps
     warning (tested on a real phone, 2026-12-17). Some apps ignore them too, and Android shows
     a standing note that the network may be monitored.
   The installer also saves the certificate next to `install.ps1` as `build-local-ca.crt` (public: safe to AirDrop or email) and prints its fingerprint.
6. The phone stays paired until you remove it (**Settings -> Phones and other devices -> Remove**), which ends its open pages at once. A phone
   can only forget itself; only this PC pairs new devices.

**When the phone cannot connect.** The pairing page tells the cases apart where it can: "build is not running" (the PC answered, build is
stopped or starting: check Docker Desktop), or "cannot reach the PC" (another network, the PC asleep, or the firewall). After the PC restarts,
Docker Desktop, and so build, start only once someone signs in to Windows.

`-Bind ADDR` without `-Access lan` publishes the same login-only port over plain http (nothing to trust, but anyone on the network can read the
traffic, and a plain-http page has no push notifications, microphone or clipboard). `-Access lan -Bind ADDR` keeps it to one adapter's address
(the certificate is then for that address, or for `-LanHost`).

### From anywhere: Tailscale or Cloudflare Tunnel

Both are off by default and work beside `-Access lan` or on their own. They carry phones to the login-only port (3011) only, and
every device still pairs with a code from this PC (neither login replaces pairing). Tailscale suits a personal install;
Cloudflare suits a work one.

**Tailscale** (`.\install.ps1 -Tailscale`): free for **personal use only**. A Tailscale container joins your tailnet as
`build-<pcname>` (`-TailscaleName` to choose) and serves `https://build-<pcname>.<tailnet>.ts.net` with a real certificate,
reachable from anywhere a device runs the Tailscale app signed in to your tailnet. First turn on **MagicDNS** and **HTTPS
certificates** in the Tailscale admin console (DNS page). The installer prints a link once: open it to approve the machine.
It needs no extra rights on the PC and no firewall rule (it connects out). `-NoTailscale` turns it off (remove the machine in the
admin console too).

**Cloudflare Tunnel** (`.\install.ps1 -Cloudflare ...`): free for business use, needs a domain on Cloudflare. build is then on the
**internet**, behind a Cloudflare Access login that build itself checks on every request (anything Access did not sign is refused,
even the pairing page). In the Cloudflare dashboard (Zero Trust), first:
1. Networks -> Tunnels -> Create a tunnel -> Cloudflared, name it, pick Docker, and copy the token (the long text after `--token`).
2. In the tunnel, Public hostname: your hostname (e.g. `build.example.com`) -> Service HTTP, URL `build:3011` (never 3009: that port
   refuses the tunnel anyway).
3. Access -> Applications -> Add -> Self-hosted, for that hostname. Policy: Allow, Include: Emails, **your email address**; login
   method: One-time PIN. Copy the application's **Application Audience (AUD) Tag**.
4. Your team name is the TEAM in `TEAM.cloudflareaccess.com`.

```powershell
.\install.ps1 -Cloudflare -CloudflareHost build.example.com -CloudflareTeam TEAM -CloudflareAud <tag>   # asks for the token (hidden)
```

The token is kept in `tunnel.env` beside `.env`, which only the tunnel container reads, so chats inside build never see it (or set
`$env:TUNNEL_TOKEN` first). After the start the installer checks the tunnel is connected and that
the hostname asks for the Access login before anything reaches build. On the phone: open the hostname, sign in with your email and
the one-time PIN, then pair as usual. `-NoCloudflare` turns it off (delete the tunnel in the dashboard too).

**Host mode.** A paired phone has everything the page has: chats there run commands as you on this PC (`-Host`), or as the container user in
the mounted folders (sandboxed). Pair only devices that are yours, and remove a lost phone from Settings at once. Danger-list approvals from a
remote device over plain http are refused (approve them on the PC); over HTTPS they ask for the Face ID check as usual.

**Removing Caddy's certificate authority.** Stop Caddy and delete only its volume (not `docker compose down -v`: that also deletes `build-data` and `build-home`, which hold your Claude login, all chats' state and the paired devices):

```powershell
docker compose --profile lan stop caddy-lan
docker compose --profile lan rm -f caddy-lan
docker volume rm build_caddy-data
```

The volume is shared with the `-Access caddy` certificates, which are simply issued again. Delete the profile on the phone too.

## Storage

build's own state and home (the Claude login and sessions) live in two Docker volumes, `build_build-data` and `build_build-home`
(`compose.windows.yaml`), not in folders next to the install: Docker Desktop cannot give a Linux user ownership of files on an NTFS
drive. Your projects are a normal Windows folder (`.\workspace`, or the one you pass to `-History`). Look inside the volumes with
`docker compose exec build sh`. `docker compose down -v` removes them, the Claude login included.
Docker Desktop (WSL 2) takes half of this PC's memory by default; `BUILD_MEM_LIMIT` in `.env` (default 8g) caps the app container.

## Updating

Run the one-liner above again (same `-Dir`). Or by hand:

Download the new bundle and extract it into the same install folder the same way
(`tar -xzf build-<version>.tar.gz --strip-components=1 -C C:\build`; without `--strip-components=1` you get a new
`build-<version>` folder with no `.env`, and host mode and shared history would be dropped). `.env`, `workspace` and the volumes
are not in the bundle, so they stay. Then run `.\install.ps1` again. When build is already running it first stops new turns from starting, waits until no chat or job is busy
(they finish; messages sent meanwhile go out after the restart), pulls, restarts and checks the new version is healthy.
`-Now` skips the wait. A `.env` pinned to an old test tag (`BUILD_TAG=test-N`) is moved to this release's tag.

## Host mode

Every chat's Claude runs as a normal **Windows** process: your own `claude.exe`, in your real projects folder, with your PowerShell,
files, GPU programs and desktop apps, and full access as you, like a terminal. The app itself still runs in Docker Desktop. A small
runner (`runner\windows\build-runner.mjs`, Node.js) starts `claude.exe` when build asks; it listens on 127.0.0.1 only and refuses
anything without its token.

Once:
1. **Claude Code for Windows**, native installer (gives `%USERPROFILE%\.local\bin\claude.exe`; npm's `claude.cmd` will not do):
   `irm https://claude.ai/install.ps1 | iex`. Run `claude` once and sign in.
2. **Git for Windows** (Claude Code uses its Git Bash): `winget install Git.Git`.
3. **Node.js 18 or newer** (runs the runner): `winget install OpenJS.NodeJS.LTS`. Open a new PowerShell afterwards.

Turn it on:
```
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Host -History C:\Users\you\code
```
`install.ps1` registers the runner as the scheduled task **build-runner** (starts at logon, hidden, restarts if it stops), makes the
token `%USERPROFILE%\.build-runner\token` and puts it in `.env` as `BUILD_RUNNER_TOKEN`, adds `compose.host-windows.yaml` to
`COMPOSE_FILE`, starts build, and checks the whole path, container -> runner -> `claude.exe`. It ends with
`claude on Windows: <version>`, then "build is running". Back to Claude inside the container: `.\install.ps1 -Sandboxed`.

What works and what does not:
- Chats run on Windows in your projects folder (a chat in `/workspace/app` runs in `C:\Users\you\code\app`) and show up in
  `claude --resume` there. They use the Windows Claude login: Settings -> sign in runs `claude auth login` on Windows. Scratch is
  `<projects folder>\.build-scratch`.
- Start chats in a project folder or Scratch. A chat started in Home runs in your Windows user folder, and build does not show its
  history after a restart.
- Chats on this PC have build's control tools (start, message and follow other chats, `list_chats`, ...) through a local door on `127.0.0.1:3012`
  (`BUILD_CTL_PORT` in `.env` changes the number). Each chat has its own key, which ends with the chat's process; nothing outside this PC can reach it.
  They need the runner that comes with this version: if chats start without the tools, run `install.ps1` again to update the runner.
- The Concierge runs in the container, where the same tools work, as long as the container has a Claude login of its own
  (signed in before turning host mode on; or once: `docker compose exec -it build claude auth login`).
- A chat whose history Windows cannot find starts fresh (keeping its name and place) instead of failing.
- Not in host mode: spare logins, a second Claude profile
  (every profile uses the Windows login). Still in the container (Linux): `run_script` and the virtual desktops.
- Anyone who can open build's page can run commands as you on this PC. Keep it on localhost (the default). Read SECURITY.md.

If something is wrong:
- Runner log: `%USERPROFILE%\.build-runner\runner.log`. Task: Task Scheduler -> build-runner, or `Get-ScheduledTask build-runner`.
- "cannot reach the runner": Docker Desktop normally forwards `host.docker.internal` to this PC's 127.0.0.1. If yours does not (for
  example with WSL "mirrored" networking), check the runner log and `docker compose logs --tail 40 build`.
- "claude not found": install Claude Code with the native installer, or pass `-ClaudeBin C:\path\to\claude.exe`.
- Version warning: the image was made with one Claude Code version and your `claude.exe` is another. That usually works; if chats
  fail to start, install the version it names.
- Stop the runner: `.\runner\windows\install-runner.ps1 -Uninstall`.

## Updates

The stack has an `updater` container (see the README, "Updates by themselves"): it checks for releases every hour and installs them
when no chat or job is busy, from 01:00 to 06:00 or after 30 quiet minutes, and puts the old version back if the new one does not
start. It needs Docker Desktop's socket and mounts the install folder as `/run/desktop/mnt/host/<drive>/...` (`install.ps1` writes
`BUILD_INSTALL_DIR`, `BUILD_INSTALL_MOUNT` and `UPDATER_TOKEN` to `.env`; run it once more after upgrading from an older bundle). Settings →
Updates shows what happened. `UPDATE_MODE=notify` only tells you, `off` does nothing.

**Host mode (`-Host`):** an update never restarts the Windows runner (a container cannot). When a release changes
`runner\windows\build-runner.mjs`, Settings and a notification say: "The Windows runner changed: re-run install.ps1 (or restart the
build-runner task)". The app itself is updated either way.
