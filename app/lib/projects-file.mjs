// The projects file (DATA_DIR/projects.json, or PROJECTS_FILE): per-project facts for the task board's dispatcher (about, aliases,
// account, auto, merge, ship, hide, instructions; see docs/features/task-board.md "Projects file"). This module is its one owner: the dispatcher's
// read (Board.catalog(), moved here unchanged from lib/board.mjs: synchronous, re-read only when the mtime changes) and the memory
// explorer's project settings (Ben, 2026-12-01: "Project settings" on the #/projects page): an async read and a write of one entry,
// one at a time, temp file + rename, refused when the entry changed since the page loaded it, other entries and fields kept as written.
import fs from 'node:fs/promises';
import { statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class ProjectsError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new ProjectsError(400, m);
// a key: a folder name under the workspace, a relative path inside it (clients/acme-app), Home or Scratch
export const validKey = (k) => typeof k === 'string' && k.length > 0 && k.length <= 200 && !k.startsWith('_') && !k.startsWith('/') && !k.split('/').some((s) => !s || s === '.' || s === '..');
const str = (v, max, what) => { if (typeof v !== 'string') throw bad(`${what}: text`); v = v.replace(/\s+/g, ' ').trim(); if (v.length > max) throw bad(`${what}: at most ${max} characters`); return v; };
const bool = (v, what) => { if (typeof v !== 'boolean') throw bad(`${what}: true or false`); return v; };
// the fields the page edits; each validator answers the value to store (null = remove the field)
export const FIELDS = {
	about: (v) => str(v, 400, 'about') || null,
	aliases: (v) => { if (!Array.isArray(v) || v.length > 12) throw bad('aliases: a list of at most 12 names (the dispatcher reads 12)'); const l = [...new Set(v.map((x) => str(x, 60, 'an alias')).filter(Boolean))]; return l.length ? l : null; },
	account: (v, { accounts }) => { if (v === '') return null; if (!accounts.includes(v)) throw bad('account: one of the profiles'); return v; },
	auto: (v) => bool(v, 'auto'),
	merge: (v) => bool(v, 'merge'),
	ship: (v) => { if (v === false) return null; if (v === true) return true; const s = typeof v === 'string' ? v.trim() : null; if (s == null || s.length > 3000) throw bad('ship: true, false or the project’s own steps (at most 3000 characters, what the dispatcher passes on)'); if (!s) throw bad('ship: write the steps, or pick Yes or No'); return s; },
	hide: (v) => bool(v, 'hide') || null,
	// the user's own instructions for tasks in this project, added to the board's note (lib/task-notes.mjs; issue #148). Line breaks kept
	instructions: (v) => { if (typeof v !== 'string') throw bad('instructions: text'); v = v.replace(/\r\n/g, '\n').trim(); if (v.length > 3000) throw bad('instructions: at most 3000 characters'); return v || null; },
};
// the file's own layout: one entry per line, `{ "k": v, ... }`, as it was written by hand
const inline = (v) => (Array.isArray(v) ? `[${v.map(inline).join(', ')}]` : v && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(', ')} }` : JSON.stringify(v));
export const layout = (d) => `{\n${Object.entries(d).map(([k, v]) => `  ${JSON.stringify(k)}: ${inline(v)}`).join(',\n')}\n}\n`;
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export class ProjectsFile {
	constructor(file) { this.file = file; this.cat = { at: -1, info: {} }; this.chain = Promise.resolve(); }
	// the dispatcher's read (grandfathered sync code, moved from lib/board.mjs): the last good copy when the file is unreadable
	info() {
		let at = 0; try { at = statSync(this.file).mtimeMs; } catch {}
		if (at !== this.cat.at) { let info = {}; if (at) { try { info = JSON.parse(readFileSync(this.file, 'utf8')); } catch (e) { console.error('[board] projects file unreadable:', e.message); info = this.cat.info; } } this.cat = { at, info }; } // state-ok: keeps the last good copy; put() refuses to write over a bad file
		return this.cat.info;
	}
	async read() {
		let t; try { t = await fs.readFile(this.file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
		try { const d = JSON.parse(t); if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('not an object'); return d; }
		catch (e) { throw new ProjectsError(409, `The projects file is not valid JSON (${e.message}); fix it by hand first: ${this.file}`); }
	}
	// GET: one project's entry ({} when it has none) and the field names the page edits
	async entry(key) { if (!validKey(key)) throw bad('bad project name'); const d = await this.read(); const e = d[key]; return { key, entry: e && typeof e === 'object' && !Array.isArray(e) ? e : {}, file: this.file }; }
	// PUT: set the fields in `change` (null removes one), refused (409) when the entry is no longer `before`
	put(key, change, before, { accounts = [] } = {}) {
		const run = this.chain.then(async () => {
			if (!validKey(key)) throw bad('bad project name');
			if (!change || typeof change !== 'object' || Array.isArray(change)) throw bad('change: an object of fields');
			const d = await this.read(); const cur = d[key] && typeof d[key] === 'object' && !Array.isArray(d[key]) ? d[key] : {};
			if (!same(Object.keys(cur).length ? cur : null, before && Object.keys(before).length ? before : null)) throw new ProjectsError(409, 'This project’s settings changed since you opened them (another chat or a hand edit). Reopen and try again.');
			const next = { ...cur };
			for (const [k, v] of Object.entries(change)) {
				if (!Object.hasOwn(FIELDS, k)) throw bad(`unknown field: ${k}`);
				const val = v === null ? null : FIELDS[k](v, { accounts });
				if (val === null) delete next[k]; else next[k] = val;
			}
			if (Object.keys(next).length) d[key] = next; else delete d[key];
			await fs.mkdir(path.dirname(this.file), { recursive: true });
			const tmp = `${this.file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
			let mode = 0o600; try { mode = (await fs.stat(this.file)).mode & 0o777; } catch {} // keep the file's mode (the live one is 600)
			await fs.writeFile(tmp, layout(d), { mode }); await fs.chmod(tmp, mode); await fs.rename(tmp, this.file);
			return { key, entry: next, file: this.file };
		});
		this.chain = run.catch(() => {});
		return run;
	}
}
