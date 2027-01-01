// Linked projects (issue #153): memory folders that are one project on several machines or profiles, linked by hand on the Projects
// page (a same folder name only suggests a link there, it never makes one). This module is the one owner of DATA_DIR/project-links.json:
//   { links: [ { id, members: [ { account, folder } ] } ] }   account: a profile name, or `m:<machine id>` for a paired machine's memory
// A folder is in at most one link; linking folders that are already in links merges those links. A link keeps two members or more.
// Async reads and writes, one change at a time, each written to a temp file renamed into place.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadState } from './store.mjs';

export class LinksError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new LinksError(400, m);
const MAX_MEMBERS = 20, MAX_LINKS = 500;
const okStr = (s) => typeof s === 'string' && s.length > 0 && s.length <= 400 && !/[\0\n]/.test(s);
const member = (m) => { if (!m || typeof m !== 'object' || !okStr(m.account) || !okStr(m.folder)) throw bad('a member is {account, folder}'); return { account: m.account, folder: m.folder }; };
const mkey = (m) => `${m.account}\0${m.folder}`;
const isShape = (d) => Boolean(d) && typeof d === 'object' && Array.isArray(d.links);
// what is kept of a file written by hand: well-formed members, each folder once, links of two or more
function tidy(links) {
	const seen = new Set(), out = [];
	for (const l of links) {
		if (!l || typeof l !== 'object' || !Array.isArray(l.members)) continue;
		const members = [];
		for (const m of l.members) { let x; try { x = member(m); } catch { continue; } if (seen.has(mkey(x))) continue; seen.add(mkey(x)); members.push(x); }
		if (members.length >= 2) out.push({ id: okStr(l.id) ? l.id : crypto.randomBytes(6).toString('hex'), members });
	}
	return out;
}

export class ProjectLinks {
	constructor(file) { this.file = file; this.state = null; this.chain = Promise.resolve(); }
	async load() {
		if (!this.state) { const r = await loadState(this.file, () => ({ links: [] }), { isOk: isShape }); this.state = { links: tidy(r.data.links), writable: r.writable }; }
		return this.state;
	}
	async list() { return { links: (await this.load()).links }; }
	async save(links) {
		const st = await this.load();
		if (!st.writable) throw new LinksError(409, `${path.basename(this.file)} could not be read, so it is not saved over; fix or remove it first: ${this.file}`);
		await fs.mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
		try { await fs.writeFile(tmp, JSON.stringify({ links }, null, 1) + '\n', { mode: 0o600 }); await fs.rename(tmp, this.file); }
		catch (e) { await fs.rm(tmp, { force: true }); throw e; }
		st.links = links;
		return { links };
	}
	one(fn) { const run = this.chain.then(fn); this.chain = run.catch(() => {}); return run; }
	// link these folders (two or more) into one project: links they are already in are merged into it
	link(members) {
		return this.one(async () => {
			if (!Array.isArray(members)) throw bad('members: a list of {account, folder}');
			const want = []; for (const m of members) { const x = member(m); if (!want.some((w) => mkey(w) === mkey(x))) want.push(x); }
			if (want.length < 2) throw bad('link two different folders or more');
			const { links } = await this.load(), keys = new Set(want.map(mkey));
			const touched = links.filter((l) => l.members.some((m) => keys.has(mkey(m))));
			const all = [...touched.flatMap((l) => l.members), ...want].filter((m, i, a) => a.findIndex((y) => mkey(y) === mkey(m)) === i);
			if (all.length > MAX_MEMBERS) throw bad(`a project links at most ${MAX_MEMBERS} folders`);
			const rest = links.filter((l) => !touched.includes(l));
			if (!touched.length && rest.length >= MAX_LINKS) throw bad(`at most ${MAX_LINKS} linked projects`);
			const merged = { id: touched[0]?.id || crypto.randomBytes(6).toString('hex'), members: all };
			return this.save([...rest, merged]);
		});
	}
	// take one folder out of its link (a link left with one folder is gone); a folder in no link is a no-op
	unlink(m) {
		return this.one(async () => {
			const x = member(m), { links } = await this.load();
			const next = links.map((l) => ({ ...l, members: l.members.filter((y) => mkey(y) !== mkey(x)) })).filter((l) => l.members.length >= 2);
			if (next.length === links.length && next.every((l, i) => l.members.length === links[i].members.length)) return { links };
			return this.save(next);
		});
	}
}
