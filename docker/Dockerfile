# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      poppler-utils openssh-client git ripgrep python3 tmux bsdutils iproute2 \
      bash ca-certificates curl procps \
    && rm -rf /var/lib/apt/lists/*

# Virtual desktops and remote_connect (docs/features/desktop.md "In Docker"): TigerVNC's Xvnc (+ x0vncserver) with openbox, xdotool for input,
# ffmpeg for screenshots (x11grab), xrandr/xsetroot, Firefox ESR and fonts, TigerVNC's viewer for VNC hosts, FreeRDP 3 for RDP hosts. FreeRDP 3 is
# not in bookworm proper: only freerdp3-x11 and the libraries it needs come from bookworm-backports (priority 100, nothing else moves).
# No PipeWire/PulseAudio: desktops report no sound (audioOk() is false) instead of failing. One layer; /tmp/.X11-unix must exist and be sticky.
RUN printf 'Types: deb\nURIs: http://deb.debian.org/debian\nSuites: bookworm-backports\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n' > /etc/apt/sources.list.d/backports.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
      tigervnc-standalone-server tigervnc-viewer tigervnc-tools xauth openbox xdotool x11-xserver-utils ffmpeg firefox-esr \
      fonts-dejavu-core fonts-liberation fonts-noto-color-emoji freerdp3-x11/bookworm-backports \
    && rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/backports.sources \
    && mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix

# Office previews: LibreOffice (no GUI parts) and the metric twins of Calibri and Cambria. It never runs in the app's own container: the
# "office" service in compose.yaml runs this same image with no network and nothing of yours mounted (app/office/worker.mjs).
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui fonts-crosextra-carlito fonts-crosextra-caladea \
    && rm -rf /var/lib/apt/lists/*

# Non-root user (uid 1000 is the node image's own user; rename it). Host mode runs the container with the host uid via compose.
RUN groupmod -n build node && usermod -l build -d /home/build -m node \
    && mkdir -p /home/build/.claude/projects /data /workspace /run/build /run/office && chown -R build:build /home/build /data /workspace /run/build /run/office \
    && chmod 700 /run/build

WORKDIR /opt/build/app
# set by buildx per platform (amd64 / arm64): the SDK ships one claude binary per architecture
ARG TARGETARCH
# dependencies first so source changes keep this layer cached
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force \
    && case "${TARGETARCH:-$(dpkg --print-architecture)}" in amd64) a=x64 ;; arm64) a=arm64 ;; *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; esac \
    && ln -s "/opt/build/app/node_modules/@anthropic-ai/claude-agent-sdk-linux-$a/claude" /usr/local/bin/claude \
    && /usr/local/bin/claude --version

# The docker CLI and its compose plugin (static binaries, ~100 MB): used ONLY by the updater sidecar, which runs this same image with
# `node updater/updater.mjs` and the Docker socket (compose.yaml "updater"; app/updater/updater.mjs). The app container has no socket.
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:27-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose

COPY tools/build-progress tools/build_progress.py tools/build-wake /usr/local/bin/
RUN chmod 755 /usr/local/bin/build-progress /usr/local/bin/build-wake
COPY app/ ./
# build-agent's files (agent/FILES): what paired machines' agents are updated to (lib/agent-update.mjs)
COPY agent/ /opt/build/agent/
COPY runner/windows/build-mcp.mjs /opt/build/runner/windows/build-mcp.mjs
COPY tools/build-progress tools/build_progress.py /opt/build/tools/

# The public keys releases are signed with (release-keys/, docs/features/packaging.md "Signed releases"): the updater and the app's release check
# trust exactly these, read from this fixed path (RELEASE_KEYS_DIR overrides it in tests). A new key is a new .pem here and ships with a release.
COPY release-keys /opt/build/release-keys
# FreeRDP only (docker/openssl-legacy.cnf): OpenSSL 3's legacy provider for NTLM's MD4/RC4, so an RDP sign-in to a domain PC works;
# build sets it as OPENSSL_CONF for xfreerdp3 alone (lib/remoteconnect.mjs), Node's own OpenSSL keeps the default (David, 2026-12-16).
COPY docker/openssl-legacy.cnf /etc/ssl/openssl-legacy.cnf
ENV FREERDP_OPENSSL_CONF=/etc/ssl/openssl-legacy.cnf

# The release this image is (scripts/release.sh passes it; a plain `docker compose build` leaves it empty and the app says "dev").
# After the dependency and source layers so a new version never invalidates them.
ARG BUILD_VERSION=
ENV BUILD_VERSION=$BUILD_VERSION
ENV HOST=0.0.0.0 PORT=3009 DATA_DIR=/data PROJECTS_DIR=/workspace SCRATCH_DIR=/data/scratch \
    CHAT_SCOPE=0 TERM_SCOPE=0 VOICE_SVC=http://voice:8110 MEETING_SVC=http://voice:8110 HOME=/home/build NODE_ENV=production \
    XDG_RUNTIME_DIR=/run/build BUILD_CTL_SOCKET=/run/build/build-ctl.sock \
    DESKTOP_FIREFOX=firefox-esr DISABLE_AUTOUPDATER=1
# The login-only remote listener (lib/remote-access.mjs): compose publishes it only when asked (BUILD_BIND, compose.remote.yaml, or the lan
# profile). BUILD_IN_DOCKER turns on the Docker-only checks (a request to 3009 by a non-loopback IP is refused; boot-log warning on a wide DIRECT_ALLOW).
ENV REMOTE_PORT=3011 BUILD_IN_DOCKER=1
# Word, Excel and PowerPoint files are converted by the "office" service behind this socket (compose.yaml), never in this container
ENV OFFICE_SOCKET=/run/office/office.sock
# DISABLE_AUTOUPDATER: claude moves only with a release (the SDK in package-lock.json), never by updating itself inside the container, so an
# image is what its release tested and the updater's rollback puts back exactly that (docs/research/2026-12-15-claude-version-currency.md).
# XDG_RUNTIME_DIR: the runtime folder a systemd login would give (compose mounts a RAM-only tmpfs there): build's control socket
# (buildctl tools in every chat, new_chat/dispatch, the concierge, build-wake), RAM-only secret forms and desktop sockets live in it.
# BUILD_CTL_SOCKET is set too because build-wake (tools/build-wake) falls back to /run/user/$UID, not to XDG_RUNTIME_DIR.

USER build
EXPOSE 3009 3011
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3009/healthz >/dev/null || exit 1
CMD ["node", "server.mjs"]
