// RDP to a paired Windows machine (docs/dev/remote-machines.md, "Desktops on machines"; Thomas, 2026-12-19: "RDP, VNC as fallback"):
// a TCP port on this box whose every connection is a desk.rdp stream to that machine's agent, which connects it to Windows' own
// Remote Desktop on 127.0.0.1:3389 there. lib/remoteconnect.mjs points its RDP client (xfreerdp) at this port for a saved host
// whose `via` is a paired machine, so the login, lockout guard and desktop handling are the same as for any RDP host.
import net from 'node:net';
import { streamSocket } from './stream-socket.mjs';

// m: a RemoteMachine (lib/remote-machine.mjs). Resolves { port, close() }: listening on 127.0.0.1 only
export function rdpForward(m) {
	const socks = new Set();
	const srv = net.createServer(async (sock) => {
		socks.add(sock); sock.once('close', () => socks.delete(sock));
		try {
			const up = streamSocket((await m.mux()).open('desk.rdp', {}));
			sock.pipe(up); up.pipe(sock);
			const end = () => { sock.destroy(); up.destroy(); };
			sock.once('close', end); up.once('close', end); sock.once('error', end); up.once('error', end);
		} catch (e) { console.warn(`[remote] RDP to ${m.label}: ${e.message}`); sock.destroy(); }
	});
	return new Promise((res, rej) => {
		srv.once('error', rej);
		srv.listen(0, '127.0.0.1', () => res({ port: srv.address().port, close: () => { for (const s of socks) s.destroy(); srv.close(); } }));
	});
}
