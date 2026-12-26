#!/bin/sh
# The build container's start with the vault on (compose.vault.yaml runs this as root). It starts the vault's helper, then
# the server as the build user. Two things keep a chat (the same user) from taking the server over, since what the server
# shows on an approval card is what gets signed: no inspector on SIGUSR1, and a copy of node that is execute-only, which
# makes the kernel keep the process's memory from its own user. Chats' processes get no setuid powers (no-new-privs).
#
# The container's user is now root, so `docker compose exec build ...` (people, the installers, the updater, the health
# check) would be root too, in folders a chat writes. So root's HOME is /root (compose.vault.yaml), and `node` and `claude`
# started by root drop to the build user first, as before the vault.
set -eu
uid=${BUILD_UID:-1000}
gid=${BUILD_GID:-1000}
[ "$uid" != 0 ] || { echo "vault: build cannot run as root with the vault on" >&2; exit 1; }
[ "$(id -u)" = 0 ] || { echo "vault: this start script needs user 0 (compose.vault.yaml sets it)" >&2; exit 1; }

real=/usr/local/lib/build-real
install -d -m 0755 "$real"
for tool in node claude; do
	# once: the container's own layer keeps this across restarts
	[ -e "$real/$tool" ] || mv "/usr/local/bin/$tool" "$real/$tool"
	cat > "/usr/local/bin/$tool" <<EOF
#!/bin/sh
[ "\$(id -u)" != 0 ] || exec setpriv --reuid=$uid --regid=$gid --clear-groups --no-new-privs env HOME=/home/build $real/$tool "\$@"
exec $real/$tool "\$@"
EOF
	chmod 0755 "/usr/local/bin/$tool"
done

sealed=/usr/local/lib/build-server
install -d -m 0755 "$sealed"
install -m 0111 -o root -g root "$real/node" "$sealed/node"

( while :; do
	env -i PATH=/usr/local/bin:/usr/bin:/bin BUILD_UID="$uid" BUILD_GID="$gid" VAULT_SOCKET="${VAULT_SOCKET:-/run/vault/vault.sock}" VAULT_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/build}" \
		python3 -I /opt/build/vault/helper.py || true
	sleep 2
done ) &

# The shell in between matters: setpriv still holds root's capabilities when it execs, and with them the sealed binary counts
# as readable, which leaves the server's memory open. After the shell's exec the build user has none.
# --no-global-search-paths: Node would otherwise look for modules in $HOME/.node_modules, which a chat can fill.
exec setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs /bin/sh -c 'HOME=/home/build exec "$0" --disable-sigusr1 --no-global-search-paths server.mjs' "$sealed/node"
