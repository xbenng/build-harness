// Desktops on public share links (lib/share-desk.mjs): who may see which desktop when, what the page is told, and that every
// off-switch ends a running stream. A stand-in desktop list and a scripted RFB desktop on a unix socket; a raw WebSocket client.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Shares } from '../lib/share.mjs';
import { ShareDesks, deskKey, who64 } from '../lib/share-desk.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'sharedesk-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = { log() {}, warn() {}, error() {} };

// a stand-in for lib/desktop.mjs's Desktops: own desktops (session), tunnel machines (links)
function fakeDesktops(sock) {
	const d = { recs: new Map(), links: new Map(), changes: 0, opened: 0, onChange: () => { d.changes++; } };
	d.add = (r) => { d.recs.set(r.id, { viewers: 0, agentAt: null, created: 1000, width: 800, height: 600, ...r }); return d.recs.get(r.id); };
	d.chatsOf = (id) => [...(d.links.get(id) || [])];
	d.forChat = (sid) => [...d.recs.values()].filter((r) => r.session === sid || (r.kind === 'tunnel' && d.links.get(r.id)?.has(sid))).map((r) => ({ ...r }));
	d.changed = (r) => d.onChange(r);
	d.ensure = async () => {};
	d.sock = () => sock;
	d.publicOpen = () => { d.opened++; }; d.publicClose = () => { d.opened--; };
	return d;
}
function setup(sock = path.join(dir, 'none.sock')) {
	const shares = new Shares({ file: path.join(dir, `share-${randomBytes(4).toString('hex')}.json`) });
	shares.setEnabled(true);
	const desktops = fakeDesktops(sock);
	const sd = new ShareDesks({ shares, desktops, log: quiet });
	after(() => clearInterval(sd.timer));
	return { shares, desktops, sd };
}

test('states: off until Show desktops; idle until in use; tunnel machines and RDP sessions hidden until confirmed; paused', () => {
	const { shares, desktops, sd } = setup();
	shares.share('chat1');
	const own = desktops.add({ id: '201', kind: 'own', session: 'chat1' });
	const rdp = desktops.add({ id: '202', kind: 'own', session: 'chat1', remote: { host: 'pc1', protocol: 'rdp' } });
	const tun = desktops.add({ id: 't-srv104', kind: 'tunnel', display: 'srv104', tunnel: { id: 'm-1' } });
	desktops.links.set('t-srv104', new Set(['chat1']));
	desktops.add({ id: '203', kind: 'own', session: 'other' });
	desktops.add({ id: '130', kind: 'attach' });
	const st = () => Object.fromEntries(sd.judge('chat1').map((j) => [j.d.id, j.state]));
	assert.deepEqual(st(), { 201: 'off', 202: 'off', 't-srv104': 'off' }, 'another chat\'s desktop and attached displays never appear');
	shares.setDesk('chat1', true);
	assert.deepEqual(st(), { 201: 'idle', 202: 'hidden', 't-srv104': 'hidden' });
	own.viewers = 1; tun.agentAt = Date.now() - 60_000; rdp.agentAt = Date.now();
	assert.deepEqual(st(), { 201: 'live', 202: 'hidden', 't-srv104': 'hidden' });
	shares.okDesk('chat1', deskKey(tun), true);
	assert.equal(st()['t-srv104'], 'live');
	tun.agentAt = Date.now() - 11 * 60_000;
	assert.equal(st()['t-srv104'], 'idle', 'Claude acted more than 10 minutes ago and Ben is not watching');
	shares.setPaused('chat1', true);
	assert.deepEqual(st(), { 201: 'paused', 202: 'hidden', 't-srv104': 'paused' });
	shares.setEnabled(false);
	assert.deepEqual(st(), { 201: 'off', 202: 'off', 't-srv104': 'off' });
});
test('unified (2026-12-07): another chat\'s desktop docked here waits for his confirmation like a tunnel machine; info names both chats', () => {
	const { shares, desktops, sd } = setup();
	shares.share('chat1'); shares.setDesk('chat1', true); shares.share('other'); shares.setDesk('other', true);
	// the real forChat marks a desktop that is not the chat's own as docked
	desktops.forChat = (sid) => [...desktops.recs.values()].filter((r) => r.session === sid || desktops.links.get(r.id)?.has(sid)).map((r) => ({ ...r, ...(r.session !== sid ? { docked: true } : {}) }));
	const o = desktops.add({ id: '203', kind: 'own', session: 'other' }); o.viewers = 1;
	desktops.links.set('203', new Set(['chat1']));
	const st = (sid) => Object.fromEntries(sd.judge(sid).map((j) => [j.d.id, j.state]));
	assert.deepEqual(st('other'), { 203: 'live' }, 'its own chat: as before');
	assert.deepEqual(st('chat1'), { 203: 'hidden' }, 'docked elsewhere: hidden until confirmed there');
	assert.deepEqual(sd.info('203').chats.map((c) => [c.session, c.needsOk]), [['other', false], ['chat1', true]]);
	shares.okDesk('chat1', deskKey(o), true); assert.deepEqual(st('chat1'), { 203: 'live' });
});
test('the page is told only shown desktops, by an opaque handle and a generic label', () => {
	const { shares, desktops, sd } = setup();
	const l = shares.share('c'); shares.setDesk('c', true);
	desktops.add({ id: '201', kind: 'own', session: 'c', label: 'Acme payroll' });
	desktops.add({ id: '204', kind: 'own', session: 'c', created: 2000 });
	desktops.add({ id: 't-secret-host', kind: 'tunnel', display: 'secret-host', tunnel: { id: 'm-9' } });
	desktops.links.set('t-secret-host', new Set(['c']));
	const page = sd.forPage('c');
	assert.deepEqual(page.map((x) => x.label), ['Desktop 1', 'Desktop 2']);
	assert.ok(page.every((x) => /^[0-9a-f]{16}$/.test(x.id) && x.state === 'idle'));
	assert.ok(!JSON.stringify(page.map(({ id, ...rest }) => rest)).match(/201|204|secret|payroll/), 'no desktop number, machine name or label (the handle is random hex)');
	assert.notEqual(sd.handle(l.token, desktops.recs.get('201')), sd.handle('0'.repeat(32), desktops.recs.get('201')), 'handles differ per link');
	shares.okDesk('c', 'tunnel:m-9', true);
	assert.equal(sd.forPage('c').at(-1).label, 'Remote machine');
	shares.setDesk('c', false); assert.equal(sd.forPage('c'), null);
});
test('a confirmation names that exact session or machine: a reused desktop number or a copycat name does not inherit it', () => {
	const { shares, desktops, sd } = setup();
	shares.share('c'); shares.setDesk('c', true);
	const r1 = desktops.add({ id: '202', kind: 'own', session: 'c', remote: { host: 'pc', protocol: 'rdp' }, created: 111 });
	shares.okDesk('c', deskKey(r1), true);
	assert.equal(sd.judge('c')[0].ok, true);
	desktops.recs.delete('202'); desktops.add({ id: '202', kind: 'own', session: 'c', remote: { host: 'pc', protocol: 'rdp' }, created: 222 });
	assert.equal(sd.judge('c')[0].state, 'hidden', 'a new session on the same number asks again');
	const t = desktops.add({ id: 't-srv104', kind: 'tunnel', display: 'srv104', tunnel: { id: 'm-1' } }); desktops.links.set('t-srv104', new Set(['c']));
	shares.okDesk('c', deskKey(t), true);
	desktops.recs.set('t-srv104', { ...t, tunnel: { id: 'm-2' } });
	assert.equal(sd.judge('c').find((j) => j.d.id === 't-srv104').state, 'hidden', 'another machine under the same id asks again');
});
test('New link keeps the desktop settings; Stop sharing drops them', () => {
	const { shares } = setup();
	shares.share('c'); shares.setDesk('c', true); shares.okDesk('c', 'tunnel:m-1', true); shares.setPaused('c', true);
	const l = shares.share('c', { fresh: true });
	assert.equal(l.desk, true); assert.equal(l.paused, true); assert.ok(l.deskOk['tunnel:m-1']);
	const again = new Shares({ file: shares.file }); assert.equal(again.of('c').desk, true, 'saved');
	shares.unshare('c'); assert.equal(shares.share('c').desk, undefined);
});

// ---- the WebSocket ----
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
function rfbDesktop(sockPath) {
	const seen = { input: 0, conns: 0 };
	const srv = net.createServer((s) => {
		seen.conns++; s.on('error', () => {});
		s.write('RFB 003.008\n'); let n = 0, buf = Buffer.alloc(0);
		s.on('data', (c) => {
			buf = Buffer.concat([buf, c]);
			if (n === 0 && buf.length >= 12) { n = 1; s.write(Buffer.from([1, 1])); }
			if (n === 1 && buf.length >= 13) { n = 2; s.write(u32(0)); }
			if (n === 2 && buf.length >= 14) { n = 3; s.write(Buffer.concat([u16(800), u16(600), Buffer.alloc(16), u32(4), Buffer.from('host')])); }
			if (buf.includes(Buffer.from([5, 1, 0, 9]))) seen.input++;
		});
	});
	return new Promise((ok) => srv.listen(sockPath, () => ok({ srv, seen })));
}
const masked = (payload) => { const key = randomBytes(4), b = Buffer.from(payload); for (let i = 0; i < b.length; i++) b[i] ^= key[i & 3]; return Buffer.concat([Buffer.from([0x82, 0x80 | b.length]), key, b]); };
const OPEN = new Set(); // every client socket, ended after the tests so the process can exit
after(() => { for (const s of OPEN) s.destroy(); });
function wsOpen(port, url) {
	return new Promise((ok) => {
		const s = net.connect(port, '127.0.0.1'); OPEN.add(s);
		let head = Buffer.alloc(0), status = null; const got = [];
		s.on('data', (c) => { if (status === null) { head = Buffer.concat([head, c]); const i = head.indexOf('\r\n\r\n'); if (i < 0) return; status = Number(head.toString().split(' ')[1]); ok({ s, status, got, body: head.subarray(i + 4).toString() }); if (head.length > i + 4) got.push(head.subarray(i + 4)); } else got.push(c); });
		s.on('error', () => {}); s.on('close', () => { s.closedAt = Date.now(); if (status === null) ok({ s, status: 0, got }); });
		s.write(`GET ${url} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: binary\r\n\r\n`);
	});
}
async function harness() {
	const sock = path.join(dir, `d-${randomBytes(3).toString('hex')}.sock`);
	const { srv: rsrv, seen } = await rfbDesktop(sock);
	const env = setup(sock);
	const srv = http.createServer((q, r) => r.end());
	srv.on('upgrade', (req, s, head) => env.sd.upgrade(req, s, head, () => '10.9.9.9'));
	await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
	after(() => { srv.close(); rsrv.close(); clearInterval(env.sd.timer); });
	const l = env.shares.share('c'); env.shares.setDesk('c', true);
	const own = env.desktops.add({ id: '201', kind: 'own', session: 'c', viewers: 1 });
	const url = () => `/s/${env.shares.of('c').token}/desk/${env.sd.handle(env.shares.of('c').token, own)}/ws`;
	return { ...env, port: srv.address().port, l, own, url, seen };
}
const closed = async (c, ms = 1000) => { for (let i = 0; i < ms / 20 && !c.s.closedAt; i++) await sleep(20); return Boolean(c.s.closedAt); };

test('the stream: refused when unknown or idle; through the filter when live; counted; input never reaches the desktop', async () => {
	const h = await harness();
	assert.equal((await wsOpen(h.port, `/s/${'0'.repeat(32)}/desk/0123456789abcdef/ws`)).status, 404);
	assert.equal((await wsOpen(h.port, h.url().replace(/desk\/\w+/, 'desk/0123456789abcdef'))).status, 404, 'another handle');
	h.own.viewers = 0;
	assert.equal((await wsOpen(h.port, h.url())).status, 409, 'idle');
	h.own.viewers = 1;
	const c = await wsOpen(h.port, h.url());
	assert.equal(c.status, 101);
	for (let i = 0; i < 50 && Buffer.concat(c.got).length < 14; i++) await sleep(10);
	assert.ok(Buffer.concat(c.got).includes('RFB 003.008'), 'the viewer gets the proxy\'s handshake');
	c.s.write(masked('RFB 003.008\n')); await sleep(30); c.s.write(masked(Buffer.from([1]))); await sleep(30); c.s.write(masked(Buffer.from([1]))); await sleep(50);
	c.s.write(masked(Buffer.from([5, 1, 0, 9, 0, 9]))); await sleep(50);
	assert.equal(h.seen.input, 0, 'a pointer event was dropped');
	assert.equal(h.sd.watching('201'), 1); assert.equal(h.desktops.opened, 1);
	assert.equal(h.sd.info('201').viewers, 1, 'Ben\'s views see one watcher');
	assert.equal(h.sd.info('201').chats[0].state, 'live');
	c.s.destroy(); await sleep(80);
	assert.equal(h.sd.watching('201'), 0); assert.equal(h.desktops.opened, 0);
});
for (const [what, off] of [
	['Stop sharing', (h) => h.shares.unshare('c')],
	['New link', (h) => h.shares.share('c', { fresh: true })],
	['public links off', (h) => h.shares.setEnabled(false)],
	['Show desktops off', (h) => h.shares.setDesk('c', false)],
	['Pause', (h) => h.shares.setPaused('c', true)],
	['the desktop stopping', (h) => { h.desktops.recs.delete('201'); h.desktops.changed({ id: '201' }); }],
	['nobody using it any more', (h) => { h.own.viewers = 0; h.desktops.changed(h.own); }],
]) test(`a live stream ends at once on: ${what}`, async () => {
	const h = await harness();
	const c = await wsOpen(h.port, h.url()); assert.equal(c.status, 101);
	await sleep(50); assert.equal(h.sd.watching('201'), 1);
	const t0 = Date.now(); off(h);
	assert.ok(await closed(c, 1000), 'closed'); assert.ok(Date.now() - t0 < 500, `within half a second (${Date.now() - t0} ms)`);
	await sleep(50); assert.equal(h.sd.watching('201'), 0); assert.equal(h.desktops.opened, 0, 'counted out');
});
test('a tunnel machine taken out of the chat ends its stream within the 2 s recheck', async () => {
	const h = await harness();
	const t = h.desktops.add({ id: 't-vm1', kind: 'tunnel', display: 'vm1', tunnel: { id: 'm-1' }, viewers: 1 }); h.desktops.links.set('t-vm1', new Set(['c']));
	h.shares.okDesk('c', deskKey(t), true);
	const c = await wsOpen(h.port, `/s/${h.shares.of('c').token}/desk/${h.sd.handle(h.shares.of('c').token, t)}/ws`); assert.equal(c.status, 101);
	h.desktops.links.delete('t-vm1');
	assert.ok(await closed(c, 3000));
});
test('limits: two streams per address, five per desktop', async () => {
	const h = await harness();
	const a = await wsOpen(h.port, h.url()), b = await wsOpen(h.port, h.url()), c = await wsOpen(h.port, h.url());
	assert.deepEqual([a.status, b.status, c.status], [101, 101, 503]);
	h.sd.limits.perIp = 99;
	const more = []; for (let i = 0; i < 4; i++) more.push((await wsOpen(h.port, h.url())).status);
	assert.deepEqual(more, [101, 101, 101, 503]);
	for (const x of [a, b]) x.s.destroy();
	await sleep(50); for (const s of OPEN) s.destroy();
});

// ---- review fixes (2026-12-03) ----
test('a viewer that sends a close frame in its first packet leaves nothing counted', async () => {
	const h = await harness();
	const s = net.connect(h.port, '127.0.0.1'); OPEN.add(s); s.on('error', () => {});
	const key = randomBytes(4), closeFrame = Buffer.concat([Buffer.from([0x88, 0x80]), key]);
	s.write(Buffer.concat([Buffer.from(`GET ${h.url()} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`), closeFrame]));
	await sleep(300);
	assert.equal(h.sd.watching('201'), 0); assert.equal(h.desktops.opened, 0, 'publicOpen and publicClose balance');
});
test('a viewer that never finishes the RFB handshake gives its slot back', async () => {
	const h = await harness(); h.sd.limits.handshakeMs = 200;
	const c = await wsOpen(h.port, h.url()); assert.equal(c.status, 101);
	assert.equal(h.sd.watching('201'), 1);
	assert.ok(await closed(c, 1500), 'closed after the handshake timeout');
	await sleep(50); assert.equal(h.sd.watching('201'), 0); assert.equal(h.desktops.opened, 0);
});
test('the recheck timer runs only while someone watches', async () => {
	const h = await harness();
	assert.equal(h.sd.timer, null);
	const c = await wsOpen(h.port, h.url()); await sleep(50);
	assert.ok(h.sd.timer, 'running with a viewer');
	c.s.destroy(); await sleep(100);
	assert.equal(h.sd.timer, null, 'stopped with none');
});
test('an RDP confirmation follows the session, not the desktop: a new session on a reused desktop asks again', () => {
	const { shares, desktops, sd } = setup();
	shares.share('c'); shares.setDesk('c', true);
	const r = desktops.add({ id: '205', kind: 'own', session: 'c', remote: { host: 'pc', protocol: 'rdp', at: 5 }, viewers: 1 });
	shares.okDesk('c', deskKey(r), true);
	assert.equal(sd.judge('c')[0].state, 'live');
	r.remote = { host: 'pc', protocol: 'rdp', at: 6 };
	assert.equal(sd.judge('c')[0].state, 'hidden');
});
test('IPv6 callers are counted by their /64', async () => {
	const h = await harness();
	let n = 0; h.sd.upgrade = ((orig) => (req, s, head) => orig.call(h.sd, req, s, head, () => `2001:db8:1:2:${++n}::1`))(h.sd.upgrade);
	const srv = http.createServer(); srv.on('upgrade', (req, s, head) => h.sd.upgrade(req, s, head)); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); after(() => srv.close());
	const st = []; for (let i = 0; i < 3; i++) st.push((await wsOpen(srv.address().port, h.url())).status);
	assert.deepEqual(st, [101, 101, 503], 'three addresses in one /64 count as one');
	await sleep(50); for (const s of OPEN) s.destroy();
});
test('who64: one /64 is one caller however the address is written', () => {
	assert.equal(who64('2001:db8::1'), who64('2001:db8::2'));
	assert.equal(who64('2001:db8::1'), '2001:db8:0:0::/64');
	assert.equal(who64('2001:0db8:0000:0000:abcd::1'), who64('2001:db8::ffff'));
	assert.notEqual(who64('2001:db8:0:1::1'), who64('2001:db8:0:2::1'));
	assert.equal(who64('::ffff:10.1.2.3'), '10.1.2.3'); assert.equal(who64('10.1.2.3'), '10.1.2.3');
	assert.equal(who64('fe80::1%eth0'), 'fe80:0:0:0::/64');
});
