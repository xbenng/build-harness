// The turn tools (lib/turntools.mjs: no update_plan since issue #99, the card is the chat's own task list) and the pull request watcher (lib/pr-watch.mjs) against a fake GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TURN_TOOLS } from '../lib/turntools.mjs';
import { PrWatch, parsePrUrl, checksOf, changeOf } from '../lib/pr-watch.mjs';

test('update_plan is gone: the checklist card comes from TodoWrite and the task tools (issue #99)', () => {
	assert.ok(!TURN_TOOLS.includes('mcp__build__update_plan')); assert.ok(TURN_TOOLS.includes('mcp__build__wrap_up'));
});

test('pull request URLs, checks and what counts as a change', () => {
	assert.deepEqual(parsePrUrl('https://github.com/acme/build-harness/pull/1/files'), { owner: 'acme', repo: 'build-harness', number: 1, url: 'https://github.com/acme/build-harness/pull/1' });
	assert.equal(parsePrUrl('https://example.com/a/b/pull/1'), null);
	assert.equal(checksOf([]), null);
	assert.equal(checksOf([{ status: 'completed', conclusion: 'success' }, { status: 'in_progress' }]), 'running');
	assert.equal(checksOf([{ status: 'completed', conclusion: 'failure' }, { status: 'in_progress' }]), 'failing');
	assert.equal(checksOf([{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }]), 'passing');
	// a rebase starts a second set and GitHub cancels the first: only each check's newest run counts
	const dup = (id, name, conclusion, status = 'completed') => ({ id, name, status, conclusion });
	assert.equal(checksOf([dup(1, 'unit', 'cancelled'), dup(2, 'unit', 'success'), dup(3, 'docker', 'cancelled'), dup(4, 'docker', null, 'in_progress')]), 'running');
	assert.equal(checksOf([dup(1, 'unit', 'cancelled'), dup(2, 'unit', 'success')]), 'passing');
	assert.equal(checksOf([dup(2, 'unit', 'success'), dup(5, 'unit', 'cancelled')]), 'failing', 'the newest run cancelled is still a failure');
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
		message: async (v, o) => { msgs.push(o); }, // an idle chat: a turn of its own
	};
	const msgs = [];
	let pr = { title: 'Remote machines', state: 'open', draft: false, merged_at: null, head: { sha: 'abc' } }, runs = [{ status: 'in_progress' }], etag = 0;
	const fetch = async (url, { headers }) => {
		seen.push([url.replace('https://api.github.com', ''), headers['if-none-match'] || '']);
		const body = /check-runs/.test(url) ? { check_runs: runs } : pr, tag = `"${JSON.stringify(body).length}-${etag}"`;
		if (headers['if-none-match'] === tag) return { ok: false, status: 304, headers: { get: () => tag } };
		return { ok: true, status: 200, headers: { get: (k) => (k === 'etag' ? tag : null) }, json: async () => body };
	};
	const w = new PrWatch({ chat, fetch, intervalMs: 3_600_000, log: () => {} });
	try {
		assert.match(await w.watch('c1', 'https://github.com/acme/build-harness/pull/1'), /Watching acme\/build-harness#1 \("Remote machines"\): open, checks running/);
		assert.deepEqual([sessions.c1.pr.state, sessions.c1.pr.checks, pushes.length], ['open', 'running', 0], 'the first read only sets the chip');
		await w.poll('c1');
		assert.ok(seen.slice(-2).every(([, inm]) => inm), 'nothing changed: asked with the ETags it had');
		runs = [{ status: 'completed', conclusion: 'failure' }]; await w.poll('c1');
		assert.deepEqual(pushes, ['PR #1 has failing checks']); assert.deepEqual(notes, [], 'an idle chat is not left to the next message');
		assert.deepEqual([msgs[0].when, msgs[0].system, msgs[0].src], ['after', true, 'follow']); assert.match(msgs[0].text, /acme\/build-harness#1 \("Remote machines"\) has failing checks: https:\/\/github\.com\/acme\/build-harness\/pull\/1/);
		chat.view = async (id) => ({ id, live: { working: true } }); // mid-turn: into that turn instead
		pr = { ...pr, state: 'closed', merged_at: '2026-12-19T12:00:00Z' }; await w.poll('c1');
		assert.equal(msgs.length, 1); assert.match(notes[0], /was merged/);
		assert.equal(pushes[1], 'PR #1 was merged'); assert.equal(sessions.c1.pr.state, 'merged');
		assert.deepEqual(w.watching(), [], 'merged: no longer polled');
		assert.match(await w.unwatch('c1'), /Stopped/); assert.equal(sessions.c1.pr, null);
		await assert.rejects(w.watch('c2', 'not a url'), /GitHub pull request URL/);
	} finally { w.stop(); }
});
