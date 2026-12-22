// A terminal on a paired machine outlives a dropped connection (issue #37; agent/pty.mjs, lib/remote-term.mjs): the agent keeps the
// shell and its output, build takes it up again with what it missed; closing the terminal ends the shell; nobody back in time ends it.
// A real shell through the python pty helper, over an in-process stand-in for the channel that the test can drop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { servePty, resumePty } from '../../agent/pty.mjs';
import { remoteTermCommand } from '../lib/remote-term.mjs';

const WIN = process.platform === 'win32', noPython = spawnSync('python3', ['-V']).error;
const skip = (WIN && 'the Windows terminal is checked by conpty-win.mjs') || (noPython && 'no python3');
// two ends of a stream; drop() closes both with an error, as a lost link does
function pair() {
	const a = new EventEmitter(), b = new EventEmitter();
	const side = (me, other) => Object.assign(me, { closed: false, write: (d) => { if (!me.closed) setImmediate(() => other.emit('data', Buffer.from(d))); return true; },
		end: () => close(), reset: (why) => close(why) });
	const close = (err) => { for (const s of [a, b]) if (!s.closed) { s.closed = true; setImmediate(() => s.emit('close', err)); } };
	side(a, b); side(b, a);
	return { server: a, agent: b, drop: () => close('EMESHCLOSED: the machine stopped answering') };
}
const until = async (f, what, ms = 8000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 25)); } };
const msg = (letter, body) => { const b = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); const h = Buffer.alloc(5); h.write(letter, 0, 'latin1'); h.writeUInt32BE(b.length, 1); return Buffer.concat([h, b]); };

test('a dropped connection: the shell keeps running, the terminal comes back with what it missed; closing it ends the shell', { skip }, async () => {
	let link = null, away = false; const opened = [];
	const mux = async () => { if (away) throw new Error('offline'); return { open: (kind, header) => { link = pair(); opened.push(kind); (kind === 'pty' ? servePty : resumePty)(link.agent, header); return link.server; } }; };
	const [, , sock] = await remoteTermCommand({ mux, label: 'Lab PC', cwd: process.cwd(), resumeMs: 20_000 });
	const c = net.connect(sock); let text = '', ended = null, buf = Buffer.alloc(0);
	c.on('data', (d) => { buf = Buffer.concat([buf, d]); while (buf.length >= 5) { const n = buf.readUInt32BE(1); if (buf.length < 5 + n) break; const l = String.fromCharCode(buf[0]), body = buf.subarray(5, 5 + n).toString(); buf = buf.subarray(5 + n); if (l === 'O') text += body; else ended = l + body; } });
	await new Promise((r) => c.once('connect', r));
	c.write(msg('W', { cols: 90, rows: 20 })); c.write(msg('I', 'echo first-$((40+2))\n'));
	await until(() => text.includes('first-42'), 'the shell answers');
	// the link drops while a command is still running; the machine is away for a moment
	c.write(msg('I', 'sleep 1; echo missed-$((6*7))\n')); await new Promise((r) => setTimeout(r, 200));
	away = true; link.drop();
	await until(() => text.includes('reconnecting'), 'the terminal says it is reconnecting');
	await new Promise((r) => setTimeout(r, 1500)); away = false;
	await until(() => text.includes('missed-42'), 'what ran meanwhile comes back');
	assert.equal(opened.at(-1), 'pty.resume');
	const before = text.split('missed-42').length; c.write(msg('I', 'echo after-$((1+1))\n'));
	await until(() => text.includes('after-2'), 'keys reach the same shell again');
	assert.equal(text.split('missed-42').length, before, 'nothing shown twice');
	assert.equal(ended, null);
	// closing the terminal ends the shell: a resume finds nothing
	const last = link; c.end(); await until(() => last.agent.closed, 'the stream closes');
	const probe = pair(); let reply = ''; probe.server.on('data', (d) => { reply += d; });
	resumePty(probe.agent, { key: 'f'.repeat(32), have: 0 }); await until(() => reply, 'an answer');
	assert.match(reply, /no longer on this machine/);
});

test('nobody back within the keep time: the shell is ended, and a late resume is told it is gone', { skip }, async () => {
	const key = 'a'.repeat(32), first = pair();
	servePty(first.agent, { key, cwd: process.cwd() }, { keepMs: 300 });
	let out = ''; first.server.on('data', (d) => { out += d; });
	first.server.write(Buffer.from('Iecho up\n')); await until(() => out.includes('up'), 'the shell');
	first.drop(); await new Promise((r) => setTimeout(r, 700));
	const late = pair(); let reply = ''; late.server.on('data', (d) => { reply += d; });
	resumePty(late.agent, { key, have: 0 }); await until(() => reply, 'an answer');
	assert.match(reply, /^F.*"gone":true/);
});

test('a resume within the keep time gets the bytes after `have`, and a shell that ended meanwhile reports its exit', { skip }, async () => {
	const key = 'b'.repeat(32), first = pair();
	servePty(first.agent, { key, cwd: process.cwd() }, { keepMs: 5000 });
	let out = ''; first.server.on('data', (d) => { if (d[0] === 79) out += d.subarray(1); });
	first.server.write(Buffer.from('Iecho one\n')); await until(() => /one\r?\n/.test(out.split('echo one').pop() || ''), 'one');
	const have = Buffer.byteLength(out);
	first.server.write(Buffer.from('Isleep 0.3; exit 4\n')); await new Promise((r) => setTimeout(r, 30)); first.drop(); // it exits while nobody is connected
	await new Promise((r) => setTimeout(r, 500));
	const again = pair(); const frames = []; again.server.on('data', (d) => frames.push(String.fromCharCode(d[0]) + d.subarray(1)));
	resumePty(again.agent, { key, have }); await until(() => frames.some((f) => f[0] === 'X'), 'the exit');
	assert.ok(!frames.filter((f) => f[0] === 'O').join('').includes('echo one'), 'only what came after');
	assert.equal(frames.find((f) => f[0] === 'X'), 'X{"code":4}');
});
