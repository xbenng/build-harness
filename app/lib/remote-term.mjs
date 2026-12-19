// The in-app terminal of a chat on another machine (docs/dev/remote-machines.md). Build's terminals are tmux sessions here (lib/term.mjs);
// for a remote chat the pane runs tools/machine-pty.mjs, which talks through a one-use Unix socket (in a fresh 0700 folder) to this
// module, which carries it over a `pty` stream to the machine's agent (agent/pty.mjs). Never a shell on this server in its place.
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'machine-pty.mjs');
export const CONNECT_MS = 60_000;
const msg = (letter, body) => { const b = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)); const h = Buffer.alloc(5); h.write(letter, 0, 'latin1'); h.writeUInt32BE(b.length, 1); return Buffer.concat([h, b]); };

// Opens the socket and resolves the command the terminal pane runs. mux(): the machine's Mux (lib/remote-machine.mjs).
export async function remoteTermCommand({ mux, label, cwd, cols = 100, rows = 30, connectMs = CONNECT_MS }) {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'build-mpty-'));
	await fsp.chmod(dir, 0o700);
	const sock = path.join(dir, 's');
	const srv = net.createServer();
	const cleanup = () => { srv.close(); fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); };
	const timer = setTimeout(cleanup, connectMs); timer.unref?.();
	srv.once('connection', async (c) => {
		clearTimeout(timer); srv.close(); // one terminal, one client
		let s;
		try { s = (await mux()).open('pty', { cwd, cols, rows }); }
		catch (e) { c.end(msg('F', { error: e.message })); return cleanup(); }
		let buf = Buffer.alloc(0);
		c.on('data', (d) => {
			buf = buf.length ? Buffer.concat([buf, d]) : d;
			while (buf.length >= 5) {
				const n = buf.readUInt32BE(1); if (buf.length < 5 + n) break;
				s.write(Buffer.concat([buf.subarray(0, 1), buf.subarray(5, 5 + n)])); buf = buf.subarray(5 + n);
			}
		});
		s.on('data', (d) => { if (d.length) c.write(msg(String.fromCharCode(d[0]), d.subarray(1))); });
		s.on('close', (err) => { if (err) c.write(msg('F', { error: `the connection to ${label} ended (${err})` })); c.end(); cleanup(); });
		c.on('close', () => { if (!s.closed) s.reset('the terminal closed'); cleanup(); });
		c.on('error', () => {});
	});
	await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(sock, resolve); });
	await fsp.chmod(sock, 0o600).catch(() => {});
	return [process.execPath, TOOL, sock, label];
}
