// Progress bars (build-progress; ChatManager.pollProgress in lib/chat.mjs): the lines a chat's commands appended, applied to its bars,
// for a chat here (read from DATA/progress/<id>.jsonl) and for one on a paired machine (issue #44: its agent keeps the file there and
// answers progress.read, agent/progress.mjs). A machine is asked at most once a second per chat, one question at a time.

// apply appended JSON lines to v.bars; true when a bar changed
export function applyProgress(v, text, now = Date.now()) {
	let changed = false;
	for (const line of String(text).split('\n')) {
		if (!line.startsWith('{')) continue;
		let r; try { r = JSON.parse(line); } catch { continue; }
		const id = String(r.id || 'main').slice(0, 40); let b = v.bars.get(id);
		if (!b || b.done) { if (v.bars.size >= 8 && !b) continue; b = { id, t0: now, n0: null, label: '' }; v.bars.set(id, b); }
		if (typeof r.label === 'string' && r.label) b.label = r.label.slice(0, 80);
		if (Number.isFinite(r.n)) { if (b.n0 == null) { b.n0 = r.n; b.t0 = now; } b.n = r.n; }
		if (Number.isFinite(r.total) && r.total > 0) b.total = r.total;
		if (Number.isFinite(r.pct)) { b.pct = Math.max(0, Math.min(100, r.pct)); if (b.p0 == null) { b.p0 = b.pct; b.t0 = now; } }
		if (r.done) { b.done = true; b.ok = r.ok !== false; b.doneAt = now; }
		b.at = now; changed = true;
	}
	return changed;
}
// a finished bar stays 6 s; one silent for 30 min goes. true when one went
export function expireBars(v, now = Date.now()) {
	let changed = false;
	for (const [id, b] of v.bars) if ((b.done && now - b.doneAt > 6000) || now - b.at > 30 * 60_000) { v.bars.delete(id); changed = true; }
	return changed;
}
const push = (v) => v.emit({ t: 'status', status: v.status() }, { store: false });
// a chat on a paired machine: what its agent's file grew by since v.progOff (an agent from before this answers ENOMETHOD: no bars)
export function pollRemote(mgr, v, now = Date.now(), everyMs = 1000) {
	if (v.progAsking || v.progOld || now - (v.progAt || 0) < everyMs) { if (expireBars(v, now)) push(v); return null; }
	if (!v.live) { if (expireBars(v, now)) push(v); return null; }
	const m = mgr.machineOf(v);
	if (typeof m?.call !== 'function') { if (expireBars(v, now)) push(v); return null; } // removed while its chat is awake (lib/machine.mjs MissingMachine)
	v.progAt = now; v.progAsking = true;
	let asked; try { asked = Promise.resolve(m.call('progress.read', { session: v.id, off: v.progOff || 0 }, { timeoutMs: 5000 })); } catch (e) { asked = Promise.reject(e); }
	return asked.then((r) => {
		let changed = false;
		const size = Number.isSafeInteger(r?.size) && r.size >= 0 ? r.size : null; // the machine's answer, checked
		if (size == null) return;
		if (size < (v.progOff || 0)) v.progOff = 0; // a new process started the file over: read it from the start next time
		else if (typeof r.data === 'string' && r.data) { changed = applyProgress(v, Buffer.from(r.data, 'base64').toString('utf8'), Date.now()); v.progOff = size; }
		if (expireBars(v, Date.now()) || changed) push(v);
	}, (e) => { if (e?.code === 'ENOMETHOD') v.progOld = true; }).finally(() => { v.progAsking = false; });
}
