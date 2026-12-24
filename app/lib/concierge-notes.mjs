/* The concierge's status notes (Ben, 2026-12-10, by voice: "How come Concierge doesn't take a turn on update this work challenge?",
   then "Chat follows."): every update on work the concierge handed off starts a concierge turn with one "[Status update from build ...]"
   note (lib/concierge.mjs updateNote), whether the work came from dispatch (a board card, `board`) or from a follow on a chat it messaged
   or follows by hand (lib/follows.mjs, `follow`: send, follow_chat). Before this, a follow's finished update reached
   the concierge only as a passive note with Ben's next message, so he never heard the result unless he asked.

   - Batched: rows gathered for `batchMs` become one note; one row per chat (or per card before it has a chat), the newest wins.
   - One update, one note: a dispatched card's chat the concierge also follows (it sent it a follow-up, or follow_chat) reports the
     same finish twice (the board row, then the follow row a few seconds later), and the board reports a card again whenever it is
     touched. Each row carries `at`, the chat's lastResultAt when it was made (which turn it is about): a row for a chat and kind
     (asking, finished, failed) already told for the same turn (`at` within SAME_MS: the board may read it a moment before a failed
     turn's end is written) is dropped: from the other source always, from the same source only a finish (a touched card; a question
     or a failure may come again), and in one batch the
     board row (with the card's final answer) is kept. A later turn is news (a 90 s window first dropped a follow-up that finished a
     minute after the dispatch's own note: e2e, 2026-12-10). Told turns are kept `dedupeMs`.
   - Never lost on the way (review, 2026-12-10): one flush at a time (`flushing`; a row added meanwhile waits for the next), only the
     rows it sent are removed, a failed send keeps them and retries (`retryMs`), and follow rows are saved in `file` (DATA_DIR/
     concierge-notes.json) until sent, since Follows has handed them over and closed its records (load() puts them back at boot).
   - Never about itself: a row for the concierge chat is dropped (its own turns cannot start more turns). How often follows may start a
     turn is capped where they are batched (lib/follows.mjs WAKE_MAX); past that they come back as passive notes, not here.
   - Ben talking: while he is speaking to the concierge in conversation mode (`talking(v)`: the voice bar's pre-warm or speculative
     transcript in the last `holdMs`), the note waits (re-checked every second, at most `holdMaxMs`) so it does not start a turn under
     his sentence; his own turn then goes first and the note queues behind it (`when: 'after'`).
   - Asleep: board rows only go to a live concierge (recent_updates covers the rest at its next turn, as before); a follow row wakes it,
     since following was asked for. */
import fs from 'node:fs/promises';
import { loadState } from './store.mjs';

// the kind of an update, from a board row's state ("finished, waiting for review", "waiting for Ben's answer", "needs Ben", "done", "working")
// or a follow item's text ("followed from now on: it has finished. …"): a finish first, since its gist may say "failed" or "waiting"
const CAT = (s) => /^(finished|done)\b|has finished/i.test(s) ? 'finished' : /asking|waiting for|^needs /i.test(s) ? 'asking' : /fail/i.test(s) ? 'failed' : String(s || '').slice(0, 40);

const SAME_MS = 5000;

export class ConciergeNotes {
	// concierge() -> its session id | null; view(id, {wake}) -> its view (wake: load it when asleep) | null; send(v, text) -> a turn after
	// any running one; note(rows, me) -> the note text; talking(v) -> ms since Ben last spoke to it by voice (Infinity: not talking); file: where
	// follow rows wait (null: memory only)
	constructor({ concierge, view, send, note, talking = () => Infinity, file = null, now = Date.now, batchMs = 4000, dedupeMs = 15 * 60_000, holdMs = 8000, holdMaxMs = 30_000, retryMs = 15_000 }) {
		Object.assign(this, { concierge, view, send, note, talking, file, now, batchMs, dedupeMs, holdMs, holdMaxMs, retryMs });
		this.rows = new Map(); this.timer = null; this.since = 0; this.flushing = false; this.sent = new Map(); // `${key}:${cat}` -> [{ at, t, source }]
	}
	async load() {
		if (!this.file) return;
		const st = await loadState(this.file, () => ({})); this.readOnly = !st.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		for (const r of Array.isArray(st.data.rows) ? st.data.rows : []) if (r && r.source === 'follow' && !this.rows.has(r.chat || `card:${r.card}`)) this.add(r, 'follow'); // a newer row for that chat wins
	}
	save() {
		if (!this.file || this.readOnly) return;
		const rows = [...this.rows.values()].filter((r) => r.source === 'follow');
		this.saving = (this.saving || Promise.resolve()).then(async () => { const tmp = this.file + '.tmp'; await fs.writeFile(tmp, JSON.stringify({ rows }), { mode: 0o600 }); await fs.rename(tmp, this.file); }).catch((e) => console.error('[concierge] notes save', e.message));
	}
	told(key, cat, at, source) { return (this.sent.get(`${key}:${cat}`) || []).some((x) => Math.abs((x.at || 0) - (at || 0)) <= SAME_MS && (x.source !== source || cat === 'finished')); } // the same source repeats only a finish (a touched card); a question or a failure may come again
	// row: an updates() row of board.mjs ({ card, chat, title, project, state, result, answer, ask }) or a follow row (followRow below),
	// with `at`: the chat's lastResultAt when the row was made (which turn it is about)
	add(row, source) {
		const me = this.concierge();
		if (!me || !row || (row.chat && row.chat === me)) return false;
		const cat = row.cat || CAT(row.state), key = row.chat || `card:${row.card}`;
		if (this.told(key, cat, row.at, source)) return false; // this turn's update was told already
		const had = this.rows.get(key);
		if (had && had.source === 'board' && source === 'follow' && had.cat === cat && Math.abs((had.at || 0) - (row.at || 0)) <= SAME_MS) return false; // the board row says the same, with more
		this.rows.set(key, { ...row, cat, source });
		if (source === 'follow') this.save();
		this.arm(this.batchMs);
		return true;
	}
	arm(ms) { if (this.timer) return; this.timer = setTimeout(() => { this.timer = null; this.flush().catch((e) => { console.error('[concierge] note', e.message); this.arm(this.retryMs); }); }, ms); this.timer.unref?.(); }
	async flush() {
		if (this.flushing) { this.arm(1000); return; }
		if (!this.rows.size) { this.since = 0; return; }
		this.flushing = true;
		try {
			const me = this.concierge(); if (!me) { this.rows.clear(); this.since = 0; this.save(); return; }
			const batch = [...this.rows.entries()], wake = batch.some(([, r]) => r.source === 'follow');
			const v = await this.view(me, { wake });
			const drop = () => { for (const [k, r] of batch) if (this.rows.get(k) === r) this.rows.delete(k); this.save(); if (this.rows.size) this.arm(this.batchMs); };
			if (!v || (!wake && !v.live)) { this.since = 0; drop(); return; } // asleep: recent_updates tells it at its next turn
			// Ben is talking to it by voice right now: wait for his sentence (his turn goes first; the note then queues behind it)
			this.since ||= this.now();
			if (this.talking(v) < this.holdMs && this.now() - this.since < this.holdMaxMs) { this.arm(1000); return; }
			this.since = 0;
			{ const rows = batch.map(([, { source, cat, at, ...r }]) => r); await this.send(v, await this.note(rows, me), rows); } // throws: the rows stay, arm() retries; rows: their chats, for the page's links (public/js/injected.js)
			const t = this.now();
			for (const [k, r] of batch) { const sk = `${k}:${r.cat}`; this.sent.set(sk, [...(this.sent.get(sk) || []), { at: r.at || 0, t, source: r.source }].slice(-8)); }
			for (const [k, xs] of this.sent) { const keep = xs.filter((x) => t - x.t <= this.dedupeMs); if (keep.length) this.sent.set(k, keep); else this.sent.delete(k); }
			drop();
		} finally { this.flushing = false; }
	}
}

// A follow update (lib/follows.mjs item: { kind, chat, title, project, text }) as a status-note row; `answer`: the chat's closing
// message (lib/concierge.mjs finalAnswer) for a finished turn, when build still has it; `at`: the chat's lastResultAt.
export function followRow(i, answer = '', at = 0) {
	const cat = i.kind === 'now' ? CAT(i.text) : i.kind;
	return { chat: i.chat, title: i.title, project: i.project || null, state: String(i.text || '').replace(/\.$/, ''), cat, at, ...(answer && cat === 'finished' ? { answer } : {}) };
}
