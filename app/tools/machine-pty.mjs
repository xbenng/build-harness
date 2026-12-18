#!/usr/bin/env node
// The in-app terminal of a chat on another machine (docs/dev/remote-machines.md; lib/remote-term.mjs): build's tmux runs this in the
// terminal's pane, and it connects the pane to the machine's shell through a one-use Unix socket that build opened for this terminal.
//   machine-pty.mjs <socket> [label]
// On the socket, each message is a letter, a u32 length and a body: I keystrokes, W {cols, rows} (this side) / O output, X {code}, F {error}
// (build's side, relayed from the machine's agent). The pane is put in raw mode, so every key goes to the remote shell.
import net from 'node:net';

const [sock, label = 'the machine'] = process.argv.slice(2);
const msg = (letter, body) => { const b = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); const h = Buffer.alloc(5); h.write(letter, 0, 'latin1'); h.writeUInt32BE(b.length, 1); return Buffer.concat([h, b]); };
const size = () => ({ cols: process.stdout.columns || 100, rows: process.stdout.rows || 30 });
const end = (text, code = 0) => { try { process.stdin.setRawMode?.(false); } catch {} if (text) process.stdout.write(`\r\n[${text}]\r\n`); process.exit(code); };

const c = net.connect(sock);
c.on('connect', () => {
	try { process.stdin.setRawMode?.(true); } catch {}
	c.write(msg('W', size()));
	process.stdin.on('data', (d) => c.write(msg('I', d)));
	process.stdout.on('resize', () => c.write(msg('W', size())));
});
let buf = Buffer.alloc(0);
c.on('data', (d) => {
	buf = buf.length ? Buffer.concat([buf, d]) : d;
	while (buf.length >= 5) {
		const n = buf.readUInt32BE(1); if (buf.length < 5 + n) break;
		const letter = String.fromCharCode(buf[0]), body = buf.subarray(5, 5 + n); buf = buf.subarray(5 + n);
		if (letter === 'O') process.stdout.write(body);
		else if (letter === 'X') end(`the shell on ${label} ended`, 0);
		else if (letter === 'F') end(`${JSON.parse(body).error}`, 1);
	}
});
c.on('error', (e) => end(`could not reach ${label}: ${e.message}`, 1));
c.on('close', () => end(`the connection to ${label} closed`, 0));
