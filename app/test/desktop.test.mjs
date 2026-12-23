// Virtual desktops (lib/desktop.mjs, lib/wsbridge.mjs, lib/desktoptools.mjs): framing, the manager on real Xvnc displays (plain
// processes, DESKTOP_SYSTEMD=0 style, in a private runtime folder and display numbers picked from this process's pid, so parallel
// runs in several worktrees never collide), attach through x0vncserver, and the
// chat tools through a stand-in chat. Skips the X parts when Xvnc is not installed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, rmSync, readFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { FrameReader, frame, acceptKey, MAX_FRAME } from '../lib/wsbridge.mjs';
import { Desktops, keyOk } from '../lib/desktop.mjs';
import { desktopTools, DESK_TOOLS } from '../lib/desktoptools.mjs';

const has = (c) => { try { execFileSync('sh', ['-c', `command -v ${c}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const X = has('Xvnc') && has('xauth') && has('xdotool') && has('ffmpeg');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mask = (payload, op = 2, fin = true, key = Buffer.from([1, 2, 3, 4])) => {
	const n = payload.length, head = n < 126 ? Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | n]) : Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | 126, n >> 8, n & 255]);
	const body = Buffer.from(payload); for (let i = 0; i < n; i++) body[i] ^= key[i & 3];
	return Buffer.concat([head, key, body]);
};

test('handshake key matches RFC 6455', () => assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo='));
test('server frames: short, 16-bit and 64-bit lengths, never masked', () => {
	assert.deepEqual([...frame(Buffer.from('hi')).subarray(0, 2)], [0x82, 2]);
	const m = frame(Buffer.alloc(300)); assert.equal(m[1], 126); assert.equal(m.readUInt16BE(2), 300); assert.equal(m.length, 304);
	const b = frame(Buffer.alloc(70000)); assert.equal(b[1], 127); assert.equal(Number(b.readBigUInt64BE(2)), 70000);
});
test('client frames: unmasked, split across chunks, fragmented, control frames, limits', () => {
	const got = []; const r = new FrameReader((op, d, fin) => got.push([op, d.toString(), fin]));
	const f = Buffer.concat([mask(Buffer.from('hello')), mask(Buffer.from('x'.repeat(200)), 2), mask(Buffer.from('a'), 2, false), mask(Buffer.from('b'), 0, true), mask(Buffer.from(''), 9)]);
	for (let i = 0; i < f.length; i += 3) r.push(f.subarray(i, i + 3)); // three bytes at a time
	assert.deepEqual(got.map((g) => g[0]), [2, 2, 2, 0, 9]);
	assert.equal(got[0][1], 'hello'); assert.equal(got[1][1].length, 200); assert.equal(got[2][2], false); assert.equal(got[3][1], 'b');
	assert.throws(() => new FrameReader(() => {}).push(Buffer.from([0x82, 2, 0, 0])), (e) => e.code === 1002, 'unmasked client frame');
	assert.throws(() => new FrameReader(() => {}).push(Buffer.from([0x82 | 0x40, 0x80])), (e) => e.code === 1002, 'reserved bits');
	const big = Buffer.from([0x82, 0xff, 0, 0, 0, 0, 0x10, 0, 0, 0]); // 2^28 bytes
	assert.throws(() => new FrameReader(() => {}).push(big), (e) => e.code === 1009);
	assert.ok(MAX_FRAME >= 1 << 20);
	assert.throws(() => new FrameReader(() => {}).push(mask(Buffer.alloc(130), 9)), (e) => e.code === 1002, 'control frame over 125 bytes');
});

const BASE = 1000 + (process.pid % 400) * 12; // 12 numbers per run: BASE..+5 manager tests, +6..+9 tools, +10 attach
const dir = mkdtempSync(path.join(os.tmpdir(), 'desk-test-'));
const made = [];
after(async () => { for (const d of made) { for (const r of d.list()) await d.stop(r.id, 'test end').catch(() => {}); d.stopTimer(); } rmSync(dir, { recursive: true, force: true }); });
let nDir = 0;
const desks = (o = {}) => { const d = new Desktops({ dir: path.join(dir, String(o.sub ?? nDir++)), base: BASE, count: 6, max: 2, systemd: false, ...o }); made.push(d); return d; };

test('desktops: start, act, screenshot, tickets, the cap, stop', { skip: !X && 'no Xvnc' }, async () => {
	const seen = []; const d = desks({ sub: 'a', onChange: (r) => seen.push(r) }); await d.init();
	const a = await d.start({ label: 'one', width: 801, height: 601, session: 'abc' });
	assert.equal(a.kind, 'own'); assert.equal(a.width, 800); assert.equal(a.height, 600); assert.ok(existsSync(d.sock(a.id)));
	assert.deepEqual(d.forChat('abc').map((x) => x.id), [a.id]);
	// the RFB socket answers, and X clients need the cookie
	const banner = await new Promise((res, rej) => { const s = net.connect(d.sock(a.id)); s.once('data', (b) => { s.destroy(); res(String(b)); }); s.on('error', rej); });
	assert.match(banner, /^RFB 003\.00[38]/);
	assert.throws(() => execFileSync('xdotool', ['getdisplaygeometry'], { env: { PATH: process.env.PATH, DISPLAY: `:${a.id}` }, stdio: 'pipe' }), 'no cookie, no X');
	assert.deepEqual(await d.size(a.id), { width: 800, height: 600 });
	const done = await d.act(a.id, [{ move: [10, 10] }, { click: [123, 45] }, { key: 'ctrl+l' }, { type: 'hi' }, { scroll: 'down', amount: 2 }, { wait: 10 }]);
	assert.equal(done.length, 6);
	const loc = String(execFileSync('xdotool', ['getmouselocation'], { env: { PATH: process.env.PATH, ...d.env(a.id) } }));
	assert.match(loc, /x:123 y:45/);
	assert.ok(d.get(a.id).agentAt && d.get(a.id).agentDid, 'act marks the agent as active');
	await assert.rejects(d.act(a.id, [{ fly: 1 }]), /unknown action/);
	await assert.rejects(d.act(a.id, [{ key: 'ctrl+l; rm -rf /' }]), /key names/);
	// xdotool chains commands ("key Return exec touch x" runs touch): no key may be a command word or an option
	await assert.rejects(d.act(a.id, [{ key: ['Return', 'exec', 'touch', '/tmp/x'] }]), /key names/);
	for (const bad of ['exec', 'sleep', 'Return+exec', '--window', '-x', 'a b', '']) assert.equal(keyOk(bad), false, bad);
	for (const good of ['Return', 'ctrl+l', 'alt+F4', 'BackSpace', 'shift+Tab', 'a', 'KP_Enter']) assert.equal(keyOk(good), true, good);
	const jpg = await d.shot(a.id, { width: 200 }); assert.equal(jpg[0], 0xff); assert.equal(jpg[1], 0xd8);
	// tickets: one use, right desktop only
	const t = d.ticket(a.id); assert.equal(d.take('999', t), false); const t2 = d.ticket(a.id); assert.equal(d.take(a.id, t2), true); assert.equal(d.take(a.id, t2), false);
	d.tickets.set('old', { id: a.id, exp: Date.now() - 1 }); assert.equal(d.take(a.id, 'old'), false);
	const first = await d.start({});
	assert.deepEqual(d.usage(), { running: 2, max: 2 });
	// full: says the limit, the setting, and which desktops hold it (with their labels), so the caller knows what to stop
	await assert.rejects(d.start({}), (e) => e.status === 409 && /All 2 desktops are in use \(the limit is 2, the DESKTOP_MAX setting\)/.test(e.message) && e.message.includes(`:${a.id} "one"`) && /desktop_stop/.test(e.message));
	await d.stop(first.id);
	// two at once: different displays, and the cap counts the one still starting
	const [b1, b2] = await Promise.allSettled([d.start({}), d.start({})]);
	assert.equal([b1, b2].filter((x) => x.status === 'fulfilled').length, 1, 'only one fits under the cap of 2');
	const b = (b1.value || b2.value);
	assert.notEqual(a.id, b.id);
	// a restart of build finds them again from the runtime folder
	const again = desks({ sub: 'a' }); await again.init();
	assert.deepEqual(again.list().map((x) => x.id).sort(), [a.id, b.id].sort());
	await d.stop(b.id);
	assert.ok(!existsSync(d.sock(b.id)));
	for (let i = 0; i < 40 && existsSync(`/tmp/.X11-unix/X${b.id}`); i++) await sleep(100);
	assert.ok(!existsSync(`/tmp/.X11-unix/X${b.id}`), 'its X server ended');
	assert.ok(seen.some((r) => r?.stopped), 'stop is announced');
	// one found dead is dropped
	process.kill(-d.get(a.id).pid, 'SIGKILL');
	const xpid = Number(String(execFileSync('cat', [`/tmp/.X${a.id}-lock`])).trim()); // Xvnc itself, which can outlive the launcher a moment
	for (let i = 0; i < 50 && (alive(d.get(a.id).pid) || alive(xpid)); i++) await sleep(100);
	await d.prune();
	assert.equal(d.list().length, 0);
	// its lock file is left behind (SIGKILL): the number is free again, and a new desktop takes it
	assert.equal(d.freeDisplay(), a.id, 'a stale lock does not use up the number');
	const c = await d.start({}); assert.equal(c.id, a.id); await d.stop(c.id);
});

test('desktops: idle ones stop unless watched or their chat is working', { skip: !X && 'no Xvnc' }, async () => {
	let working = true;
	const d = desks({ idleMs: 50, isWorking: () => working }); await d.init();
	const a = await d.start({ session: 's1' });
	await sleep(80); await d.sweep(); assert.equal(d.list().length, 1, 'its chat is working');
	working = false; d.viewerOpen(a.id); await sleep(80); await d.sweep(); assert.equal(d.list().length, 1, 'someone is watching');
	d.viewerClose(a.id); await sleep(80); await d.sweep(); assert.equal(d.list().length, 0, 'idle: stopped');
});

test('unified (2026-12-07): caps per kind; an own desktop docks in other chats, listed there as docked, and its links end when it stops or dies', { skip: !X && 'no Xvnc' }, async () => {
	const A = 'aaaaaaaa-1111-4111-8111-111111111111', B = 'bbbbbbbb-2222-4222-8222-222222222222', C = 'cccccccc-3333-4333-8333-333333333333';
	const seen = []; const d = desks({ base: BASE + 6, count: 4, onChange: (r) => seen.push(r) }); await d.init();
	const a = await d.start({ session: A, label: 'linked' });
	assert.deepEqual(a.caps, { stop: 'end', resize: true, audio: a.audio, upload: true, shell: true, thumb: true, link: true });
	assert.deepEqual(a.chats, []);
	assert.equal(d.link(a.id, A), false, 'its own chat needs no link');
	assert.throws(() => d.link(a.id, A, false), /this chat's own desktop/);
	assert.equal(d.link(a.id, B), true);
	assert.deepEqual(d.forChat(B).map((x) => [x.id, x.docked]), [[a.id, true]], 'listed in the chat it is docked in, as docked');
	assert.deepEqual(d.forChat(A).map((x) => [x.id, Boolean(x.docked)]), [[a.id, false]], 'still its own chat\'s, not docked there');
	assert.deepEqual(d.pub(d.get(a.id)).chats, [B]);
	assert.ok(seen.at(-1).chats.includes(B), 'the docking chat hears it (its pill)');
	await d.linksWrite;
	// read back after a restart while it still runs; a link made before the desktop started (an older desktop on its number) is dropped
	const f = JSON.parse(await (await import('node:fs/promises')).readFile(d.linksFile, 'utf8'));
	f[a.id][C] = d.get(a.id).created - 1000; await (await import('node:fs/promises')).writeFile(d.linksFile, JSON.stringify(f));
	const again = desks({ base: BASE + 6, count: 4, dir: d.dir }); await again.init();
	assert.deepEqual(again.chatsOf(a.id), [B], 'B kept, the stale link to C dropped');
	again.stopTimer();
	// it stops: the link ends (a display number is used again), and B hears it
	seen.length = 0;
	await d.stop(a.id);
	assert.deepEqual(d.chatsOf(a.id), []); assert.deepEqual(d.forChat(B), []);
	const st = seen.find((r) => r?.stopped); assert.ok(st && st.chats.includes(B), 'the stop names the docked chat');
	await d.linksWrite;
	assert.ok(!(JSON.parse(await (await import('node:fs/promises')).readFile(d.linksFile, 'utf8'))[a.id]), 'gone from links.json too');
	// found dead: the same
	const b = await d.start({ session: A }); d.link(b.id, C);
	process.kill(-d.get(b.id).pid, 'SIGKILL');
	for (let i = 0; i < 50 && existsSync(d.sock(b.id)) && (await d.alive(d.get(b.id))); i++) await sleep(100);
	seen.length = 0; await d.prune();
	assert.equal(d.has(b.id), false); assert.deepEqual(d.chatsOf(b.id), []);
	assert.ok(seen.some((r) => r?.stopped === 'found dead' && r.chats.includes(C)), 'the docked chat hears it died');
	await assert.rejects(d.sendFile('9999', '/x', 'x'), /no desktop/);
});

test('attach: an existing display is served by x0vncserver while watched', { skip: !(X && has('Xvfb') && has('x0vncserver')) && 'no Xvfb/x0vncserver' }, async () => {
	const n = BASE + 10; const xv = spawn('Xvfb', [`:${n}`, '-screen', '0', '640x480x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
	try {
		// its own lock and socket: a stale socket left by an earlier SIGKILLed display on this number would pass a bare existsSync at once
		const mine = () => { try { return Number(readFileSync(`/tmp/.X${n}-lock`, 'utf8').trim()) === xv.pid && existsSync(`/tmp/.X11-unix/X${n}`); } catch { return false; } };
		for (let i = 0; i < 100 && !mine(); i++) await sleep(60);
		const d = desks(); await d.init();
		assert.ok(d.displays().some((x) => x.id === String(n)), 'listed');
		const r = await d.attach(n); assert.equal(r.kind, 'attach');
		assert.deepEqual(r.caps, { stop: 'detach', resize: false, audio: false, upload: true, shell: true, thumb: true, link: true });
		assert.equal(d.env(r.id).DISPLAY, `:${n}`); assert.equal(d.env(r.id).XAUTHORITY, undefined);
		await assert.rejects(d.resize(r.id, 800, 600), /only build's own desktops can be resized/);
		assert.throws(() => d.audioStream(r.id), /no sound/);
		const CH = 'dddddddd-4444-4444-8444-444444444444';
		await d.ensure(r.id); assert.ok(existsSync(d.sock(r.id)));
		const banner = await new Promise((res, rej) => { const s = net.connect(d.sock(r.id)); s.once('data', (b) => { s.destroy(); res(String(b)); }); s.on('error', rej); });
		assert.match(banner, /^RFB/);
		// docked in a chat (review, 2026-12-07): a minute unwatched ends only its x0vncserver; the record and the link stay
		d.link(r.id, CH); assert.equal(d.forChat(CH)[0].docked, true, 'an attached display docks too');
		const xp = d.attachProcs.get(r.id);
		d.get(r.id).lastSeen = 0; await d.sweep();
		assert.ok(d.has(r.id), 'docked: the record stays'); assert.deepEqual(d.chatsOf(r.id), [CH], 'and its link');
		assert.ok(!d.attachProcs.has(r.id), 'its x0vncserver is let go'); for (let i = 0; i < 50 && xp.exitCode === null && !xp.signalCode; i++) await sleep(50);
		assert.ok(xp.exitCode !== null || xp.signalCode, 'and has ended');
		await d.ensure(r.id); assert.ok(d.attachProcs.has(r.id) && existsSync(d.sock(r.id)), 'watching again serves it again');
		// not docked any more: let go as before
		d.link(r.id, CH, false);
		d.get(r.id).lastSeen = 0; await d.sweep(); assert.equal(d.list().length, 0, 'stopped when nobody watches');
		assert.ok(existsSync(`/tmp/.X11-unix/X${n}`), 'the display itself keeps running');
		// docked, and the X server really ends: found dead at the next sweep, and its link ends with it
		const r2 = await d.attach(n); d.link(r2.id, CH); const seen = []; d.onChange = (x) => seen.push(x);
		xv.kill(); for (let i = 0; i < 50 && alive(xv.pid); i++) await sleep(50);
		await d.sweep();
		assert.equal(d.has(r2.id), false, 'a display that ended is pruned'); assert.deepEqual(d.chatsOf(r2.id), [], 'its link ended');
		assert.ok(seen.some((x) => x?.stopped === 'found dead' && x.chats.includes(CH)), 'the docked chat hears it');
	} finally { xv.kill(); }
});

test('chat tools: start (reused), act with a screenshot, list, stop', { skip: !X && 'no Xvnc' }, async () => {
	assert.equal(DESK_TOOLS.length, 8); // 5 desktop_* + remote_connect, remote_hosts, remote_login_to_vault (lib/remotetools.mjs)
	const d = desks({ base: BASE + 6, count: 4 }); await d.init();
	let pushed = 0;
	const live = { view: { id: '11111111-2222-3333-4444-555555555555', pushStatus: () => pushed++ }, mgr: { desktops: d } };
	const T = Object.fromEntries(desktopTools(live).map((t) => [t.name, t.handler]));
	const [r1, r1b] = await Promise.all([T.desktop_start({ label: 'tool test', width: 640, height: 480 }), T.desktop_start({})]);
	assert.equal(d.list().length, 1, 'two calls at once from one chat share one desktop'); assert.ok(!r1b.isError, r1b.content?.[0]?.text);
	assert.ok(!r1.isError, r1.content?.[0]?.text);
	assert.match(r1.content[0].text, /DISPLAY=:\d+ XAUTHORITY=/);
	const id = d.forChat(live.view.id)[0].id;
	assert.equal(d.get(id).by, 'tool');
	const r2 = await T.desktop_start({}); assert.match(r2.content[0].text, /already running/); assert.equal(d.list().length, 1);
	const r3 = await T.desktop_act({ actions: [{ click: [20, 30] }, { type: 'x' }], screenshot: true });
	assert.ok(!r3.isError, r3.content?.[0]?.text); assert.equal(r3.content[1].type, 'image'); assert.equal(r3.content[1].mimeType, 'image/jpeg');
	const r4 = await T.desktop_screenshot({ max_width: 320 }); assert.match(r4.content[0].text, /640x480/); assert.equal(r4.content[1].type, 'image');
	assert.match((await T.desktop_list({})).content[0].text, /\[this chat\]/);
	assert.match((await T.desktop_list({})).content[0].text, /^1 of 2 of build's own desktops in use\./);
	assert.match((await T.desktop_act({ actions: [{ nope: 1 }] })).content[0].text, /unknown action/);
	assert.match((await T.desktop_stop({})).content[0].text, /stopped/);
	assert.ok((await T.desktop_act({ actions: [{ wait: 1 }] })).isError, 'no desktop left');
});

test('sound: each desktop has its own sink, programs are pointed at it, the stream carries what plays there, the sink goes with it', { skip: !(X && has('pactl') && has('parec')) && 'no pactl/parec' }, async () => {
	const sinks = () => String(execFileSync('pactl', ['list', 'short', 'sinks'])).split('\n').map((l) => l.split('\t')[1]).filter(Boolean);
	const d = desks({ base: BASE + 6, count: 4 }); await d.init();
	const a = await d.start({ label: 'sound' });
	assert.equal(a.audio, true, 'the desktop says it has sound');
	assert.ok(sinks().includes(d.sink(a.id)), 'its sink exists');
	assert.equal(d.env(a.id).PULSE_SINK, d.sink(a.id), 'programs started with env() play into it');
	// a tone played on the desktop (ffmpeg with the desktop's env) comes out of audioStream as mu-law that is not silence
	const p = d.audioStream(a.id, false);
	const chunks = []; p.stdout.on('data', (c) => chunks.push(c));
	await sleep(300);
	const tone = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5', '-f', 'pulse', '-device', d.sink(a.id), 'x'], { stdio: 'ignore' });
	await new Promise((r) => tone.on('exit', r));
	await sleep(300); p.kill();
	const buf = Buffer.concat(chunks);
	const loud = [...buf].filter((b) => (b & 0x7f) < 0x60).length; // mu-law: small magnitudes are 0x7f/0xff, a tone has many big ones
	assert.ok(buf.length > 8000, `audio arrived (${buf.length} bytes; an idle sink is suspended and sends nothing, so only the tone counts)`);
	assert.ok(loud > buf.length * 0.2, `and it is the tone, not silence (${loud} of ${buf.length} loud)`);
	assert.throws(() => d.audioStream('9999'), /no desktop/);
	await d.stop(a.id);
	assert.ok(!sinks().includes(d.sink(a.id)), 'the sink went with the desktop');
});

test('config: DESKTOP_MAX is the one cap setting (default 16, 1 to 64), DESKTOP_IDLE_MIN the idle stop', async () => {
	const { desktopConfig, DESKTOP_MAX_DEFAULT } = await import('../lib/config.mjs');
	assert.equal(DESKTOP_MAX_DEFAULT, 16);
	assert.equal(desktopConfig({}).max, 16);
	assert.equal(desktopConfig({ DESKTOP_MAX: '5' }).max, 5);
	assert.deepEqual([desktopConfig({}).maxSet, desktopConfig({ DESKTOP_MAX: '5' }).maxSet], [false, true], 'a test instance keeps 4 unless DESKTOP_MAX is given');
	assert.equal(desktopConfig({ DESKTOP_MAX: '500' }).max, 64);
	for (const bad of ['0', '-3', 'lots', '']) assert.equal(desktopConfig({ DESKTOP_MAX: bad }).max, 16, bad);
	assert.equal(desktopConfig({}).idleMs, 120 * 60_000);
	assert.equal(desktopConfig({ DESKTOP_IDLE_MIN: '30' }).idleMs, 30 * 60_000);
	assert.equal(new Desktops({ dir: '/nonexistent-desk-test' }).max, 16, 'the manager defaults to the same cap');
	// the memory guard (Ben's pick, 2026-12-07): 1.5 GB free needed, all desktops together 6G / 8G
	assert.deepEqual([desktopConfig({}).minFreeMb, desktopConfig({}).sliceHigh, desktopConfig({}).sliceMax], [1536, '6G', '8G']);
	assert.equal(desktopConfig({ DESKTOP_MIN_FREE_MB: '0' }).minFreeMb, 0, '0 turns the check off');
	assert.equal(desktopConfig({ DESKTOP_MIN_FREE_MB: 'x' }).minFreeMb, 1536);
	assert.equal(desktopConfig({ DESKTOP_SLICE_MAX: '10G' }).sliceMax, '10G');
	assert.equal(desktopConfig({ DESKTOP_SLICE_MAX: '10 G; rm' }).sliceMax, '8G', 'only a systemd size goes to systemctl');
	assert.equal(desktopConfig({ DESKTOP_SLICE_HIGH: '' }).sliceHigh, 'infinity');
});

test('memory guard: a start is refused when too little RAM is free, and says how much is', async () => {
	const { memAvailable } = await import('../lib/desktop.mjs');
	const real = await memAvailable(); assert.ok(real > 0, 'reads MemAvailable');
	const d = new Desktops({ dir: path.join(dir, 'mem'), base: BASE, count: 6, systemd: false, minFreeMb: 1536, memAvail: async () => 512 * 1048576 });
	await assert.rejects(d.start({}), (e) => e.status === 503 && /Only 0\.5 GB of memory is free on this box; a new desktop needs at least 1\.5 GB free \(the DESKTOP_MIN_FREE_MB setting\)/.test(e.message));
	assert.equal(d.usage().running, 0, 'nothing reserved by a refused start');
	const off = new Desktops({ dir: path.join(dir, 'mem2'), base: BASE, count: 6, systemd: false, minFreeMb: 0, max: 0, memAvail: async () => { throw new Error('not read'); } });
	await assert.rejects(off.start({}), /All 0 desktops are in use/, 'minFreeMb 0: no RAM check, straight to the cap');
	const both = new Desktops({ dir: path.join(dir, 'mem3'), base: BASE, count: 6, systemd: false, minFreeMb: 1536, max: 0, memAvail: async () => 1 });
	await assert.rejects(both.start({}), (e) => e.status === 409, 'at the cap with low RAM: the cap message (what to stop) wins');
});
