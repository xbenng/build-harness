/* Following work another chat does (Ben, 2026-11-20, task board: "Subscribe to build updates inside chats. Status updates from
   other chats, such as merges, deploys and questions, should show in the chat the work came from, not only in the concierge";
   then "every subscription should be optional ... decided per start, not forced. Keep the default off unless Ben chooses it, and
   show the choice when work starts"; on the card he chose: wake the chat only for questions and failures, the concierge keeps
   only its own updates (it may follow more by hand), the choice is offered by send (labelled by target as the old tools were: 'dispatch' = to "auto", 'new_chat' = to "new", 'send_message' = to a chat),
   and either he (a toggle on the step) or the chat (`follow: true`) may switch it on).

   One record per piece of work a chat started through buildctl (or followed by hand): `watcher` (the chat that wants the
   updates), `target` (the chat doing the work; a dispatched card may not have one yet: `card`), `on` (only then is anything
   delivered; records that are off are still watched so that turning one on later does not replay old changes), `until`
   ('done' = until its last line closes it, 'turn' = the turn that took a send_message, 'always' = until stopped), `by`.
   check() reads each target's state and turns changes into update items: asking Ben (a question card, an approval), finished
   (with its status line: Merged / Merged and deployed / Not merged / Answered / Done …), failed. Items are batched per watcher
   for BATCH_MS and handed to `deliver(watcher, items, {urgent})`; urgent = asking or failed (the chat may take a turn for it), or any
   update for a `wakeAll` watcher (the concierge: its follows start a turn like dispatch's status updates, server.mjs).
   State lives in `file` (DATA_DIR/follows.json) and survives restarts. */
import { loadStateSync } from './store.mjs';
import { USER_NAME, reEsc } from './site.mjs';
import fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

export const FOLLOW_TOOLS = ['dispatch', 'new_chat', 'send_message'];
export const KEEP_MS = 7 * 86400_000; // a follow that never closes ends after a week ('always' excepted)
const ENDED_KEEP_MS = 3 * 86400_000; // ended records stay this long (the page's toggles, the settings list), then go
const MAX = 400;
export const BATCH_MS = Number(process.env.FOLLOW_BATCH_MS ?? 4000);
const WAKE_MAX = 6, WAKE_MS = 10 * 60_000;
// the lead of the note Claude gets, also how the transcript rebuild recognises it (lib/chat.mjs normalize, app.js)
export const FOLLOW_LEAD = `<system-reminder>[Update from build on work this chat follows, not from ${USER_NAME}.]`;
export const FOLLOW_RE = new RegExp(`^<system-reminder>\\[Update from build on work this chat follows, not from ${reEsc(USER_NAME)}\\.\\]\\n([\\s\\S]*?)\\n\\[[^\\n]*\\]\\s*<\\/system-reminder>\\s*$`);
const ITEM_RE = /^- "((?:[^"\\]|\\.)*)"(?: \(([^)\n]*)\))? \[chat ([0-9a-f-]{36})\]: (.*)$/;
const clip = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// the last non-empty line of a reply, when it is one of the board's status lines (lib/board.mjs MERGED, SHIPPED, DONE, ANSWERED)
const STATUS = /^[\W_]*(merged and deployed|merged, not deployed|merged, not live|not merged|merged|answered|not done|done)\b[\s*_]*:?\s*(.*)$/i;
export function statusLine(text) {
	const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
	const last = lines[lines.length - 1] || '';
	const m = STATUS.exec(last);
	return m ? { kind: m[1].toLowerCase(), line: clip(last.replace(/^[\W_]+/, ''), 240) } : null;
}
// does this status line end the work being followed ('done' follows)? Not merged / merged but not deployed may still go on
export const closes = (s) => Boolean(s && ['merged and deployed', 'merged', 'answered', 'done', 'not done'].includes(s.kind));
// the reply's gist without the status line: its first plain lines
function gist(text) {
	const lines = String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^(```|#|\||[-*_]{3,}$)/.test(l));
	if (lines.length && STATUS.test(lines[lines.length - 1])) lines.pop();
	return clip(lines.slice(0, 3).join(' '), 220);
}

/* The note Claude gets (hidden in the page: the page shows the follow row instead). One line per item, parsed back by parseNote(). */
// what other chats wrote can never close the reminder or open a tag of its own: every < becomes ‹ (review, 2026-11-20)
const safe = (t) => String(t ?? '').replace(/</g, '‹');
export function followNote(items) {
	const lines = items.map((i) => `- "${safe(i.title || 'A chat').replace(/["\\\n]/g, ' ')}"${i.project ? ` (${safe(i.project).replace(/[()\n]/g, ' ')})` : ''} [chat ${i.chat}]: ${safe(i.text).replace(/\n/g, ' ')}`);
	return `${FOLLOW_LEAD}\n${lines.join('\n')}\n[This chat follows that work. Tell ${USER_NAME} briefly if it matters to what you are doing with them; act on it only if it asks something of this chat or they asked you to.]</system-reminder>`;
}
export function parseNote(text) {
	const m = FOLLOW_RE.exec(String(text || ''));
	if (!m) return null;
	const items = [];
	for (const l of m[1].split('\n')) { const x = ITEM_RE.exec(l); if (x) items.push({ title: x[1], project: x[2] || null, chat: x[3], text: x[4] }); }
	return items.length ? items : null;
}

export class Follows {
	// state(target) -> { state, asks, busy, lastResultAt, preview, failed, title, project } | null; card(id) -> { session, title } | null
	// wakeAll(watcher): every update starts a turn there, finished too (the concierge, lib/concierge-notes.mjs; Ben, 2026-12-10)
	constructor({ file, state, card, deliver, now = Date.now, batchMs = BATCH_MS, wakeAll = () => false }) {
		Object.assign(this, { file, state, card, deliver, now, batchMs, wakeAll });
		this.recs = []; this.batches = new Map(); this.timer = null; this.checking = null;
		this.wakes = new Map(); // watcher -> times an update made it take a turn (WAKE_MAX in WAKE_MS)
		let pending = {};
		const r = loadStateSync(file, () => ({})), j = r.data; this.readOnly = !r.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		if (Array.isArray(j.recs)) this.recs = j.recs; if (j.pending && typeof j.pending === 'object') pending = j.pending;
		// updates that were waiting in a batch when the server stopped: delivered after all
		for (const [w, items] of Object.entries(pending)) if (Array.isArray(items) && items.length) this.queue(w, items, { quiet: true });
	}
	save() {
		if (this.readOnly) return;
		this.saving = (this.saving || Promise.resolve()).then(async () => {
			const pending = Object.fromEntries([...this.batches].map(([w, b]) => [w, b.items]));
			const tmp = this.file + '.tmp'; await fs.writeFile(tmp, JSON.stringify({ recs: this.recs, pending }), { mode: 0o600 }); await fs.rename(tmp, this.file);
		}).catch((e) => console.error('[follows] save', e.message));
		return this.saving;
	}

	// A chat started work (or asks to follow a chat): one record per watcher + target (+ card). `on` = undefined takes `dflt`.
	// An existing record for the same work is reused (switched on when asked; never switched off by a later start).
	add({ watcher, target = null, card = null, tool = 'manual', title = null, on, by = null, until = null, dflt = false }) {
		if (!watcher || (!target && !card) || watcher === target) throw Object.assign(new Error('a follow needs the watching chat and another chat (or a card)'), { status: 400 });
		const t = this.now(), want = on === undefined ? Boolean(dflt) : Boolean(on);
		let r = this.recs.find((x) => !x.ended && x.watcher === watcher && (card ? x.card === card : !x.card && x.target === target));
		if (r) {
			if (want && !r.on) { r.on = true; r.by = on === undefined ? 'default' : by || 'chat'; }
			if (tool === 'send_message' && r.until === 'turn') r.base = this.state(r.target)?.lastResultAt || 0; // a new turn to follow
			this.save(); return this.view(r);
		}
		const st = target ? this.state(target) : null;
		r = { id: randomBytes(4).toString('hex'), watcher, target, card, tool, title: title ? clip(title, 120) : st?.title || null, on: want, by: want ? (on === undefined ? 'default' : by || 'chat') : null,
			until: until || (tool === 'send_message' ? 'turn' : 'done'), at: t, start: t,
			base: st?.lastResultAt || 0, // results before this are not news
			asking: Boolean(st && (st.state === 'requires_action' || st.asks > 0)), failedSeen: Boolean(st?.failed), ended: null };
		this.recs.push(r);
		this.prune(); this.save(); this.soon();
		return this.view(r);
	}
	view(r) { return { id: r.id, on: r.on, by: r.by, target: r.target, card: r.card, tool: r.tool, title: r.title, until: r.until, at: r.at, ended: r.ended, ...(r.endedAt ? { endedAt: r.endedAt } : {}), ...(r.last ? { last: r.last } : {}) }; }
	get(id) { return this.recs.find((x) => x.id === id) || null; }
	list(watcher) { return this.recs.filter((r) => r.watcher === watcher).map((r) => this.view(r)); }
	// the newest follow of watcher on target (for follow_chat by chat id)
	find(watcher, target) { return [...this.recs].reverse().find((r) => r.watcher === watcher && !r.ended && (r.target === target || (r.card && this.card(r.card)?.session === target))) || null; }

	// switch a follow on or off. Turning it on says where the work stands if that is news (it finished, or is asking, meanwhile).
	set(id, on, by = 'ben') {
		const r = this.get(id); if (!r) throw Object.assign(new Error('no such follow'), { status: 404 });
		// a follow whose work already closed: switching it on says how it ended, then it closes again (it is not reopened for a week)
		const reopen = Boolean(r.ended && on);
		if (reopen) { if (r.ended === 'closed') r.reclose = true; r.ended = null; r.endedAt = null; r.at = this.now(); }
		const was = r.on; r.on = Boolean(on); r.by = r.on ? by : null;
		if (r.on && (!was || reopen)) r.pendingNow = true; // check() reports what was missed, once
		if (!r.on) delete r.reclose;
		this.save(); this.soon();
		return this.view(r);
	}
	stop(id) { const r = this.get(id); if (!r) throw Object.assign(new Error('no such follow'), { status: 404 }); r.on = false; r.ended = 'stopped'; r.endedAt = this.now(); this.save(); return this.view(r); }

	soon() { if (this.timer) return; this.timer = setTimeout(() => { this.timer = null; this.check(); }, 300); this.timer.unref?.(); }
	prune() {
		const t = this.now();
		this.recs = this.recs.filter((r) => !(r.ended && t - (r.endedAt || r.at) > ENDED_KEEP_MS));
		// over the cap: ended records go first, then the oldest that are off; a follow that is on goes last
		for (const drop of [(r) => r.ended, (r) => !r.on, () => true]) {
			if (this.recs.length <= MAX) break;
			let n = this.recs.length - MAX; this.recs = this.recs.filter((r) => !(n > 0 && drop(r) && n--));
		}
	}
	end(r, why) { r.ended = why; r.endedAt = this.now(); }

	check() {
		const t = this.now(); let changed = false;
		for (const r of this.recs) {
			if (r.ended) continue;
			if (r.until !== 'always' && t - r.at > KEEP_MS) { this.end(r, 'expired'); changed = true; continue; }
			if (!r.target && r.card) { const c = this.card(r.card); if (c?.session) { r.target = c.session; r.title ||= c.title || null; const st = this.state(r.target); r.base = Math.max(r.base || 0, Math.min(st?.lastResultAt || 0, r.at)); changed = true; } }
			if (!r.target) continue;
			const st = this.state(r.target);
			if (!st) continue;
			if (st.title && st.title !== r.title && !r.titleSet) { r.title = clip(st.title, 120); changed = true; }
			const items = [];
			const say = (kind, text) => { items.push({ kind, chat: r.target, title: r.title || st.title || 'A chat', project: st.project || null, text }); r.last = { kind, text: clip(text, 240), at: t }; };
			const asking = st.state === 'requires_action' || st.asks > 0;
			if (asking && !r.asking) say('asking', `is asking ${USER_NAME} something (a question card or an approval) and waits for their answer.`);
			if (asking !== r.asking) { r.asking = asking; changed = true; }
			if (st.failed && !r.failedSeen && !st.busy) { say('failed', `its turn failed${st.failText ? `: ${clip(st.failText, 200)}` : '.'}`); r.failedSeen = true; if ((st.lastResultAt || 0) <= (r.base || 0)) r.failAt = t; /* its end is not written yet: see sameTurn */ r.base = Math.max(r.base, st.lastResultAt || 0); changed = true; }
			else if (!st.failed && r.failedSeen) { r.failedSeen = false; changed = true; }
			let closed = false;
			if (!st.busy && !asking && (st.lastResultAt || 0) > (r.base || 0)) {
				r.base = st.lastResultAt; changed = true;
				// the failed turn's own end (its lastResultAt is written a moment after the error event): already reported as failed
				const sameTurn = Boolean(r.failAt) && st.lastResultAt <= r.failAt + 15_000;
				if (sameTurn) delete r.failAt;
				if (!items.some((i) => i.kind === 'failed') && !sameTurn) {
					const s = statusLine(st.preview), g = gist(st.preview);
					say('finished', s ? `finished. ${s.line}${g ? ` (${g})` : ''}` : `finished its turn${g ? `: ${g}` : '.'}`);
				}
				closed = r.until === 'turn' || (r.until === 'done' && closes(statusLine(st.preview)));
			}
			if (r.pendingNow) {
				delete r.pendingNow; changed = true;
				if (!items.length && r.on && !st.busy) { // just switched on: what was missed while it was off (it asks, or it finished), once
					const s = statusLine(st.preview);
					const where = asking ? `is asking ${USER_NAME} something and waits for their answer.` : (st.lastResultAt || 0) >= (r.start || r.at || 0) && st.preview ? (s ? `has finished. ${s.line}` : 'has finished its turn.') : null;
					if (where) items.push({ kind: 'now', chat: r.target, title: r.title || st.title || 'A chat', project: st.project || null, text: `followed from now on: it ${where}` });
				}
				if (r.reclose) { delete r.reclose; if (!st.busy && !asking) closed = true; } // working again: keep following that work
			}
			if (r.on && items.length) this.queue(r.watcher, items);
			if (closed) { this.end(r, 'closed'); changed = true; }
		}
		if (changed) { this.prune(); this.save(); }
	}
	queue(watcher, items, { quiet } = {}) {
		const b = this.batches.get(watcher) || { items: [], timer: null };
		for (const i of items) { const k = b.items.findIndex((x) => x.chat === i.chat && x.kind === i.kind); if (k >= 0) b.items[k] = i; else b.items.push(i); }
		this.batches.set(watcher, b);
		if (!b.timer) { b.timer = setTimeout(() => this.flush(watcher), this.batchMs); b.timer.unref?.(); }
		if (!quiet) this.save(); // kept until delivered: a restart inside the batch window does not lose it
	}
	async flush(watcher) {
		const b = this.batches.get(watcher); if (!b) return; this.batches.delete(watcher); clearTimeout(b.timer);
		if (!b.items.length) return;
		let urgent = b.items.some((i) => i.kind === 'asking' || i.kind === 'failed') || Boolean(this.wakeAll(watcher));
		// at most WAKE_MAX turns started by updates per chat in WAKE_MS: two chats following each other cannot keep waking each other
		if (urgent) { const t = this.now(), w = (this.wakes.get(watcher) || []).filter((x) => t - x < WAKE_MS); if (w.length >= WAKE_MAX) urgent = false; else w.push(t); this.wakes.set(watcher, w); }
		try { await this.deliver(watcher, b.items.map(({ kind, chat, title, project, text }) => ({ kind, chat, title, project, text })), { urgent }); }
		catch (e) { console.error('[follows] deliver to', watcher.slice(0, 8), e.message); }
		this.save();
	}
}
