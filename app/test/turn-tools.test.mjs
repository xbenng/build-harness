// update_plan's list (lib/turntools.mjs) and the pull request watcher (lib/pr-watch.mjs) against a fake GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextPlan, planResult } from '../lib/turntools.mjs';
import { PrWatch, parsePrUrl, checksOf, changeOf } from '../lib/pr-watch.mjs';

test('update_plan: a list replaces the plan, intro alone changes the line, advance completes the current item and starts the next', () => {
	let p = nextPlan(null, { intro: 'Fixing it', items: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }, { content: 'c', status: 'weird' }] });
	assert.deepEqual(p.items.map((x) => x.status), ['in_progress', 'pending', 'pending']);
	p = nextPlan(p, { advance: true });
	assert.deepEqual(p.items.map((x) => x.status), ['completed', 'in_progress', 'pending']);
	p = nextPlan(p, { intro: 'Almost there' }); assert.equal(p.intro, 'Almost there'); assert.equal(p.items.length, 3);
	p = nextPlan(nextPlan(p, { advance: true }), { advance: true });
	assert.deepEqual(p.items.map((x) => x.status), ['completed', 'completed', 'completed']);
	assert.match(planResult(p), /^Plan updated: 3 of 3 done\.\n<plan>\{.*\}<\/plan>$/);
	assert.deepEqual(JSON.parse(/<plan>(.*)<\/plan>/.exec(planResult(p))[1]), p);
});

test('pull request URLs, checks and what counts as a change', () => {
	assert.deepEqual(parsePrUrl('https://github.com/xbenng/build-harness/pull/1/files'), { owner: 'xbenng', repo: 'build-harness', number: 1, url: 'https://github.com/xbenng/build-harness/pull/1' });
	assert.equal(parsePrUrl('https://example.com/a/b/pull/1'), null);
	assert.equal(checksOf([]), null);
	assert.equal(checksOf([{ status: 'completed', conclusion: 'success' }, { status: 'in_progress' }]), 'running');
	assert.equal(checksOf([{ status: 'completed', conclusion: 'failure' }, { status: 'in_progress' }]), 'failing');
	assert.equal(checksOf([{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }]), 'passing');
	assert.equal(changeOf({ state: 'open', checks: 'running' }, { state: 'merged', checks: 'running' }), 'was merged');
	assert.equal(changeOf({ state: 'open', checks: 'running' }, { state: 'open', checks: 'failing' }), 'has failing checks');
	assert.equal(changeOf({ state: 'open', checks: null }, { state: 'open', checks: 'passing' }), null, 'checks appearing already green is not news');
	assert.equal(changeOf({ state: 'open', checks: 'failing' }, { state: 'open', checks: 'passing' }), 'checks passed');
});

test('watch_pr: the first read sets the chip; later changes push and tell the chat; an unchanged answer is reused by ETag; stop unlinks', async () => {
	const sessions = {}, pushes = [], notes = [], seen = [];
	const chat = {
		store: { data: { sessions }, session: (id) => sessions[id], upsertSession: (id, p) => { sessions[id] = { ...(sessions[id] || {}), ...p }; } },
		views: new Map(), view: async (id) => ({ id }), pingFeed: () => {},
		notifyNow: async (sid, o) => { pushes.push(o.title); return { sent: 1 }; },
		noteFollow: async (v, items, { text }) => { notes.push(text); },
	};
	let pr = { title: 'Remote machines', state: 'open', draft: false, merged_at: null, head: { sha: 'abc' } }, runs = [{ status: 'in_progress' }], etag = 0;
	const fetch = async (url, { headers }) => {
		seen.push([url.replace('https://api.github.com', ''), headers['if-none-match'] || '']);
		const body = /check-runs/.test(url) ? { check_runs: runs } : pr, tag = `"${JSON.stringify(body).length}-${etag}"`;
		if (headers['if-none-match'] === tag) return { ok: false, status: 304, headers: { get: () => tag } };
		return { ok: true, status: 200, headers: { get: (k) => (k === 'etag' ? tag : null) }, json: async () => body };
	};
	const w = new PrWatch({ chat, fetch, intervalMs: 3_600_000, log: () => {} });
	try {
		assert.match(await w.watch('c1', 'https://github.com/xbenng/build-harness/pull/1'), /Watching xbenng\/build-harness#1 \("Remote machines"\): open, checks running/);
		assert.deepEqual([sessions.c1.pr.state, sessions.c1.pr.checks, pushes.length], ['open', 'running', 0], 'the first read only sets the chip');
		await w.poll('c1');
		assert.ok(seen.slice(-2).every(([, inm]) => inm), 'nothing changed: asked with the ETags it had');
		runs = [{ status: 'completed', conclusion: 'failure' }]; await w.poll('c1');
		assert.deepEqual(pushes, ['PR #1 has failing checks']); assert.match(notes[0], /xbenng\/build-harness#1 \("Remote machines"\) has failing checks: https:\/\/github\.com\/xbenng\/build-harness\/pull\/1/);
		pr = { ...pr, state: 'closed', merged_at: '2026-12-19T12:00:00Z' }; await w.poll('c1');
		assert.equal(pushes[1], 'PR #1 was merged'); assert.equal(sessions.c1.pr.state, 'merged');
		assert.deepEqual(w.watching(), [], 'merged: no longer polled');
		assert.match(await w.unwatch('c1'), /Stopped/); assert.equal(sessions.c1.pr, null);
		await assert.rejects(w.watch('c2', 'not a url'), /GitHub pull request URL/);
	} finally { w.stop(); }
});
