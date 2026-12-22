// The memory explorer over this server and its paired machines (issue #39). Each machine's agent runs the same explorer over its own
// Claude folder (agent/memory.mjs); here its folders join the list as one more profile, named `m:<machine id>` (accounts[].machine and
// .label say which machine), and every call about one goes to that machine. A machine that is offline keeps the folders it had when
// last asked, marked offline and read-only; one never asked yet is left out. Moving notes works within one computer only, and Promote
// (the shared notes) is for this server's notes. A machine's Undo id is `m:<machine id>:<its id>`, so Undo finds the machine again.
import { MemError } from './memory.mjs';

const PRE = 'm:';
const ASK_MS = 8000; // a list waits this long for a machine, then shows its last copy
export const machineOf = (account) => (typeof account === 'string' && account.startsWith(PRE) ? account.slice(PRE.length) : null);
// the machine's answer with its own profile name (agent/memory.mjs ME) turned into ours
function rename(v, acct, depth = 0) {
	if (depth > 6 || !v || typeof v !== 'object') return v;
	if (Array.isArray(v)) return v.map((x) => rename(x, acct, depth + 1));
	const o = {}; for (const [k, x] of Object.entries(v)) o[k] = (k === 'account' || k === 'toAccount') && x === 'machine' ? acct : rename(x, acct, depth + 1);
	return o;
}
const TRASH_ID = /^[a-z0-9]+-[0-9a-f]{6}$/;

export class MemoryHub {
	/* local: this server's Memory (lib/memory.mjs). remotes(): RemoteMachines (get(id) -> {label, online, call}) or null. machines(): [{id, name,
	   online}] every paired machine. namesOf(id): {places: [{name, path}], cwds: [path]} what this server knows of that machine's folders. */
	constructor({ local, remotes = () => null, machines = () => [], namesOf = () => ({ places: [], cwds: [] }), askMs = ASK_MS }) {
		Object.assign(this, { local, remotes, machines, namesOf, askMs });
		this.last = new Map(); // machine id -> its last list answer
	}
	async ask(id, method, args = {}, timeoutMs = 0) {
		const m = this.remotes()?.get(id); if (!m) throw new MemError(404, 'That machine is not paired any more.');
		const { places, cwds } = this.namesOf(id);
		try { return rename(await m.call(`memory.${method}`, { args, places, cwds }, timeoutMs ? { timeoutMs } : undefined), PRE + id); }
		catch (e) {
			const st = /^HTTP(\d{3})$/.exec(e?.code || '')?.[1];
			if (st) throw new MemError(Number(st), e.message);
			if (e?.code === 'ENOMETHOD') throw new MemError(409, `${m.label} has an older build agent without the memory explorer. It updates itself when it next connects.`);
			if (e?.status) throw new MemError(e.status, e.message);
			throw e;
		}
	}
	async list() {
		const ms = this.machines();
		const [mine, ...theirs] = await Promise.all([this.local.list(), ...ms.map(async (m) => {
			if (m.online) { try { const v = await this.ask(m.id, 'list', {}, this.askMs); this.last.set(m.id, v); return { m, v, offline: false }; } catch {} }
			const v = this.last.get(m.id); return v ? { m, v, offline: true } : null;
		})]);
		const out = { ...mine, accounts: [...mine.accounts], folders: [...mine.folders], leftovers: [...mine.leftovers], gaps: [...mine.gaps] };
		for (const t of theirs) {
			if (!t) continue;
			const acct = PRE + t.m.id, a = t.v.accounts?.[0] || {};
			out.accounts.push({ ...a, name: acct, machine: t.m.id, label: t.m.name, writable: Boolean(a.writable) && !t.offline, offline: t.offline });
			for (const k of ['folders', 'leftovers', 'gaps']) out[k].push(...(t.v[k] || []).map((r) => ({ ...r, machine: t.m.id, machineName: t.m.name })));
		}
		const key = (r) => -(r.lastWritten || 0);
		out.folders.sort((x, y) => key(x) - key(y)); out.leftovers.sort((x, y) => key(x) - key(y)); out.gaps.sort((x, y) => y.chats - x.chats);
		return out;
	}
	folder(account, folder) { const id = machineOf(account); return id ? this.ask(id, 'folder', { folder }) : this.local.folder(account, folder); }
	note(account, folder, file) { const id = machineOf(account); return id ? this.ask(id, 'note', { folder, file }) : this.local.note(account, folder, file); }
	// one computer's change: its own call, with the machine's Undo id marked
	async change(method, b) {
		const id = machineOf(b.account);
		if ('toAccount' in b && machineOf(b.toAccount) !== id) throw new MemError(400, 'Notes move between folders on the same computer only.');
		if (!id) return this.local[method](b);
		const r = await this.ask(id, method, b);
		return r && typeof r === 'object' && TRASH_ID.test(r.undo || '') ? { ...r, undo: `${PRE}${id}:${r.undo}` } : r;
	}
	save(b) { return this.change('save', b); }
	remove(b) { return this.change('remove', b); }
	move(b) { return this.change('move', b); }
	fix(b) { return this.change('fix', b); }
	drop(b) { return this.change('drop', b); }
	merge(b) { return this.change('merge', b); }
	undo(b) {
		const m = /^m:([A-Za-z0-9._-]{1,80}):([a-z0-9]+-[0-9a-f]{6})$/.exec(String(b?.id || ''));
		return m ? this.ask(m[1], 'undo', { id: m[2] }) : this.local.undo(b);
	}
	async promote(b) { if (machineOf(b.account)) throw new MemError(400, 'Promote works on this server’s notes only.'); return this.local.promote(b); }
}
