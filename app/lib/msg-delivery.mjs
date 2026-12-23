/* What became of a message sent into a running turn (Ben, 2026-12-05, task board: "show clearly whether the model has already
   picked it up or it is still waiting ... make the state match what the server actually does").

   deliver() hands a message to the CLI while a turn runs (`midTurn`). The CLI keeps it in its command queue and folds it into the
   turn at the next step (with the result of the tool that is running), or, if the turn ends first, runs it as the next turn. It
   reports that on the stream as `command_lifecycle` frames keyed by the uuid build sent the message with (SDK 0.3.325, traced
   2026-12-05: `queued` at once, `started` the moment it is folded in or its own turn begins, `completed`, or `cancelled`).

   The user event carries `delivery`, and every change is a stored `{t:'delivery', uuid, state}` event, so a page that reconnects
   with ?after= catches up and a page that loads the log fresh reads the latest state off the user event itself:
     waiting  in the CLI's queue: Claude reads it at its next step
     seen     folded into the turn (or its own turn began): Claude has read it
     next     the turn ended before its next step: it goes out as the next turn, after this reply
     dropped  the CLI cancelled it (never read)
     lost     the process ended while it still waited (never read): the message goes back into the chat's queue (below)
   Messages that start a turn of their own carry nothing: their reply follows them. Build's own queue (Queue for after, a full slot,
   the update restart, a preempt) is View.queued, shown as chips above the message box (js/session.js), not here. */

/* Not lost for good (issue #120): each in-flight message keeps its queue item (ITEMS), also in the chat's meta (`inflight`, through
   view.saveInflight) so a server that died without closing its chats still has it. When the process ends with one unread, onClosed()
   hands it back and lib/chat.mjs closed() puts it at the front of View.queued with `again` = its uuid; a meta `inflight` left at boot
   goes back the same way. Before an `again` item is sent, readAlready() looks for its uuid in the transcript (the CLI may have read it
   with no frame to say so, or a turn on a paired machine finished after build stopped): found, it is not sent twice. */
import { open as openFile } from 'node:fs/promises';
import { UNSENT } from './restart-hold.mjs';

export const DELIVERY = ['waiting', 'seen', 'next', 'dropped', 'lost'];
const ITEMS = new WeakMap(); // user event -> { item, held }: held after Ben's own Stop (it comes back as a chip, not sent by itself)
const persist = (live) => live.view.saveInflight?.(live);

function set(live, ev, state) {
	if (ev.delivery === state) return;
	ev.delivery = state;
	live.view.emit({ t: 'delivery', uuid: ev.uuid, state });
}
// deliver(): `ev` is the user event about to be emitted for a message that went into a running turn
export function trackMidTurn(live, ev, item = null) {
	ev.delivery = 'waiting';
	live.inflight.set(ev.uuid, ev);
	if (item) { ITEMS.set(ev, { item, held: false }); persist(live); }
}
// what the chat's meta keeps of them: [{ uuid, item }]
export function inflightItems(live) { return [...(live?.inflight?.values() || [])].map((ev) => ({ uuid: ev.uuid, item: ITEMS.get(ev)?.item })).filter((x) => x.item); }
// Stop: whatever still waits is Ben's to send again, not build's
export function holdInflight(live) { for (const ev of live.inflight.values()) { const r = ITEMS.get(ev); if (r) r.held = true; } }
// pump(): a `command_lifecycle` frame
export function onLifecycle(live, m) {
	const ev = live.inflight.get(m.command_uuid); if (!ev) return;
	const state = m.state === 'started' || m.state === 'completed' ? 'seen' : m.state === 'cancelled' ? 'dropped' : null;
	if (!state) return; // `queued`: it already is
	live.inflight.delete(m.command_uuid);
	set(live, ev, state); persist(live);
}
// pump(): a turn's result. A message the turn consumed is listed in user_message_uuids (a backstop to the lifecycle frame);
// one still waiting goes out as the next turn; one that already was `next` ran in the turn that just ended, listed or not
// (a missed `started` must not leave it to read "not read" when the process later sleeps).
export function onResult(live, m) {
	const took = Array.isArray(m.user_message_uuids) ? m.user_message_uuids : [];
	for (const [uuid, ev] of live.inflight) {
		if (took.includes(uuid) || ev.delivery === 'next') { live.inflight.delete(uuid); set(live, ev, 'seen'); }
		else set(live, ev, 'next');
	}
	persist(live);
}
// closed(): the process is gone; what still waited in its queue was never read. Returns those to queue again: the item, its uuid
// (`again`) and whether Ben had pressed Stop (`held`)
export function onClosed(live) {
	const back = [];
	for (const ev of live.inflight.values()) {
		set(live, ev, 'lost');
		const r = ITEMS.get(ev); if (r) back.push({ item: r.item, again: ev.uuid, held: r.held });
	}
	live.inflight.clear(); persist(live);
	return back;
}
// Did the CLI read message `uuid` after all? Its own turn's user line has it as "uuid", a mid-turn fold-in as the attachment's
// "source_uuid" (Claude Code 2.1.325; the queue-operation lines are written on enqueue too, so they do not count). The message
// was among the last things in the chat: the tail of the file is enough. `file`: the transcript (lib/transcript-file.mjs), or null.
export const TAIL = 8 << 20;
export async function readAlready(file, uuid) {
	if (!file || !/^[0-9a-f-]{8,64}$/i.test(String(uuid))) return false;
	let fh; try {
		fh = await openFile(file, 'r');
		const { size } = await fh.stat(), len = Math.min(size, TAIL), buf = Buffer.alloc(len);
		await fh.read(buf, 0, len, size - len);
		const text = buf.toString('utf8');
		return text.includes(`"uuid":"${uuid}"`) || text.includes(`"source_uuid":"${uuid}"`);
	} catch { return false; } finally { await fh?.close().catch(() => {}); }
}

// closed(): the unread ones go back to the front of the queue, `again` = the uuid they were sent with. They go out by themselves as the
// next turn ('after'), except after Ben's own Stop or an error (a chip he sends, like the rest of the queue then), and when the whole
// server stops: then only a chat here that a restart wake will resume keeps 'after' (lib/restart-wakes.mjs); anything else waits as a
// chip, also because a turn on a paired machine finishes after build stops and may still read it. A chat on a paired machine always
// gets a chip: its transcript is a copy that may be behind (offline), so a read cannot be ruled out. True: one goes out by itself.
export function requeue(v, back, { reason, stopping = false, resumes = false, remote = false }) {
	back = back.filter(({ item }) => !v.queued.some((q) => q === item || (item.id && q.id === item.id) || (q.text === item.text && q.at === item.at))); // already given back (lib/fresh-start.mjs giveBack)
	if (!back.length) return false;
	const items = back.map(({ item, again, held }) => {
		const q = { ...item, id: item.id || again.slice(0, 8), again, reason: held || remote || reason === 'error' || (stopping && !resumes) ? UNSENT.held : UNSENT.after };
		delete q.cut; delete q.now; return q;
	});
	v.queued.unshift(...items); v.saveQueue();
	return items.some((q) => q.reason === UNSENT.after);
}
// a View built at boot: messages still in flight when the server died (closed() never ran), as held chips ahead of the saved queue
export const strayInflight = (meta) => (Array.isArray(meta?.inflight) ? meta.inflight : []).filter((x) => typeof x?.uuid === 'string').map(({ uuid, ...q }) => ({ ...q, id: q.id || uuid.slice(0, 8), again: uuid, reason: UNSENT.held }));
// the rebuilt log has them (read after all): no chip
export function dropRead(v, msgs) {
	if (!v.queued.some((q) => q.again)) return;
	const ids = new Set(msgs.map((m) => m?.uuid)), n = v.queued.length;
	v.queued = v.queued.filter((q) => !q.again || !ids.has(q.again));
	if (v.queued.length !== n) v.saveQueue();
}
// … and the transcript itself: a mid-turn read is an attachment (source_uuid), which the SDK's message list does not carry
export async function dropReadIn(v, file) {
	const again = v.queued.filter((q) => q.again); if (!again.length || !file) return;
	const read = new Set(); for (const q of again) if (await readAlready(file, q.again)) read.add(q);
	if (read.size) { v.queued = v.queued.filter((q) => !read.has(q)); v.saveQueue(); v.pushStatus?.(); }
}
// deliver(): an `again` message the transcript shows was read: not sent twice; its row in the log says so
export function readAfterAll(v, uuid) {
	const ev = v.events.findLast((e) => e.t === 'user' && e.uuid === uuid);
	if (ev && ev.delivery !== 'seen') { ev.delivery = 'seen'; v.emit({ t: 'delivery', uuid, state: 'seen' }); }
	v.pushStatus();
}
