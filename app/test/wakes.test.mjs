// Wake hooks (lib/wakes.mjs): validation, each trigger, the deadline, late at boot, after-restart across a reload, cancel, fire now,
// fire once across a crash, retries of a failed post, delivery at boot after a restart cut it off, delivery through the real ChatManager.message(), busy()/canSleep() unaffected, the 7-day prune.
// A fake clock, sh and stat; no timers. `node --test app/test/wakes.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { Wakes, WAKE_HEAD, MAX_PER_CHAT, MAX_TOTAL, KEEP_MS, MAX_TRIES, DELIVER_TRIES, DELIVER_BACKOFF_MS, REDELIVER_MS } = await import('../lib/wakes.mjs');
const { ChatManager, Live } = await import('../lib/chat.mjs');
const { wakeTools } = await import('../lib/waketools.mjs');

const T0 = Date.UTC(2026, 10, 26, 12, 0, 0);
const CHAT = '11111111-1111-1111-1111-111111111111';
function rig(opts = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'wakes-test-'));
	const R = { dir, t: T0, calls: [], units: {}, files: {}, gone: new Set(), archived: new Set(), deploy: { commit: 'abc1234def5678' } };
	R.chat = {
		views: new Map(), store: { session: (id) => (R.archived.has(id) ? { archived: true } : R.gone.has(id) ? undefined : {}) }, // like the real store: no entry for a chat that is gone
		view: async (id) => (R.gone.has(id) ? null : { id }),
		message: async (v, o) => { R.calls.push({ id: v.id, ...o }); if (R.crash) throw new Error('boom'); return { queued: false }; }
	};
	R.sh = async (cmd, args) => { const u = args[2]; return u in R.units ? { code: R.units[u] === 'active' ? 0 : 3, stdout: R.units[u] } : { code: 3, stdout: 'inactive' }; };
	R.stat = async (p) => (p in R.files ? R.files[p] : null);
	R.make = () => new Wakes({ chat: R.chat, dataDir: dir, now: () => R.t, sh: R.sh, stat: R.stat, deployInfo: () => R.deploy, timers: false, home: '/home/x', ...opts });
	R.w = R.make();
	R.done = () => rmSync(dir, { recursive: true, force: true });
	return R;
}
const bad = (p, status = 400) => assert.rejects(p, (e) => e.status === status);

test('validation: nothing to wait for, bad times, units, paths, commits, limits', async () => {
	const R = rig();
	try {
		await bad(R.w.create(CHAT, { message: 'x' })); // no trigger
		await bad(R.w.create(CHAT, { in_s: 60 })); // no message
		await bad(R.w.create(CHAT, { message: 'x'.repeat(4001), in_s: 60 }));
		await bad(R.w.create(CHAT, { message: 'x', in_s: 5 }));
		await bad(R.w.create(CHAT, { message: 'x', in_s: 8 * 86400 }));
		await bad(R.w.create(CHAT, { message: 'x', at: 'not a time' }));
		await bad(R.w.create(CHAT, { message: 'x', at: R.t - 3600_000 }));
		await bad(R.w.create(CHAT, { message: 'x', at: R.t + 8 * 86400_000 }));
		for (const unit of ['-rf', 'a b', 'a;b', '', 'x'.repeat(201), '$(id)']) await bad(R.w.create(CHAT, { message: 'x', unit }));
		for (const p of ['relative/file', '', 'a\0b', './x']) await bad(R.w.create(CHAT, { message: 'x', path: p }));
		await bad(R.w.create(CHAT, { message: 'x', in_s: 60, exists: false })); // exists without path
		await bad(R.w.create(CHAT, { message: 'x', after_restart: true, commit: 'abc' }));
		await bad(R.w.create(CHAT, { message: 'x', commit: 'abc1234' })); // commit needs after_restart
		await bad(R.w.create(CHAT, { message: 'x', in_s: 60, deadline_s: 9 * 86400 }));
		await bad(R.w.create(CHAT, { message: 'x', in_s: 60, deadline_s: 1 }));
		const ok = await R.w.create(CHAT, { message: 'x', in_s: 60, deadline_s: 7 * 86400 });
		assert.equal(ok.deadline, R.t + 7 * 86400_000); assert.match(ok.id, /^[0-9a-f]{8}$/);
		// limits: 10 waiting a chat (409), 200 in all
		for (let i = 0; i < MAX_PER_CHAT - 1; i++) await R.w.create(CHAT, { message: 'x', in_s: 60 });
		await bad(R.w.create(CHAT, { message: 'x', in_s: 60 }), 409);
		for (let i = 0; i < 19; i++) for (let j = 0; j < MAX_PER_CHAT; j++) if (R.w.waiting().length < MAX_TOTAL) await R.w.create(`2222222${i}-2222-2222-2222-222222222222`, { message: 'x', in_s: 60 });
		assert.equal(R.w.waiting().length, MAX_TOTAL);
		await bad(R.w.create('33333333-3333-3333-3333-333333333333', { message: 'x', in_s: 60 }), 409);
	} finally { R.done(); }
});

test('time triggers: in_s, at, and the earliest wins; the message carries the header', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'check the thing', in_s: 1800 });
		assert.match(a.label, /^in 30 min$/);
		await R.w.tick(); assert.equal(R.calls.length, 0);
		R.t += 1799_000; await R.w.tick(); assert.equal(R.calls.length, 0);
		R.t += 2000; await R.w.tick();
		assert.equal(R.calls.length, 1);
		const c = R.calls[0]; assert.equal(c.when, 'after'); assert.equal(c.system, true); assert.equal(c.id, CHAT);
		const m = WAKE_HEAD.exec(c.text); assert.equal(m[1], a.id); assert.match(m[2], /30 min/); assert.ok(c.text.endsWith('\ncheck the thing'));
		assert.equal(R.w.get(a.id).state, 'fired');
		// at (ISO) and in_s together: the earlier one
		const b = await R.w.create(CHAT, { message: 'y', in_s: 3600, at: new Date(R.t + 600_000).toISOString() });
		assert.equal(R.w.get(b.id).when.at, R.t + 600_000); assert.match(b.label, /^at \d\d:\d\d$/);
		R.t += 601_000; await R.w.tick(); assert.equal(R.calls.length, 2);
	} finally { R.done(); }
});

test('deadline: a hook with another trigger is still woken at the deadline, and says so', async () => {
	const R = rig();
	try {
		R.units['u.service'] = 'active';
		const a = await R.w.create(CHAT, { message: 'm', unit: 'u.service', deadline_s: 3600 });
		R.t += 3599_000; await R.w.tick(); assert.equal(R.calls.length, 0);
		R.t += 2000; await R.w.tick(); assert.equal(R.calls.length, 1);
		assert.match(R.calls[0].text, /timed out after 60 min/); assert.equal(R.w.get(a.id).state, 'fired');
		const d = await R.w.create(CHAT, { message: 'd', in_s: 3 * 86400 }); // default deadline: the trigger plus 1 h, not 24 h
		assert.equal(d.deadline, R.t + 3 * 86400_000 + 3600_000);
	} finally { R.done(); }
});

test('unit trigger: fires when it is no longer active; transient timer units and unknown systemctl answers', async () => {
	const R = rig();
	try {
		R.units['job.service'] = 'active';
		const a = await R.w.create(CHAT, { message: 'm', unit: 'job.service' });
		await R.w.tick(); assert.equal(R.calls.length, 0);
		for (const s of ['activating', 'reloading', 'deactivating']) { R.units['job.service'] = s; await R.w.tick(); assert.equal(R.calls.length, 0, s); }
		R.units['job.service'] = 'failed'; await R.w.tick();
		assert.equal(R.calls.length, 1); assert.match(R.calls[0].text, /job\.service ended \(failed\)/);
		// a unit never seen live is not ended straight away (it may not exist yet), only after the grace period
		await R.w.create(CHAT, { message: 'n', unit: 'nope.service' }); await R.w.tick(); assert.equal(R.calls.length, 1);
		R.t += 91_000; await R.w.tick(); assert.equal(R.calls.length, 2);
		// systemd-run --on-active: the service is inactive until its timer fires, the timer is active
		R.units['build-deploy-1'] = 'inactive'; R.units['build-deploy-1.timer'] = 'active';
		const d = await R.w.create(CHAT, { message: 'd', unit: 'build-deploy-1' }); await R.w.tick(); assert.equal(R.calls.length, 2);
		R.units['build-deploy-1.timer'] = 'inactive'; await R.w.tick(); assert.equal(R.calls.length, 3); assert.equal(R.w.get(d.id).state, 'fired');
		// systemctl gave no answer: no decision
		R.w.sh = async () => ({ code: 1, stdout: '', error: 'timeout' });
		await R.w.create(CHAT, { message: 'q', unit: 'x.service' }); await R.w.tick(); assert.equal(R.calls.length, 3);
	} finally { R.done(); }
});

test('path trigger: appears (default), is gone, changes; a slow NAS answer decides nothing', async () => {
	const R = rig();
	try {
		const p = '/tmp/a.txt';
		await R.w.create(CHAT, { message: 'appear', path: p });
		await R.w.tick(); assert.equal(R.calls.length, 0);
		R.files[p] = { size: 1, mtimeMs: 5 }; await R.w.tick(); assert.equal(R.calls.length, 1); assert.match(R.calls[0].text, /\/tmp\/a\.txt exists/);
		await R.w.create(CHAT, { message: 'gone', path: p, exists: false });
		await R.w.tick(); assert.equal(R.calls.length, 1);
		delete R.files[p]; await R.w.tick(); assert.equal(R.calls.length, 2); assert.match(R.calls[1].text, /is gone/);
		R.files[p] = { size: 1, mtimeMs: 5 };
		await R.w.create(CHAT, { message: 'chg', path: '~/notes.txt', changed: true }); // ~ expands against home
		assert.equal(R.w.waiting()[0].when.path, '/home/x/notes.txt');
		R.files['/home/x/notes.txt'] = { size: 10, mtimeMs: 100 };
		await R.w.tick(); assert.equal(R.calls.length, 3, 'the file appearing after the base (none) counts as a change'); assert.match(R.calls[2].text, /notes\.txt changed/);
		const R3 = rig(); try {
			R3.files['/tmp/b'] = { size: 1, mtimeMs: 1 };
			await R3.w.create(CHAT, { message: 'chg', path: '/tmp/b', changed: true });
			await R3.w.tick(); assert.equal(R3.calls.length, 0);
			R3.files['/tmp/b'] = { size: 1, mtimeMs: 2 }; await R3.w.tick(); assert.equal(R3.calls.length, 1); assert.match(R3.calls[0].text, /changed/);
			R3.stat = async () => undefined; R3.w.stat = R3.stat;
			await R3.w.create(CHAT, { message: 'slow', path: '/mnt/x/y' }); await R3.w.tick(); assert.equal(R3.calls.length, 1);
		} finally { R3.done(); }
	} finally { R.done(); }
});

test('path hooks are checked one at a time, so the probe cap (2 in flight) never starves the later ones: four hooks, the last two met, fire in the first round', async () => {
	const R = rig();
	try {
		let inflight = 0, peak = 0;
		R.stat = async (p) => { if (inflight >= 2) return undefined; inflight++; peak = Math.max(peak, inflight); await new Promise((r) => setTimeout(r, 15)); inflight--; return p in R.files ? R.files[p] : null; };
		R.w.stat = R.stat;
		R.files['/tmp/p3'] = { size: 1, mtimeMs: 1 }; R.files['/tmp/p4'] = { size: 1, mtimeMs: 1 };
		for (const n of [1, 2, 3, 4]) await R.w.create(CHAT, { message: `m${n}`, path: `/tmp/p${n}` });
		R.calls.length = 0; peak = 0;
		await R.w.tick();
		assert.equal(peak, 1, 'never two checks at once');
		assert.deepEqual(R.calls.map((c) => c.text.match(/m(\d)/)?.[1]).sort(), ['3', '4']);
	} finally { R.done(); }
});

test('after_restart: waits for the NEXT start, reports the live commit, matching or not, across a reload from the saved file', async () => {
	const R = rig();
	try {
		await R.w.start(); // this boot: nothing waiting
		const a = await R.w.create(CHAT, { message: 'check live', after_restart: true, commit: 'abc1234def' });
		const b = await R.w.create(CHAT, { message: 'other', after_restart: true, commit: '9999999' });
		const c = await R.w.create(CHAT, { message: 'any', after_restart: true });
		assert.match(a.label, /after the next restart \(commit abc1234de\)/);
		await R.w.start(); assert.equal(R.calls.length, 0, 'made in this process: waits for the next one');
		const w2 = R.make(); // build restarted: a new process reads the saved file
		assert.equal(w2.waiting().length, 3);
		await w2.start();
		assert.equal(R.calls.length, 3);
		const by = (id) => R.calls.find((x) => x.text.includes(`Wake-up ${id}`));
		assert.match(by(a.id).text, /live commit abc1234de matches the abc1234de you waited for/);
		assert.match(by(b.id).text, /the live commit is abc1234de, NOT the 9999999 you waited for/);
		assert.match(by(c.id).text, /build restarted; live commit abc1234de/);
		assert.equal(w2.waiting().length, 0);
	} finally { R.done(); }
});

test('after_restart: a boot-time chat lookup that fails is retried and still fires the restart reason; deploy hooks get a 10 min unit grace', async () => {
	const R = rig();
	try {
		await R.w.start();
		const a = await R.w.create(CHAT, { message: 'check live', after_restart: true, commit: 'abc1234def' });
		const w2 = R.make();
		const view = R.chat.view; R.chat.view = async () => { throw new Error('nas stalled'); };
		await w2.start(); // the lookup fails: the hook keeps waiting with retryAt set
		assert.equal(R.calls.length, 0); assert.equal(w2.get(a.id).state, 'waiting'); assert.ok(w2.get(a.id).retryAt > R.t);
		assert.equal(Math.min(...w2.waiting().map((x) => w2.due(x))), w2.get(a.id).retryAt); // the timer is armed for the retry, not the deadline
		R.chat.view = view; R.t += 60_000; await w2.tick();
		assert.equal(R.calls.length, 1); assert.match(R.calls[0].text, /live commit abc1234de matches/); assert.equal(w2.get(a.id).state, 'fired');
		// a deploy's hook on a unit that has not appeared: not ended at 91 s (a plain hook is), ended after 10 min
		R.units['plain.service'] = 'inactive';
		const p = await R.w.create(CHAT, { message: 'p', unit: 'plain.service' }, { by: 'tool' });
		const d = await R.w.create(CHAT, { message: 'd', unit: 'plain.service' }, { by: 'deploy' });
		R.t += 91_000; await R.w.tick();
		assert.equal(R.w.get(p.id).state, 'fired'); assert.equal(R.w.get(d.id).state, 'waiting');
		R.t += 520_000; await R.w.tick(); assert.equal(R.w.get(d.id).state, 'fired');
	} finally { R.done(); }
});

test('pollSoon: its 1 s timeout does not poll after stop()', async () => {
	const R = rig();
	try {
		let polls = 0; R.w.tickPoll = async () => { polls++; };
		R.w.timers = true; R.w.started = true;
		R.w.pollSoon(); R.w.stop();
		await new Promise((r) => setTimeout(r, 1200));
		assert.equal(polls, 0);
		R.w.timers = true; R.w.pollSoon(); await new Promise((r) => setTimeout(r, 1200)); assert.equal(polls, 1, 'still polls when running');
		R.w.stop();
	} finally { R.done(); }
});

test('late at boot: a time that passed while build was down fires with the late note', async () => {
	const R = rig();
	try {
		await R.w.create(CHAT, { message: 'm', in_s: 600 });
		await R.w.create(CHAT, { message: 'n', unit: 'x.service', deadline_s: 900 });
		R.t += 2 * 3600_000; // down for two hours
		const w2 = R.make(); await w2.start();
		assert.equal(R.calls.length, 2);
		for (const c of R.calls) assert.match(c.text, /\(late: build was down\)\]/);
	} finally { R.done(); }
});

test('cancel, fire now with a note, and what they refuse', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'a', in_s: 600 }), b = await R.w.create(CHAT, { message: 'b', in_s: 600 });
		R.w.cancel(CHAT, a.id); assert.equal(R.w.get(a.id).state, 'cancelled');
		R.t += 700_000; await R.w.tick(); assert.equal(R.calls.length, 1, 'only b');
		await bad(Promise.resolve().then(() => R.w.cancel(CHAT, a.id)), 409);
		await bad(Promise.resolve().then(() => R.w.cancel('other-chat', b.id)), 404);
		const c = await R.w.create(CHAT, { message: 'c', in_s: 600 });
		await R.w.fireNow(CHAT, c.id, 'the deploy ended: exit 1');
		assert.match(R.calls[1].text, /^\[Wake-up [0-9a-f]{8} from build: the deploy ended: exit 1\]\nc$/);
		await bad(R.w.fireNow(CHAT, c.id, ''), 409);
		const d = await R.w.create(CHAT, { message: 'd', in_s: 600 }), e = await R.w.create(CHAT, { message: 'e', in_s: 600 });
		assert.equal(R.w.cancelAll(CHAT).length, 2); assert.equal(R.w.count(CHAT), 0);
	} finally { R.done(); }
});

test('fire once: a post that throws is retried with backoff, marked as a possible repeat, then given up with a notice', async () => {
	const R = rig(); const err = console.error; console.error = () => {};
	const notices = []; R.chat.notice = (sid, kind, info) => notices.push({ sid, kind, ...info });
	try {
		const a = await R.w.create(CHAT, { message: 'm', in_s: 600 });
		R.t += 601_000;
		R.chat.message = async (v, o) => { // the state was saved as fired before delivery
			const saved = JSON.parse(readFileSync(path.join(R.dir, 'wakes.json'), 'utf8')).wakes[0];
			assert.equal(saved.state, 'fired'); R.calls.push(o); throw new Error('crash');
		};
		await R.w.tick();
		assert.equal(R.calls.length, 1); assert.doesNotMatch(R.calls[0].text, /may repeat/);
		const w = R.w.get(a.id);
		assert.match(w.deliverError, /crash/); assert.equal(w.deliverTries, 1); assert.equal(w.redeliverAt, R.t + DELIVER_BACKOFF_MS[0]);
		await R.w.tick(); assert.equal(R.calls.length, 1, 'not before its backoff');
		for (let i = 1; i < DELIVER_TRIES; i++) { R.t = w.redeliverAt; await R.w.tick(); assert.equal(R.calls.length, i + 1); assert.match(R.calls[i].text, new RegExp(`^\\[Wake-up ${a.id} from build: .*may repeat`)); }
		assert.equal(w.deliverFailed, true); assert.equal(w.redeliverAt, undefined);
		assert.equal(notices.length, 1); assert.equal(notices[0].sid, CHAT); assert.equal(notices[0].kind, 'failed'); assert.match(notices[0].text, /could not be delivered/);
		// given up: neither a later tick nor a restart sends it again, and the trigger never fires a second time
		R.t += 99_999_000; await R.w.tick(); const w2 = R.make(); await w2.start(); await w2.tick();
		assert.equal(R.calls.length, DELIVER_TRIES); assert.equal(w2.get(a.id).state, 'fired');
	} finally { console.error = err; R.done(); }
});

test('a failed post outside the time timer (fire now, a poll trigger) still arms its retry', async () => {
	const R = rig({ timers: true }); const err = console.error; console.error = () => {}; R.crash = true;
	try {
		R.w.started = true;
		const a = await R.w.create(CHAT, { message: 'm', unit: 'x.service' });
		await R.w.fireNow(CHAT, a.id, 'now');
		assert.ok(R.w.get(a.id).redeliverAt); assert.ok(R.w.timer, 'the retry has a timer');
	} finally { R.w.stop(); console.error = err; R.done(); }
});

test('a retry that works: delivered once, nothing more', async () => {
	const R = rig(); const err = console.error; console.error = () => {};
	try {
		const a = await R.w.create(CHAT, { message: 'm', in_s: 600 }); R.t += 601_000;
		R.crash = true; await R.w.tick(); R.crash = false;
		R.t += DELIVER_BACKOFF_MS[0]; await R.w.tick();
		assert.equal(R.calls.length, 2); assert.equal(R.w.get(a.id).delivered, true); assert.equal(R.w.get(a.id).redeliverAt, undefined);
		R.t += 3600_000; await R.w.tick(); const w2 = R.make(); await w2.start(); await w2.tick(); assert.equal(R.calls.length, 2);
	} finally { console.error = err; R.done(); }
});

test('a restart between firing and delivering: delivered once at the next boot as a possible repeat, never twice', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'deploy result', in_s: 600 }); R.t += 601_000;
		assert.ok(await R.w.claim(R.w.get(a.id), 'the 10 min you set have passed')); // saved as fired; the process dies before the post
		R.t += 60_000;
		const w2 = R.make(); await w2.start();
		assert.equal(R.calls.length, 1); assert.match(R.calls[0].text, new RegExp(`^\\[Wake-up ${a.id} from build: the 10 min you set have passed \\(sent again .*may repeat.*\\)\\]\\ndeploy result$`));
		assert.ok(WAKE_HEAD.test(R.calls[0].text)); assert.equal(w2.get(a.id).delivered, true); assert.ok(w2.get(a.id).redelivered);
		const w3 = R.make(); await w3.start(); await w3.tick(); assert.equal(R.calls.length, 1, 'never twice');
	} finally { R.done(); }
});

test('boot redelivery is at most once, even when that boot dies mid-post too', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'm', in_s: 600 }); R.t += 601_000; await R.w.claim(R.w.get(a.id), 'r');
		R.chat.message = () => new Promise(() => {}); // the second boot hangs in the post and dies
		const w2 = R.make(); w2.start(); for (let i = 0; i < 50 && !JSON.parse(readFileSync(path.join(R.dir, 'wakes.json'), 'utf8')).wakes[0].redelivered; i++) await new Promise((r) => setTimeout(r, 5));
		R.chat.message = async (v, o) => { R.calls.push(o); return { queued: false }; };
		const w3 = R.make(); await w3.start(); assert.equal(R.calls.length, 0);
	} finally { R.done(); }
});

test('boot redelivery skips a message already in the chat, an old one, and a chat that was gone', async () => {
	const R = rig();
	try {
		const q = await R.w.create(CHAT, { message: 'queued', in_s: 600 }), t = await R.w.create(CHAT, { message: 'in transcript', in_s: 600 });
		const old = await R.w.create(CHAT, { message: 'old', in_s: 600 }), gone = await R.w.create('99999999-9999-9999-9999-999999999999', { message: 'gone', in_s: 600 });
		R.gone.add('99999999-9999-9999-9999-999999999999');
		R.t += 601_000;
		await R.w.claim(R.w.get(old.id), 'r'); R.t += REDELIVER_MS + 60_000; // fired more than REDELIVER_MS ago
		const jq = await R.w.claim(R.w.get(q.id), 'r'), jt = await R.w.claim(R.w.get(t.id), 'r'); await R.w.claim(R.w.get(gone.id), 'r');
		R.chat.view = async (id) => (R.gone.has(id) ? null : { id, queued: [{ text: jq.text, reason: 'restart' }], events: [{ t: 'user', text: jt.text }] });
		const w2 = R.make(); await w2.start(); await w2.tick();
		assert.equal(R.calls.length, 0);
		assert.equal(w2.get(q.id).delivered, true); assert.equal(w2.get(t.id).delivered, true);
		assert.ok(!w2.get(old.id).delivered); assert.equal(w2.get(gone.id).noChat, true);
	} finally { R.done(); }
});

test('a deleted or archived chat: fired as "chat gone", nothing delivered', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'm', in_s: 600 }); R.gone.add(CHAT);
		const other = '44444444-4444-4444-4444-444444444444'; const b = await R.w.create(other, { message: 'm', in_s: 600 }); R.archived.add(other);
		R.t += 601_000; await R.w.tick();
		assert.equal(R.calls.length, 0);
		for (const x of [a, b]) { assert.equal(R.w.get(x.id).state, 'fired'); assert.equal(R.w.get(x.id).reason, 'chat gone'); }
	} finally { R.done(); }
});

test('status: labels and due times; counts only what waits', async () => {
	const R = rig();
	try {
		await R.w.create(CHAT, { message: 'm', after_restart: true });
		await R.w.create(CHAT, { message: 'm', unit: 'build-deploy-12' });
		await R.w.create(CHAT, { message: 'm', path: '/tmp/x' });
		await R.w.create(CHAT, { message: 'm', in_s: 1800 });
		const st = R.w.forChat(CHAT);
		assert.deepEqual(st.map((s) => s.label), ['after the next restart', 'when build-deploy-12 ends', 'when /tmp/x appears', 'in 30 min']);
		assert.equal(st[3].due, R.t + 1800_000); assert.equal(st[0].due, R.t + 86400_000);
		assert.equal(R.w.count(CHAT), 4); assert.equal(R.w.count('nobody'), 0);
	} finally { R.done(); }
});

test('the 7-day prune: fired and cancelled hooks go after a week, waiting ones stay', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'a', in_s: 60 }), b = await R.w.create(CHAT, { message: 'b', in_s: 60 }), c = await R.w.create(CHAT, { message: 'c', in_s: 7 * 86400, deadline_s: 7 * 86400 });
		R.w.cancel(CHAT, a.id); await R.w.fireNow(CHAT, b.id, 'x');
		R.t += KEEP_MS - 1000; R.w.prune(); assert.equal(R.w.data.wakes.length, 3);
		R.t += 2000; R.w.prune(); assert.deepEqual(R.w.data.wakes.map((w) => w.id), [c.id]);
		assert.deepEqual(JSON.parse(readFileSync(path.join(R.dir, 'wakes.json'), 'utf8')).wakes.map((w) => w.id), [c.id]);
	} finally { R.done(); }
});

test('the tools: wake_me sets it on this chat; cancel_wake and list_wakes', async () => {
	const R = rig();
	try {
		const live = { view: { id: CHAT }, mgr: { wakes: R.w } };
		const t = Object.fromEntries(wakeTools(live).map((x) => [x.name, x]));
		const txt = (r) => r.content[0].text;
		const r = await t.wake_me.handler({ message: 'back', in_s: 120 }, {});
		assert.match(txt(r), /Wake-up [0-9a-f]{8} set: in 2 min .*End your turn now/);
		assert.match(txt(await t.list_wakes.handler({}, {})), /in 2 min/);
		const bad1 = await t.wake_me.handler({ message: 'x' }, {}); assert.equal(bad1.isError, true);
		assert.match(txt(await t.cancel_wake.handler({ all: true }, {})), /Cancelled 1/);
		assert.match(txt(await t.list_wakes.handler({}, {})), /No wake-ups/);
	} finally { R.done(); }
});

// ---- through the real ChatManager.message(): after the running turn, held during a restart; busy()/canSleep() unaffected ----
function mgrRig() {
	const mgr = Object.create(ChatManager.prototype);
	const metas = {}; mgr.store = { session: (id) => metas[id], upsertSession: (id, p) => { metas[id] = { ...(metas[id] || {}), ...p }; } };
	mgr.pingFeed = () => {}; mgr.dataDir = '/nonexistent'; mgr.views = new Map(); mgr.restartHold = true;
	mgr.delivered = []; mgr.deliver = async (v, item) => { mgr.delivered.push(item); };
	const v = { id: CHAT, live: null, starting: false, queued: [], emit() {}, pushStatus() {}, saveQueue() {}, heldAsks: () => [], status: () => ({ title: 't' }) };
	mgr.views.set(CHAT, v);
	return { mgr, v };
}
test('delivery: a working chat gets it after the running turn, an idle one at once', async () => {
	const R = rig(); const { mgr, v } = mgrRig();
	try {
		R.chat = { views: mgr.views, store: mgr.store, view: async () => v, message: (vv, o) => mgr.message(vv, o) }; R.w = R.make();
		await R.w.create(CHAT, { message: 'later', in_s: 60 });
		v.live = { working: true, pending: new Map(), bgTasks: [], tasks: new Map() };
		R.t += 61_000; await R.w.tick();
		assert.equal(mgr.delivered.length, 0, 'not into the running turn'); assert.equal(v.queued.length, 1); assert.equal(v.queued[0].reason, 'after');
		assert.match(v.queued[0].text, /^\[Wake-up /);
		v.queued.length = 0; v.live = null;
		await R.w.create(CHAT, { message: 'idle', in_s: 60 }); R.t += 61_000; await R.w.tick();
		assert.equal(mgr.delivered.length, 1); assert.match(mgr.delivered[0].text, /\nidle$/);
	} finally { R.done(); }
});
test('delivery: during a pending restart it waits as a held chip', async () => {
	const R = rig(); const { mgr, v } = mgrRig();
	try {
		mgr.restart = { until: Date.now() + 600_000, from: 'someone' };
		R.chat = { views: mgr.views, store: mgr.store, view: async () => v, message: (vv, o) => mgr.message(vv, o) }; R.w = R.make();
		await R.w.create(CHAT, { message: 'after the deploy', after_restart: true }); const w2 = R.make(); await w2.start();
		assert.equal(mgr.delivered.length, 0); assert.equal(v.queued.length, 1); assert.equal(v.queued[0].reason, 'restart');
	} finally { R.done(); }
});
test('waiting hooks do not make a chat busy: busy() and canSleep() ignore them', async () => {
	const R = rig(); const { mgr, v } = mgrRig();
	try {
		mgr.wakes = R.w;
		const live = Object.create(Live.prototype); Object.assign(live, { working: false, pending: new Map(), bgTasks: [], tasks: new Map(), view: v, lastActivity: 0 });
		v.live = live;
		const before = { busy: mgr.busy(), sleep: live.canSleep(Date.now() + 1e9) };
		await R.w.create(CHAT, { message: 'm', after_restart: true }); await R.w.create(CHAT, { message: 'm', unit: 'x.service' });
		assert.equal(R.w.count(CHAT), 2);
		assert.deepEqual(mgr.busy(), before.busy); assert.deepEqual(mgr.busy(), []);
		assert.equal(live.canSleep(Date.now() + 1e9), true); assert.equal(before.sleep, true);
	} finally { R.done(); }
});

test('deadline: a long time trigger is not undercut; a deadline before the trigger is refused', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'm', in_s: 3 * 86400 });
		assert.equal(R.w.get(a.id).deadline, R.t + 3 * 86400_000 + 3600_000);
		R.t += 86400_000 + 1000; await R.w.tick(); assert.equal(R.calls.length, 0, 'not timed out after 24 h');
		R.t += 2 * 86400_000; await R.w.tick(); assert.equal(R.calls.length, 1); assert.match(R.calls[0].text, /3 days you set have passed/);
		const at = await R.w.create(CHAT, { message: 'm', at: R.t + 2 * 86400_000 });
		assert.equal(at.deadline, R.t + 2 * 86400_000 + 3600_000);
		const max = await R.w.create(CHAT, { message: 'm', in_s: 7 * 86400 }); // trigger + 1 h is capped at 7 days
		assert.equal(max.deadline, R.t + 7 * 86400_000);
		const near = await R.w.create(CHAT, { message: 'm', in_s: 60 }); // a near time keeps the usual 24 h backstop
		assert.equal(near.deadline, R.t + 86400_000);
		await assert.rejects(R.w.create(CHAT, { message: 'm', in_s: 3600, deadline_s: 600 }), (e) => e.status === 400 && /before the time trigger/.test(e.message));
		await assert.rejects(R.w.create(CHAT, { message: 'm', at: R.t + 7200_000, deadline_s: 3600 }), (e) => e.status === 400 && /before the time trigger/.test(e.message));
		const eq = await R.w.create(CHAT, { message: 'm', in_s: 3600, deadline_s: 3600 }); // equal is fine
		assert.equal(eq.deadline, R.t + 3600_000);
		const unit = await R.w.create(CHAT, { message: 'm', unit: 'u.service', deadline_s: 600 }); // no time trigger: any deadline
		assert.equal(unit.deadline, R.t + 600_000);
	} finally { R.done(); }
});

test('a hand-edited wakes.json: invalid entries are dropped at load with a log line, and an invalid date cannot make status throw', async () => {
	const R = rig();
	const logs = []; const err = console.error; console.error = (...a) => logs.push(a.join(' '));
	try {
		const ok = await R.w.create(CHAT, { message: 'keep', in_s: 600 });
		const data = JSON.parse(readFileSync(path.join(R.dir, 'wakes.json'), 'utf8'));
		const base = data.wakes[0];
		data.wakes.push({ ...base, id: 'bad00001', when: { ...base.when, at: 'tomorrow' } }, { ...base, id: 'bad00002', deadline: null }, { ...base, id: 'bad00003', created: 'x' },
			{ ...base, id: 'bad00004', state: 'weird' }, { ...base, id: 'bad00005', when: null }, null, 'junk', { ...base, id: 'bad00006', chat: 7 });
		writeFileSync(path.join(R.dir, 'wakes.json'), JSON.stringify(data));
		const w2 = R.make();
		assert.deepEqual(w2.data.wakes.map((w) => w.id), [ok.id]);
		assert.equal(logs.filter((l) => /dropping wake/.test(l)).length, 8);
		assert.equal(JSON.parse(readFileSync(path.join(R.dir, 'wakes.json'), 'utf8')).wakes.length, 1, 'the cleaned list is saved');
		// the guard itself, for an entry that got in some other way
		const w = w2.data.wakes[0]; w.when.at = NaN; w.deadline = NaN;
		assert.doesNotThrow(() => { w2.forChat(CHAT); w2.info(w); w2.label(w); });
		assert.match(w2.label(w), /at \?/);
	} finally { console.error = err; R.done(); }
});

test('an unreachable chat: a view() that fails or is cold keeps the hook waiting and retries; only a really gone chat is dropped', async () => {
	const R = rig();
	const err = console.error; console.error = () => {};
	try {
		const a = await R.w.create(CHAT, { message: 'm', in_s: 600 });
		let fails = 2; R.chat.view = async (id) => { if (fails-- > 0) throw new Error('session list failed'); return { id }; };
		R.t += 601_000; await R.w.tick();
		assert.equal(R.w.get(a.id).state, 'waiting'); assert.equal(R.calls.length, 0); assert.equal(R.w.get(a.id).tries, 1);
		await R.w.tick(); assert.equal(R.w.get(a.id).state, 'waiting', 'not tried again before the retry delay');
		R.t += 16_000; await R.w.tick(); assert.equal(R.w.get(a.id).state, 'waiting'); assert.equal(R.w.get(a.id).tries, 2);
		R.t += 16_000; await R.w.tick();
		assert.equal(R.w.get(a.id).state, 'fired'); assert.equal(R.calls.length, 1); assert.match(R.calls[0].text, /the 10 min you set/);
		// a null view for a chat the store or the disk still knows (cold right after boot) is not "gone"
		const b = await R.w.create(CHAT, { message: 'm', in_s: 600 });
		R.chat.view = async () => null; R.chat.store.session = () => ({ cwd: '/x' });
		R.t += 601_000; await R.w.tick(); assert.equal(R.w.get(b.id).state, 'waiting');
		R.chat.store.session = () => undefined; R.chat.hasTranscript = () => true;
		R.t += 16_000; await R.w.tick(); assert.equal(R.w.get(b.id).state, 'waiting');
		// really gone: no entry, no transcript
		R.chat.hasTranscript = () => false;
		R.t += 16_000; await R.w.tick(); assert.equal(R.w.get(b.id).state, 'fired'); assert.equal(R.w.get(b.id).reason, 'chat gone');
		// a cap: after MAX_TRIES it fires as "could not reach the chat"
		const c = await R.w.create(CHAT, { message: 'm', in_s: 600 });
		R.chat.view = async () => { throw new Error('down'); };
		R.t += 601_000;
		for (let i = 0; i < 25 && R.w.get(c.id).state === 'waiting'; i++) { await R.w.tick(); R.t += 16_000; }
		assert.equal(R.w.get(c.id).state, 'fired'); assert.equal(R.w.get(c.id).reason, 'could not reach the chat'); assert.equal(R.w.get(c.id).tries, MAX_TRIES);
		// fire now on an unreachable chat is a 503 and the hook still waits
		const d = await R.w.create(CHAT, { message: 'm', in_s: 600 });
		await assert.rejects(R.w.fireNow(CHAT, d.id), (e) => e.status === 503); assert.equal(R.w.get(d.id).state, 'waiting');
	} finally { console.error = err; R.done(); }
});

test('a stuck poll or a slow delivery does not hold up another hook\'s time trigger', async () => {
	const R = rig({ checkMs: 1500, lookupMs: 80 }); // the stuck stat's own timeout well above the 500 ms bounds below: waiting for it would show
	const err = console.error; console.error = () => {};
	try {
		const OTHER = '55555555-5555-5555-5555-555555555555';
		R.stat = async () => new Promise(() => {}); // a stat that never answers
		R.w = R.make();
		const stuck = await R.w.create(CHAT, { message: 'p', path: '/tmp/never' });
		const timed = await R.w.create(OTHER, { message: 't', in_s: 60 });
		R.t += 61_000;
		const poll = R.w.tickPoll(); // hangs on the stat until its own timeout
		const t0 = Date.now(); await R.w.tickTime(); // does not wait for it (500 ms: CI slack, 2026-12-23; waiting would take the 1.5 s check timeout)
		assert.ok(Date.now() - t0 < 500, `time round took ${Date.now() - t0} ms`);
		assert.equal(R.w.get(timed.id).state, 'fired'); assert.equal(R.calls.length, 1); assert.equal(R.calls[0].id, OTHER);
		await poll; assert.equal(R.w.get(stuck.id).state, 'waiting', 'a check that timed out is "not met this round"');
		const t1 = Date.now(); await R.w.tick(); assert.ok(Date.now() - t1 < 3000, "bounded by the 1.5 s check timeout");
		// a slow chat.message() does not hold the next round's time triggers
		let release; const gate = new Promise((r) => { release = r; });
		R.chat.message = async (v, o) => { R.calls.push({ id: v.id, ...o }); if (v.id === OTHER) await gate; return {}; };
		const a = await R.w.create(OTHER, { message: 'slow', in_s: 60 }), b = await R.w.create(CHAT, { message: 'quick', in_s: 60 });
		R.t += 61_000;
		const slow = R.w.tickTime(); // claims both, then waits on the first delivery
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(R.w.get(a.id).state, 'fired'); assert.equal(R.w.get(b.id).state, 'fired');
		const c = await R.w.create(CHAT, { message: 'later', in_s: 60 }); R.t += 61_000;
		const t2 = Date.now(); await R.w.tickTime(); assert.ok(Date.now() - t2 < 500, 'a due hook fires while a delivery is still in flight');
		assert.equal(R.w.get(c.id).state, 'fired'); assert.ok(R.calls.some((x) => x.text.endsWith('later')));
		release(); await slow;
		// a chat lookup that hangs is "could not reach", not a stuck round
		R.chat.view = () => new Promise(() => {});
		const d = await R.w.create(CHAT, { message: 'h', in_s: 60 }); R.t += 61_000;
		await R.w.tickTime(); assert.equal(R.w.get(d.id).state, 'waiting'); assert.equal(R.w.get(d.id).tries, 1);
	} finally { console.error = err; R.done(); }
});

// ---- stats: always through nas.mjs's probe; create() never waits without a limit ----
test('defaultStat answers through the probe: a file, a missing path, and a path that cannot be told', async () => {
	const { defaultStat } = await import('../lib/wakes.mjs');
	const { probeStats } = await import('../lib/nas.mjs');
	const R = rig();
	try {
		const f = path.join(R.dir, 'f.txt'); writeFileSync(f, 'abc');
		const st = await defaultStat(f); assert.equal(st.size, 3); assert.equal(typeof st.mtimeMs, 'number');
		assert.equal(await defaultStat(path.join(R.dir, 'nope')), null);
		assert.equal(await defaultStat(path.join(f, 'x')), null); // ENOTDIR
		const [a, b] = await Promise.all([defaultStat(f), defaultStat(f)]); assert.deepEqual(a, b);
		assert.equal(probeStats().active, 0, 'nothing left in flight');
	} finally { R.done(); }
});
test('create() with changed: true does not wait on a stat that never answers', async () => {
	const R = rig({ checkMs: 50 }); R.stat = () => new Promise(() => {}); R.w = R.make();
	try {
		const t0 = Date.now(); const r = await R.w.create(CHAT, { message: 'm', path: '/mnt/hung/x', changed: true });
		assert.ok(Date.now() - t0 < 2000); assert.equal(r.wake.when.mode, 'changed'); assert.ok(!('base' in r.wake.when), 'the first poll takes the "before"');
	} finally { R.done(); }
});

// ---- a hand-edited wakes.json with wrongly typed trigger fields; start() survives one hook that cannot fire ----
test('invalid(): wrongly typed commit, unit, path, in_s, message and mode are dropped at load', async () => {
	const R = rig(); const err = console.error; console.error = () => {};
	try {
		const ok = await R.w.create(CHAT, { message: 'keep', in_s: 600 });
		const data = JSON.parse(readFileSync(path.join(R.dir, 'wakes.json'), 'utf8')), base = data.wakes[0];
		const mk = (id, when, extra = {}) => ({ ...base, id, when: { ...base.when, ...when }, ...extra });
		data.wakes.push(mk('bad10001', { commit: 12345 }), mk('bad10002', { unit: ['x'] }), mk('bad10003', { path: 7 }), mk('bad10004', { in_s: '60' }),
			mk('bad10005', {}, { message: null }), mk('bad10006', { mode: 'sideways' }), mk('bad10007', { after_restart: 'yes' }), mk('bad10008', {}, { retryAt: 'soon' }));
		writeFileSync(path.join(R.dir, 'wakes.json'), JSON.stringify(data));
		assert.deepEqual(R.make().data.wakes.map((w) => w.id), [ok.id]);
	} finally { console.error = err; R.done(); }
});
test('start(): one hook that throws on firing does not stop the others, and the timers still start', async () => {
	const R = rig(); const err = console.error; console.error = () => {};
	try {
		const a = await R.w.create(CHAT, { message: 'a', after_restart: true }), b = await R.w.create(CHAT, { message: 'b', after_restart: true });
		const w2 = R.make(); let rearmed = 0, polled = 0; const fire = w2.fire.bind(w2);
		w2.fire = async (w, ...r) => { if (w.id === a.id) throw new Error('boom'); return fire(w, ...r); };
		w2.rearm = () => { rearmed++; }; w2.pollSoon = () => { polled++; }; w2.timers = true;
		await w2.start();
		assert.equal(w2.get(b.id).state, 'fired'); assert.equal(w2.get(a.id).state, 'waiting'); assert.ok(rearmed >= 1 && polled === 1);
	} finally { console.error = err; R.done(); }
});

test('count() keeps a hook pending until its message has been handed to the chat', async () => {
	const R = rig(); let release; const gate = new Promise((r) => { release = r; });
	R.chat.message = async (v, o) => { R.calls.push({ id: v.id, ...o }); await gate; return { queued: false }; };
	R.w = R.make();
	try {
		await R.w.create(CHAT, { message: 'm', in_s: 60 }); assert.equal(R.w.count(CHAT), 1);
		R.t += 61_000; const ticking = R.w.tick();
		for (let i = 0; i < 50 && !R.calls.length; i++) await new Promise((r) => setTimeout(r, 5));
		assert.equal(R.w.waiting(CHAT).length, 0, 'no longer waiting'); assert.equal(R.w.count(CHAT), 1, 'but still counted while delivering'); assert.equal(R.w.count('other'), 0);
		release(); await ticking; assert.equal(R.w.count(CHAT), 0);
	} finally { release(); R.done(); }
});
test('count() keeps a hook whose post failed while it is retried, and stops once it is given up', async () => {
	const R = rig(); const err = console.error; console.error = () => {}; R.crash = true;
	try {
		await R.w.create(CHAT, { message: 'm', in_s: 60 }); R.t += 61_000; await R.w.tick(); assert.equal(R.w.count(CHAT), 1); assert.equal(R.w.count('other'), 0);
		for (let i = 1; i < DELIVER_TRIES; i++) { R.t += 3600_000; await R.w.tick(); }
		assert.equal(R.w.count(CHAT), 0);
	} finally { console.error = err; R.done(); }
});
