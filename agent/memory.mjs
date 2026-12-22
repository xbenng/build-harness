// This machine's Claude Code memory for build's Projects page (issue #39): the server's own explorer (app/lib/memory.mjs) over this
// machine's Claude folder, as agent/tools.mjs does for Tools & connectors. The server shows the folders next to its own, tagged with
// the machine, and every read and change of one comes here. Deleted notes go to memory-trash in the agent's folder (Undo brings them
// back). The server sends the names it knows for this machine's folders with each call (places: its projects here; cwds: its chats'
// folders here), since only it knows them. Not here: the shared prompt (Promote), memory-dream's run logs and the projects file, which
// are the server's; a folder here has no project key. Never looked in: folders macOS asks about first (tools.mjs asksFirst). An error keeps its HTTP status in its code (HTTP409), which the mesh carries.
import os from 'node:os';
import { Memory } from '../app/lib/memory.mjs';
import { asksFirst } from './tools.mjs';

export const ME = 'machine';
class OnMachine extends Memory { keyOf() { return null; } } // a machine's Home is not the server's Home project
const strs = (v, max) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length < 4096).slice(0, max) : null);
let kept = null;
export function machineMemory(dir, env = process.env) {
	const dataDir = dir || os.tmpdir();
	if (kept?.dataDir === dataDir) return kept.api;
	const ctx = { places: [], cwds: [] };
	const m = new OnMachine({ accounts: [{ name: ME, dir: env.CLAUDE_CONFIG_DIR || null }], home: os.homedir(), dataDir, live: true, skip: asksFirst,
		places: () => ctx.places, cwds: async () => ctx.cwds });
	const run = (fn) => async (p = {}) => {
		const places = Array.isArray(p.places) ? p.places.filter((x) => x && typeof x.path === 'string' && typeof x.name === 'string').slice(0, 2000).map((x) => ({ name: x.name, path: x.path })) : null;
		const cwds = strs(p.cwds, 20000);
		if (places) ctx.places = places; if (cwds) ctx.cwds = cwds;
		try { return await fn(p.args && typeof p.args === 'object' ? p.args : {}); }
		catch (e) { if (e?.status) e.code = `HTTP${e.status}`; throw e; }
	};
	const own = (a) => ({ ...a, account: ME, ...(a.toAccount !== undefined ? { toAccount: ME } : {}) });
	const api = {
		list: run(() => m.list()),
		folder: run((a) => m.folder(ME, String(a.folder || ''))),
		note: run((a) => m.note(ME, String(a.folder || ''), String(a.file || ''))),
		save: run((a) => m.save(own(a))), remove: run((a) => m.remove(own(a))), undo: run((a) => m.undo({ id: String(a.id || '') })),
		move: run((a) => m.move(own(a))), fix: run((a) => m.fix(own(a))), drop: run((a) => m.drop(own(a))), merge: run((a) => m.merge(own(a)))
	};
	kept = { dataDir, api };
	return api;
}
