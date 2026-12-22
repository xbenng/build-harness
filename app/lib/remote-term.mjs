// The in-app terminal of a chat on another machine (docs/dev/remote-machines.md). Build's terminals are tmux sessions here (lib/term.mjs);
// for a remote chat the pane runs tools/machine-pty.mjs, which talks through a one-use Unix socket (in a fresh 0700 folder) to this
// module, which carries it over a `pty` stream to the machine's agent (agent/pty.mjs). Never a shell on this server in its place.
// A dropped connection does not end it (issue #37): the agent keeps the shell, and this module opens a `pty.resume` stream with the
// terminal's key and how much output it already has, trying again for up to RESUME_MS; keys typed meanwhile are dropped, the last size
// is sent again. Closing the terminal sends Q, so the agent ends the shell at once.
import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'machine-pty.mjs');
export const CONNECT_MS = 60_000, RESUME_MS = 9 * 60_000; // inside the agent's KEEP_MS
const msg = (letter, body) => { const b = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)); const h = Buffer.alloc(5); h.write(letter, 0, 'latin1'); h.writeUInt32BE(b.length, 1); return Buffer.concat([h, b]); };

// Opens the socket and resolves the command the terminal pane runs. mux(): the machine's Mux (lib/remote-machine.mjs).
export async function remoteTermCommand({ mux, label, cwd, cols = 100, rows = 30, connectMs = CONNECT_MS, resumeMs = RESUME_MS }) {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'build-mpty-'));
	await fsp.chmod(dir, 0o700);
	const sock = path.join(dir, 's');
	const srv = net.createServer();
	const cleanup = () => { srv.close(); fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); };
	const timer = setTimeout(cleanup, connectMs); timer.unref?.();
	srv.once('connection', async (c) => {
		clearTimeout(timer); srv.close(); // one terminal, one client
		const key = crypto.randomBytes(16).toString('hex');
		let s = null, got = 0, over = false, size = { cols, rows }, drops = 0;
		const finish = () => { if (over) return; over = true; c.end(); cleanup(); };
		const wire = (st) => {
			s = st;
			st.on('data', (d) => { if (!d.length) return; const letter = String.fromCharCode(d[0]); drops = 0; if (letter === 'O') got += d.length - 1; c.write(msg(letter, d.subarray(1))); });
			st.on('close', (err) => { if (s !== st || over) return; s = null; if (!err) return finish(); void resume(String(err)); });
		};
		const resume = async (why) => {
			if (++drops > 5) { c.write(msg('F', { error: `the connection to ${label} keeps dropping (${why})` })); return finish(); } // an agent that cannot resume, say
			c.write(msg('O', Buffer.from(`\r\n[the connection to ${label} dropped (${why}); reconnecting…]\r\n`)));
			for (let end = Date.now() + resumeMs, wait = 1000; !over && Date.now() < end; wait = Math.min(wait * 2, 10_000)) {
				try { const st = (await mux()).open('pty.resume', { key, have: got }); wire(st); st.write(Buffer.concat([Buffer.from('W'), Buffer.from(JSON.stringify(size))])); return; }
				catch { await new Promise((r) => setTimeout(r, wait)); }
			}
			if (!over) { c.write(msg('F', { error: `the connection to ${label} did not come back` })); finish(); }
		};
		try { wire((await mux()).open('pty', { cwd, cols, rows, key })); }
		catch (e) { c.end(msg('F', { error: e.message })); return cleanup(); }
		let buf = Buffer.alloc(0);
		c.on('data', (d) => {
			buf = buf.length ? Buffer.concat([buf, d]) : d;
			while (buf.length >= 5) {
				const n = buf.readUInt32BE(1); if (buf.length < 5 + n) break;
				const letter = buf.subarray(0, 1), body = buf.subarray(5, 5 + n); buf = buf.subarray(5 + n);
				if (letter[0] === 87) { try { size = JSON.parse(body); } catch {} } // W: kept, to send again after a resume
				if (s && !s.closed) s.write(Buffer.concat([letter, body]));
			}
		});
		c.on('close', () => { if (over) return; over = true; if (s && !s.closed) { s.write(Buffer.from('Q')); s.end(); } cleanup(); }); // closed here: the shell goes too
		c.on('error', () => {});
	});
	await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(sock, resolve); });
	await fsp.chmod(sock, 0o600).catch(() => {});
	return [process.execPath, TOOL, sock, label];
}
