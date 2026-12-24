/* Messages Ben sends to a chat from the Quick thought search (js/quick-find.js; Ben, 2026-12-10: "Undo only", no preview card):
   each waits OUTBOX_HOLD_MS (5 s) here before it goes to the chat as his own typed message, so the toast's Undo can take it back.
   The server holds it, not the page: closing the page or a restart in the window neither loses nor doubles it (DATA_DIR/outbox.json,
   this module's own file; read once at boot, written whole on each change, tmp file renamed into place, async).
   After it goes out, its result is kept a while so the page can tell "sent" from "could not send" (GET /api/outbox/:id). */
import fs from 'node:fs/promises';
import { loadState } from './store.mjs';
import { randomUUID } from 'node:crypto';

const KEEP_DONE_MS = 10 * 60_000, MAX_WAITING = 50;

export class Outbox {
	// deliver(item) -> Promise: sends {to, text, when} to the chat (server.mjs: chat.view + chat.message, via 'typed')
	constructor({ file, deliver, holdMs = 5000, log = (m) => console.error('[outbox]', m) }) {
		Object.assign(this, { file, deliver, holdMs, log });
		this.items = new Map(); this.done = new Map(); this.timers = new Map(); this.chain = Promise.resolve();
	}
	// at boot: anything still waiting goes out when its time comes (at once if that passed while build was down)
	async load() {
		const st = await loadState(this.file, () => [], { isOk: Array.isArray }); this.readOnly = !st.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		for (const it of st.data) if (it?.id && it.to && typeof it.text === 'string') { this.items.set(it.id, it); this.arm(it); }
	}
	save() {
		if (this.readOnly) return this.chain;
		const data = JSON.stringify([...this.items.values()]);
		this.chain = this.chain.then(async () => { const tmp = `${this.file}.${process.pid}.tmp`; try { await fs.writeFile(tmp, data, { mode: 0o600 }); await fs.rename(tmp, this.file); } catch (e) { await fs.unlink(tmp).catch(() => {}); this.log(`could not save: ${e.message}`); } });
		return this.chain;
	}
	arm(it) {
		const t = setTimeout(() => this.fire(it.id), Math.max(0, it.due - Date.now())); t.unref?.();
		this.timers.set(it.id, t);
	}
	async add({ to, text, when = 'now' }) {
		if (this.items.size >= MAX_WAITING) throw Object.assign(new Error('Too many messages waiting to go out. Try again in a few seconds.'), { status: 429 });
		const it = { id: randomUUID().slice(0, 8), to, text, when: when === 'after' ? 'after' : 'now', at: Date.now(), due: Date.now() + this.holdMs };
		this.items.set(it.id, it); this.arm(it); await this.save();
		return { id: it.id, due: it.due, holdMs: this.holdMs };
	}
	// Undo: the item, or null when it already went out (or never was)
	async cancel(id) {
		const it = this.items.get(id); if (!it) return null;
		clearTimeout(this.timers.get(id)); this.timers.delete(id); this.items.delete(id);
		this.done.set(id, { state: 'cancelled', at: Date.now() }); this.prune(); await this.save();
		return it;
	}
	state(id) { return this.items.has(id) ? { state: 'waiting', due: this.items.get(id).due } : this.done.get(id) || null; }
	async fire(id) {
		const it = this.items.get(id); if (!it) return;
		this.items.delete(id); this.timers.delete(id); await this.save();
		this.done.set(id, { state: 'sending', to: it.to, at: Date.now() }); // a cold chat can take seconds to take it: the page keeps asking
		try { await this.deliver(it); this.done.set(id, { state: 'sent', to: it.to, at: Date.now() }); }
		catch (e) { this.done.set(id, { state: 'failed', to: it.to, text: it.text, error: String(e?.message || e), at: Date.now() }); this.log(`could not send to ${it.to}: ${e?.message || e}`); }
		this.prune();
	}
	prune() { const cut = Date.now() - KEEP_DONE_MS; for (const [k, v] of this.done) if (v.at < cut) this.done.delete(k); }
	stop() { for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
}
