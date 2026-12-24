// send with reply: true (send_message_with_reply before 2026-12-11) in the background (Ben, 2026-11-18, task board: "send message with reply should be able to run its
// reply in the background"): the tool returns at once, and build itself watches the ask (lib/askreply.mjs `askState`). When
// the other chat's turn that took the message ends, its whole reply is posted into the CALLING chat as a new message, like a
// background job reporting in: once that chat is idle (never an interrupt), so it starts a turn of its own. Watches are kept in DATA_DIR/bg-replies.json so a deploy restart does not lose them.
//   queued / working   - keep watching
//   waiting            - the chat is asking Ben (question card or approval): keep watching; he answers, then it finishes
//   held               - Ben stopped it before it went: keep watching (it goes when he sends it)
//   replied / failed   - post the result and forget the watch
//   unknown            - only after it stays unknown for UNKNOWN_MS (a rebuilt log, a removed chat)
//   older than MAX_MS  - post that it gave up (get_reply still reads it later)
import fs from 'node:fs/promises';
import { FAR } from './file-carry.mjs';
import { loadStateSync } from './store.mjs';

export const MAX_MS = 24 * 3600_000;
export const UNKNOWN_MS = 60_000;
export const RETRY_MS = 10 * 60_000; // a calling chat that keeps refusing the note: given up after this long
const TICK_MS = 5000;
const keyOf = (w) => `${w.target}:${w.ask}:${w.from}`;

// deliver(from, text) returns false when the calling chat cannot take it NOW (working, asking Ben, messages waiting): the note
// waits for it to be idle, so it starts a turn of its own at once instead of sitting in a queue a restart would turn into a
// "Not sent" chip. It throws when the chat refuses it; that is retried for RETRY_MS.
// the message the calling chat receives. It must not contain "via build tools; ask <id>." (the ask marker replyAfter looks for)
// the narration marker carries its length, so a narration that quotes the final-answer line cannot move the split (page: PEER_SPLIT)
export const narrationHead = (n) => `[What it wrote while it worked, before its final answer (${n} characters):]`;
export const FINAL = '[Its final answer:]';
export function replyNote(w, st) {
	// a chat whose first message was the ask is titled with its header line: no use as a name
	const title = w.title && !/via build tools/.test(w.title) ? String(w.title).slice(0, 80) : '';
	const who = `build chat ${title ? `"${title}" ` : ''}${w.target}`;
	const head = `[Background reply from ${who} to the message you sent it with send (reply: true) (ask id ${w.ask}). status: ${st.status}${st.background ? '; it left a background job running, whose result may come in a later turn of that chat' : ''}${st.far ? `. ${FAR}` : ''}]`;
	// narration it wrote while working goes first under its own marker, then its final answer under another: the model still reads
	// all of it, and the page's card shows only the final answer with the narration folded (public/js/transcript.js peerFrom;
	// Ben, 2026-11-30). No narration: the plain form, as before.
	if (st.status === 'replied' && st.narration && st.final) return `${head}\n${narrationHead(st.narration.length)}\n${st.narration}\n${FINAL}\n${st.final}`;
	if (st.status === 'replied') return `${head}\n${st.final || st.reply || '(it ended its turn without writing any text)'}`;
	if (st.status === 'failed') return `${head}\nIt did not finish: ${st.error || 'the turn failed'}.${st.reply ? `\nWhat it wrote before that:\n${st.reply}` : ''}`;
	if (st.status === 'unknown') return `${head}\nbuild can no longer find that message in the chat (its log was rebuilt or the chat is gone), so there is no reply to pass on.`;
	return `${head}\nStill no reply after ${Math.round(MAX_MS / 3600_000)} hours, so build stopped watching. Call get_reply with chat ${w.target} and ask ${w.ask} to read it later.${st.reply ? `\nSo far:\n${st.reply}` : ''}`;
}

export class BgReplies {
	// state(target, ask, from) -> askState result or null (no such chat); deliver(from, text) posts into the calling chat
	constructor({ file, state, deliver, now = Date.now }) {
		Object.assign(this, { file, state, deliver, now });
		this.watches = new Map(); // key `${target}:${ask}:${from}`
		this.busy = false; this.again = false; this.timer = null; this.soonTimer = null;
		const r = loadStateSync(file, () => ({})); this.readOnly = !r.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		for (const w of Array.isArray(r.data.watches) ? r.data.watches : []) if (w && typeof w === 'object') this.watches.set(keyOf(w), w);
	}
	start() { this.timer ||= setInterval(() => this.tick(), TICK_MS); this.timer.unref?.(); if (this.watches.size) this.soon(); return this; }
	stop() { clearInterval(this.timer); clearTimeout(this.soonTimer); this.timer = this.soonTimer = null; }
	list() { return [...this.watches.values()]; }
	// a reply is still coming to this chat (the task board keeps its card in Doing meanwhile)
	awaiting(from) { for (const w of this.watches.values()) if (w.from === from) return true; return false; }
	// the caller read the final reply itself (a plain get_reply): do not post it as well
	drop({ target, ask, from }) { if (this.watches.delete(keyOf({ target, ask, from }))) { this.save(); return true; } return false; }
	add({ target, ask, from, title = null }) {
		if (!target || !ask || !from) throw new Error('target, ask and from are needed');
		if (target === from) throw new Error('that is the calling chat itself');
		const key = keyOf({ target, ask, from });
		if (!this.watches.has(key)) this.watches.set(key, { target, ask, from, title, at: this.now() });
		this.save(); this.soon();
		return this.watches.get(key);
	}
	// something changed somewhere (pingFeed): look soon, once
	soon(ms = 300) { if (!this.watches.size || this.soonTimer) return; this.soonTimer = setTimeout(() => { this.soonTimer = null; this.tick(); }, ms); this.soonTimer.unref?.(); }
	async save() {
		if (this.readOnly) return this.writing;
		const tmp = `${this.file}.tmp`;
		this.writing = (this.writing || Promise.resolve()).then(async () => { await fs.writeFile(tmp, JSON.stringify({ watches: this.list() }), { mode: 0o600 }); await fs.rename(tmp, this.file); }).catch((e) => console.error('[bg-reply] save failed:', e.message));
		return this.writing;
	}
	async tick() {
		if (this.busy) { this.again = true; return; }
		this.busy = true;
		try {
			let changed = false;
			for (const [key, w] of [...this.watches]) {
				let st;
				try { st = await this.state(w.target, w.ask, w.from); } catch (e) { console.error('[bg-reply] state', w.target, e.message); continue; }
				if (st?.title && !w.title) { w.title = st.title; changed = true; }
				const t = this.now();
				let final = null;
				if (!st || st.status === 'unknown') { w.unknownSince ||= t; changed = true; if (t - w.unknownSince >= UNKNOWN_MS) final = { status: 'unknown', reply: '' }; }
				else { if (w.unknownSince) { delete w.unknownSince; changed = true; } if (st.status === 'replied' || st.status === 'failed') final = st; }
				if (!final && t - w.at >= MAX_MS) final = { ...(st || {}), status: 'gave up' };
				if (!final) continue;
				try { if ((await this.deliver(w.from, replyNote(w, final), { force: t - w.at >= MAX_MS + 3600_000 })) === false) { if (w.failSince) { delete w.failSince; changed = true; } continue; } } // the caller is busy: on a later tick
				catch (e) {
					// the calling chat is gone or refuses (a move in progress, a guard): try again later, give up after RETRY_MS
					w.failSince ||= t; changed = true;
					console.error('[bg-reply] deliver to', w.from, e.message);
					if (t - w.failSince < RETRY_MS) continue;
				}
				// saved at once, so a restart right after cannot post it a second time
				this.watches.delete(key); await this.save(); changed = false;
				console.log(`[bg-reply] ${w.target.slice(0, 8)} ask ${w.ask} -> ${w.from.slice(0, 8)}: ${final.status}`);
			}
			if (changed) await this.save();
		} finally {
			this.busy = false;
			if (this.again) { this.again = false; this.soon(); }
		}
	}
}
