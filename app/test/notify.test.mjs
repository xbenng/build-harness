// lib/notify.mjs: the notification router (Ben, 2026-11-29). Fake clock, fake senders: nothing here reaches a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Notifier, parsePushArgs, pagePath, inQuiet, cleanSettings, CAP, DONE_GAP_MS, HOLD, ESCALATE_MS, OUT_MS } from '../lib/notify.mjs';

function rig({ metas = {}, states = {}, reach = 1, settings } = {}) {
	let t = 1_000_000_000_000;
	const pushes = [], feeds = [], skips = [];
	const n = new Notifier({
		store: { session: (id) => metas[id] },
		state: (id) => states[id] || { state: 'idle', asks: 0 },
		title: (id) => ({ project: 'proj', title: `chat ${id}` }),
		webpush: async (msg, { skip } = {}) => { pushes.push(msg); skips.push(skip); return reach; },
		feed: { send: (ev) => feeds.push(ev) },
		excluded: (id) => id === 'concierge',
		now: () => t
	});
	if (settings) n.settings = cleanSettings(settings);
	const later = async (ms) => { t += ms; clearTimeout(n.timer); return n.flush(); };
	return { n, pushes, feeds, skips, metas, states, later, now: () => t, tick: (ms) => { t += ms; } };
}

test('a question is held, then pushed once with the chat as its tag', async () => {
	const r = rig({ states: { a: { state: 'requires_action', asks: 0 } } });
	assert.equal(r.n.event('a', 'ask', { text: 'Which one?' }), true);
	assert.equal(await r.later(HOLD.ask - 1), 0, 'not before the hold');
	await r.later(1);
	assert.equal(r.pushes.length, 1);
	assert.deepEqual({ ...r.pushes[0], badge: undefined }, { title: 'proj: chat a', body: 'Needs you: Which one?', url: '/#/s/a', tag: 'a', renotify: true, badge: undefined });
	assert.equal(r.feeds.length, 0, 'Web Push reached a device: no toast fallback');
});

test('dropped when he has seen the chat, it is on screen, or the question was answered', async () => {
	const r = rig({ metas: { a: {} }, states: { a: { state: 'requires_action' }, b: { state: 'requires_action' }, c: { state: 'idle', asks: 0 } } });
	r.n.event('a', 'ask'); r.n.event('b', 'ask'); r.n.event('c', 'ask');
	r.metas.a.seenAt = r.now() + 5;
	r.n.presence('tab1', { visible: true, chat: 'b', active: true });
	await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 0);
	assert.equal(r.feeds.length, 0, 'b is on screen: no toast either');
	assert.deepEqual(r.n.log.map((x) => x.why).sort(), ['answered', 'seen', 'showing']);
});

test('a page left open on the chat but idle (he walked away from the Mac) does not swallow its push', async () => {
	const r = rig({ states: { a: { state: 'requires_action' } } });
	r.n.presence('mac', { visible: true, chat: 'a', active: true });
	r.tick(150_000); r.n.presence('mac', { visible: true, chat: 'a', active: false }); // still reporting, no input for 2.5 min
	r.n.event('a', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 1);
	assert.equal(r.feeds.length, 0);
});

test('an active page elsewhere gets a toast instead of a push', async () => {
	const r = rig({ states: { a: { state: 'requires_action' } } });
	r.n.presence('tab1', { visible: true, chat: 'other', active: true });
	r.n.event('a', 'ask', { text: 'Q' });
	await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 0);
	assert.equal(r.feeds.length, 1);
	assert.equal(r.feeds[0].t, 'notice');
	assert.equal(r.feeds[0].items[0].sid, 'a');
	// a page that stopped reporting is gone: the next one is a push
	r.tick(200_000); r.states.a = { state: 'requires_action' };
	r.n.event('a', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 1);
});

test('levels: the default (asks) leaves "finished" out; all includes it; short turns never; board chats are the board\'s', async () => {
	const r = rig({ metas: { a: {}, b: { notify: 'all' }, c: { notify: 'off' }, d: { board: 'card1' }, e: { board: 'card2', notify: 'all' } } });
	assert.equal(r.n.event('a', 'done', { durationMs: 60_000 }), false);
	assert.equal(r.n.event('b', 'done', { durationMs: 5_000 }), false, 'short');
	assert.equal(r.n.event('b', 'done', { durationMs: 60_000, text: 'All green.' }), true);
	assert.equal(r.n.event('c', 'ask'), false);
	assert.equal(r.n.event('c', 'failed'), false);
	assert.equal(r.n.event('a', 'failed', { text: 'boom' }), true);
	assert.equal(r.n.event('d', 'ask', { sub: 'card' }), false, 'the board pushes for its own chats\' question cards');
	assert.equal(r.n.event('d', 'done', { durationMs: 60_000 }), false, '…and their finish');
	assert.equal(r.n.event('e', 'done', { durationMs: 60_000 }), true, 'unless he set the bell');
	assert.equal(r.n.event('concierge', 'ask'), false);
	assert.deepEqual(r.n.log.map((x) => x.why), ['level', 'short', 'level', 'level', 'board', 'board', 'excluded']);
	assert.equal(r.n.event('d', 'ask', { sub: 'approval' }), true, 'but not its approvals, plans or blocking questions (the board never pushes those)');
	assert.equal(r.n.event('c', 'ask', { sub: 'approval', danger: true }), true, 'a danger-list approval goes out even from an Off chat');
});

test('mute: only "needs you" comes through', () => {
	const r = rig({ metas: { a: { notify: 'all', muteUntil: 2_000_000_000_000 } } });
	assert.equal(r.n.event('a', 'done', { durationMs: 60_000 }), false);
	assert.equal(r.n.event('a', 'failed'), false);
	assert.equal(r.n.event('a', 'ask'), true);
});

test('one chat keeps its most important event; several chats due together make one push', async () => {
	const r = rig({ metas: { a: { notify: 'all' }, b: {} }, states: { a: { state: 'requires_action' }, b: { state: 'idle' } } });
	r.n.event('a', 'ask', { text: 'pick' });
	assert.equal(r.n.event('a', 'done', { durationMs: 60_000 }), false, 'outranked');
	r.n.event('b', 'failed', { text: 'exit 1' });
	await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 1);
	assert.equal(r.pushes[0].title, 'Build: 2 chats, 1 need you, 1 stopped');
	assert.equal(r.pushes[0].tag, 'build-summary');
	assert.match(r.pushes[0].body, /chat a: Needs you: pick\nchat b: Stopped: exit 1/);
});

test('nothing reached: the same message is shown as a toast on open pages, and nothing else is tried (no ntfy)', async () => {
	const r = rig({ reach: 0, states: { a: { state: 'requires_action' } } });
	r.n.event('a', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 1);
	assert.deepEqual(r.feeds.map((f) => [f.t, f.items.map((i) => [i.title, i.body, i.url])]), [['notice', [['proj: chat a', 'Needs you', '/#/s/a']]]]);
	assert.equal(r.n.log.at(-1).why, 'toast fallback');
	assert.equal(r.skips[0], undefined, 'no device is left out of the send: lib/push.mjs keeps an iPhone Web Push copy quiet itself');
	const q = rig({ reach: 0, states: { a: { state: 'requires_action' } } }); q.n.feed = null;
	q.n.event('a', 'ask'); await q.later(HOLD.ask);
	assert.equal(q.n.log.at(-1).why, 'nothing reached');
});

test('rate limits: one "finished" per chat per gap; a cap, then one "more in build" push and quiet until a page is seen', async () => {
	const metas = {}; for (let i = 0; i < 10; i++) metas['c' + i] = { notify: 'all' };
	const r = rig({ metas });
	r.n.event('c0', 'done', { durationMs: 60_000 }); await r.later(HOLD.done);
	r.n.event('c0', 'done', { durationMs: 60_000 }); await r.later(HOLD.done);
	assert.equal(r.pushes.length, 1, 'gap');
	r.tick(DONE_GAP_MS);
	for (let i = 1; i < CAP + 3; i++) { r.n.event('c' + i, 'done', { durationMs: 60_000 }); await r.later(HOLD.done); }
	assert.equal(r.pushes.length, CAP + 1, 'CAP pushes plus the "more" one');
	assert.match(r.pushes.at(-1).body, /More updates are waiting/);
	r.n.presence('t', { visible: true, chat: null, active: false }); // an idle window's keepalive does not end the silence
	r.metas.c2.seenAt = 0; r.tick(DONE_GAP_MS); r.n.event('c2', 'done', { durationMs: 60_000 }); await r.later(HOLD.done);
	assert.equal(r.pushes.length, CAP + 1, 'still quiet');
	r.n.presence('t', { visible: true, chat: null, active: true }); r.n.presence('t', { visible: false });
	r.metas.c1.seenAt = 0; r.tick(DONE_GAP_MS);
	r.n.event('c1', 'done', { durationMs: 60_000 }); await r.later(HOLD.done);
	assert.equal(r.pushes.length, CAP + 2, 'seen: the cap’s silence ended (one more "more" push, the window is still full)');
});

test('quiet hours: only "needs you" goes out', async () => {
	const d = new Date(); d.setHours(3, 0, 0, 0);
	assert.equal(inQuiet({ from: '23:00', to: '07:00' }, d.getTime()), true);
	assert.equal(inQuiet({ from: '23:00', to: '07:00' }, d.getTime() + 6 * 3600_000), false);
	assert.equal(inQuiet({ from: '09:00', to: '17:00' }, d.getTime() + 7 * 3600_000), true);
	assert.equal(inQuiet(null), false);
	const r = rig({ metas: { a: { notify: 'all' } }, settings: { level: 'asks', quiet: { from: '00:00', to: '23:59' } }, states: { b: { state: 'requires_action' } } });
	r.n.event('a', 'done', { durationMs: 60_000 }); await r.later(HOLD.done);
	r.n.event('b', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 1); assert.equal(r.pushes[0].tag, 'b');
});

test('external pushes (board, voice, share): parsed from notify-style argv, Web Push first, and they stand for the chat\'s own event', async () => {
	const r = rig({ metas: { a: { notify: 'all' } } });
	r.n.event('a', 'done', { durationMs: 60_000 });
	await r.n.external(['-t', 'proj: Fix it', '--click', 'buildapp://s/a', 'Merged and deployed\nall green'], { why: 'board' });
	assert.equal(r.pushes.length, 1);
	assert.deepEqual([r.pushes[0].url, r.pushes[0].tag, r.pushes[0].title], ['/#/s/a', 'a', 'proj: Fix it']);
	await r.later(HOLD.done);
	assert.equal(r.pushes.length, 1, 'the chat’s own "finished" was dropped');
	r.n.event('a', 'failed'); await r.later(HOLD.failed);
	assert.equal(r.pushes.length, 1, 'covered for a while');
	const z = rig({ reach: 0 });
	const args = ['-t', 'Board: 2 cards', '--click', 'https://b.test/#/board', 'x\ny'];
	await z.n.external(args);
	assert.deepEqual(z.feeds[0].items.map((i) => [i.title, i.body, i.url]), [['Board: 2 cards', 'x y', '/#/board']], 'nothing reached: a toast with the board’s own words');
});

test('helpers', () => {
	assert.deepEqual(parsePushArgs(['-t', 'T', '-p', '4', '--click', 'L', 'body']), { title: 'T', click: 'L', body: 'body' });
	assert.deepEqual(pagePath('https://build.example.test/#/s/abc-1'), { url: '/#/s/abc-1', sid: 'abc-1' });
	assert.deepEqual(pagePath('buildapp://s/xyz'), { url: '/#/s/xyz', sid: 'xyz' });
	assert.deepEqual(pagePath('buildapp://board'), { url: '/#/board', sid: null });
	// a Docker install's PUBLIC_ORIGIN is http://localhost:3009: its links must still become paths a phone can open against its own origin
	assert.deepEqual(pagePath('http://localhost:3009/#/s/abc-1'), { url: '/#/s/abc-1', sid: 'abc-1' });
	assert.deepEqual(pagePath('http://localhost:3009/?recap=2026-12-01#/projects'), { url: '/?recap=2026-12-01#/projects', sid: null });
	assert.deepEqual(pagePath('nonsense'), { url: '/', sid: null });
	assert.deepEqual(cleanSettings({ level: 'loud', quiet: { from: '25:00', to: '07:00' } }), { level: 'asks', quiet: null });
	assert.deepEqual(cleanSettings({ level: 'all', quiet: { from: '22:30', to: '07:00' } }), { level: 'all', quiet: { from: '22:30', to: '07:00' } });
});

test('a toast for a question he may not have seen becomes a push later, unless he opened the chat or is active again', async () => {
	const r = rig({ metas: { a: {}, b: {} }, states: { a: { state: 'requires_action' }, b: { state: 'requires_action' } } });
	r.n.presence('mac', { visible: true, chat: 'x', active: true });
	r.n.event('a', 'ask'); r.n.event('b', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.feeds.length, 1); assert.equal(r.pushes.length, 0);
	r.metas.b.seenAt = r.now(); // he opened b
	r.tick(ESCALATE_MS - 1); r.n.presence('mac', { visible: true, chat: 'x', active: false }); r.tick(1); // and walked away
	await r.later(0);
	assert.equal(r.pushes.length, 1); assert.equal(r.pushes[0].tag, 'a');
	const q = rig({ states: { a: { state: 'requires_action' } } });
	q.n.presence('mac', { visible: true, chat: 'x', active: true });
	q.n.event('a', 'ask'); await q.later(HOLD.ask);
	q.tick(ESCALATE_MS - 10_000); q.n.presence('mac', { visible: true, chat: 'x', active: true }); await q.later(10_000);
	assert.equal(q.pushes.length, 0, 'active again: the toast was enough'); assert.equal(q.feeds.length, 1, 'and no second toast');
});

// Ben, 2026-12-21: "Dismissing a notification should dismiss it everywhere else"
const gones = (r) => r.feeds.filter((f) => f.t === 'notice-gone').map((f) => f.sid);
test('dismissed: a toast closed by hand goes from every page, and its escalation to a push is cancelled', async () => {
	const r = rig({ states: { a: { state: 'requires_action' } } }), clears = []; r.n.appClear = async (sid) => clears.push(sid);
	r.n.presence('mac', { visible: true, chat: 'x', active: true });
	r.n.event('a', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.feeds.length, 1, 'a toast');
	assert.equal(r.n.dismiss('a'), true);
	assert.deepEqual(gones(r), ['a']); await Promise.resolve(); assert.deepEqual(clears, [], 'only a toast went out: no app to clear');
	assert.equal(r.n.dismiss('a'), false, 'the same dismissal again at once (a page echo) is not sent twice');
	r.tick(ESCALATE_MS); r.n.presence('mac', { visible: true, chat: 'x', active: false }); await r.later(0);
	assert.equal(r.pushes.length, 0, 'he dismissed it: no push for it later');
	assert.equal(r.n.dismiss('a'), true, 'by hand later: sent again (a toast left on a page from before a restart)');
});
test('dismissed: using a page on the chat clears a push everywhere, apps included; an idle window on it does not', async () => {
	const r = rig({ metas: { a: {} }, states: { a: { state: 'requires_action' } } }), clears = []; r.n.appClear = async (sid) => clears.push(sid);
	r.n.event('a', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.pushes.length, 1, 'pushed (no page in use)');
	r.n.presence('mac', { visible: true, chat: 'a', active: false }); // a Mac window left open on it
	assert.deepEqual(gones(r), [], 'an idle window is not him looking');
	r.n.presence('mac', { visible: true, chat: 'a', active: true });
	assert.deepEqual(gones(r), ['a']); await Promise.resolve(); await Promise.resolve();
	assert.deepEqual(clears, ['a'], 'the apps are told to clear it');
	r.n.presence('mac', { visible: true, chat: 'a', active: true });
	assert.deepEqual(gones(r), ['a'], 'once: nothing of a is out any more');
	r.n.presence('mac', { visible: true, chat: 'b', active: true });
	assert.deepEqual(gones(r), ['a'], 'a chat with nothing out sends nothing');
});
test('dismissed: an explicit push (he asked) goes only by hand; one older than a day is not cleared by looking', async () => {
	const r = rig(), clears = []; r.n.appClear = async (sid) => clears.push(sid);
	await r.n.explicit('e', { body: 'you asked' });
	r.n.presence('mac', { visible: true, chat: 'e', active: true });
	assert.deepEqual(gones(r), [], 'a window open on that chat does not take his own notify off the phone');
	assert.equal(r.n.dismiss('e'), true); assert.deepEqual(gones(r), ['e']);
	const q = rig({ metas: { a: {} }, states: { a: { state: 'requires_action' } } }), qc = []; q.n.appClear = async (sid) => qc.push(sid);
	q.n.event('a', 'ask'); await q.later(HOLD.ask); assert.equal(q.pushes.length, 1);
	q.tick(OUT_MS); q.n.presence('mac', { visible: true, chat: 'a', active: true }); await Promise.resolve();
	assert.deepEqual(gones(q), [], 'a day later: probably swiped away unseen; looking at the chat sends nothing'); assert.deepEqual(qc, []);
});

test('dismissed: a system notification swiped away (sw.js) or an explicit push, then a summary push is no one chat\'s', async () => {
	const r = rig(), clears = []; r.n.appClear = async (sid) => clears.push(sid);
	await r.n.explicit('c', { body: 'hi' });
	assert.equal(r.n.dismiss('c', 'closed'), true); await Promise.resolve(); await Promise.resolve();
	assert.deepEqual(gones(r), ['c']); assert.deepEqual(clears, ['c']);
	assert.equal(r.n.log.at(-1).why, 'cleared (closed)');
	const q = rig({ states: { a: { state: 'requires_action' }, b: { state: 'requires_action' } } });
	q.n.event('a', 'ask'); q.n.event('b', 'ask'); await q.later(HOLD.ask);
	assert.equal(q.pushes.length, 1); assert.equal(q.pushes[0].tag, 'build-summary');
	q.n.presence('mac', { visible: true, chat: 'a', active: true });
	assert.deepEqual(gones(q), [], 'the summary is not a, so seeing a leaves it');
});

test('external: the sender\'s switch turns off Web Push and toasts too; voice (toast: false) always pushes', async () => {
	const r = rig();
	process.env.TEST_NOTIFY_SW = '0';
	try { assert.equal(await r.n.external(['-t', 'x', '--click', 'buildapp://s/a', 'y'], { sw: 'TEST_NOTIFY_SW' }), 0); } finally { delete process.env.TEST_NOTIFY_SW; }
	assert.equal(r.pushes.length + r.feeds.length, 0);
	r.n.presence('mac', { visible: true, chat: 'x', active: true });
	await r.n.external(['-t', 'Claude answered', '--click', 'buildapp://s/v', 'hi'], { toast: false });
	assert.equal(r.pushes.length, 1); assert.equal(r.feeds.length, 0);
});

test('failures count towards the cap; a "finished" dropped by quiet hours does not block the next one', async () => {
	const metas = {}; for (let i = 0; i < 10; i++) metas['f' + i] = {};
	const r = rig({ metas });
	for (let i = 0; i < CAP + 2; i++) { r.n.event('f' + i, 'failed', { text: 'login expired' }); await r.later(HOLD.failed); }
	assert.equal(r.pushes.length, CAP + 1, 'CAP failures, then one "more" push');
	const q = rig({ metas: { a: { notify: 'all' } }, settings: { level: 'asks', quiet: { from: '00:00', to: '23:59' } } });
	q.n.event('a', 'done', { durationMs: 60_000 }); await q.later(HOLD.done);
	assert.equal(q.pushes.length, 0);
	q.n.settings = cleanSettings({ level: 'asks' });
	q.n.event('a', 'done', { durationMs: 60_000 }); await q.later(HOLD.done);
	assert.equal(q.pushes.length, 1, 'not held back by the gap');
});

test('push links are page paths, never an origin, whatever origin the sender built them from', async () => {
	const r = rig({ metas: { a: { notify: 'all' } }, states: { a: { state: 'requires_action' } } });
	await r.n.external(['-t', 'Board', '--click', 'http://localhost:3009/#/s/a', 'x']);
	await r.n.external(['-t', 'Board', '--click', 'https://build.example.test/#/board', 'y'], { toast: false });
	r.n.event('a', 'ask'); await r.later(HOLD.ask);
	assert.ok(r.pushes.length >= 2);
	for (const p of r.pushes) assert.match(p.url, /^\/(\?[^#]*)?(#\/[\w/.-]*)?$/, `url ${p.url} is a path`);
});

test('the fallback toast keeps the item\'s real kind and chat: a question is "ask", a failure "failed", never "Finished"', async () => {
	const r = rig({ reach: 0, metas: { a: { notify: 'all' }, b: {} }, states: { a: { state: 'requires_action' }, b: { state: 'idle' } } });
	r.n.event('a', 'ask', { text: 'pick' }); r.n.event('b', 'failed', { text: 'exit 1' });
	await r.later(HOLD.ask);
	const items = r.feeds.flatMap((f) => f.items);
	assert.deepEqual(items.map((i) => [i.sid, i.kind]).sort(), [['a', 'ask'], ['b', 'failed']]);
	// an external push (board, login expiry) keeps its kind too, and explicit() names its chat and stays like a question
	await r.n.external(['-t', 'Needs you', 'x'], { kind: 'ask' });
	assert.equal(r.feeds.at(-1).items[0].kind, 'ask');
	const x = rig({ reach: 0 }); const out = await x.n.explicit('abc', { body: 'hi' });
	assert.deepEqual([out.toast, x.feeds[0].items[0].sid, x.feeds[0].items[0].kind], [true, 'abc', 'ask']);
});

test('deliver and external return 0 when no device took it (callers retry or say so), 1 when one did', async () => {
	const none = rig({ reach: 0 }); const some = rig({ reach: 2 });
	assert.equal(await none.n.external(['-t', 'x', 'y'], { toast: false }), 0);
	assert.equal(await some.n.external(['-t', 'x', 'y'], { toast: false }), 1);
});

test('Apple push failed while the app is the device in use: a Mac\'s Web Push counted, but a toast covers the phone and the log says why', async () => {
	const r = rig({ reach: 1, states: { a: { state: 'requires_action' } } });
	r.n.appInUse = () => true; r.n.appFailed = () => true;
	r.n.event('a', 'ask'); await r.later(HOLD.ask);
	assert.equal(r.feeds.length, 1);
	const e = r.n.log.at(-1); assert.deepEqual([e.why, e.appFailed], ['push, app failed', true]);
	const ok = rig({ reach: 1, states: { a: { state: 'requires_action' } } }); ok.n.appInUse = () => true; ok.n.appFailed = () => false;
	ok.n.event('a', 'ask'); await ok.later(HOLD.ask); assert.equal(ok.feeds.length, 0);
});
