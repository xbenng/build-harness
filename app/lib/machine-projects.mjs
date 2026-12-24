// Projects on paired machines (docs/dev/remote-machines.md, "Choosing a machine"): New chat, the concierge, the task board and voice
// list each machine's own folders next to this server's. A machine's projects are its home, the folders under its projects folders
// (the agent's projects.list), and the folders of its recent chats. Kept per machine and refreshed in the background, so an
// offline machine still shows what it had (marked offline) and nothing waits on a slow one.
// Which machine a new chat of a profile starts on when nothing says otherwise: prefs newMachines { <account>: machine id | 'local' }.

import path from 'node:path';
import { HttpError } from './http.mjs';
import { Kept } from './machine-kept.mjs';

const TTL_MS = 60_000;
const RECENT_MAX = 40;

const base = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;
const tilde = (p, home) => (home && (p === home || p.startsWith(home + '/') || p.startsWith(home + '\\')) ? `~${p.slice(home.length)}` : p);

export class MachineProjects {
	// remotes(): RemoteMachines or null (feature off); machines(): Machines or null
	// dir: the machines' cache folder, where each one's projects are kept for after a restart (DIR/<id>/projects.json, lib/machine-kept.mjs)
	constructor({ remotes, machines, ttlMs = TTL_MS, now = Date.now, dir = null }) {
		this.remotes = remotes; this.machinesOf = machines; this.ttl = ttlMs; this.now = now; this.dir = dir;
		this.cache = new Map(); // id -> { at, home, roots, dirs, platform, flight }
		this.kept = new Map(); // id -> Kept; loadKept() runs once the machine list is read (lib/machines-wire.mjs)
	}
	// a removed machine: its kept file stops being written and is not made again (lib/machines-wire.mjs deletes the folder); -> the write under way
	forget(id) { (this.gone ||= new Set()).add(id); this.cache.delete(id); const k = this.kept.get(id); this.kept.delete(id); return k ? k.stop() : Promise.resolve(); }
	keptOf(id) { if (this.gone?.has(id)) return null; let k = this.kept.get(id); if (!k && this.dir) this.kept.set(id, k = new Kept(path.join(this.dir, id, 'projects.json'))); return k || null; }
	// what each machine had when build last saw it: listed (marked offline) until it is asked again; at 0, so an online one is asked at once
	async loadKept() {
		for (const id of this.ids()) {
			const v = await this.keptOf(id)?.load();
			if (v && !this.cache.has(id)) this.cache.set(id, { at: 0, home: v.home || null, roots: Array.isArray(v.roots) ? v.roots : [], dirs: Array.isArray(v.dirs) ? v.dirs : [] });
		}
	}
	ids() { return this.machinesOf?.()?.list().map((m) => m.id) || []; }
	// paired machines with what New chat and the concierge need: [{ id, name, online, platform, profile, email, home }]
	machines() {
		const ms = this.machinesOf?.(); if (!ms) return [];
		return ms.list().map((x) => {
			const m = this.remotes?.()?.get(x.id), c = this.cache.get(x.id);
			return { id: x.id, name: x.name, online: x.online, platform: x.platform, profile: m?.profile || null, email: m?.auth?.email || null, home: c?.home || m?.info?.home || null };
		});
	}
	// every machine's projects, from the cache (a stale or missing entry is refreshed in the background):
	// [{ name, path, hint, machine, machineName, offline, recent? }]
	list() {
		const out = [];
		for (const m of this.machines()) {
			const c = this.cache.get(m.id);
			if (m.online && (!c || this.now() - c.at > this.ttl)) void this.refresh(m.id);
			out.push(...this.entries(m, c));
		}
		return out;
	}
	entries(m, c) {
		const home = c?.home || m.home, rows = [], seen = new Set();
		const add = (name, p, extra = {}) => { if (!p || seen.has(p)) return; seen.add(p); rows.push({ name, path: p, hint: tilde(p, home), machine: m.id, machineName: m.name, offline: !m.online, ...extra }); };
		if (home) add('Home', home);
		for (const d of c?.dirs || []) add(d.name, d.path);
		for (const p of this.recent(m.id)) add(base(p), p, { recent: true });
		return rows;
	}
	// folders of this machine's chats, newest first (the chat list's rows, which RemoteMachine keeps)
	recent(id) {
		const rows = this.remotes?.()?.get(id)?.lastRows || [];
		const out = [];
		for (const r of [...rows].sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0))) if (r.cwd && !out.includes(r.cwd) && out.length < RECENT_MAX) out.push(r.cwd);
		return out;
	}
	async refresh(id) {
		const c = this.cache.get(id) || {};
		if (c.flight) return c.flight;
		const m = this.remotes?.()?.get(id); if (!m?.online) return null;
		c.flight = m.call('projects.list', {}).then(async (r) => {
			Object.assign(c, { at: this.now(), home: r?.home || c.home || null, roots: Array.isArray(r?.roots) ? r.roots : [], dirs: Array.isArray(r?.dirs) ? r.dirs.filter((d) => d && typeof d.path === 'string') : [] });
			await this.keptOf(id)?.save({ home: c.home, roots: c.roots, dirs: c.dirs }); // the flight ends once it is on disk (Kept.save never rejects)
		}, () => { c.at = this.now(); /* an older agent (no projects.list) or a dropped link: home and recent folders only, asked again later */ })
			.finally(() => { c.flight = null; });
		if (!this.gone?.has(id)) this.cache.set(id, c);
		return c.flight;
	}
	// folders on machine `id` completing a typed path (absolute or ~)
	async complete(id, q) {
		const m = this.remotes?.()?.get(id); if (!m) return [];
		const r = await m.call('folders.complete', { q: String(q || '').slice(0, 1000) }).catch(() => []);
		const home = this.cache.get(id)?.home || m.info?.home;
		return (Array.isArray(r) ? r : []).filter((x) => typeof x?.path === 'string').map((x) => ({ name: base(x.path), path: x.path, hint: tilde(x.path, home), machine: id }));
	}
	// where a new chat on machine `id` starts when no folder is given: its home
	async home(id) {
		const c = this.cache.get(id), m = this.remotes?.()?.get(id);
		if (c?.home || m?.info?.home) return c?.home || m.info.home;
		await this.refresh(id);
		return this.cache.get(id)?.home || null;
	}
	// a machine named by id or (case-insensitively) by name; 'local' / '' / this server's own words = null
	resolve(name) {
		const s = String(name || '').trim().toLowerCase();
		if (!s || ['local', 'this computer', 'this server', 'build', 'here'].includes(s)) return null;
		const ms = this.machines();
		return ms.find((m) => m.id === s) || ms.find((m) => m.name.toLowerCase() === s) || ms.find((m) => m.name.toLowerCase().startsWith(s)) || undefined; // undefined: named but unknown
	}
}

// the folder a new chat on machine `m` starts in: that machine's own path, which must exist there. None = its home, ~/x = in its home
export async function folderThere(chat, m, given) {
	let cwd = String(given ?? '').trim();
	const home = !cwd || cwd === '~' || /^~[\\/]/.test(cwd) ? await chat.machineProjects?.home(m.id) : null;
	if (!cwd) cwd = home || '';
	else if (home && cwd.startsWith('~')) cwd = home + cwd.slice(1);
	if (!cwd) throw Object.assign(new Error(`${m.label} is offline, and build does not know its home folder yet: give a full path`), { status: 409 });
	await m.checkCwd(cwd);
	return cwd;
}

// prefs.newMachines: { <account>: machine id | 'local' }. Validated against the accounts and the paired machines.
export function putNewMachine(P, b, ev, { accounts, machineIds }) {
	if (!b.newMachine || typeof b.newMachine !== 'object') return false;
	const { account, machine } = b.newMachine;
	if (!accounts.some((a) => a.name === account)) throw new HttpError(400, 'unknown account');
	if (typeof machine !== 'string' || (machine !== 'local' && !machineIds().includes(machine))) throw new HttpError(400, 'machine is "local" or a paired machine\'s id');
	P.newMachines ||= {};
	if (machine === 'local') delete P.newMachines[account]; else P.newMachines[account] = machine;
	ev.newMachines = P.newMachines;
	return true;
}
// the machine new chats of `account` start on: a paired machine's id, or 'local' (also when the saved one is no longer paired)
export function newMachineFor(P, account, machineIds) {
	const id = P?.newMachines?.[account];
	return id && machineIds().includes(id) ? id : 'local';
}
