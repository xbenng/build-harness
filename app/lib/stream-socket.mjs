// A mux Stream (lib/mesh/mux.mjs) as a socket-like Duplex: build's control handler takes a machine's ctl stream through it, and a
// machine desktop's live view (lib/machine-desk.mjs) pipes a viewer's unix socket to its desk.vnc stream. The channel has no
// backpressure event: writes go straight through.
import { Duplex } from 'node:stream';

export function streamSocket(s) {
	const sock = new Duplex({
		read() {},
		write(chunk, _enc, cb) { s.write(chunk); cb(); },
		final(cb) { s.end(); cb(); },
		destroy(err, cb) { if (!s.closed) s.reset(err?.message || 'closed'); cb(err); }
	});
	Object.assign(sock, { remoteAddress: 'machine', remotePort: 0, encrypted: false, setTimeout() { return sock; }, setNoDelay() { return sock; }, setKeepAlive() { return sock; } });
	s.on('data', (d) => sock.push(d));
	s.on('end', () => sock.push(null));
	s.on('close', () => sock.destroy());
	return sock;
}
