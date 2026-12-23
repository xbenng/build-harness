// lib/msg-delivery.mjs: what became of a message sent into a running turn, from the CLI's command_lifecycle frames and the
// turn's result. A stand-in process and view; no server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { trackMidTurn, onLifecycle, onResult, onClosed, holdInflight, inflightItems, requeue, strayInflight, dropRead, readAlready, readAfterAll } from '../lib/msg-delivery.mjs';

function setup() {
	const out = [];
	const live = { inflight: new Map(), view: { emit: (e) => out.push(e) } };
	const msg = (uuid) => { const ev = { t: 'user', uuid, text: uuid, midTurn: true }; trackMidTurn(live, ev); return ev; };
	return { live, out, msg };
}
const lc = (command_uuid, state) => ({ type: 'command_lifecycle', command_uuid, state });

test('waiting until the CLI folds it in at the next step, then seen; later frames change nothing', () => {
	const { live, out, msg } = setup();
	const a = msg('a');
	assert.equal(a.delivery, 'waiting'); // set before the user event is emitted, so the page draws it at once
	onLifecycle(live, lc('a', 'queued'));
	assert.deepEqual(out, []);
	onLifecycle(live, lc('a', 'started'));
	assert.equal(a.delivery, 'seen');
	assert.deepEqual(out, [{ t: 'delivery', uuid: 'a', state: 'seen' }]);
	onLifecycle(live, lc('a', 'completed'));
	onResult(live, { type: 'result', user_message_uuids: ['x', 'a'] });
	assert.equal(out.length, 1);
	assert.equal(live.inflight.size, 0);
});

test('the turn ends before its next step: sent after this reply, then seen when its own turn starts', () => {
	const { live, out, msg } = setup();
	const a = msg('a');
	onResult(live, { type: 'result', user_message_uuids: ['first'] });
	assert.equal(a.delivery, 'next');
	onLifecycle(live, lc('a', 'started'));
	assert.deepEqual(out.map((e) => e.state), ['next', 'seen']);
});

test('a message already sent after the reply counts as seen at the next result, even unlisted and with no started frame', () => {
	const { live, out, msg } = setup();
	const a = msg('a');
	onResult(live, { type: 'result', user_message_uuids: ['first'] });
	onResult(live, { type: 'result' }); // its own turn ended; an older CLI lists nothing
	assert.equal(a.delivery, 'seen'); assert.equal(live.inflight.size, 0);
	onClosed(live); // the idle sleep later: no "lost"
	assert.deepEqual(out.map((e) => e.state), ['next', 'seen']);
});

test('a result that lists it counts as seen when no lifecycle frame came', () => {
	const { live, msg } = setup();
	const a = msg('a'), b = msg('b');
	onResult(live, { type: 'result', user_message_uuids: ['first', 'a'] });
	assert.equal(a.delivery, 'seen'); assert.equal(b.delivery, 'next');
	assert.deepEqual([...live.inflight.keys()], ['b']);
});

test('cancelled by the CLI: dropped; the process ending first: lost', () => {
	const { live, out, msg } = setup();
	msg('a'); msg('b');
	onLifecycle(live, lc('a', 'cancelled'));
	onClosed(live);
	assert.deepEqual(out, [{ t: 'delivery', uuid: 'a', state: 'dropped' }, { t: 'delivery', uuid: 'b', state: 'lost' }]);
	assert.equal(live.inflight.size, 0);
});

test('frames for messages it does not track (new turns, other uuids) are ignored', () => {
	const { live, out } = setup();
	onLifecycle(live, lc('zzz', 'started'));
	onResult(live, { type: 'result', user_message_uuids: ['zzz'] });
	onClosed(live);
	assert.deepEqual(out, []);
});

// issue #120: a message the process never read goes back into the chat's queue
function withItems() {
	const out = [], saves = [];
	const view = { emit: (e) => out.push(e), saveInflight: (l) => saves.push(inflightItems(l).map((x) => x.uuid)), queued: [], saved: 0, saveQueue() { this.saved++; } };
	const live = { inflight: new Map(), view };
	const msg = (uuid) => { const item = { id: `i-${uuid}`, text: `text ${uuid}`, images: [], files: [], reason: null, cut: true }; const ev = { t: 'user', uuid, text: item.text, midTurn: true }; trackMidTurn(live, ev, item); return { ev, item }; };
	return { live, view, out, saves, msg };
}

test('the process ends with messages unread: they come back with their uuid; read ones do not', () => {
	const { live, view, saves, msg } = withItems();
	msg('aaaaaaaa-1'); msg('bbbbbbbb-2'); msg('cccccccc-3');
	onLifecycle(live, lc('aaaaaaaa-1', 'started'));
	onResult(live, { type: 'result', user_message_uuids: [] }); // b, c: next
	assert.deepEqual(saves.at(-1), ['bbbbbbbb-2', 'cccccccc-3']); // the chat's meta keeps what is still in flight
	const back = onClosed(live);
	assert.deepEqual(back.map((b) => [b.again, b.item.text, b.held]), [['bbbbbbbb-2', 'text bbbbbbbb-2', false], ['cccccccc-3', 'text cccccccc-3', false]]);
	assert.deepEqual(saves.at(-1), []);
	assert.equal(requeue(view, back, { reason: 'ended' }), true);
	assert.deepEqual(view.queued.map((q) => [q.id, q.again, q.reason, q.cut]), [['i-bbbbbbbb-2', 'bbbbbbbb-2', 'after', undefined], ['i-cccccccc-3', 'cccccccc-3', 'after', undefined]]);
	assert.equal(view.saved, 1);
});

test('after Stop, an error, or a server stop with no restart wake: back as held chips, not sent by themselves', () => {
	for (const [opts, stop, want] of [[{ reason: 'idle' }, true, 'held'], [{ reason: 'error' }, false, 'held'], [{ reason: 'idle', stopping: true }, false, 'held'], [{ reason: 'idle', stopping: true, resumes: true }, false, 'after'], [{ reason: 'ended', remote: true }, false, 'held']]) {
		const { live, view, msg } = withItems();
		msg('dddddddd-4');
		if (stop) holdInflight(live);
		assert.equal(requeue(view, onClosed(live), opts), want === 'after');
		assert.deepEqual(view.queued.map((q) => q.reason), [want], JSON.stringify(opts));
	}
	const { view } = withItems();
	assert.equal(requeue(view, [], { reason: 'ended' }), false); assert.equal(view.saved, 0);
	const t = withItems(); const { item } = t.msg('hhhhhhhh-8'); t.view.queued.push({ ...item, reason: 'held' }); // given back as "Not sent" already
	assert.equal(requeue(t.view, onClosed(t.live), { reason: 'error' }), false); assert.equal(t.view.queued.length, 1);
});

test('a View built at boot: what was still in flight comes back as held chips; ones the rebuilt log has are dropped', () => {
	const meta = { inflight: [{ uuid: 'eeeeeeee-5', id: 'x1', text: 'one', images: [], files: [] }, { uuid: 'ffffffff-6', text: 'two', images: [], files: [] }, null] };
	const q = strayInflight(meta);
	assert.deepEqual(q.map((x) => [x.id, x.again, x.reason, x.text]), [['x1', 'eeeeeeee-5', 'held', 'one'], ['ffffffff', 'ffffffff-6', 'held', 'two']]);
	assert.deepEqual(strayInflight({}), []); assert.deepEqual(strayInflight({ inflight: 'junk' }), []);
	const v = { queued: [...q, { id: 'plain', text: 'p' }], saved: 0, saveQueue() { this.saved++; } };
	dropRead(v, [{ uuid: 'zz' }, { uuid: 'eeeeeeee-5' }]);
	assert.deepEqual(v.queued.map((x) => x.id), ['ffffffff', 'plain']); assert.equal(v.saved, 1);
	dropRead(v, [{ uuid: 'zz' }]); assert.equal(v.saved, 1);
});

test('readAlready: its own turn (uuid) or a mid-turn fold-in (source_uuid) count; the queue-operation lines and parentUuid do not', async () => {
	const d = mkdtempSync(path.join(tmpdir(), 'msgdel-')), f = path.join(d, 't.jsonl');
	try {
		const u1 = '11111111-aaaa-4bbb-8ccc-000000000001', u2 = '22222222-aaaa-4bbb-8ccc-000000000002', u3 = '33333333-aaaa-4bbb-8ccc-000000000003';
		writeFileSync(f, [
			{ type: 'queue-operation', operation: 'enqueue', timestamp: 't' }, { type: 'queue-operation', operation: 'remove', commandUuid: u3 },
			{ type: 'user', uuid: u1, parentUuid: u3, message: { role: 'user', content: 'hi' } },
			{ type: 'attachment', uuid: 'other', attachment: { type: 'queued_command', source_uuid: u2 } },
		].map((x) => JSON.stringify(x)).join('\n') + '\n');
		assert.equal(await readAlready(f, u1), true);
		assert.equal(await readAlready(f, u2), true);
		assert.equal(await readAlready(f, u3), false);
		assert.equal(await readAlready(null, u1), false);
		assert.equal(await readAlready(path.join(d, 'missing.jsonl'), u1), false);
		assert.equal(await readAlready(f, '"x'), false);
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('readAfterAll: the old row reads seen, once', () => {
	const out = []; let pushed = 0;
	const ev = { t: 'user', uuid: 'gggggggg-7', delivery: 'lost' };
	const v = { events: [ev], emit: (e) => out.push(e), pushStatus: () => pushed++ };
	readAfterAll(v, 'gggggggg-7'); readAfterAll(v, 'gggggggg-7'); readAfterAll(v, 'none');
	assert.equal(ev.delivery, 'seen'); assert.deepEqual(out, [{ t: 'delivery', uuid: 'gggggggg-7', state: 'seen' }]); assert.equal(pushed, 3);
});
