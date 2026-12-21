// lib/widget.mjs (the iPhone app's widgets, Ben 2026-12-07) + the quiet background push in lib/apns.mjs / lib/push.mjs. No network, no fixed sleeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { widgetRow, widgetSnapshot, widgetSig, fitPayload, WidgetFeed } from '../lib/widget.mjs';
import { Apns } from '../lib/apns.mjs';
import { Push } from '../lib/push.mjs';

const row = (id, o = {}) => ({ id, title: `Chat ${id}`, project: 'build-harness', account: 'personal', pinned: false, state: 'idle', asks: 0, queued: 0, unread: false, last: 1000, preview: 'last words', ...o });

test('widgetRow: needs him > working > unread > idle; titles and previews clipped; a mark is kept', () => {
	assert.equal(widgetRow(row('a', { asks: 1, state: 'running' })).state, 'need');
	assert.equal(widgetRow(row('a', { state: 'requires_action' })).state, 'need');
	assert.equal(widgetRow(row('a', { state: 'running', unread: true })).state, 'run');
	assert.equal(widgetRow(row('a', { queued: 2 })).state, 'run');
	assert.equal(widgetRow(row('a', { unread: true })).state, 'unread');
	assert.equal(widgetRow(row('a', { state: 'asleep' })).state, 'idle');
	const r = widgetRow(row('a', { title: 'x'.repeat(200), preview: 'line one\n\nline   two ' + 'y'.repeat(300), project: '', mark: { seed: 's1', hue: 140 } }));
	assert.equal(r.title.length, 80); assert.ok(r.title.endsWith('…'));
	assert.ok(r.preview.startsWith('line one line two')); assert.equal(r.preview.length, 160);
	assert.equal(r.project, 'Home');
	assert.deepEqual(r.mark, { seed: 's1', hue: 140 });
	assert.equal('mark' in widgetRow(row('b')), false);
});

test('widgetSnapshot: pinned (in order) then recent, up to n of each; unpinned job runs left out; pinned counts over every pinned chat', () => {
	const rows = [row('p1', { pinned: true, asks: 1 }), row('p2', { pinned: true, state: 'running' }), row('p3', { pinned: true, unread: true }),
		row('j1', { job: 'pasadena-daily' }), row('r1'), row('r2', { unread: true }), row('jp', { job: 'x', pinned: true })];
	const s = widgetSnapshot(rows, { n: 4, now: 42 });
	assert.equal(s.v, 1); assert.equal(s.at, 42);
	assert.deepEqual(s.rows.map((r) => r.id), ['p1', 'p2', 'p3', 'jp', 'r1', 'r2']);
	assert.deepEqual(widgetSnapshot(rows, { n: 2 }).rows.map((r) => r.id), ['p1', 'p2', 'r1', 'r2'], 'many pinned chats never crowd out Recent');
	assert.deepEqual(s.pinned, { need: 1, run: 1, unread: 1 }, 'the pinned job run is idle: counted nowhere');
	assert.deepEqual(widgetSnapshot([], {}).rows, []);
	// `all` (the Mac app's Dock badge): every chat of his, past `n`; unpinned job runs left out like the rows
	assert.deepEqual(widgetSnapshot(rows, { n: 1 }).all, { need: 1, run: 1, unread: 2 });
	assert.deepEqual(widgetSnapshot([...rows, row('j2', { job: 'y', unread: true })], { n: 1 }).all, { need: 1, run: 1, unread: 2 }, 'an unpinned job run is not counted');
	assert.deepEqual(widgetSnapshot([], {}).all, { need: 0, run: 0, unread: 0 });
	const far = [...Array.from({ length: 3 }, (_, i) => row(`x${i}`)), row('old')], far2 = [...far.slice(0, 3), row('old', { asks: 1 })];
	assert.notEqual(widgetSig(widgetSnapshot(far, { n: 1 })), widgetSig(widgetSnapshot(far2, { n: 1 })), 'a chat past the listed rows needing him changes the signature (the Mac badge)');
});

test('widgetSig: changes with state, title, order or pin, not with the age or the streaming preview', () => {
	const a = widgetSnapshot([row('1'), row('2')]);
	assert.equal(widgetSig(a), widgetSig(widgetSnapshot([row('1', { last: 9, preview: 'new words' }), row('2')])));
	assert.notEqual(widgetSig(a), widgetSig(widgetSnapshot([row('1', { state: 'running' }), row('2')])));
	assert.notEqual(widgetSig(a), widgetSig(widgetSnapshot([row('1', { title: 'Renamed' }), row('2')])));
	assert.notEqual(widgetSig(a), widgetSig(widgetSnapshot([row('2'), row('1')])));
	assert.notEqual(widgetSig(a), widgetSig(widgetSnapshot([row('1', { pinned: true }), row('2')])));
	// a pinned chat below the shown rows changing state still changes the lock screen's counts
	const many = (st) => widgetSnapshot([...Array.from({ length: 9 }, (_, i) => row('p' + i, { pinned: true })), row('p9', { pinned: true, ...st })], { n: 8 });
	assert.notEqual(widgetSig(many({})), widgetSig(many({ asks: 1 })));
});

test('clip never splits an emoji', () => {
	const t = widgetRow(row('e', { title: 'a'.repeat(78) + '😀😀😀' })).title;
	assert.equal(t, 'a'.repeat(78) + '😀…');
	assert.doesNotThrow(() => encodeURIComponent(t));
});

test('fitPayload: a full push (8 pinned + 8 recent, long titles and previews, marks) keeps all 16 rows', () => {
	const rows = Array.from({ length: 16 }, (_, i) => row('0123456789abcdef0123456789abcd' + String(i).padStart(2, '0'), { pinned: i < 8, title: 'T'.repeat(80), project: 'p'.repeat(30), preview: 'v'.repeat(160), mark: { seed: 's'.repeat(8), hue: 140 } }));
	const f = fitPayload(widgetSnapshot(rows, { n: 8 }));
	assert.equal(f.rows.length, 16);
	assert.ok(Buffer.byteLength(JSON.stringify({ aps: { 'content-available': 1 }, widget: f })) <= 4096, String(Buffer.byteLength(JSON.stringify(f))));
});

test('fitPayload: under the limit as is; over it previews go from the bottom up, then rows', () => {
	const s = widgetSnapshot(Array.from({ length: 8 }, (_, i) => row(String(i), { preview: 'p'.repeat(160), title: 't'.repeat(80) })));
	assert.deepEqual(fitPayload(s, 1e6), s);
	const f = fitPayload(s, 2000);
	assert.ok(Buffer.byteLength(JSON.stringify(f)) <= 2000);
	assert.equal(f.rows.length, 8); assert.equal(f.rows[7].preview, undefined); assert.equal(f.rows[0].preview.length, 60, 'previews cut to 60 first');
	assert.ok(fitPayload(s, 900).rows.length < 8);
	assert.equal(s.rows[7].preview.length, 160, 'the original is untouched');
});

// a fake clock and timer queue for WidgetFeed
function rig({ gapMs = 60_000, settleMs = 3000, apps = true } = {}) {
	let now = 1_000_000; const sent = []; let rows = [row('1')];
	const timers = [];
	const realSet = globalThis.setTimeout;
	let ok = 1; const push = { apns: {}, hasApp: () => apps, sendBackground: async (d) => { sent.push(d.widget); return ok; } };
	const f = new WidgetFeed({ list: async () => rows, push, gapMs, settleMs, now: () => now });
	globalThis.setTimeout = (fn, ms) => { const t = { fn, at: now + ms, unref() {} }; timers.push(t); return t; };
	const restore = () => { globalThis.setTimeout = realSet; };
	// run every timer due by `t` (in order), letting each tick finish
	const advance = async (ms) => { now += ms; for (;;) { timers.sort((a, b) => a.at - b.at); const t = timers[0]; if (!t || t.at > now) break; timers.shift(); t.fn(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); } };
	return { f, sent, set: (r) => { rows = r; }, advance, restore, timers, push, fail: (on) => { ok = on ? 0 : 1; } };
}

test('WidgetFeed: settles first, pushes a change once, skips no-change pokes, and keeps the gap (the newest state goes when it ends)', async () => {
	const r = rig();
	try {
		r.f.poke(); r.f.poke();
		assert.equal(r.timers.length, 1, 'one timer for a burst of pokes');
		await r.advance(2999); assert.equal(r.sent.length, 0, 'still settling');
		await r.advance(1); assert.equal(r.sent.length, 1); assert.deepEqual(r.sent[0].rows.map((x) => x.id), ['1']);
		r.f.poke(); await r.advance(60_000); assert.equal(r.sent.length, 1, 'nothing changed: no push');
		r.set([row('1', { state: 'running' })]); r.f.poke();
		await r.advance(3000); assert.equal(r.sent.length, 2, 'the gap had passed: pushed after settling');
		r.set([row('1', { asks: 1 })]); r.f.poke();
		await r.advance(3000); assert.equal(r.sent.length, 2, 'inside the 60 s gap: waits');
		r.set([row('1', { unread: true })]);
		await r.advance(60_000); assert.equal(r.sent.length, 3, 'sent when the gap ended');
		assert.equal(r.sent[2].rows[0].state, 'unread', 'with the newest state, not the one that was waiting');
	} finally { r.restore(); r.f.stop(); }
});

test('WidgetFeed: a push no device took is tried again after the gap, with the same state', async () => {
	const r = rig();
	try {
		r.fail(true); r.f.poke(); await r.advance(3000);
		assert.equal(r.sent.length, 1, 'tried once');
		r.fail(false); await r.advance(60_000);
		assert.equal(r.sent.length, 2, 'tried again when the gap ended, with nothing new changed');
		r.f.poke(); await r.advance(60_000); assert.equal(r.sent.length, 2, 'then quiet');
	} finally { r.restore(); r.f.stop(); }
});

test('WidgetFeed: no app token or no APNs, nothing is built or sent', async () => {
	const r = rig({ apps: false });
	try { r.f.poke(); assert.equal(r.timers.length, 0); } finally { r.restore(); }
	const r2 = rig(); r2.push.apns = null;
	try { r2.f.poke(); assert.equal(r2.timers.length, 0); } finally { r2.restore(); }
});

test('Apns.sendBackground: a background push, priority 5, one collapse id, content-available and the data', async () => {
	const seen = [];
	const a = new Apns({ keyId: 'K', teamId: 'T', topic: 'com.example.build' }, { request: async (env, h, body) => { seen.push({ env, h, body: JSON.parse(body) }); return { status: 200 }; } });
	const r = await a.sendBackground({ token: 'ab'.repeat(32), env: 'production' }, { widget: { v: 1, rows: [] } });
	assert.equal(r.ok, true);
	assert.equal(seen[0].h['apns-push-type'], 'background');
	assert.equal(seen[0].h['apns-priority'], '5');
	assert.equal(seen[0].h['apns-collapse-id'], 'widget');
	assert.deepEqual(seen[0].body, { aps: { 'content-available': 1 }, widget: { v: 1, rows: [] } });
	assert.equal(seen[0].body.aps.alert, undefined); assert.equal(seen[0].body.aps.sound, undefined);
});

test('Push.sendBackground: every app token, never Web Push; a dead token is dropped', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'widget-push-'));
	try {
		const web = [], got = []; let reply = { ok: true, status: 200 };
		const p = new Push({ file: path.join(d, 'push.json'), subject: 'https://x', send: async (sub) => { web.push(sub.endpoint); }, apns: { send: async () => ({ ok: true }), sendBackground: async (dev, data) => { got.push([dev.token, data]); return reply; } } });
		p.subscribe({ endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } }, 'Mac');
		p.subscribeApp('ab'.repeat(32), 'production', 'iPhone');
		assert.equal(await p.sendBackground({ widget: { v: 1 } }), 1);
		assert.deepEqual(got, [['ab'.repeat(32), { widget: { v: 1 } }]]); assert.deepEqual(web, []);
		reply = { ok: false, gone: true, status: 410, reason: 'Unregistered' };
		assert.equal(await p.sendBackground({ widget: { v: 1 } }), 0); assert.equal(p.hasApp(), false);
		assert.equal(await new Push({ file: path.join(d, 'p2.json'), subject: 'https://x', apns: { send: async () => ({}) } }).sendBackground({}), 0, 'an APNs without sendBackground: nothing');
	} finally { rmSync(d, { recursive: true }); }
});

// a dismissed chat (lib/notify.mjs dismiss, 2026-12-21): { clear } goes to APNs devices only, with its own collapse id
test('Push.sendBackground only/need/collapse: the clear goes to APNs apps that said they can, under its own collapse id', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'widget-push-'));
	try {
		const got = [], ups = [], seen = [];
		const p = new Push({ file: path.join(d, 'push.json'), subject: 'https://x', apns: { send: async () => ({ ok: true }), sendBackground: async (dev, data, collapse) => { got.push([data, collapse]); return { ok: true }; } }, up: { send: async () => ({ ok: true }), sendBackground: async (dev, data) => { ups.push(data); return { ok: true }; } } });
		p.subscribeApp('ab'.repeat(32), 'production', 'iPhone', { caps: ['clear', 'BAD cap'] });
		p.subscribeApp('cd'.repeat(32), 'production', 'old iPhone app'); // no caps: never woken for a clear
		assert.deepEqual(p.data.apps[0].caps, ['clear'], 'caps kept, junk dropped');
		p.data.apps.push({ token: 'https://up.example/x', env: 'unifiedpush', device: 'Pixel', p256dh: 'k', auth: 'a' });
		assert.equal(await p.sendBackground({ clear: { sid: 's1' } }, { only: 'apns', need: 'clear', collapse: 'clear-s1' }), 1);
		assert.deepEqual(got, [[{ clear: { sid: 's1' } }, 'clear-s1']]); assert.deepEqual(ups, [], 'the Android app is not sent it');
		const a = new Apns({ keyId: 'K', teamId: 'T', topic: 'com.example.build' }, { request: async (env, h, body) => { seen.push(h); return { status: 200 }; } });
		await a.sendBackground({ token: 'ab'.repeat(32), env: 'production' }, { clear: { sid: 's1' } }, 'clear-s1');
		assert.equal(seen[0]['apns-collapse-id'], 'clear-s1', 'never the widget snapshot\'s collapse id');
	} finally { rmSync(d, { recursive: true }); }
});
