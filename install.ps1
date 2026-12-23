# build installer for Windows (Docker Desktop): the counterpart of install.sh. Writes .env, gets the images and starts the stack.
# Run it again, from a newer download, to update: it waits for running chats first and checks the new version is healthy.
#
# One line (this file on its own, not inside a release bundle: it downloads the bundle, checks it, unpacks it and runs the
# install.ps1 inside; running it again is an update). Mirrors install.sh's bootstrap.
#   irm https://github.com/xbenng/build-harness/releases/latest/download/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://github.com/xbenng/build-harness/releases/latest/download/install.ps1))) -Channel edge -Dir C:\build
# (the second form takes options and is the one to use for edge, the newest release. Both fetch the script published with the
# latest stable release, never the development branch's copy, and both need the SHA-256 file published next to the bundle:
# without it nothing is installed.)
# The bundle (build-<version>.tar.gz) has one top folder: extract it into the install folder with
#   tar -xzf build-<version>.tar.gz --strip-components=1 -C <install folder>      (the folder must exist; .env and workspace are not in it)
#
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 [options]
#
#   -Host                 host mode: every chat's Claude runs as a Windows process on this PC (full access as you, like a
#                         terminal); everything else stays in Docker. Needs Claude Code for Windows, Git for Windows, Node.js 18+.
#                         Needs -History (your projects folder). See docs\windows.md.
#   -Sandboxed            back from host mode: Claude runs inside the container again (removes the runner's scheduled task)
#   -History FOLDER       share this PC's Claude Code chats under FOLDER (your projects folder) with build, both ways; FOLDER is
#                         also where chats work. Without it, chats work in .\workspace and no history is shared. (-Projects: same)
#   -Access local|caddy|proxy|lan
#                         local (default): only this PC's browser, http://localhost:PORT.
#                         lan: local, plus a phone on your network through Caddy with its own certificate. Listens on every
#                         interface of this PC (or only on -Bind ADDR); the certificate and the pairing QR codes use this PC's names
#                         (its domain name, NAME.local) and its current address, so a changed address does not break a phone that
#                         uses a name. Opens the remote port in the Windows Firewall on Domain and Private networks and blocks it on
#                         Public ones (asks for administrator rights once, or prints the command). Every device must be paired first
#                         (Settings -> Phones and other devices); the pairing page offers the certificate. See docs\windows.md.
#                         caddy: the bundled Caddy gets a TLS certificate for -Domain (ports 80/443 must reach this PC).
#                         proxy: your own reverse proxy on this PC forwards to 127.0.0.1:PORT.
#   -Domain NAME          hostname for -Access caddy/proxy (build.example.com)
#   -Allow LIST           client IPs/CIDRs allowed through a proxy (e.g. 192.168.1.0/24,100.64.0.0/10)
#   -Bind ADDR            publish build's login-only remote port (3011) only on this PC's address ADDR (its LAN or VPN address), or
#                         0.0.0.0 for every interface (the -Access lan default), so a phone can reach it. Port 3009 stays on
#                         127.0.0.1 whatever this says. Without -Access lan the remote port is plain http: fine on a network you
#                         trust, not on public Wi-Fi. Applies to a kept .env too. -Bind 127.0.0.1 turns remote access off again.
#   -Tailscale            also reach build from anywhere on your tailnet: a Tailscale sidecar joins it (you approve it once in the
#                         browser) and serves https://<name>.<tailnet>.ts.net with a real certificate. Free for PERSONAL use only.
#                         Needs MagicDNS and HTTPS certificates on in the tailnet's admin console. Devices still pair. -NoTailscale removes it.
#   -TailscaleName NAME   its machine name on the tailnet (default build-<this PC's name>)
#   -Cloudflare           also reach build from the internet through a Cloudflare Tunnel behind a Cloudflare Access login (free for
#                         business use). Needs -CloudflareHost, -CloudflareTeam, -CloudflareAud and the tunnel token (asked for, or
#                         $env:TUNNEL_TOKEN; kept in tunnel.env, which only the tunnel container reads); the steps in the Cloudflare
#                         dashboard are in docs\windows.md and printed when something is missing. build refuses anything through the tunnel that Access did not sign. Devices still pair.
#                         -NoCloudflare removes it.
#   -CloudflareHost NAME  the tunnel's public hostname (build.example.com)
#   -CloudflareTeam TEAM  the Cloudflare Zero Trust team name (TEAM.cloudflareaccess.com)
#   -CloudflareAud TAG    the Access application's Application Audience (AUD) tag
#   -LanHost HOST         -Access lan: one more name for the certificate and the QR codes, listed first (a DNS name the office gives
#                         this PC, say; kept for later runs, -LanHost none forgets it), or the address to use this time. With -Bind ADDR:
#                         the one name or address the phone opens.
#   -Voice                also run the voice service (speech recognition and synthesis; a large image, up to 3 GB of memory)
#   -Name NAME            your name, as prompts refer to you (default "the user")
#   -Port N               port on 127.0.0.1 (default 3009)
#   -Owner OWNER          GHCR owner to pull the images from (a new .env takes the one in .env.example; "owner" is a placeholder)
#   -Tag TAG              image tag (default: the release this download is, or latest)
#   -Build                build the images here instead of pulling them
#   -LocalImages          use the images already on this PC: no pull, no build
#   -ClaudeBin PATH       host mode: claude.exe to use (default %USERPROFILE%\.local\bin\claude.exe)
#   -Force                write a new .env even if one exists (the old one is kept as .env.bak)
#   -Now                  an update: do not wait for running chats (they are cut short)
#   -Wait MIN             an update: wait at most MIN minutes for running chats and jobs to finish (default 45), then give up
#   -DryRun               print what would be written and done; change nothing
#   -Down                 stop build (its data stays; the host runner, if any, keeps running)
#   -Channel stable|edge  update channel written to .env as UPDATE_CHANNEL. Without it a new install is stable and an existing one
#                         keeps its channel. On its own (the one-liner) the script downloads the matching bundle: stable = the
#                         latest release, edge = the newest including pre-releases.
#   -Version V            one-liner only: install release V (overrides -Channel for the download)
#   -Dir FOLDER           one-liner only: where the bundle is unpacked (default %USERPROFILE%\build)
#   -InsecureNoVerify     one-liner only: skip checking the release's signature (releases made before signing began have none). Not
#                         recommended: the checksum then only shows the download is intact, not who made it.
#
# Storage: the app's state and home are Docker named volumes (compose.windows.yaml), your projects a normal folder.
param(
  [Alias("Host")][switch]$HostMode, [switch]$Sandboxed,
  [Alias("Projects")][string]$History = "",
  [ValidateSet("local", "caddy", "proxy", "lan")][string]$Access = "local", [string]$Bind = "", [string]$LanHost = "",
  [string]$Domain = "", [string]$Allow = "", [switch]$Voice, [string]$Name = "",
  [int]$Port = 0, [string]$Owner = "", [string]$Tag = "", [switch]$Build, [switch]$LocalImages,
  [string]$ClaudeBin = "", [switch]$Force, [switch]$Now, [int]$Wait = 45, [switch]$DryRun, [switch]$Down,
  [string]$Channel = "", [string]$Version = "", [string]$Dir = "", [switch]$InsecureNoVerify,
  [switch]$Tailscale, [switch]$NoTailscale, [string]$TailscaleName = "",
  [switch]$Cloudflare, [switch]$NoCloudflare, [string]$CloudflareHost = "", [string]$CloudflareTeam = "", [string]$CloudflareAud = ""
)
# ---------- one-line install: when this file is not inside a release bundle (irm | iex, or the file on its own) ----------
# $PSScriptRoot is empty when the text comes from iex or a script block, and a bundle has compose.yaml next to install.ps1.
# Nothing here touches an existing install until the new bundle is downloaded and its checksum has matched; then the bundle's
# own install.ps1 does the update (it waits for busy chats). Written as a function that returns a code, not exit: under iex, exit
# would close the user's PowerShell window. Under iex the param() block above is plain assignments in the user's session, so no
# [Validate*] attribute may reject its own default (the values are checked by hand), and the variables are removed again below.
# BUILD_RELEASE_BASE / BUILD_RELEASE_RAW override the addresses (tests, mirrors).
# Releases are signed (ECDSA P-256 / SHA-256, DER, made by scripts/release.sh): releases.json and build-<v>.tar.gz.sha256 each have a .sig next to
# them, checked below against the public keys in $trustedKeys (the same keys and roles as release-keys/ and its keys.json; a test keeps them in
# step). The stable channel takes a version only from stable.json signed by a key with the stable role, or from releases.json while such a key signs it. The check works in Windows PowerShell 5.1 and PowerShell 7: the key is built from the SubjectPublicKeyInfo's raw point
# as a CNG blob (no ImportSubjectPublicKeyInfo, which 5.1 lacks) and the DER signature is converted to the r||s form .NET verifies.
# BUILD_RELEASE_PUBKEY (a PEM file) replaces the keys for a test, and only when an address is overridden, so it cannot weaken a real install.
function Invoke-Bootstrap($bound) {
  $ErrorActionPreference = "Continue"   # local to this function
  $base = $env:BUILD_RELEASE_BASE; if (-not $base) { $base = "https://github.com/xbenng/build-harness/releases" }
  $raw = $env:BUILD_RELEASE_RAW; if (-not $raw) { $raw = "https://raw.githubusercontent.com/xbenng/build-harness/main" }
  $base = $base.TrimEnd('/'); $raw = $raw.TrimEnd('/')
  $tmp = $null
  function Http-Status($ex) { while ($ex) { if ($ex -is [System.Net.WebException] -and $ex.Response) { return [int]$ex.Response.StatusCode }; $ex = $ex.InnerException }; return 0 }
  function Q($v) { return "'" + [Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent([string]$v) + "'" }   # also the curly quotes PowerShell treats as single quotes
  # ---- release signatures ----
  # each key with its roles (release-keys/keys.json): edge = releases.json and edge bundles, stable = stable.json and the stable channel
  $trustedKeys = @(
    @{ k = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEK5G2O3CE+cH/FpmUSR4Myr0ZvK57psVBp22JIzVKSjNJu6EXebNJpTSIInwh75FKG5rEZHUcjoWf1Luj1USF5A=="; roles = "edge stable" }   # 89d9d4a31937a1f0 (release-2026)
  )
  if ($env:BUILD_RELEASE_PUBKEY -and ($env:BUILD_RELEASE_BASE -or $env:BUILD_RELEASE_RAW)) {
    $trustedKeys = @(@{ k = ((@(Get-Content -LiteralPath $env:BUILD_RELEASE_PUBKEY) | Where-Object { $_ -notmatch '^-----' }) -join ""); roles = "edge stable" })
  }
  # DER SEQUENCE { INTEGER r, INTEGER s } (what openssl writes) -> 64 bytes r||s (what .NET verifies); $null when it is not that shape
  function Convert-DerSignature([byte[]]$der) {
    if (-not $der -or $der.Length -lt 8 -or $der.Length -gt 72 -or $der[0] -ne 0x30 -or $der[1] -ge 0x80 -or ($der[1] + 2) -ne $der.Length) { return $null }
    $out = New-Object byte[] 64
    $i = 2
    foreach ($half in 0, 1) {
      if (($i + 2) -gt $der.Length -or $der[$i] -ne 0x02) { return $null }
      $len = [int]$der[$i + 1]; $i += 2
      if ($len -lt 1 -or ($i + $len) -gt $der.Length) { return $null }
      $start = $i; $i += $len
      while ($len -gt 32 -and $der[$start] -eq 0) { $start++; $len-- }
      if ($len -gt 32) { return $null }
      [Array]::Copy($der, $start, $out, (32 * $half) + 32 - $len, $len)
    }
    if ($i -ne $der.Length) { return $null }
    return ,$out
  }
  # a P-256 SubjectPublicKeyInfo (91 bytes: a fixed 26-byte header, then 04 || X || Y) as a CNG key; $null when it is anything else
  function Import-P256Key([string]$b64) {
    try { $spki = [Convert]::FromBase64String($b64) } catch { return $null }
    $head = [byte[]](0x30,0x59,0x30,0x13,0x06,0x07,0x2A,0x86,0x48,0xCE,0x3D,0x02,0x01,0x06,0x08,0x2A,0x86,0x48,0xCE,0x3D,0x03,0x01,0x07,0x03,0x42,0x00,0x04)
    if ($spki.Length -ne 91) { return $null }
    for ($k = 0; $k -lt $head.Length; $k++) { if ($spki[$k] -ne $head[$k]) { return $null } }
    $blob = New-Object byte[] 72
    [Array]::Copy([byte[]](0x45,0x43,0x53,0x31,0x20,0x00,0x00,0x00), $blob, 8)   # "ECS1" (BCRYPT_ECDSA_PUBLIC_P256_MAGIC), then the key length 32
    [Array]::Copy($spki, 27, $blob, 8, 64)
    try { return [System.Security.Cryptography.CngKey]::Import($blob, [System.Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob) } catch { return $null }
  }
  # $true when sigBytes (DER) is a valid signature of data by one of the trusted keys ($role "stable": only keys with that role)
  function Test-ReleaseSignature([byte[]]$data, [byte[]]$sigBytes, [string]$role = "any") {
    $rs = Convert-DerSignature $sigBytes
    if (-not $rs) { return $false }
    foreach ($tk in $trustedKeys) {
      if ($role -ne "any" -and (" " + $tk.roles + " ") -notlike "* $role *") { continue }
      $ck = Import-P256Key $tk.k
      if (-not $ck) { continue }
      $ec = New-Object System.Security.Cryptography.ECDsaCng($ck)
      try {
        try { if ($ec.VerifyData($data, $rs, [System.Security.Cryptography.HashAlgorithmName]::SHA256)) { return $true } }
        catch { if ($ec.VerifyData($data, $rs)) { return $true } }   # the key's own hash (SHA-256 for P-256) on an older .NET
      } catch { } finally { $ec.Dispose(); $ck.Dispose() }
    }
    return $false
  }
  try {
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }   # TLS 1.2 on Windows PowerShell 5.1
    $Channel = $bound["Channel"]; $Version = $bound["Version"]; $Dir = $bound["Dir"]
    if ($Channel -and $Channel -ne "stable" -and $Channel -ne "edge") { throw "-Channel must be stable or edge" }
    $dir = $Dir
    if ($dir) { $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dir) }
    else {
      $dir = Join-Path $env:USERPROFILE "build"
      if (-not (Test-Path (Join-Path $dir ".env")) -and (Get-Command docker -ErrorAction SilentlyContinue)) {
        # every install folder is the same compose project ("build"): one made by hand elsewhere must be updated, not duplicated
        $ids = @(docker ps -a -q --filter "label=com.docker.compose.project=build" 2>$null | Where-Object { $_ })
        if ($LASTEXITCODE -eq 0 -and $ids.Count) {
          # (a --format with quotes inside would lose them on the way to docker.exe in Windows PowerShell 5.1: read the JSON instead)
          $dirs = @()
          try {
            $info = @(docker inspect @ids 2>$null | Out-String | ConvertFrom-Json)
            $dirs = @($info | ForEach-Object { $_.Config.Labels.'com.docker.compose.project.working_dir' } | Where-Object { $_ } | Sort-Object -Unique)
          } catch { }
          $ok = $dirs.Count -eq 1 -and (Test-Path -LiteralPath $dirs[0]) -and ((Test-Path -LiteralPath (Join-Path $dirs[0] "install.ps1")) -or (Test-Path -LiteralPath (Join-Path $dirs[0] "deploy.ps1"))) -and
            (@("compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml") | Where-Object { Test-Path -LiteralPath (Join-Path $dirs[0] $_) })
          if ($ok) { $dir = $dirs[0]; Write-Host "install: build is already installed in ${dir}: updating that folder (pass -Dir to choose another)" }
          elseif ($dirs.Count -eq 1 -and -not (Test-Path -LiteralPath $dirs[0])) { throw "build containers exist, labelled with the folder $($dirs[0]), which no longer exists; pass -Dir <folder>" }
          else { throw "build containers already exist but their install folder could not be told (found: $($dirs -join ', ')); pass -Dir <folder>" }
        }
      }
    }
    $envFile = Join-Path $dir ".env"
    $envCh = ""
    if (Test-Path $envFile) {
      foreach ($l in [System.IO.File]::ReadAllLines($envFile)) { if ($l -match '^UPDATE_CHANNEL=(.*)$') { $envCh = $Matches[1].Trim() } }
    }
    # the installer inside the bundle (or the one already there, for -Down) gets the user's other options; -Dir and -Version are only for this step
    $fwd = @()
    foreach ($k in $bound.Keys) {
      if ($k -eq "Dir" -or $k -eq "Version" -or $k -eq "InsecureNoVerify") { continue }
      $v = $bound[$k]
      if ($k -eq "History" -or $k -eq "ClaudeBin") { if ($v) { $v = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($v) } }   # relative to where the user is
      if ($v -is [System.Management.Automation.SwitchParameter]) { if ($v.IsPresent) { $fwd += "-$k" } }
      elseif ("$v" -ne "") { $fwd += "-$k"; $fwd += "$v" }
    }
    $exe = Join-Path $PSHOME "powershell.exe"; if (-not (Test-Path $exe)) { $exe = Join-Path $PSHOME "pwsh.exe" }   # not $PID's own path: that is powershell_ise.exe under the ISE
    function Run-Inner($inner, $list) {
      # -EncodedCommand with every value single-quoted: -File would mangle a value ending in a backslash or holding a double quote
      $cmd = "& " + (Q $inner); $i = 0
      while ($i -lt $list.Count) {
        $item = [string]$list[$i]
        if ($sw -contains $item) { $cmd += " $item"; $i++ }
        else { $cmd += " $item " + (Q ([string]$list[$i + 1])); $i += 2 }
      }
      # the installer's own exit code; a script that does not even parse gives no code, only a failed $?
      $cmd = "`$global:LASTEXITCODE = 0; " + $cmd + "; `$ok = `$?; `$c = `$LASTEXITCODE; if (`$c) { exit `$c }; if (-not `$ok) { exit 1 }; exit 0"
      $b64 = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($cmd))
      & $exe -NoProfile -ExecutionPolicy Bypass -OutputFormat Text -EncodedCommand $b64 2>&1 | Out-Host   # Out-Host: the output goes to the screen, not into this function's result
      return [int]$LASTEXITCODE
    }
    $sw = @("-HostMode", "-Sandboxed", "-Voice", "-Build", "-LocalImages", "-Force", "-Now", "-DryRun", "-Down")
    if ($bound["Down"]) {   # stopping needs no download: the installer that is already there does it
      $inner = Join-Path $dir "install.ps1"
      if (-not (Test-Path $inner)) { throw "-Down: no install found in $dir (pass -Dir <folder>)" }
      return (Run-Inner $inner @("-Down"))
    }
    # no -Channel: an existing install keeps the channel in its .env, a new one is stable
    $ch = $Channel; if (-not $ch) { $ch = $envCh }; if (-not $ch) { $ch = "stable" }
    if ($ch -ne "stable" -and $ch -ne "edge") { throw "-Channel must be stable or edge (.env has '$ch')" }
    if (-not $Channel -and $envCh -and $bound["Force"]) { $fwd += "-Channel"; $fwd += $envCh }   # -Force writes a new .env: keep the channel this install is on
    $tarExe = Join-Path $env:SystemRoot "System32\tar.exe"   # Windows' own tar: Git's GNU tar would read C: as a host name
    if (-not (Test-Path $tarExe)) { $c = Get-Command tar -ErrorAction SilentlyContinue; if ($c) { $tarExe = $c.Source } else { throw "tar is needed (Windows 10 build 17063 or newer has it)" } }
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $insecure = [bool]$bound["InsecureNoVerify"]
    if ($insecure) { Write-Host "install: WARNING: -InsecureNoVerify: the release signature is NOT checked" -ForegroundColor Yellow }
    # the file's bytes, only when its .sig next to it is a valid signature (a missing signature is as bad as a wrong one)
    function Get-Signed([string]$u, [string]$role = "any") {
      $data = $wc.DownloadData($u)
      if (-not $insecure) {
        $sig = $null
        try { $sig = $wc.DownloadData("$u.sig") } catch { }
        if (-not $sig -or -not (Test-ReleaseSignature $data $sig $role)) { throw "$u is not signed by a trusted release key: not installing from it (releases made before signing began have no signature; -InsecureNoVerify skips this check)" }
      }
      return $data
    }
    $ver = $Version; $stSha = $null; $ckRole = "any"
    if (-not $ver) {
      # stable: a stable key's stable.json first (it names the bundle's sha256, and needs nothing the edge key signed, so revoking that key
      # does not stop stable), else releases.json when a stable key signed it
      if ($ch -eq "stable" -and -not $insecure) {
        $stData = $null; $stSig = $null
        try { $stData = $wc.DownloadData("$raw/stable.json"); $stSig = $wc.DownloadData("$raw/stable.json.sig") } catch { $stData = $null }
        if ($stData -and $stSig -and (Test-ReleaseSignature $stData $stSig "stable")) {
          $stText = [System.Text.Encoding]::UTF8.GetString($stData).TrimStart([char]0xFEFF)
          try { $st = ($stText | ConvertFrom-Json) } catch { $st = $null }
          if (-not $st -or [string]$st.channel -ne "stable" -or [string]$st.sha256 -cnotmatch '^[0-9a-f]{64}$' -or [string]$st.bundle -ne ("build-" + [string]$st.version + ".tar.gz") -or $stText -notmatch '"issued"\s*:\s*"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z"' -or $stText -notmatch '"expires"\s*:\s*"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z)"') { throw "stable.json is signed but not readable: not installing from it" }
          # the date as written (PowerShell 7 would turn the parsed one into a local DateTime), read as UTC; $Matches is the last test's, expires
          $expText = $Matches[1]
          $exp = [DateTime]::Parse($expText, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal)
          if ($exp -le [DateTime]::UtcNow) { throw "the stable release statement expired on ${expText}: not installing from it" }
          $ver = [string]$st.version; $stSha = [string]$st.sha256
        }
      }
      if (-not $stSha) {
        # one signed index on main for both channels (stable = channels.stable; releases are immutable once published, 2026-12-18); its bytes
        # and signature are read once and checked for each role
        $idxBytes = $null; $idxSig = $null
        try { $idxBytes = $wc.DownloadData("$raw/releases.json") }
        catch { if ((Http-Status $_.Exception) -eq 404) { throw "no release list at $raw/releases.json" } else { throw "network error reading $raw/releases.json: $($_.Exception.Message)" } }
        if (-not $insecure) {
          try { $idxSig = $wc.DownloadData("$raw/releases.json.sig") } catch { }
          if (-not $idxSig -or -not (Test-ReleaseSignature $idxBytes $idxSig)) { throw "$raw/releases.json is not signed by a trusted release key: not installing from it (releases made before signing began have no signature; -InsecureNoVerify skips this check)" }
        }
        try { $j = ([System.Text.Encoding]::UTF8.GetString($idxBytes).TrimStart([char]0xFEFF) | ConvertFrom-Json) } catch { throw "the release list is not readable: $($_.Exception.Message)" }
        if ($ch -eq "edge") { if ($j -and $j.channels) { $ver = [string]$j.channels.edge } }
        else {
          if (-not $insecure -and -not (Test-ReleaseSignature $idxBytes $idxSig "stable")) { throw "the stable channel is not signed by a stable release key: not installing from it" }
          if ($j -and $j.channels) { $ver = [string]$j.channels.stable }; $ckRole = "stable"
        }
      }
      if (-not $ver) {
        if ($ch -eq "stable") { throw "the stable channel has no release yet (try -Channel edge)" } else { throw "the $ch channel has no release yet" }
      }
    }
    if ($ver -notmatch '^\d{4}\.\d{2}\.\d{2}-\d+$') { throw "odd version '$ver'" }
    $n = "build-$ver.tar.gz"; $url = "$base/download/v$ver"
    Write-Host "install: downloading build $ver ($ch) into $dir"
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("build-install-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    $tgz = Join-Path $tmp $n
    try { $wc.DownloadFile("$url/$n", $tgz) } catch { throw "could not download $url/$n ($($_.Exception.Message))" }
    $have = (Get-FileHash -Algorithm SHA256 -Path $tgz).Hash
    if ($stSha) {
      # a stable key's statement fixed the bundle's hash itself (no .sha256 needed)
      if ($have -ne $stSha) { throw "the download does not match the stable release statement" }
    } else {
      $want = $null
      $wantFor = $null
      try { $sumParts = ([System.Text.Encoding]::UTF8.GetString((Get-Signed "$url/$n.sha256" $ckRole)).Trim() -split '\s+'); $want = $sumParts[0]; if ($sumParts.Count -gt 1) { $wantFor = $sumParts[1].TrimStart('*') } } catch { if ($_.Exception.Message -like "*trusted release key*") { throw $_.Exception.Message } }
      if (-not $want) { throw "no checksum published for $ver ($url/$n.sha256): not installing an unchecked download" }
      if ($wantFor -ne $n) { throw "the checksum file is for '$wantFor', not $n (a signed checksum of another release is not accepted)" }
      if ($have -ne $want) { throw "the download does not match its checksum" }
    }
    Write-Host "install: checksum ok"
    if ($bound["DryRun"]) {
      Write-Host "install: -DryRun: would unpack build $ver into $dir (keeping .env and your data) and run its install.ps1 $($fwd -join ' ')"
      return 0
    }
    # verified: only now is the install folder touched
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    & $tarExe -xzf $tgz --strip-components=1 -C $dir 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "could not unpack into $dir" }
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue; $tmp = $null
    $inner = Join-Path $dir "install.ps1"
    if (-not (Test-Path $inner)) { throw "the bundle has no install.ps1" }
    return (Run-Inner $inner $fwd)
  } catch {
    Write-Host "install: $($_.Exception.Message)" -ForegroundColor Red
    return 1
  } finally {
    if ($tmp) { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
  }
}
if (-not $PSScriptRoot -or -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot "compose.yaml"))) {
  $global:LASTEXITCODE = @(Invoke-Bootstrap $PSBoundParameters)[-1]
  Remove-Item function:Invoke-Bootstrap -ErrorAction SilentlyContinue
  # under iex the param() variables are in the user's session: take them out again (some are typed)
  foreach ($__n in @("HostMode", "Sandboxed", "History", "Access", "Bind", "LanHost", "Domain", "Allow", "Voice", "Name", "Port", "Owner", "Tag", "Build", "LocalImages", "ClaudeBin", "Force", "Now", "Wait", "DryRun", "Down", "Channel", "Version", "Dir", "Tailscale", "NoTailscale", "TailscaleName", "Cloudflare", "NoCloudflare", "CloudflareHost", "CloudflareTeam", "CloudflareAud")) { Remove-Variable -Name $__n -Scope 0 -ErrorAction SilentlyContinue }
  if ($PSScriptRoot) { exit $global:LASTEXITCODE }   # run as a file: the exit code says how it went; never exit under iex or a script block
  Remove-Variable -Name __n -ErrorAction SilentlyContinue
  return
}

# Native commands (docker) write to stderr as they like; their exit codes are checked by hand below.
$ErrorActionPreference = "Continue"
# Where the user ran this from: a relative -History or -ClaudeBin means that folder, not the script's, and "~" means the home folder.
# Resolved before Set-Location; the path need not exist yet (the checks below say so).
foreach ($n in @("History", "ClaudeBin")) {
  $v = Get-Variable -Name $n -ValueOnly
  if ($v) { Set-Variable -Name $n -Value $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($v) }
}

Set-Location -Path $PSScriptRoot
$Here = $PSScriptRoot
# Set-Location does not move .NET's idea of the current folder: every .NET file call below uses an absolute path, and this too
[Environment]::CurrentDirectory = $Here
$EnvPath = Join-Path $Here ".env"

# The image tag a new install uses. release.sh rewrites this line to the release's version in the bundle, as it does for install.sh.
$DefaultTag = "latest"

function Say($m) { Write-Host $m -ForegroundColor White }
function Note($m) { Write-Host "  $m" }
function Warn($m) { Write-Host "install: $m" -ForegroundColor Yellow }
function Fail($m) {
  Write-Host "install: $m" -ForegroundColor Red
  if ($script:pendingSet) { Pending-Clear }   # never leave the restart hold behind (install.sh does it in an EXIT trap)
  exit 1
}
function Run($label, [scriptblock]$cmd) { if ($DryRun) { Write-Host "+ $label" } else { & $cmd } }

# ---------- checks ----------
if ($Channel -and $Channel -ne "stable" -and $Channel -ne "edge") { Fail "-Channel must be stable or edge" }
if ($HostMode -and $Sandboxed) { Fail "-Host and -Sandboxed together make no sense: pick one" }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail "docker not found: install Docker Desktop (https://www.docker.com/products/docker-desktop/) and start it" }
docker info *> $null; if ($LASTEXITCODE -ne 0) { Fail "Docker Desktop is not running: start it and wait until it says 'Engine running'" }
$cv = (docker compose version --short 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $cv) { Fail "docker compose v2 is missing: update Docker Desktop" }
try { if ([version](($cv -replace '^v', '') -replace '[^\d\.].*$', '') -lt [version]"2.24.0") { Fail "Docker Compose $cv is too old; 2.24 or newer is needed: update Docker Desktop" } } catch { }

# ---------- remote access: what is checked before anything is written ----------
function Test-Ipv4([string]$a) {
  if ($a -notmatch '^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$') { return $false }   # no leading zeros: Docker rejects them after .env is written
  foreach ($o in ($a -split '\.')) { if ([int]$o -gt 255) { return $false } }
  return $true
}
if ($Bind) {
  if (-not (Test-Ipv4 $Bind)) { Fail "-Bind takes one IPv4 address of this PC (for example 192.168.1.20), not '$Bind'. 0.0.0.0 means every interface." }
  if ($Access -eq "caddy" -or $Access -eq "proxy") { Fail "-Bind is for the remote port (-Access local or lan). -Access $Access already puts a proxy in front of port 3009; leave -Bind out." }
  # a re-run over a kept https (Caddy) install defaults to local: a plain-http remote port beside the https one would be a mixed setup
  $__envf = Join-Path $PSScriptRoot ".env"
  if ($Access -eq "local" -and (Test-Path $__envf) -and (Select-String -Path $__envf -Pattern '^COMPOSE_PROFILES=([^#]*,)?https(,|$|\s)' -Quiet)) { Fail "-Bind: this install uses the https profile (Caddy in front of port 3009). Leave -Bind out, or add a phone with -Access lan -Bind ADDR." }
}
if ($LanHost -and $LanHost -notmatch '^[A-Za-z0-9.-]+$') { Fail "-LanHost takes an address or a host name, not '$LanHost'" }

if ($Down) { Run "docker compose down" { docker compose down }; exit $LASTEXITCODE }

# ---------- .env, kept in memory and written once ----------
function Read-Lines($path) {
  try { return @([System.IO.File]::ReadAllLines($path, (New-Object System.Text.UTF8Encoding($false)))) }
  catch { Fail "cannot read ${path}: $($_.Exception.Message) (.env is left as it is)" }
}
$EnvLines = @()
$NewEnv = $true
# -Force writes a new .env, but an install that is already on a channel stays on it unless -Channel says otherwise
$OldChannel = ""
if ($Force -and -not $Channel -and (Test-Path $EnvPath)) { try { foreach ($l in [System.IO.File]::ReadAllLines($EnvPath)) { if ($l -match '^UPDATE_CHANNEL=(stable|edge)\s*$') { $OldChannel = $Matches[1] } } } catch { } }
if ((Test-Path $EnvPath) -and -not $Force) { $EnvLines = Read-Lines $EnvPath; $NewEnv = $false; if (-not $EnvLines.Count) { Fail ".env is empty: restore it from .env.bak, or run with -Force" } }
elseif (Test-Path (Join-Path $Here ".env.example")) { $EnvLines = Read-Lines (Join-Path $Here ".env.example") }
else { Fail ".env.example is missing next to this script: use the whole download" }
function Get-Var($key) {
  $v = $null
  foreach ($l in $script:EnvLines) { if ($l -match "^$key=(.*)$") { $v = $Matches[1] } }
  return $v
}
function Set-Var($key, $value) {  # replace the first KEY= (or commented #KEY=) line, else append
  $out = New-Object System.Collections.ArrayList; $done = $false
  foreach ($l in $script:EnvLines) {
    if (-not $done -and ($l -match "^$key=" -or $l -match "^#$key=")) { [void]$out.Add("$key=$value"); $done = $true } else { [void]$out.Add($l) }
  }
  if (-not $done) { [void]$out.Add("$key=$value") }
  $script:EnvLines = @($out)
}
function Save-Env {
  if ($DryRun) {
    Write-Host "--- .env would be:"
    $script:EnvLines | Where-Object { $_ -notmatch '^\s*(#|$)' } | ForEach-Object { if ($_ -match '^BUILD_RUNNER_TOKEN=') { "BUILD_RUNNER_TOKEN=(hidden)" } elseif ($_ -match '^TUNNEL_TOKEN=.') { "TUNNEL_TOKEN=(hidden)" } else { $_ } }
    return
  }
  # a backup only when .env really changes: .env.bak is the one before this change, .env.bak.1 the one before that (two at most:
  # the file can hold the runner token, so they are not piled up, and a repeat run does not push the last good one out)
  if (Test-Path $EnvPath) {
    $old = @([System.IO.File]::ReadAllLines($EnvPath, (New-Object System.Text.UTF8Encoding($false))))
    if (($old -join "`n") -eq (($script:EnvLines) -join "`n")) { return }
    $bak = Join-Path $Here ".env.bak"
    if (Test-Path $bak) { Copy-Item $bak ($bak + ".1") -Force }
    Copy-Item $EnvPath $bak -Force
  }
  [System.IO.File]::WriteAllLines($EnvPath, [string[]]$script:EnvLines, (New-Object System.Text.UTF8Encoding($false)))
}
function Has-File($f) { $cf = Get-Var "COMPOSE_FILE"; return ($cf -and (($cf -split ';') -contains $f)) }
function Set-Files($list) { Set-Var "COMPOSE_FILE" ($list -join ';') }
function Get-Files() { $cf = Get-Var "COMPOSE_FILE"; if ($cf) { return @($cf -split ';' | Where-Object { $_ }) } else { return @() } }
function Get-CertFingerprint($path) {   # SHA-256 of a PEM certificate's DER bytes, as AA:BB:..., the way phones and browsers show it
  try {
    $b64 = ([System.IO.File]::ReadAllText($path) -replace '-----[A-Z ]+-----', '' -replace '\s', '')
    $h = [System.Security.Cryptography.SHA256]::Create().ComputeHash([Convert]::FromBase64String($b64))
    return (($h | ForEach-Object { $_.ToString("X2") }) -join ":")
  } catch { return "(could not read it)" }
}
function Win($p) { return ($p -replace '\\', '/') }

# ---------- remote access in .env: -Bind and -Access lan ----------
function Set-Profile([string]$name, [bool]$on) {   # COMPOSE_PROFILES keeps its other entries
  $pr = @((Get-Var "COMPOSE_PROFILES") -split ',' | Where-Object { $_ -and $_ -ne $name })
  if ($on) { $pr += $name }
  Set-Var "COMPOSE_PROFILES" ($pr -join ',')
}
# the tunnels' own compose files follow their profiles (2026-12-18): compose.tailscale.yaml / compose.cloudflare.yaml are in COMPOSE_FILE exactly
# when the tailscale / cloudflare profile is on. They are kept out of compose.yaml because the updaters up to 2026.12.17-x refuse every image
# but ours and caddy in the files of COMPOSE_FILE (and read no other file). Also moves an install from 2026.12.18-2/-3 (profile only) over.
function Sync-TunnelFiles {
  $pr = @((Get-Var "COMPOSE_PROFILES") -split ',' | Where-Object { $_ })
  $files = @(Get-Files); if (-not $files.Count) { $files = @("compose.yaml") }
  $want = @($files | Where-Object { $_ -ne "compose.tailscale.yaml" -and $_ -ne "compose.cloudflare.yaml" })
  foreach ($x in @("tailscale", "cloudflare")) { if ($pr -contains $x) { $want += "compose.$x.yaml" } }
  if (($want -join ';') -ne ($files -join ';')) { Set-Files $want; Note "COMPOSE_FILE: the tunnel compose files follow COMPOSE_PROFILES ($($want -join ';'))" }
}
# ---------- this PC's names and address, for -Access lan on every interface (phone pairing plan, 2026-12-16) ----------
# ONE address, the one on the default route, comes first: it works now (2026-12-16: a name may resolve to an unreachable address too, e.g.
# the WSL or Hyper-V vEthernet adapters that a PC registers in DNS beside its Wi-Fi). Only that address can get a matching certificate: a
# browser that opens an address sends no name, and in Docker Caddy cannot tell which was dialled (review, 2026-12-16). Then the NAMES, which
# keep working when the address (often a DHCP lease) changes: the PC's DNS name when it has a domain, NAME.local (mDNS).
function Test-DnsName([string]$n) { return ($n -match '^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$') }
function Test-PrivateIpv4([string]$a) { return ($a -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)') }   # RFC 1918 and CGNAT (Tailscale and similar)
function Get-PcNames {
  $out = New-Object System.Collections.ArrayList
  $cn = ""; try { $cn = ([System.Net.Dns]::GetHostName()).ToLower() } catch { }   # the full DNS host name ($env:COMPUTERNAME is cut to 15 characters)
  if (-not $cn) { $cn = ([string]$env:COMPUTERNAME).ToLower() }
  $cn = ($cn -split '\.')[0]
  try { $fq = ([System.Net.Dns]::GetHostEntry('').HostName).ToLower(); if ($fq -match '\.' -and $fq -notmatch '\.local$' -and (Test-DnsName $fq)) { [void]$out.Add($fq) } } catch { }
  if ($cn -and (Test-DnsName $cn)) { [void]$out.Add("$cn.local") }
  return @($out)   # unrolled: callers collect it with @(Get-PcNames)
}
function Get-PcAddress {   # the IPv4 address of the adapter with the default route (lowest metric): the network the phone is on; "" = none found
  if (-not (Get-Command Get-NetRoute -ErrorAction SilentlyContinue)) { return "" }
  try {
    $r = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop | Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } | Select-Object -First 1
    if (-not $r) { return "" }
    $a = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $r.InterfaceIndex -ErrorAction Stop | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } | Select-Object -First 1
    if ($a) { return [string]$a.IPAddress }
  } catch { }
  return ""
}

# ---------- Windows Firewall for the remote port (phone pairing plan, 2026-12-16) ----------
# Docker Desktop's own rule lets its backend through on Private and Public networks only, so on an office (Domain) network phones could
# not reach the remote port. build keeps two rules named "build remote access ...": allow the port on Domain and Private networks, and
# block it on Public ones (a cafe or a hotel; a block wins over Docker Desktop's allow). Reading them needs no rights; changing them
# needs an administrator, so an elevated PowerShell is asked for (one UAC prompt), and if that is refused the command is printed.
function Get-FwScript([string]$rport, [bool]$on) {
  $s = "Get-NetFirewallRule -DisplayName 'build remote access*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule"
  if ($on) {
    $s += "; New-NetFirewallRule -DisplayName 'build remote access (TCP $rport)' -Group 'build' -Direction Inbound -Protocol TCP -LocalPort $rport -Profile Domain,Private -Action Allow | Out-Null"
    $s += "; New-NetFirewallRule -DisplayName 'build remote access, blocked on public networks (TCP $rport)' -Group 'build' -Direction Inbound -Protocol TCP -LocalPort $rport -Profile Public -Action Block | Out-Null"
  }
  return $s
}
function Get-FwState([string]$rport) {   # ok (both rules, this port) | none (no build rule) | other (build rules that differ) | "" (cannot read the firewall)
  if (-not (Get-Command Get-NetFirewallRule -ErrorAction SilentlyContinue)) { return "" }
  try { $rules = @(Get-NetFirewallRule -DisplayName 'build remote access*' -ErrorAction SilentlyContinue) } catch { return "" }
  if (-not $rules.Count) { return "none" }
  $allow = $false; $block = $false
  foreach ($r in $rules) {
    if ([string]$r.Enabled -ne 'True' -or [string]$r.Direction -ne 'Inbound') { continue }
    $ports = @(($r | Get-NetFirewallPortFilter).LocalPort | ForEach-Object { [string]$_ }); $prof = [string]$r.Profile
    if ($ports -notcontains $rport) { continue }
    if ([string]$r.Action -eq 'Allow' -and $prof -match 'Domain' -and $prof -match 'Private' -and $prof -notmatch 'Public') { $allow = $true }
    if ([string]$r.Action -eq 'Block' -and $prof -match 'Public') { $block = $true }
  }
  if ($allow -and $block) { return "ok" } else { return "other" }
}
function Set-Firewall([string]$rport, [bool]$on, [bool]$ask) {   # $ask: may ask for administrator rights now (-Bind or -Access lan given)
  $state = Get-FwState $rport
  if ($on -and $state -eq "ok") { Note "Windows Firewall: port $rport is open on Domain and Private networks, blocked on Public ones."; return }
  if (-not $on -and ($state -eq "none" -or $state -eq "")) { return }
  $cmd = Get-FwScript $rport $on
  $what = $(if ($on) { "open port $rport for phones on Domain and Private networks (blocked on Public ones)" } else { "remove build's rules for the remote port" })
  if ($DryRun) { Write-Host "+ Windows Firewall, as administrator: $cmd"; return }
  if ($state -eq "") { Note "could not read the Windows Firewall here. If phones cannot reach build, run this once in PowerShell as administrator:"; Write-Host "    $cmd"; return }
  if ($ask) {
    try {
      $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
      if ($admin) { & ([scriptblock]::Create($cmd)) }
      else {
        Note "Windows Firewall: asking for administrator rights to $what (a Windows prompt)..."
        $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
        Start-Process -FilePath (Get-Process -Id $PID).Path -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", $enc) | Out-Null
      }
    } catch { }   # the prompt refused or cancelled: said below
    $state = Get-FwState $rport
    if (($on -and $state -eq "ok") -or (-not $on -and $state -eq "none")) { Note "Windows Firewall: done ($what)."; return }
  }
  Warn "Windows Firewall: not changed yet. To $what, run this once in PowerShell as administrator:"
  Write-Host "    $cmd"
}
function Note-PublicNetworks {   # a network Windows calls Public keeps phones out (the block rule above, and Windows' own defaults)
  if (-not (Get-Command Get-NetConnectionProfile -ErrorAction SilentlyContinue)) { return }
  try { $pub = @(Get-NetConnectionProfile -ErrorAction Stop | Where-Object { [string]$_.NetworkCategory -eq 'Public' }) } catch { return }
  foreach ($n in $pub) { Warn "the network '$($n.Name)' ($($n.InterfaceAlias)) is marked Public, so phones on it cannot reach build (on purpose: Public networks stay closed). If it is your home or office network, make it Private: Settings -> Network & internet -> $($n.InterfaceAlias) -> Network profile type -> Private." }
}

# ---------- REMOTE_URLS and REMOTE_TRUSTED_PROXY shared by the LAN setup and the tunnels (2026-12-18) ----------
# REMOTE_URLS: the LAN addresses first, then the tunnels' (a *.ts.net name, the Cloudflare hostname), so setting one never drops the other.
function Test-TunnelUrl([string]$u) { $cf = Get-Var "CF_HOSTNAME"; return ($u -match '^https://[^/]+\.ts\.net(:\d+)?$' -or ($cf -and $u -eq "https://$cf")) }
function Set-Urls($lan) {   # the LAN part of REMOTE_URLS; the tunnel URLs already there are kept after it
  $keep = @((Get-Var "REMOTE_URLS") -split ',' | Where-Object { $_ -and (Test-TunnelUrl $_) })
  Set-Var "REMOTE_URLS" ((@($lan) + $keep | Where-Object { $_ } | Select-Object -Unique) -join ',')
}
function Set-TunnelUrl([string]$old, [string]$new) {   # replace one tunnel URL (or add or drop it), the rest kept in order
  $l = @((Get-Var "REMOTE_URLS") -split ',' | Where-Object { $_ -and $_ -ne $old -and $_ -ne $new })
  if ($new) { $l += $new }
  Set-Var "REMOTE_URLS" ($l -join ',')
}
function Add-Proxy([string]$ip, [bool]$first) {   # into REMOTE_TRUSTED_PROXY (the lan Caddy first: build reads its CA from the first entry)
  $l = @((Get-Var "REMOTE_TRUSTED_PROXY") -split ',' | Where-Object { $_ -and $_ -ne $ip })
  Set-Var "REMOTE_TRUSTED_PROXY" ((@($(if ($first) { @($ip) + $l } else { $l + @($ip) }))) -join ',')
}
function Remove-Proxy([string]$ip) { Set-Var "REMOTE_TRUSTED_PROXY" ((@((Get-Var "REMOTE_TRUSTED_PROXY") -split ',' | Where-Object { $_ -and $_ -ne $ip })) -join ',') }

# ---------- Tailscale and Cloudflare Tunnel (Ben, 2026-12-18: "Both, as options"; neither on by default) ----------
# Both carry phones to build's login-only remote port (3011) only; devices still pair (Ben's card, 2026-12-18). Tailscale: free for personal
# use only; Cloudflare: free for business use, on the internet behind an Access login that build itself checks (lib/cf-access.mjs).
$CfSteps = @"
  Cloudflare Tunnel setup (Cloudflare dashboard, Zero Trust):
    1. Networks -> Tunnels -> Create a tunnel -> Cloudflared, name it, pick Docker, and copy the token (the long text after --token).
    2. In the tunnel: Public hostname -> your hostname (e.g. build.example.com) -> Service: HTTP, URL: build:3011 (build's login-only port).
    3. Access -> Applications -> Add -> Self-hosted, for that hostname. Policy: Allow, Include: Emails, your email address; login
       method: One-time PIN. Copy the application's "Application Audience (AUD) Tag".
    4. Your team name is the TEAM in TEAM.cloudflareaccess.com (Settings -> Custom Pages, or the Access login page's address).
  Then: .\install.ps1 -Cloudflare -CloudflareHost <hostname> -CloudflareTeam <team> -CloudflareAud <tag>   (it asks for the token)
"@
function Apply-Tunnels {
  if ($Tailscale -and $NoTailscale) { Fail "-Tailscale and -NoTailscale together: pick one" }
  if ($Cloudflare -and $NoCloudflare) { Fail "-Cloudflare and -NoCloudflare together: pick one" }
  if ($Tailscale) {
    $n = $TailscaleName; if (-not $n) { $n = Get-Var "TS_HOSTNAME" }
    if (-not $n) { $pc = ""; try { $pc = [System.Net.Dns]::GetHostName() } catch { }; if (-not $pc) { $pc = $env:COMPUTERNAME }; $n = "build-" + (($pc.ToLower() -split '\.')[0]) }
    $n = ($n.ToLower() -replace '[^a-z0-9-]', '-').Trim('-'); if ($n.Length -gt 63) { $n = $n.Substring(0, 63).Trim('-') }
    if (-not $n) { Fail "-TailscaleName: give a machine name of letters, digits and dashes" }
    Set-Var "TS_HOSTNAME" $n; Set-Profile "tailscale" $true; Add-Proxy "172.29.88.249" $false
    Note "Tailscale: build joins your tailnet as '$n' after it starts (free for personal use only)."
  } elseif ($NoTailscale) {
    Set-Profile "tailscale" $false; Remove-Proxy "172.29.88.249"
    foreach ($u in @((Get-Var "REMOTE_URLS") -split ',' | Where-Object { $_ -match '\.ts\.net(:\d+)?$' })) { Set-TunnelUrl $u "" }
    Note "Tailscale: off (its login stays in the tailscale-state volume; remove the machine in the Tailscale admin console too)."
  }
  if ($Cloudflare) {
    $oldHost = Get-Var "CF_HOSTNAME"
    $h = $CloudflareHost; if (-not $h) { $h = $oldHost }; $h = ([string]$h).ToLower().Trim() -replace '^https?://', '' -replace '/.*$', ''
    $t = $CloudflareTeam; if (-not $t) { $t = Get-Var "CF_ACCESS_TEAM" }; $t = ([string]$t).ToLower().Trim() -replace '^https?://', '' -replace '\.cloudflareaccess\.com.*$', ''
    $a = $CloudflareAud; if (-not $a) { $a = Get-Var "CF_ACCESS_AUD" }; $a = ([string]$a).Trim()
    $missing = @(); if (-not $h) { $missing += "-CloudflareHost" }; if (-not $t) { $missing += "-CloudflareTeam" }; if (-not $a) { $missing += "-CloudflareAud" }
    if ($missing.Count) { Write-Host $CfSteps; Fail "-Cloudflare needs $($missing -join ', ') (steps above)" }
    if (-not (Test-DnsName $h) -or $h -notmatch '\.') { Fail "-CloudflareHost takes the tunnel's public hostname (build.example.com), not '$h'" }
    if ($t -notmatch '^[a-z0-9-]{1,63}$') { Fail "-CloudflareTeam takes the team name (the TEAM in TEAM.cloudflareaccess.com), not '$t'" }
    if ($a -notmatch '^[A-Za-z0-9]{16,128}$') { Fail "-CloudflareAud takes the Access application's Application Audience (AUD) tag (letters and digits), not '$a'" }
    # the token lives in tunnel.env, read by the cloudflared container only: never in .env, which build's own container gets (review, 2026-12-18)
    $tf = Join-Path $Here "tunnel.env"; $tok = $env:TUNNEL_TOKEN
    if (-not $tok -and (Test-Path $tf)) { foreach ($l in [System.IO.File]::ReadAllLines($tf)) { if ($l -match '^TUNNEL_TOKEN=(.+)$') { $tok = $Matches[1] } } }
    if (-not $tok) { $tok = Get-Var "TUNNEL_TOKEN" }   # an earlier test build kept it in .env: moved out below
    if (-not $tok -and -not $DryRun) {
      $sec = Read-Host -AsSecureString "Cloudflare tunnel token (from step 1; it is not shown)"
      $tok = (New-Object System.Net.NetworkCredential("", $sec)).Password
    }
    $tok = ([string]$tok).Trim()
    if (-not $DryRun -and $tok -notmatch '^[A-Za-z0-9+/=_-]{40,}$') { Write-Host $CfSteps; Fail "that does not look like a tunnel token (the long text after --token in step 1)" }
    Set-Var "CF_HOSTNAME" $h; Set-Var "CF_ACCESS_TEAM" $t; Set-Var "CF_ACCESS_AUD" $a; if (Get-Var "TUNNEL_TOKEN") { Set-Var "TUNNEL_TOKEN" "" }
    if ($tok -and -not $DryRun) { [System.IO.File]::WriteAllText($tf, "TUNNEL_TOKEN=$tok`n", (New-Object System.Text.UTF8Encoding($false))) }
    if ($DryRun) { Write-Host "+ write tunnel.env (TUNNEL_TOKEN, hidden; read only by the cloudflared container)" }
    Set-Var "CLOUDFLARE_PROXY" "172.29.88.248"; Set-Profile "cloudflare" $true; Add-Proxy "172.29.88.248" $false
    Set-TunnelUrl $(if ($oldHost) { "https://$oldHost" } else { "" }) "https://$h"
    Note "Cloudflare Tunnel: https://$h, on the internet behind your Access login (build checks it on every request; devices still pair)."
  } elseif ($NoCloudflare) {
    $oldHost = Get-Var "CF_HOSTNAME"
    if ($oldHost) { Set-TunnelUrl "https://$oldHost" "" }
    Set-Profile "cloudflare" $false; Remove-Proxy "172.29.88.248"; Set-Var "CLOUDFLARE_PROXY" ""; Set-Var "CF_HOSTNAME" ""; if (Get-Var "TUNNEL_TOKEN") { Set-Var "TUNNEL_TOKEN" "" }
    $tf = Join-Path $Here "tunnel.env"; if ((Test-Path $tf) -and -not $DryRun) { Remove-Item $tf -Force }
    Note "Cloudflare Tunnel: off. Delete the tunnel in the Cloudflare dashboard too."
  }
}
# after the start: join the tailnet (the login link once), turn on `tailscale serve` to build:3011, and add the *.ts.net name to REMOTE_URLS;
# for Cloudflare, check the tunnel is connected and that Access answers before build (a request with no login must not reach build)
function Start-Tunnels {
  $pr = @((Get-Var "COMPOSE_PROFILES") -split ',')
  if ($pr -contains "tailscale" -and ($Tailscale -or -not ((Get-Var "REMOTE_URLS") -match '\.ts\.net'))) {   # asked for now, or not joined yet
    if ($DryRun) { Write-Host "+ docker compose exec tailscale tailscale status --json; tailscale serve --bg http://build:3011"; return }
    $st = $null; $said = $false; $t0 = Get-Date
    while (((Get-Date) - $t0).TotalMinutes -lt 10) {
      try { $st = ((docker compose exec -T tailscale tailscale status --json 2>$null) -join "`n") | ConvertFrom-Json } catch { $st = $null }
      if ($st -and $st.BackendState -eq "Running") { break }
      if ($st -and $st.AuthURL -and -not $said) { Write-Host ""; Write-Host "Tailscale: open this link once to add build to your tailnet (waiting up to 10 minutes):" -ForegroundColor White; Write-Host "    $($st.AuthURL)"; $said = $true }
      Start-Sleep -Seconds 3
    }
    if (-not $st -or $st.BackendState -ne "Running") { Warn "Tailscale: build did not join the tailnet (state: $(if ($st) { $st.BackendState } else { 'no answer' })). Run .\install.ps1 -Tailscale again to get a new link."; return }
    $out = (docker compose exec -T tailscale tailscale serve --bg http://build:3011 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0) {
      Warn "Tailscale: could not turn on https for build. Turn on MagicDNS and HTTPS certificates for your tailnet (https://login.tailscale.com/admin/dns), then run .\install.ps1 -Tailscale again."
      Write-Host ($out -split "`n" | Select-Object -First 6 | ForEach-Object { "    $_" } | Out-String); return
    }
    $name = ([string]$st.Self.DNSName).TrimEnd('.').ToLower()
    if ($name -notmatch '^[a-z0-9.-]+\.ts\.net$') { Warn "Tailscale: build joined, but its tailnet name is '$name' (not a *.ts.net name): add it to REMOTE_URLS in .env by hand."; return }
    $url = "https://$name"
    if (@((Get-Var "REMOTE_URLS") -split ',') -notcontains $url) {
      foreach ($u in @((Get-Var "REMOTE_URLS") -split ',' | Where-Object { $_ -match '\.ts\.net(:\d+)?$' })) { Set-TunnelUrl $u "" }
      Set-TunnelUrl "" $url; Save-Env
      docker compose up -d build *> $null   # build reads REMOTE_URLS at start (the QR codes and the Host check)
    }
    Note "Tailscale: $url serves build on your tailnet."
  }
  if ($pr -contains "cloudflare") {
    $h = Get-Var "CF_HOSTNAME"
    if ($DryRun) { Write-Host "+ check the tunnel is connected (docker compose logs cloudflared) and that https://$h asks for the Access login first"; return }
    $ok = $false; for ($i = 0; $i -lt 20 -and -not $ok; $i++) { if ((docker compose logs cloudflared 2>&1 | Out-String) -match 'Registered tunnel connection') { $ok = $true } else { Start-Sleep -Seconds 3 } }
    if (-not $ok) { Warn "Cloudflare Tunnel: not connected yet. Check the token: docker compose logs cloudflared"; return }
    # HttpWebRequest, not Invoke-WebRequest: with redirects off it answers a 302 the same way in Windows PowerShell 5.1 and 7 (review, 2026-12-18)
    $code = 0; $loc = ""
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
    try {
      $rq = [System.Net.HttpWebRequest]::Create("https://$h/pair/"); $rq.AllowAutoRedirect = $false; $rq.Timeout = 15000
      $rs = $rq.GetResponse(); $code = [int]$rs.StatusCode; $loc = [string]$rs.Headers["Location"]; $rs.Close()
    } catch [System.Net.WebException] {
      if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode; $loc = [string]$_.Exception.Response.Headers["Location"]; $_.Exception.Response.Close() }
    } catch { }
    if ($code -ge 300 -and $code -lt 400 -and $loc -match 'cloudflareaccess\.com') { Note "Cloudflare Tunnel: https://$h asks for the Access login first, as it should." }
    elseif ($code -eq 403) { Warn "Cloudflare Tunnel: https://$h reached build WITHOUT an Access login (build refused it). Add the Access application for that hostname (step 3):"; Write-Host $CfSteps }
    elseif ($code -eq 0) { Warn "Cloudflare Tunnel: this PC could not open https://$h (no answer, or its name does not resolve yet). Check the tunnel's public hostname (step 2), then run .\install.ps1 -Cloudflare again to re-check." }
    else { Warn "Cloudflare Tunnel: https://$h answered $code$(if ($loc) { " -> $loc" }). Check the public hostname (step 2) and the Access application (step 3)." }
  }
}

function Apply-Remote {   # reads $Bind, $Access, $LanHost; changes only what was asked for, so a re-run with no flags keeps everything
  $rport = Get-Var "BUILD_REMOTE_PORT"; if (-not $rport) { $rport = "3011" }
  $bport = Get-Var "BUILD_PORT"; if (-not $bport) { $bport = "3009" }
  if ($rport -notmatch '^\d+$') { Fail "BUILD_REMOTE_PORT in .env must be a port number, not '$rport'" }
  if ($rport -eq $bport) { Fail "BUILD_REMOTE_PORT and BUILD_PORT are both ${rport}: the remote port needs its own number (default 3011)" }
  $oldBind = Get-Var "BUILD_BIND"; $oldHost = Get-Var "LAN_HOST"
  if ($Bind) { Set-Var "BUILD_BIND" $Bind }
  $bindNow = $Bind; if (-not $bindNow) { $bindNow = Get-Var "BUILD_BIND" }; if (-not $bindNow) { $bindNow = "127.0.0.1" }
  $lan = ($Access -eq "lan") -or ((@((Get-Var "COMPOSE_PROFILES") -split ',')) -contains "lan")
  $files = @(Get-Files); if (-not $files.Count) { $files = @("compose.yaml") }
  if ($lan) {
    # where it listens: -Bind, else what .env has, else every interface (phone pairing plan, 2026-12-16: a bind to one DHCP address
    # broke when the lease changed)
    if (-not $Bind -and (-not $oldBind -or $oldBind -match '^127\.')) { Set-Var "BUILD_BIND" "0.0.0.0"; $bindNow = "0.0.0.0" }
    if ($bindNow -eq "0.0.0.0") {
      # a -LanHost NAME is kept in LAN_EXTRA, so a later -Access lan (to pick up a new address) keeps it; an ADDRESS is for this run only
      # (kept, it would pin an old address for good); -LanHost none forgets the name (reviews, 2026-12-16)
      $xname = Get-Var "LAN_EXTRA"; $xip = ""
      if (-not $xname -and $oldBind -eq "0.0.0.0" -and $oldHost -and -not (Test-Ipv4 $oldHost)) { $xname = $oldHost }   # an older install's -LanHost
      if ($LanHost -eq "none") { $xname = "" } elseif ($LanHost -and (Test-Ipv4 $LanHost)) { $xip = $LanHost } elseif ($LanHost) { $xname = $LanHost }
      Set-Var "LAN_EXTRA" $xname
      $ip = $(if ($xip) { $xip } else { Get-PcAddress })
      $names = New-Object System.Collections.ArrayList
      foreach ($n in (@($xname) + @(Get-PcNames))) { if ($n -and -not $names.Contains($n)) { [void]$names.Add($n) } }
      if (-not $ip -and -not $names.Count) { Fail "could not find this PC's name or address: give the name or address the phone will open with -LanHost" }
      # a public address: every interface would put the pairing page on the internet (review, 2026-12-16); -Bind says so on purpose
      if ($ip -and -not $Bind -and -not (Test-PrivateIpv4 $ip)) { Fail "this PC's address $ip is a public one: -Access lan on every interface would put build's pairing page on the internet. Give -Bind <a private address of this PC>, or -Bind 0.0.0.0 to publish on every interface anyway." }
      # LAN_HOST is the certificate a browser that opens an ADDRESS gets (it sends no name, and in Docker Caddy cannot tell which address
      # was dialled), so the address when there is one; names get their own certificates by the name they send (docker\Caddyfile.lan)
      $h = $(if ($ip) { $ip } else { $names[0] })
      $list = @(@($(if ($ip) { $ip })) + @($names) | Where-Object { $_ })   # the address first (it works now), then the names
      Set-Var "LAN_HOST" $h; Set-Var "LAN_NAMES" (($list | Where-Object { $_ -ne $h }) -join ' ')
      Set-Urls @($list | ForEach-Object { "https://${_}:$rport" })
    } else {
      # one address (-Bind ADDR): the certificate and the QR code are for it (or -LanHost); a new -Bind moves them, unless LAN_HOST was set apart by hand
      $h = $(if ($LanHost -eq "none") { "" } else { $LanHost })
      if (-not $h -and $Bind -and (-not $oldHost -or $oldHost -eq $oldBind -or $oldBind -eq "0.0.0.0")) { $h = $Bind }
      if (-not $h) { $h = $oldHost }; if (-not $h) { $h = $bindNow }
      Set-Var "LAN_HOST" $h; Set-Var "LAN_NAMES" ""; Set-Urls @("https://${h}:$rport")
    }
    Set-Profile "lan" $true
    if ($files -contains "compose.remote.yaml") { Set-Files @($files | Where-Object { $_ -ne "compose.remote.yaml" }) }
    Add-Proxy "172.29.88.250" $true
  } elseif ($Bind) {
    if ($files -notcontains "compose.remote.yaml") { Set-Files ($files + @("compose.remote.yaml")) }
    if ($Bind -eq "0.0.0.0") { Note "-Bind 0.0.0.0 listens on every interface; REMOTE_URLS is left as it is. Type the phone's address in the pairing sheet, or set REMOTE_URLS in .env." }
    else { Set-Urls @("http://${Bind}:$rport") }
  }
  if ($Bind -or $lan) {
    if ($bindNow -notmatch '^127\.') { Note "the remote port is published on ${bindNow}:$rport. It serves only the pairing page to a device that has not paired; pair from Settings -> Phones and other devices on this PC." }
    if ($Bind -and (Has-File "compose.host-windows.yaml")) { Warn "host mode: a paired phone can run commands on this PC as $env:USERNAME. Pair only your own devices." }
  }
}

# ---------- port 3009 must not be published wider than this PC ----------
# 3009 has no login of its own (only a client address list); Docker Desktop hands it every network client as the gateway. An earlier
# install may have had its compose ports line (or BUILD_PORT) edited by hand to reach it from a phone. Read what compose will publish
# (`docker compose config`), not the file: an overlay or .env can change it too. The remote port (3011) is the supported way.
function Get-Exposed3009([string[]]$cfg) {   # the lines of `docker compose config`; returns what makes the app (service build) reachable beyond this PC other than its login-only port, else ""
  $svc = ""; $inp = $false; $h = ""; $t = ""; $p = ""; $found = ""
  $lines = @($cfg) + @("x")   # a last non-indented line flushes the final entry
  foreach ($l in $lines) {
    $end = ($l -match '^[a-z]' -or $l -match '^  [a-z]' -or $l -match '^      - mode:' -or $l -eq "x")
    if ($end -and $inp) { if ($t -ne "3011" -and $h -ne "127.0.0.1" -and $h -ne "::1" -and -not $found) { $found = $(if ($h) { $h } else { "all interfaces" }) + ":" + $p + " -> " + $t }; $inp = $false; $h = ""; $t = ""; $p = "" }
    if ($l -match '^[a-z]') { $svc = ""; continue }
    if ($l -match '^  ([a-z][A-Za-z0-9_-]*):\s*$') { $svc = $Matches[1]; continue }
    if ($svc -ne "build") { continue }
    if ($l -match '^    network_mode:\s*host' -and -not $found) { $found = "network_mode: host" }
    elseif ($l -match '^      - mode:') { $inp = $true }
    elseif ($inp -and $l -match '^\s+host_ip:\s*(\S+)') { $h = $Matches[1] }
    elseif ($inp -and $l -match '^\s+target:\s*(\S+)') { $t = $Matches[1] }
    elseif ($inp -and $l -match '^\s+published:\s*"?([^"\s]+)"?') { $p = $Matches[1] }
  }
  return $found
}
function Test-Exposed {
  $bp = Get-Var "BUILD_PORT"
  if ($bp -and $bp -notmatch '^\d+$') { $wide = "BUILD_PORT=$bp in .env" }
  else {
    $cfg = @(docker compose config 2>&1)
    if ($LASTEXITCODE -ne 0) { Fail ("the compose files do not load, so what they publish cannot be checked (nothing was started):`n" + (($cfg | Select-Object -First 5) -join "`n")) }
    $wide = Get-Exposed3009 ($cfg | ForEach-Object { "$_" })
  }
  if ($wide) {
    Fail ("build would be published beyond this PC ($wide). The app's own port (3009) has no login: anyone on that network who reaches it controls this PC.`n" +
      "  Put compose.yaml's line back to  `"127.0.0.1:`${BUILD_PORT:-3009}:3009`"  (no network_mode: host, BUILD_PORT a plain number, no PORT in .env), then reach build from a phone the supported way:`n" +
      "    .\install.ps1 -Access lan -Bind <this PC's LAN address>     (local TLS)    or    .\install.ps1 -Bind <that address>     (plain http)`n" +
      "  Both use a separate login-only port (3011): pair the phone from Settings -> Phones and other devices. docs\windows.md, `"Using it from your phone`"")
  }
}

$PortGiven = $Port -gt 0
if (-not $PortGiven) { $Port = 3009 }
if (-not $NewEnv) {   # a kept .env keeps its port and address, as install.sh does
  $p = Get-Var "BUILD_PORT"
  $eff = 3009; if ($p -match '^\d+$') { $eff = [int]$p }   # the port in effect: .env's BUILD_PORT, else compose.yaml's default
  if ($PortGiven -and $eff -ne $Port) { Warn "-Port is only applied to a new .env (-Force), or by hand: BUILD_PORT and PUBLIC_ORIGIN in .env" }
  $Port = $eff
}

if ($NewEnv) {
  if (($Access -eq "caddy" -or $Access -eq "proxy") -and -not $Domain) { Fail "-Access $Access needs -Domain (the hostname people will open)" }
  Set-Var "BUILD_PORT" "$Port"; Set-Var "BUILD_TAG" $(if ($Tag) { $Tag } else { $DefaultTag })
  Set-Var "UPDATE_CHANNEL" $(if ($Channel) { $Channel } elseif ($OldChannel) { $OldChannel } else { "stable" })
  if ($Owner) { Set-Var "GHCR_OWNER" $Owner.ToLower() }
  Set-Var "BUILD_UID" "1000"; Set-Var "BUILD_GID" "1000"   # the app's user inside the container; named volumes need no Windows owner
  Set-Var "HOST_LABEL" $env:COMPUTERNAME                   # the meters name this PC, not the container's random id
  if ($Name) { Set-Var "USER_NAME" $Name }
  switch ($Access) {
    { $_ -eq "local" -or $_ -eq "lan" } { Set-Var "PUBLIC_ORIGIN" "http://localhost:$Port"; Set-Var "DIRECT_ALLOW" "172.29.88.1"; Set-Var "TRUSTED_PROXY" ""; Set-Var "ALLOW_IPS" "" }
    "caddy" { Set-Var "PUBLIC_ORIGIN" "https://$Domain"; Set-Var "DOMAIN" $Domain; Set-Var "DIRECT_ALLOW" ""; Set-Var "TRUSTED_PROXY" "172.29.88.251"; Set-Var "ALLOW_IPS" $Allow }
    "proxy" { Set-Var "PUBLIC_ORIGIN" "https://$Domain"; Set-Var "DIRECT_ALLOW" ""; Set-Var "TRUSTED_PROXY" "172.29.88.1"; Set-Var "ALLOW_IPS" $Allow }
  }
  if (($Access -eq "caddy" -or $Access -eq "proxy") -and -not $Allow) { Warn "ALLOW_IPS is empty, so the proxy will be refused until you set it in .env" }
  $profiles = @(); if ($Access -eq "caddy") { $profiles += "https" }
  if ($profiles.Count) { Set-Var "COMPOSE_PROFILES" ($profiles -join ',') }
  Set-Files @("compose.yaml", "compose.windows.yaml")
} else {
  Say "Keeping the existing .env (-Force writes a new one)."
  foreach ($o in @(@("Name", $Name), @("Access", $(if ($Access -ne "local" -and $Access -ne "lan") { $Access } else { "" })), @("Domain", $Domain), @("Allow", $Allow))) {
    if ($o[1]) { Warn "-$($o[0]) is only applied to a new .env (-Force), or by hand in .env" }
  }
  if ($Tag) { Set-Var "BUILD_TAG" $Tag }
  if ($Owner) { Set-Var "GHCR_OWNER" $Owner.ToLower() }   # -Owner always wins, as -Tag does
  # A .env from the old hand-made kit has no GHCR_OWNER line at all: take the bundle's owner (an explicit GHCR_OWNER=owner keeps the refusal below)
  if (-not $Owner -and $null -eq (Get-Var "GHCR_OWNER")) {
    $exf = Join-Path $Here ".env.example"
    if (Test-Path $exf) {
      $eo = $null; foreach ($l in (Read-Lines $exf)) { if ($l -match '^GHCR_OWNER=(.+)$') { $eo = $Matches[1].Trim() } }
      if ($eo -and $eo -ne "owner") { Set-Var "GHCR_OWNER" $eo; Note "GHCR_OWNER: not in this .env; taking $eo from the bundle's .env.example" }
    }
  }
  if ($Channel) { Set-Var "UPDATE_CHANNEL" $Channel }      # an explicit -Channel is applied; otherwise the install keeps its own
  # the bundled Caddy (https profile) moved from 172.29.88.2 to .251: an older .env that trusts the old address would refuse every client
  if ((Get-Var "TRUSTED_PROXY") -eq "172.29.88.2" -and ((Get-Var "COMPOSE_PROFILES") -split ',') -contains "https") { Set-Var "TRUSTED_PROXY" "172.29.88.251"; Note "TRUSTED_PROXY: 172.29.88.2 -> 172.29.88.251 (the bundled Caddy moved)" }
  # an update from a newer bundle: a version-pinned BUILD_TAG moves to the bundle's version (a tag chosen by hand is left alone), as install.sh does
  $curTag = Get-Var "BUILD_TAG"
  if (-not $Tag -and $DefaultTag -match '^\d{4}\.\d{2}\.\d{2}-\d+$' -and $curTag -match '^\d{4}\.\d{2}\.\d{2}-\d+$' -and $curTag -ne $DefaultTag) {
    Note "BUILD_TAG: $curTag -> $DefaultTag"; Set-Var "BUILD_TAG" $DefaultTag
  }
  # A .env written by an earlier hand-made kit: no COMPOSE_FILE or GHCR_OWNER, BUILD_TAG pinned to a test-N image. Bring it
  # to this install: the Windows overlay (named volumes build-data / build-home, the same ones the kit used, so nothing is lost),
  # and the default tag instead of the old pin. An explicit -Tag wins.
  if (-not (Has-File "compose.windows.yaml")) {
    $f = Get-Files; if (-not $f.Count) { $f = @("compose.yaml") }
    $rest = @($f | Where-Object { $_ -ne "compose.yaml" })
    Set-Files (@("compose.yaml", "compose.windows.yaml") + $rest)
    Note "added compose.windows.yaml to COMPOSE_FILE (state and home stay in Docker volumes)"
  }
  $cur = Get-Var "BUILD_TAG"
  if (-not $Tag -and $cur -match '^test-\d+$') { Warn "this .env pins BUILD_TAG=$cur (an old test image): switching it to $DefaultTag"; Set-Var "BUILD_TAG" $DefaultTag }
}

if (-not $NewEnv) { Test-Exposed }   # before anything is changed
# ---------- the updater sidecar's settings (compose.yaml "updater"; docs/features/packaging.md "Updates") ----------
# BUILD_INSTALL_DIR is this folder; BUILD_INSTALL_MOUNT is where the updater container mounts it: Docker Desktop shows the C: drive to Linux
# containers under /run/desktop/mnt/host/c/, and the docker CLI in the updater hands relative paths to the daemon in that form.
# UPDATE_MODE: auto (default) | notify (only tell) | off (nothing). Filled in where missing, so an update from an older bundle gets them too.
$rootHere = (Resolve-Path -LiteralPath $Here).Path
$mountHere = if ($rootHere -match '^([A-Za-z]):\\(.*)$') { "/run/desktop/mnt/host/" + $Matches[1].ToLower() + "/" + ($Matches[2] -replace '\\', '/') } else { ($rootHere -replace '\\', '/') }
if (-not (Get-Var "UPDATER_TOKEN")) { $tb = New-Object byte[] 24; (New-Object System.Security.Cryptography.RNGCryptoServiceProvider).GetBytes($tb); Set-Var "UPDATER_TOKEN" (($tb | ForEach-Object { $_.ToString("x2") }) -join "") }
if ((Get-Var "BUILD_INSTALL_DIR") -ne $rootHere) { Set-Var "BUILD_INSTALL_DIR" $rootHere }
if ((Get-Var "BUILD_INSTALL_MOUNT") -ne $mountHere) { Set-Var "BUILD_INSTALL_MOUNT" $mountHere }
if (-not (Get-Var "UPDATE_MODE")) { Set-Var "UPDATE_MODE" "auto" }
if (-not (Get-Var "BUILD_RELEASE_BASE")) { Set-Var "BUILD_RELEASE_BASE" $(if ($env:BUILD_RELEASE_BASE) { $env:BUILD_RELEASE_BASE } else { "https://github.com/xbenng/build-harness/releases" }) }
if (-not (Get-Var "BUILD_RELEASE_RAW")) { Set-Var "BUILD_RELEASE_RAW" $(if ($env:BUILD_RELEASE_RAW) { $env:BUILD_RELEASE_RAW } else { "https://raw.githubusercontent.com/xbenng/build-harness/main" }) }

# ---------- mode, history, voice ----------
$hostOn = $HostMode -or ((Has-File "compose.host-windows.yaml") -and -not $Sandboxed)
$projDir = $null
if ($hostOn -and -not $History) {
  $History = Get-Var "BUILD_WIN_PROJECTS_DIR"
  if (-not $History) { Fail "host mode needs your projects folder: .\install.ps1 -Host -History C:\Users\you\code" }
}
# The runner's token must be in .env BEFORE compose.host-windows.yaml is in COMPOSE_FILE: that file refuses to load without it, and
# then every docker compose command (pull, config, up) fails. install-runner.ps1 keeps a token file that already exists.
$TokenFile = Join-Path $env:USERPROFILE ".build-runner\token"
function Ensure-Token {
  if (Test-Path $TokenFile) { $t = Get-Content $TokenFile -Raw; if ($t -and $t.Trim()) { return $t.Trim() } }
  if ($DryRun) { return "(made when the runner is installed)" }
  New-Item -ItemType Directory -Force (Split-Path $TokenFile) | Out-Null
  $b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $t = (($b | ForEach-Object { $_.ToString("x2") }) -join "")
  [System.IO.File]::WriteAllText($TokenFile, $t, (New-Object System.Text.ASCIIEncoding))
  Note "made a runner token in $TokenFile"
  return $t
}
if ($History) {
  if (-not (Test-Path $History)) { Fail "projects folder not found: $History" }
  $projDir = (Resolve-Path $History).Path
  $hist = Join-Path $env:USERPROFILE ".claude\projects"
  if (-not (Test-Path $hist)) {
    if ($hostOn) { Run "mkdir $hist" { New-Item -ItemType Directory -Force $hist | Out-Null } }
    else { Fail "no Claude Code history at $hist (run Claude Code on this PC once, or leave out -History)" }
  }
  if ($hostOn) { Set-Var "BUILD_RUNNER_TOKEN" (Ensure-Token) }
  if ($hostOn -and -not (Get-Var "BUILD_CTL_PORT")) {   # the door for host chats' control tools (compose.host-windows.yaml publishes it on 127.0.0.1): a fixed port something else holds would stop the container, so take the first free one from 3012
    $cp = 3012
    while ($cp -lt 3040) { try { $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $cp); $l.Start(); $l.Stop(); break } catch { $cp++ } }
    if ($cp -ne 3012) { Warn "port 3012 is in use on this PC: build's control door for chats on this PC uses $cp (BUILD_CTL_PORT in .env)" }
    Set-Var "BUILD_CTL_PORT" "$cp"
  }
  Set-Var "HOST_CLAUDE_PROJECTS" (Win $hist); Set-Var "BUILD_WIN_PROJECTS_DIR" (Win $projDir)
  $f = @(Get-Files | Where-Object { $_ -ne "compose.history-windows.yaml" -and $_ -ne "compose.host-windows.yaml" })
  Set-Files ($f + @("compose.history-windows.yaml") + $(if ($hostOn) { @("compose.host-windows.yaml") } else { @() }))
  Note "sharing Claude Code history for chats under $projDir"
}
if ($Sandboxed) { Set-Files @(Get-Files | Where-Object { $_ -ne "compose.host-windows.yaml" }) }
if ($Voice) {
  $pr = @((Get-Var "COMPOSE_PROFILES") -split ',' | Where-Object { $_ -and $_ -ne "voice" }) + "voice"
  Set-Var "COMPOSE_PROFILES" ($pr -join ',')
}
if (-not $projDir -and -not (Test-Path (Join-Path $Here "workspace"))) { Run "mkdir workspace" { New-Item -ItemType Directory (Join-Path $Here "workspace") | Out-Null } }

# host mode: what needs only this PC is checked before .env is written, so a failure leaves .env as it was
if ($hostOn) {
  if (-not $ClaudeBin) { $ClaudeBin = Join-Path $env:USERPROFILE ".local\bin\claude.exe" }
  if (-not (Test-Path $ClaudeBin)) { Fail "host mode needs Claude Code for Windows at ${ClaudeBin}: install it with  irm https://claude.ai/install.ps1 | iex  (or pass -ClaudeBin)" }
  if ($ClaudeBin -match '\.(cmd|bat|ps1)$') { Fail "$ClaudeBin is a shim: use the claude.exe from the native installer (irm https://claude.ai/install.ps1 | iex)" }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail "host mode needs Node.js 18 or newer for the runner: winget install OpenJS.NodeJS.LTS, then open a new PowerShell" }
  if (-not (Get-Command git -ErrorAction SilentlyContinue) -and -not (Test-Path "C:\Program Files\Git\bin\bash.exe")) { Warn "Git for Windows not found: Claude Code on Windows needs its Git Bash (winget install Git.Git)" }
}

if ($Bind -or $Access -eq "lan") { Apply-Remote }   # after the mode and history blocks: they set COMPOSE_FILE, this adds to it
if ($Tailscale -or $NoTailscale -or $Cloudflare -or $NoCloudflare) { Apply-Tunnels }
Sync-TunnelFiles   # every run: after the mode, history and remote blocks (they set COMPOSE_FILE)
Save-Env
if (-not $DryRun -and $NewEnv) { Say "Wrote .env" }

# ---------- images ----------
$owner = Get-Var "GHCR_OWNER"
if (-not $Build -and -not $LocalImages -and ((-not $owner) -or $owner -eq "owner") -and -not $DryRun) {
  Fail "GHCR_OWNER in .env is still the placeholder 'owner': run again with -Owner <the account that publishes the images>, or use -Build / -LocalImages"
}
if (-not $DryRun) {
  docker compose config -q 2>$null
  if ($LASTEXITCODE -ne 0) { Write-Host "install: the compose files in COMPOSE_FILE do not load:" -ForegroundColor Red; docker compose config -q; exit 1 }
  Test-Exposed   # again with the .env that was just written (new or changed), before anything is pulled or started
}
if ($LocalImages) { Say "Using the images already on this PC (no pull, no build)." }
elseif ($Build) {
  Say "Building the images (the voice image downloads CPU PyTorch; a few minutes)..."
  Run "docker compose build" { docker compose build; if ($LASTEXITCODE -ne 0) { Fail "build failed" } }
} else {
  Say "Pulling the images (about 2.6 GB the first time)..."
  $pulled = $true
  Run "docker compose pull" {
    docker compose pull
    if ($LASTEXITCODE -ne 0) { $script:pulled = $false }
  }
  if (-not $pulled) {
    Warn "pull failed: if the images are private, run  docker login ghcr.io -u <github user>  with a token that has read:packages; building locally instead"
    Run "docker compose build" { docker compose build; if ($LASTEXITCODE -ne 0) { Fail "pull and build both failed" } }
  }
}

# ---------- host mode: everything that can fail is checked BEFORE the wait below (it can take 45 minutes) ----------
$have = ""; $want = ""; $rport = "7339"
if ($hostOn) {
  $img = (docker compose config --images 2>$null | Where-Object { $_ -match '-app[:@]' } | Select-Object -First 1)
  if (-not $img) { Fail "could not work out the app image name (docker compose config --images)" }
  if (-not $DryRun) { $want = ((docker run --rm --entrypoint claude $img --version 2>$null) -replace '^(\d+\.\d+\.\d+).*', '$1') }
  $have = ((& $ClaudeBin --version) -replace '^(\d+\.\d+\.\d+).*', '$1')
  if ($want -and $have -ne $want) { Warn "this PC has claude $have, build's image was made with $want. Usually fine; if chats fail to start, install it:  & ([scriptblock]::Create((irm https://claude.ai/install.ps1))) $want" }
  $rp = Get-Var "BUILD_RUNNER_PORT"; if ($rp) { $rport = $rp }
}

# ---------- an update: wait until no chat is working (as install.sh does) ----------
# `docker compose up -d` recreates a changed container at once, which ends every running chat. So, when build is already running,
# first write DATA_DIR/restart-pending.json inside it (the server then starts no NEW turn; messages wait and go out by themselves
# afterwards) and poll its /healthz busy list from inside the container until nothing is busy twice in a row. The same logic as
# install.sh's pending() and busy() (keep them in step: a change to one is a change to the other), sent on stdin because quoting
# JavaScript through PowerShell's argument passing is not safe. Arguments here: MODE (write|going|clear) WAIT_MINUTES BY, never empty
# (PowerShell 5.1 drops an empty argument, 7.3+ passes it, so positions must not depend on one).
$JsPending = @'
const fs = require("fs"), f = require("path").join(process.env.DATA_DIR, "restart-pending.json");
const mode = process.argv[2];
if (mode === "clear") { try { fs.unlinkSync(f); } catch (e) {} process.exit(0); }
if (mode !== "write" && mode !== "going") process.exit(4);
let wait = Number(process.argv[3]); if (!(wait > 0)) wait = 45;
const by = process.argv[4] || "install.ps1";
const now = Date.now(), going = mode === "going";
const until = now + (going ? 15 * 60000 : wait * 60000 + 600000);
fs.writeFileSync(f + ".tmp", JSON.stringify({ until, since: now, by, from: "", ...(going ? { going: true } : {}) }) + "\n");
fs.renameSync(f + ".tmp", f);
'@
$JsBusy = @'
(async () => {
  try { if (JSON.parse(require("fs").readFileSync(require("path").join(process.env.DATA_DIR, "restart-pending.json"), "utf8")).now) { console.log("NOW"); return; } } catch (e) {}
  let j = null;
  for (let t = 0; t < 3 && j === null; t++) { try { j = await (await fetch("http://127.0.0.1:" + (process.env.PORT || 3009) + "/healthz", { signal: AbortSignal.timeout(10000) })).text(); } catch (e) { if (t < 2) await new Promise((r) => setTimeout(r, 2000)); } }
  if (j === null) process.exit(2);
  let h; try { h = JSON.parse(j); } catch (e) { process.exit(3); }
  if (!Array.isArray(h.busy)) { if (h.working) console.log(h.working + " session(s) working"); return; }
  for (const b of h.busy) console.log((b.title || String(b.id || "").slice(0, 8)) + ": " + b.why);
})();
'@
function Node-In($js, [string[]]$a) {  # runs a script in the build container (stdin); output on the pipeline, exit code in $LASTEXITCODE
  return ($js | docker compose exec -T build node - @a 2>$null)
}
function Pending([string]$mode) {
  if ($mode -eq "clear") { Node-In $JsPending @("clear") | Out-Null }
  else { Node-In $JsPending @($mode, "$Wait", (Join-Path $Here "install.ps1")) | Out-Null }
  return ($LASTEXITCODE -eq 0)
}
function Pending-Clear {
  $script:pendingSet = $false
  # best effort: if the container is gone or restarting the file cannot be reached from here, and the new server ignores it after
  # its "until" time (15 minutes at most)
  Pending "clear" | Out-Null
}
$pendingSet = $false
try {
  if (-not $DryRun -and -not $Now) {
    $running = (docker compose ps -q --status running build 2>$null)
    if ($running) {
      if (Pending "write") { $pendingSet = $true } else { Warn "could not write the restart hold; new turns are not held while waiting" }
      Say "build is running: waiting until no chat or job is busy (up to $Wait min; -Now skips this)..."
      $t0 = Get-Date; $quiet = 0; $odd = 0; $last = ""
      while ($true) {
        $out = @(Node-In $JsBusy @()); $rc = $LASTEXITCODE
        $text = (($out | Where-Object { $_ }) -join "`n")
        if ($rc -eq 2) { Note "build is not answering (3 tries): updating now"; break }
        if ($rc -eq 3) { Fail "cannot tell what is busy (/healthz did not answer with its JSON); run again with -Now to update anyway" }
        if ($rc -ne 0) {
          $quiet = 0; $odd++
          if ($odd -ge 3) { Fail "cannot check what is busy (docker compose exec failed $odd times, exit $rc); run again, or with -Now to update anyway" }
          Start-Sleep -Seconds 5; continue
        }
        $odd = 0
        if ($text -eq "NOW") { Note "restart now asked for in the page: not waiting for the running work"; break }
        if (-not $text) { $quiet++; if ($quiet -ge 2) { break } }
        else {
          $quiet = 0
          if ($text -ne $last) { Note "waiting for:"; $text -split "`n" | ForEach-Object { Write-Host "    $_" } }
          $last = $text
        }
        if (((Get-Date) - $t0).TotalMinutes -ge $Wait) {
          Fail "gave up after $Wait min without updating; still busy: $((($text -split "`n") | Select-Object -First 3) -join '; '). Run install.ps1 again when it is quiet, or with -Now."
        }
        Start-Sleep -Seconds 5
      }
      if ($pendingSet) { Pending "going" | Out-Null }
    }
  }

  # ---------- host mode: the runner (after the wait: restarting it ends every claude it started) ----------
  if ($Sandboxed -and -not $DryRun) {
    $un = Join-Path $Here "runner\windows\install-runner.ps1"
    if (Test-Path $un) { & powershell -NoProfile -ExecutionPolicy Bypass -File $un -Uninstall }
    Say "Host mode off: Claude runs inside the container again."
  }
  if ($hostOn) {
    Say "Installing the host runner (claude $have)..."
    $ra = @("-Port", "$rport", "-ClaudeBin", $ClaudeBin)
    if ($want) { $ra += @("-ExpectVersion", $want) }   # never an empty value: "-ExpectVersion" with nothing after it is a binding error
    if ($DryRun) { Write-Host "+ runner\windows\install-runner.ps1 $($ra -join ' ')" }
    else {
      & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Here "runner\windows\install-runner.ps1") @ra
      if ($LASTEXITCODE -ne 0) { Fail "the runner did not start (see above)" }
      $token = (Get-Content $TokenFile -Raw).Trim()
      if ($token -ne (Get-Var "BUILD_RUNNER_TOKEN")) { Set-Var "BUILD_RUNNER_TOKEN" $token; Save-Env }
    }
  }

  # ---------- start ----------
  Say "Starting build..."
  Run "docker compose up -d" { docker compose up -d; if ($LASTEXITCODE -ne 0) { Fail "start failed: see 'docker compose logs build'" } }
  if (-not $DryRun) {
    $st = "starting"
    for ($i = 0; $i -lt 60; $i++) {
      $id = (docker compose ps -q build 2>$null)
      if ($id) { $st = (docker inspect -f '{{.State.Health.Status}}' $id 2>$null) }
      if ($st -eq "healthy") { break }
      Start-Sleep -Seconds 2
    }
    if ($st -ne "healthy") { docker compose logs --tail 40 build; Fail "build did not become healthy; logs above." }
    if ($pendingSet) { Pending-Clear }   # the new server answers: held messages go out now
    $url = "http://localhost:$Port/"
    $up = $false
    for ($i = 0; $i -lt 15 -and -not $up; $i++) {
      try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 $url; if ($r.StatusCode -eq 200) { $up = $true } } catch { }
      if (-not $up) { Start-Sleep -Seconds 2 }
    }
    if (-not $up -and $Access -eq "local") { Warn "the page did not answer at $url (the container is healthy: check the port, and 'docker compose logs build')" }
    if ($hostOn) {
      # from inside the container, through the runner, to claude.exe on Windows: the whole host-mode path
      $js = "import('/opt/build/app/lib/runner.mjs').then(async (m) => { const r = await m.runnerExec(['--version'], { timeout: 30000 }); console.log(r.error ? 'ERROR ' + r.error.message : 'claude on Windows: ' + r.stdout.trim()); process.exit(r.error || r.status ? 1 : 0); });"
      $js | docker compose exec -T build node --input-type=module -
      if ($LASTEXITCODE -ne 0) { Fail "the container cannot reach the runner at host.docker.internal:$rport (log: $env:USERPROFILE\.build-runner\runner.log). docs\windows.md has what to try." }
    }
  }
} finally {
  # Ctrl+C, an error or any Fail above: the hold never stays behind
  if ($pendingSet) { Pending-Clear }
}

Start-Tunnels
$origin = Get-Var "PUBLIC_ORIGIN"; if (-not $origin) { $origin = "http://localhost:$Port" }
Write-Host ""
Write-Host "build is running: $origin" -ForegroundColor Green
Write-Host "Next:"
if ($hostOn) { Write-Host "  1. Open it and sign Claude in: Settings -> Claude account (it signs in the Windows Claude Code, the one chats use)." }
else { Write-Host "  1. Open it and sign Claude in: Settings -> Claude account (or: docker compose exec -it build claude, then /login)." }
Write-Host "  2. Read SECURITY.md: whoever can open this page can run commands as $(if ($hostOn) { $env:USERNAME + ' on this PC' } else { 'the container user, in the mounted folders' })."
$ru = Get-Var "REMOTE_URLS"; $rb = Get-Var "BUILD_BIND"; $isLan = (((Get-Var "COMPOSE_PROFILES") -split ',') -contains "lan")
$rpo = Get-Var "BUILD_REMOTE_PORT"; if (-not $rpo) { $rpo = "3011" }
$remoteOn = ($rb -and $rb -notmatch '^127\.' -and $rb -ne "::1")
$tunnels = @(@((Get-Var "COMPOSE_PROFILES") -split ',') | Where-Object { $_ -eq "tailscale" -or $_ -eq "cloudflare" })
if (-not $remoteOn -and -not $tunnels.Count -and ($isLan -or $Bind)) { Write-Host ""; Write-Host "Phones: the remote port is published on this PC only ($(if ($rb) { $rb } else { '127.0.0.1' })), so no phone can reach build. .\install.ps1 -Access lan opens it to your network." }
if ($remoteOn -or $tunnels.Count) {
  Write-Host ""
  Write-Host "Phone or other device$(if ($tunnels.Count) { '' } else { ' on your network' }):"
  if ($ru) { foreach ($u in ($ru -split ',')) { Write-Host "    $u/pair/" } } else { Write-Host "    (no address set: type this PC's address in the pairing sheet, or set REMOTE_URLS in .env)" }
  Write-Host "  Pair it from Settings -> Phones and other devices -> Pair a device (open build on THIS PC): scan a QR code there with the"
  Write-Host "  phone's camera (the first that opens), or open one of these addresses on the phone and type the code."
  if ($isLan) {
    $ca = Join-Path $Here "build-local-ca.crt"; $ok = $false
    if (-not $DryRun) { for ($i = 0; $i -lt 15 -and -not $ok; $i++) { docker compose cp caddy-lan:/data/caddy/pki/authorities/local/root.crt $ca *> $null; if ($LASTEXITCODE -eq 0 -and (Test-Path $ca)) { $ok = $true } else { Start-Sleep -Seconds 2 } } }
    Write-Host "  The phone trusts this PC's own certificate once: the pairing page on the phone offers it (one tap, then the steps it shows)."
    if ($ok) {
      Write-Host "    Its fingerprint (the Pair a device sheet shows it too; compare before trusting): $(Get-CertFingerprint $ca)"
      Write-Host "    Also saved here: $ca (a public certificate)"
    }
    if ($rb -eq "0.0.0.0") {
      Write-Host "  The names keep working when this PC's address changes; an address QR code does not. Run .\install.ps1 -Access lan again to add a new address."
      Write-Host "  The address is the one on this PC's default route. If that is a VPN's, give the network's address once: .\install.ps1 -Access lan -LanHost <address>."
    }
    elseif ($rb) { Write-Host "  Listening on $rb only: if this PC's address changes, phones lose it. .\install.ps1 -Access lan -Bind 0.0.0.0 follows the PC on every address." }
  } elseif ($remoteOn) { Write-Host "  This is plain http: anyone on the network can read it. -Access lan adds a certificate." }
  if ($tunnels -contains "tailscale") { Write-Host "  Tailscale (the *.ts.net address): works from anywhere on a phone with the Tailscale app signed in to your tailnet. Free for personal use only." }
  if ($tunnels -contains "cloudflare") { Write-Host "  Cloudflare (https://$(Get-Var 'CF_HOSTNAME')): on the internet; the phone signs in with Cloudflare Access (your email, a one-time PIN), then pairs." }
  Write-Host "  After this PC restarts, Docker Desktop and build start only once someone signs in to Windows: until then a phone says it cannot reach the PC."
}
if ($remoteOn) { Set-Firewall $rpo $true ([bool]($Bind -or $Access -eq "lan")); Note-PublicNetworks }
elseif ($Bind) { Set-Firewall $rpo $false $true }   # -Bind 127.0.0.1: remote access off, so build's firewall rules go too
Write-Host "Manage: docker compose ps | logs -f build | down (or .\install.ps1 -Down)"
Write-Host "Update: extract the new bundle into this folder (it has one top folder, so strip it):"
Write-Host "          tar -xzf build-<version>.tar.gz --strip-components=1 -C $Here"
Write-Host "        then run .\install.ps1 again."
exit 0   # an explicit success: the exit code of the last docker command must not leak out
