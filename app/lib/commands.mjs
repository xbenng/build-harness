// The slash commands and skills a chat can run, for the message box's / list. claude names them only when its process starts, so a chat
// that is asleep (every chat after a restart of build) had an empty list until its next message. This remembers the last list per
// machine, profile and folder (DATA_DIR/commands.json), with each command's one-line description, and answers GET /api/sessions/:id/commands.
// Before any chat ran on a machine and profile, claude is asked there once (`ask`, set by server.mjs; on a machine lib/machine-tools.mjs commands): started in
// the home folder, its list read, and stopped, with no message sent. A project's own skills join with the first chat that runs in it.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadStateSync } from './store.mjs';
import { isRemote } from './machine.mjs';

const MAX_FOLDERS = 60, MAX_NAMES = 1000, DESC = 140, FRESH = 24 * 3600_000, RETRY = 10 * 60_000; // folders kept per machine and profile (the oldest go), names per list, characters of a description; how long an asked list counts, and the wait after a failed ask
const NAME = /^[^\s/]{1,120}$/;
const keyOf = (v) => `${v.machine || 'local'}|${v.account || ''}`;
const said = (c) => (c.descriptionEnding && c.description.endsWith(c.descriptionEnding) ? c.description.slice(0, -c.descriptionEnding.length) : c.description); // without claude's own " (user)"
const oneLine = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > DESC ? `${t.slice(0, DESC - 1)}…` : t; };

export class CommandMemory {
	constructor(dataDir, { saveMs = 1000, now = Date.now } = {}) {
		this.file = dataDir ? path.join(dataDir, 'commands.json') : null; this.saveMs = saveMs; this.now = now; this.timer = null; this.writing = Promise.resolve(); this.ask = null; this.asking = new Map(); this.failed = new Map();
		const r = this.file ? loadStateSync(this.file, () => ({})) : { data: {}, writable: true }; this.d = r.data; this.readOnly = !r.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
	}
	// a process started: `names` from its init message; describe(): its commands with descriptions, asked once, never awaited by the chat
	learn(v, names, describe = null, skills = null) {
		names = [...new Set((names || []).filter((n) => typeof n === 'string' && NAME.test(n)))].slice(0, MAX_NAMES);
		if (!names.length || !v.cwd) return;
		const e = (this.d[keyOf(v)] ||= { folders: {}, desc: {} });
		e.folders[v.cwd] = { at: this.now(), names, ...(Array.isArray(skills) ? { skills: names.filter((n) => skills.includes(n)) } : {}) };
		const old = Object.entries(e.folders).sort((a, b) => b[1].at - a[1].at).slice(MAX_FOLDERS); for (const [cwd] of old) delete e.folders[cwd];
		this.save();
		if (describe) Promise.resolve().then(describe).then((list) => {
			for (const c of list || []) if (c?.name && NAME.test(c.name) && c.description) e.desc[c.name] = oneLine(said(c));
			const used = new Set([...(e.home?.names || []), ...Object.values(e.folders).flatMap((f) => f.names)]); for (const n of Object.keys(e.desc)) if (!used.has(n)) delete e.desc[n];
			this.save();
		}).catch(() => {});
	}
	// does this chat's list have to be asked for? Not with its folder known, nor with two others there (what they share is the machine's own)
	wants(v) {
		const k = keyOf(v), e = this.d[k];
		return !!this.ask && !v.live?.commands?.length && !e?.folders[v.cwd] && Object.keys(e?.folders || {}).length < 2 && !(this.now() - e?.home?.at < FRESH) && !(this.now() - this.failed.get(k) < RETRY);
	}
	// ask claude there, one at a time per machine and profile; resolves when the list is in, or could not be had (offline, claude missing)
	async fill(v) {
		const k = keyOf(v); if (!this.wants(v)) return;
		if (!this.asking.has(k)) this.asking.set(k, (async () => {
			try {
				const list = ((await this.ask({ machine: isRemote(v.machine) ? v.machine : null, account: v.account || '' })) || []).filter((c) => typeof c?.name === 'string' && NAME.test(c.name)).slice(0, MAX_NAMES);
				if (!list.length) throw new Error('no commands');
				const e = (this.d[k] ||= { folders: {}, desc: {} }); e.home = { at: this.now(), names: [...new Set(list.map((c) => c.name))] };
				for (const c of list) if (c.description) e.desc[c.name] = oneLine(said(c));
				this.failed.delete(k); this.save();
			} catch (e) { this.failed.set(k, this.now()); console.error(`[commands] ${k}: could not ask claude for its list: ${e.message}`); }
			finally { this.asking.delete(k); }
		})());
		await this.asking.get(k);
	}
	// [{ name, desc }] for a chat: its running process's own list, else the last one seen in its folder, else what claude said in the
	// home folder there, else what most folders of that machine and profile have (its own skills, not another project's)
	for(v) {
		const e = this.d[keyOf(v)], live = v.live?.commands;
		const names = live?.length ? live : e?.folders[v.cwd]?.names || (Object.keys(e?.folders || {}).length < 2 && e?.home?.names) || this.common(e);
		return names.map((name) => ({ name, desc: e?.desc[name] || '' }));
	}
	// the skills seen in a profile here, or on a machine, for Tools & connectors: [{ name, desc, folder }]. folder: seen only in that one
	// although others are known, so it is that project's own
	skills({ machine = null, account = '' }) {
		const es = Object.entries(this.d).filter(([k]) => (machine ? k.startsWith(`${machine}|`) : k === keyOf({ account }))).map(([, e]) => e), at = new Map(); let n = 0;
		for (const e of es) for (const [cwd, f] of Object.entries(e?.folders || {})) if (Array.isArray(f.skills)) { n++; for (const s of f.skills) { const x = at.get(s) || at.set(s, { desc: '', in: new Set() }).get(s); x.in.add(cwd); x.desc ||= e.desc?.[s] || ''; } }
		return [...at].map(([name, x]) => ({ name, desc: x.desc, folder: n > 2 && x.in.size === 1 ? [...x.in][0] : null })).sort((a, b) => a.name.localeCompare(b.name));
	}
	common(e) {
		const lists = Object.values(e?.folders || {}).sort((a, b) => b.at - a.at).map((f) => f.names), n = new Map();
		for (const l of lists) for (const c of l) n.set(c, (n.get(c) || 0) + 1);
		return [...n].filter(([, k]) => k * 2 >= lists.length).map(([c]) => c);
	}
	save() { if (!this.file || this.readOnly || this.timer) return; this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.saveMs); this.timer.unref?.(); }
	flush() {
		if (!this.file || this.readOnly) return this.writing;
		const tmp = `${this.file}.${process.pid}.tmp`, text = JSON.stringify(this.d);
		return (this.writing = this.writing.then(async () => { await fs.writeFile(tmp, text); await fs.rename(tmp, this.file); }).catch((e) => console.error('[commands] save', e.message)));
	}
}

// what claude lists at start: [{ name, description }]. No message is sent and nothing is saved; MCP servers and hooks stay off
export async function askCommands({ query, env, cwd, spawn, timeoutMs = 30_000 }) {
	let stop, timer; const hold = new Promise((r) => (stop = r)); async function* input() { await hold; }
	const e = { ...env }; delete e.BUILD_PROGRESS;
	const q = query({ prompt: input(), options: { cwd, env: e, persistSession: false, settingSources: ['user'], settings: { disableAllHooks: true }, strictMcpConfig: true, permissionMode: 'default', ...(spawn ? { spawnClaudeCodeProcess: spawn } : {}), stderr: () => {} } });
	const pump = (async () => { for await (const _ of q) { /* nothing is ever asked */ } })().catch(() => {});
	try { return await Promise.race([q.supportedCommands(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('claude did not answer')), timeoutMs); })]); }
	finally { clearTimeout(timer); stop(); try { q.close?.(); } catch {} void pump; }
}
