// The memory explorer (Ben, 2026-11-30: "Create a project explorer view so we can manage each project's memory"; spec
// docs/research/2026-11-30-project-explorer-spec.md, feature notes docs/features/memory-explorer.md).
// Claude Code's auto-memory is plain files: <config>/projects/<folder>/memory/, one folder per profile × working folder (the
// folder is the cwd with every non-alphanumeric turned into '-'), holding MEMORY.md (the index loaded at chat start, cut off after
// 200 lines) and one note per fact with frontmatter name / description / metadata.type. This module lists those folders for every
// profile, reads a folder's notes and their health, and makes the page's changes: edit, delete (to DATA_DIR/memory-trash, with
// undo), move to another folder, index fixes, and a leftover folder's merge or removal.
// Request-path code: fs.promises only (the memory folders are on the local disk; memory-dream's run logs are on the NAS and are
// read with a timeout, in the background, keeping the last good copy). Parsed notes are cached by mtime and size, so a list
// with nothing changed stats files and reads none.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { nasStat, probe, onNas } from './nas.mjs';
import { addPromoted, removePromoted, promotedBlock } from './shared-prompt.mjs';

export const INDEX = 'MEMORY.md';
export const INDEX_CAP = 200; // Claude Code loads the first 200 lines of MEMORY.md
export const TYPES = ['feedback', 'project', 'reference', 'user'];
export const encodeFolder = (p) => String(p).replace(/[^a-zA-Z0-9]/g, '-');
const FOLDER_RE = /^[A-Za-z0-9-]{1,400}$/;
const NOTE_RE = /^(?![.-])[A-Za-z0-9._ -]{1,150}\.md$/;
export const validFolder = (f) => typeof f === 'string' && FOLDER_RE.test(f);
export const validNote = (f) => typeof f === 'string' && NOTE_RE.test(f) && f !== INDEX && !f.includes('..');

export class MemError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new MemError(400, m);

/* ---------- frontmatter ---------- */
const unquote = (v) => { v = v.trim(); if (/^"(.*)"$/.test(v)) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } } if (/^'(.*)'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'"); return v; };
// { head: the '---' block as written (with its closing line and newline) or '', body, front: {name, description, type} }
export function parseNote(text) {
	text = String(text ?? '');
	const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
	if (!m) return { head: '', body: text, front: {} };
	const front = {}; const lines = m[1].split(/\r?\n/);
	let parent = null;
	for (let i = 0; i < lines.length; i++) {
		const L = lines[i]; const kv = /^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/.exec(L); if (!kv) continue;
		const [, ind, key, raw] = kv;
		if (!ind) parent = raw.trim() ? null : key;
		let val = raw;
		if (/^[>|][-+]?$/.test(raw.trim())) { // a folded or literal block: the more-indented lines after it
			const parts = []; while (i + 1 < lines.length && (/^\s*$/.test(lines[i + 1]) || lines[i + 1].match(/^\s*/)[0].length > ind.length)) parts.push(lines[++i].trim());
			val = parts.join(raw.trim()[0] === '|' ? '\n' : ' ').trim();
		} else if (raw.trim()) { // a plain or quoted value continued on more-indented lines (YAML folds them with a space)
			const parts = [raw.trim()]; while (i + 1 < lines.length && /\S/.test(lines[i + 1]) && lines[i + 1].match(/^\s*/)[0].length > ind.length && !(!ind && /^\s+[A-Za-z_][\w-]*:(\s|$)/.test(lines[i + 1]) && parent)) parts.push(lines[++i].trim());
			val = unquote(parts.join(' '));
		} else val = '';
		if (!ind && (key === 'name' || key === 'description' || key === 'type')) { if (key !== 'type' || front.type == null) front[key] = val; }
		else if (ind && parent === 'metadata' && key === 'type') front.type = val;
	}
	return { head: m[0], body: text.slice(m[0].length), front };
}
const yamlVal = (v) => { v = String(v ?? '').replace(/\r?\n/g, ' ').trim(); return v === '' || /^[\s>|!&*%@`"'{[\]#,?-]|: | #|:$/.test(v) || /^(true|false|null|yes|no|~|\d[\d.e+-]*)$/i.test(v) ? JSON.stringify(v) : v; };
// the same text with name / description / type set (other frontmatter lines kept as written); a note without frontmatter gets one
export function setFront(text, { name, description, type }) {
	const p = parseNote(text);
	if (!p.head) {
		if (!name && !description && !type) return p.body;
		return `---\n${name ? `name: ${yamlVal(name)}\n` : ''}${description ? `description: ${yamlVal(description)}\n` : ''}${type ? `metadata:\n  type: ${yamlVal(type)}\n` : ''}---\n\n${p.body.replace(/^\n+/, '')}`;
	}
	const nl = p.head.includes('\r\n') ? '\r\n' : '\n';
	const inner = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(p.head)[1].split(/\r?\n/);
	// the key's continuation lines: more-indented ones, through blank lines inside a block (not trailing blank lines)
	const span = (i) => { const ind = inner[i].match(/^\s*/)[0].length; let j = i; for (let k = i + 1; k < inner.length; k++) { if (!/\S/.test(inner[k])) continue; if (inner[k].match(/^\s*/)[0].length > ind) j = k; else break; } return j; };
	const put = (re, line) => { const i = inner.findIndex((L) => re.test(L)); if (i < 0) return false; inner.splice(i, span(i) - i + 1, line); return true; };
	if (name != null && !put(/^name:/, `name: ${yamlVal(name)}`)) inner.unshift(`name: ${yamlVal(name)}`);
	if (description != null && !put(/^description:/, `description: ${yamlVal(description)}`)) { const n = inner.findIndex((L) => /^name:/.test(L)); inner.splice(n + 1, 0, `description: ${yamlVal(description)}`); }
	if (type != null) {
		const md = inner.findIndex((L) => /^metadata:\s*$/.test(L));
		let done = false;
		if (md >= 0) for (let i = md + 1; i < inner.length && /^\s+\S/.test(inner[i]); i++) if (/^\s+type:/.test(inner[i])) { inner[i] = `${inner[i].match(/^\s+/)[0]}type: ${yamlVal(type)}`; done = true; break; }
		if (!done) done = put(/^type:/, `type: ${yamlVal(type)}`);
		if (!done) { if (md >= 0) inner.splice(md + 1, 0, `  type: ${yamlVal(type)}`); else inner.push('metadata:', `  type: ${yamlVal(type)}`); }
	}
	return `---${nl}${inner.join(nl)}${nl}---${nl}${p.body}`;
}

/* ---------- the index (MEMORY.md) ---------- */
const REF_RE = /\]\(\s*<?(?:\.\/)?([^)\s>]+?\.md)>?\s*\)/g;
// the local note files a line links to (links into subfolders or other sites are left alone)
export const lineRefs = (line) => [...String(line).matchAll(REF_RE)].map((m) => { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }).filter((f) => !f.includes('/') && !/^[a-z]+:/i.test(f));
// a line whose only note link is file (lines linking several notes are left for Ben or a chat to split)
const only = (L, file) => { const r = lineRefs(L); return r.length > 0 && r.every((f) => f === file); };
export const indexLineFor = (file, front) => `- [${(front.name || file.replace(/\.md$/, '')).replace(/[[\]]/g, '')}](${file})${front.description ? ` — ${String(front.description).replace(/\s+/g, ' ')}` : ''}`;
// What is wrong with a folder: problems (red dot, one-tap fixes where there is one) and notes (shown, nothing to fix)
export function health(notes, indexText) {
	const out = []; const files = new Set(notes.map((n) => n.file));
	const lines = indexText == null ? [] : indexText.split(/\r?\n/);
	const refd = new Set();
	lines.forEach((L, i) => { const rs = lineRefs(L); for (const f of rs) { refd.add(f); if (!files.has(f)) out.push({ kind: 'missing', file: f, line: i + 1, text: L, fix: rs.every((x) => x === f), shared: rs.some((x) => x !== f) || undefined }); } }); // a line linking other notes too is left to edit by hand
	for (const n of notes) if (!refd.has(n.file)) out.push({ kind: 'unindexed', file: n.file, fix: true });
	const count = indexText == null ? 0 : lines.length - (lines.at(-1) === '' ? 1 : 0);
	if (count > INDEX_CAP) out.push({ kind: 'long', lines: count });
	for (const n of notes) if (!n.name || !n.description) out.push({ kind: 'nofront', file: n.file });
	const byName = new Map(); for (const n of notes) if (n.name) byName.set(n.name, [...(byName.get(n.name) || []), n.file]);
	for (const [name, fs_] of byName) if (fs_.length > 1) out.push({ kind: 'dup', name, files: fs_ });
	const known = new Set([...byName.keys(), ...notes.map((n) => n.file.replace(/\.md$/, ''))]);
	for (const n of notes) for (const l of n.links || []) if (!known.has(l)) out.push({ kind: 'link', file: n.file, link: l, info: true });
	return out;
}

const pickTypes = (t) => (TYPES.includes(t) ? t : '');
const sum = (text) => { const p = parseNote(text); const links = [...new Set([...p.body.matchAll(/\[\[([^\]\n|]+)(?:\|[^\]\n]*)?\]\]/g)].map((m) => m[1].trim()))]; return { name: p.front.name || '', description: p.front.description || '', type: pickTypes(p.front.type) || (p.front.type ? 'other' : ''), links }; };
const errno = (e, ...codes) => codes.includes(e?.code);
// lib/nas.mjs answers {ok, value} | {ok: false, err | timedOut | busy}: these throw like fs does. probe() runs one call per path at a
// time and caps how many are in flight, so a hung NFS call holds one libuv thread, not one per request (a timeout does not free it).
const unwrap = (r) => { if (r.ok) return r.value; throw r.err || Object.assign(new Error(r.timedOut ? 'timed out' : 'busy'), { code: r.timedOut ? 'ETIMEDOUT' : 'EBUSY' }); };
const statNas = async (p) => unwrap(await nasStat(p, { timeoutMs: 1500 }));
const readdirNas = async (p, ms = 3000) => unwrap(await probe('readdir:' + p, () => fs.readdir(p), ms));
const readNas = async (p, ms = 3000) => unwrap(await probe('read:' + p, () => fs.readFile(p, 'utf8'), ms));
const slow = (e) => errno(e, 'ETIMEDOUT', 'EBUSY');

export class Memory {
	/* accounts: the live ACCOUNTS array ({name, dir}; dir null = ~/.claude). home: the home folder. dataDir: DATA_DIR (memory-trash).
	   dreamDir: memory-dream's folder (runs/ for the first profile, runs-<name>/ for others). live: this is the live instance, which may
	   write every profile; a test instance writes only stand-in profiles (never ~/.claude or ~/.claude-*). root: the workspace folder
   (PROJECTS_DIR), so a chat's cwd there is named by its path inside it. projectName(cwd): the name the session list files a chat
   under (lib/transcripts.mjs), so the page can ask for a folder's chats. shared: the shared notes for Promote ({read, write, editable,
   busy}: lib/shared-prompt.mjs readShared/writeShared, whether this instance may write it, and whether memory-dream-unify is running). tmpRoots: folders whose memory counts as a test leftover.
	   places(): [{name, path}] the project folders (Home, the workspace's folders, Scratch). cwds(): async, every chat's cwd (to
	   name folders no project matches). memlog: lib/memlog.mjs's MemLog. trashDays: how long a deleted note can be brought back.
	   skip(path): async, true = never look in that folder (a paired Mac's Documents and the like: agent/memory.mjs). platform: whose
	   paths and folders these are (tests); Windows and macOS ignore case in names, so folders match their projects without it there. */
	constructor({ accounts, home, root = '', projectName = null, shared = null, dataDir, dreamDir = '', live = false, tmpRoots = ['/tmp'], places = () => [], cwds = async () => [], memlog = null, logFile = '', sharedFile = '', trashDays = 30, now = Date.now, skip = null, platform = process.platform }) {
		Object.assign(this, { accounts, home, root, projectName, shared, dataDir, dreamDir, live, tmpRoots, places, cwds, memlog, logFile, sharedFile, trashDays, now, skip });
		this.anyCase = platform === 'win32' || platform === 'darwin'; this.paths = platform === 'win32' ? path.win32 : path; // paths: for reading a path's text, never for disk calls
		this.trash = dataDir ? path.join(dataDir, 'memory-trash') : '';
		this.notes = new Map(); // path -> {mtimeMs, size, sum}
		this.chatN = new Map(); // folder dir -> {mtimeMs, n}
		this.gone = new Map(); // path -> {at, gone}
		this.dream = { at: 0, map: new Map(), flight: null };
		this.listed = { at: 0, value: null, flight: null };
		this.chain = Promise.resolve(); // every write goes through one chain: two saves never interleave
		this.purged = 0;
	}
	acct(name) { const a = this.accounts.find((x) => x.name === name); if (!a) throw bad('unknown profile'); return a; }
	configDir(a) { return a.dir || path.join(this.home, '.claude'); }
	// the folder's key in the projects file (lib/projects-file.mjs): Home, Scratch, or its path inside the workspace; null outside it
	keyOf(info) { if (!info?.path) return null; if (info.path === this.home) return 'Home'; if (info.place && info.name === 'Scratch') return 'Scratch'; if (!this.root || !info.path.startsWith(this.root + '/')) return null; const rel = info.path.slice(this.root.length + 1); return rel.split('/').some((x) => x.startsWith('.')) ? null : rel; } // no entries for worktrees and other dot folders
	projectsDir(a) { return path.join(this.configDir(a), 'projects'); }
	memDir(a, folder) { if (!validFolder(folder)) throw bad('bad folder'); return path.join(this.projectsDir(a), folder, 'memory'); }
	async writable(a) {
		if (this.live) return true;
		if (!a.dir) return false;
		let d = a.dir, h = this.home; try { d = await fs.realpath(a.dir); } catch {} try { h = await fs.realpath(this.home); } catch {}
		return !(d === h || (path.dirname(d) === h && /^\.claude/.test(path.basename(d))));
	}
	async mustWrite(a) { if (!(await this.writable(a))) throw new MemError(403, 'This instance may not change that profile’s memory (a test instance only writes stand-in profiles).'); }
	invalidate() { this.listed.at = 0; this.listed.flight = null; } // a scan begun before the write must not cache its old answer
	serial(fn) { const run = this.chain.then(fn); this.chain = run.catch(() => {}); return run.finally(() => this.invalidate()); }
	log(a, kind, paths) { const r = { session: null, cwd: null, account: a.name, chat: 'explorer', kind, paths }; try { (this.memlog?.addAsync ? this.memlog.addAsync(r) : this.memlog?.add(r))?.catch?.(() => {}); } catch {} }

	/* ---------- reading ---------- */
	// the notes of one memory folder, parsed (cached by mtime + size): [{file, path, mtime, size, name, description, type, links}]
	async readNotes(dir) {
		let ents; try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch (e) { if (errno(e, 'ENOENT', 'ENOTDIR')) return { exists: false, notes: [], index: null }; throw e; }
		const notes = []; let index = null;
		await Promise.all(ents.map(async (e) => {
			if (!e.isFile() || !e.name.endsWith('.md')) return;
			const p = path.join(dir, e.name);
			let st; try { st = await fs.stat(p); } catch { return; }
			if (e.name === INDEX) { try { index = { text: await fs.readFile(p, 'utf8'), mtime: st.mtimeMs }; } catch {} return; }
			let c = this.notes.get(p);
			if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) { let text = ''; try { text = await fs.readFile(p, 'utf8'); } catch { return; } c = { mtimeMs: st.mtimeMs, size: st.size, sum: sum(text) }; this.notes.set(p, c); }
			notes.push({ file: e.name, path: p, mtime: st.mtimeMs, size: st.size, ...c.sum });
		}));
		notes.sort((x, y) => x.file.localeCompare(y.file));
		return { exists: true, notes, index };
	}
	// transcripts in a project folder = chats that ran there (cached by the folder's mtime: a new transcript changes it)
	async chatCount(dir) {
		let st; try { st = await fs.stat(dir); } catch { return 0; }
		const c = this.chatN.get(dir); if (c && c.mtimeMs === st.mtimeMs) return c.n;
		let n = 0; try { for (const e of await fs.readdir(dir)) if (e.endsWith('.jsonl')) n++; } catch {}
		this.chatN.set(dir, { mtimeMs: st.mtimeMs, n }); return n;
	}
	fold(s) { return this.anyCase ? s.toLowerCase() : s; }
	same(a, b) { return this.fold(a) === this.fold(b); }
	// the part of p below dir ('' = dir itself), or null when p is not in it
	below(p, dir) { return !dir ? null : this.same(p, dir) ? '' : this.fold(p).startsWith(this.fold(dir + this.paths.sep)) ? p.slice(dir.length + 1) : null; }
	// {get(folder name) -> {name, path, place}} from the project folders, then every chat's cwd. Where case is ignored (issue #149: on Windows
	// a chat started from C:\x and one from c:\x share one folder, named by whichever came first) a project of either case beats a chat's folder
	async names() {
		const map = new Map(), any = new Map();
		const add = (p, info) => { const k = encodeFolder(p), l = this.fold(k); if (!map.has(k)) map.set(k, info); if (!any.has(l)) any.set(l, info); };
		for (const p of this.places()) if (p.path) add(p.path, { path: p.path, name: p.name, place: Boolean(p.name) });
		let cwds = []; try { cwds = await this.cwds(); } catch {}
		for (const c of cwds) if (c && typeof c === 'string' && this.paths.isAbsolute(c)) { // a Windows machine's agent runs this too (agent/memory.mjs)
			const inWs = this.below(c, this.root), inHome = this.below(c, this.home);
			add(c, { path: c, name: inWs || (inHome === '' ? 'Home' : inHome ? '~/' + inHome : c), place: false });
		}
		return { get: (folder) => { const x = map.get(folder); if (x?.place) return x; const y = any.get(this.fold(folder)); return y?.place ? y : x || y; } };
	}
	// memory-dream's run logs: runs/<folder>/<YYYY-MM-DD_HHMM>.md per profile; read in the background (NAS), last good copy kept
	dreamRuns() {
		if (!this.dreamDir) return this.dream.map;
		if (Date.now() - this.dream.at > 10 * 60_000 && !this.dream.flight) {
			this.dream.flight = (async () => {
				const map = new Map();
				for (const [i, a] of this.accounts.entries()) {
					const root = path.join(this.dreamDir, i === 0 ? 'runs' : `runs-${a.name}`);
					let dirs; try { dirs = await readdirNas(root, 4000); } catch (e) { if (slow(e)) return; continue; } // a slow NAS: stop the sweep, keep the last copy
					for (const d of dirs) {
						if (!validFolder(d)) continue;
						let fsx; try { fsx = await readdirNas(path.join(root, d)); } catch (e) { if (slow(e)) return; continue; }
						fsx = fsx.filter((f) => /^\d{4}-\d\d-\d\d_\d{4}\.md$/.test(f)).sort(); if (fsx.length) map.set(`${a.name}\0${d}`, { root: path.join(root, d), runs: fsx });
					}
				}
				this.dream.map = map;
			})().catch(() => {}).finally(() => { this.dream.at = Date.now(); this.dream.flight = null; });
		}
		return this.dream.map;
	}
	static runTime(f) { const m = /^(\d{4})-(\d\d)-(\d\d)_(\d\d)(\d\d)\.md$/.exec(f); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : null; }
	async isGone(p) {
		if (await this.skip?.(p)) return false; // a folder this machine must not look in (agent/memory.mjs: macOS asks first)
		const c = this.gone.get(p); if (c && Date.now() - c.at < 10 * 60_000) return c.gone;
		let gone = false, sure = true; try { await statNas(p); } catch (e) { gone = errno(e, 'ENOENT', 'ENOTDIR'); sure = gone || !slow(e); }
		if (sure) this.gone.set(p, { at: Date.now(), gone }); return gone; // a busy or slow NAS is asked again next time
	}
	// why a memory folder is a leftover, or null: under /tmp, a worktree, its folder is gone, no chat or project matches it, no notes.
	// A project folder (Home, the workspace's folders, Scratch) never is: with no notes it is a project with no memory yet ('gap').
	async leftover(folder, info, notes) {
		if (info?.place) return notes ? null : 'gap';
		const p = info?.path || '';
		const inWs = Boolean(this.root && p.startsWith(this.root + '/')); // a workspace subfolder is a project even when the workspace is under /tmp (a test's)
		if (!inWs && this.tmpRoots.some((t) => folder.startsWith(encodeFolder(t) + '-') || p.startsWith(t + '/'))) return 'tmp';
		if (/worktrees/i.test(folder)) return 'worktree';
		if (!notes) return 'empty';
		if (!info) return 'unknown';
		if (await this.isGone(p)) return 'gone';
		return null;
	}

	// GET /api/memory: {home, root (the workspace, for the page's folder tree), accounts, folders, leftovers, gaps}; 3 s cache, callers share a scan in flight
	list() {
		if (this.listed.value && Date.now() - this.listed.at < 3000) return Promise.resolve(this.listed.value);
		if (this.listed.flight) return this.listed.flight;
		const run = this.scan().then((v) => { if (this.listed.flight === run) { this.listed.value = v; this.listed.at = Date.now(); } return v; }).finally(() => { if (this.listed.flight === run) this.listed.flight = null; });
		this.purge();
		return (this.listed.flight = run);
	}
	async scan() {
		const names = await this.names(); const dream = this.dreamRuns();
		const folders = [], leftovers = [], gaps = [], accounts = [];
		for (const a of [...this.accounts]) {
			const root = this.projectsDir(a), home = encodeFolder(this.home);
			let ents = []; try { ents = await fs.readdir(root, { withFileTypes: true }); } catch {}
			accounts.push({ name: a.name, writable: await this.writable(a), home: ents.some((e) => e.name === home) ? home : ents.find((e) => this.same(e.name, home))?.name || home }); // as it is on disk
			await Promise.all(ents.map(async (e) => {
				if (!(e.isDirectory() || e.isSymbolicLink()) || !validFolder(e.name)) return; // a link: a Windows host's folder (lib/host-history.mjs)
				const dir = path.join(root, e.name);
				const [r, chats] = await Promise.all([this.readNotes(path.join(dir, 'memory')), this.chatCount(dir)]);
				const info = names.get(e.name);
				if (!r.exists) { if (chats && info?.place) gaps.push({ account: a.name, folder: e.name, name: info.name, path: info.path, chats }); return; }
				const n = r.notes.length, why = await this.leftover(e.name, info, n);
				if (why === 'gap') { if (chats) gaps.push({ account: a.name, folder: e.name, name: info.name, path: info.path, chats }); return; }
				const dr = dream.get(`${a.name}\0${e.name}`);
				const lines = r.index ? r.index.text.split(/\r?\n/).length - (r.index.text.endsWith('\n') ? 1 : 0) : 0;
				const probs = health(r.notes, r.index?.text ?? (n ? '' : null)).filter((x) => !x.info);
				const row = { account: a.name, folder: e.name, name: info?.name || e.name, path: info?.path || null, notes: n, indexLines: lines,
					lastWritten: Math.max(0, r.index?.mtime || 0, ...r.notes.map((x) => x.mtime)) || null, lastTidied: dr ? Memory.runTime(dr.runs.at(-1)) : null,
					chats, problems: probs.length, types: Object.fromEntries(TYPES.map((t) => [t, r.notes.filter((x) => x.type === t).length])) };
				if (why) leftovers.push({ ...row, why }); else folders.push(row);
			}));
		}
		const key = (r) => -(r.lastWritten || 0);
		return { home: this.home, root: this.root || '', accounts, folders: folders.sort((x, y) => key(x) - key(y)), leftovers: leftovers.sort((x, y) => key(x) - key(y)), gaps: gaps.sort((x, y) => y.chats - x.chats) };
	}

	// the tail of the memory log, newest first, for one profile's folder
	async logTail(a, folder, max = 512 * 1024) {
		if (!this.logFile) return [];
		let fh; try { fh = await fs.open(this.logFile, 'r'); } catch { return []; }
		try {
			const { size } = await fh.stat(); const len = Math.min(size, max); const buf = Buffer.alloc(len);
			await fh.read(buf, 0, len, size - len);
			const pre = path.join(this.projectsDir(a), folder, 'memory') + '/';
			const out = [];
			for (const L of buf.toString('utf8').split('\n').reverse()) { if (!L.includes(folder)) continue; let r; try { r = JSON.parse(L); } catch { continue; } const ps = (r.paths || []).filter((p) => typeof p === 'string' && p.startsWith(pre)); if (ps.length) out.push({ at: r.at, kind: r.kind, chat: r.chat, session: r.session, files: ps.map((p) => p.slice(pre.length)), denied: r.denied || undefined }); }
			return out;
		} finally { await fh.close().catch(() => {}); }
	}

	// GET /api/memory/folder: the notes (no bodies), the index, health, what a chat there loads, activity
	async folder(account, folder) {
		const a = this.acct(account); const dir = this.memDir(a, folder);
		const [r, names, log, chats, writable] = await Promise.all([this.readNotes(dir), this.names(), this.logTail(a, folder), this.chatCount(path.join(this.projectsDir(a), folder)), this.writable(a)]);
		const info = names.get(folder);
		const idx = r.index?.text ?? null;
		const lineOf = new Map(); if (idx != null) for (const L of idx.split(/\r?\n/)) for (const f of lineRefs(L)) if (!lineOf.has(f)) lineOf.set(f, L);
		const lastRead = new Map(); for (const e of log) if (e.kind === 'read' || e.kind === 'recall') for (const f of e.files) if (!lastRead.has(f)) lastRead.set(f, e.at);
		const notes = r.notes.map(({ path: _p, links: _l, ...n }) => ({ ...n, indexLine: lineOf.get(n.file) || null, lastRead: lastRead.get(n.file) || null }));
		const loaded = [];
		const maybe = async (p, label) => { try { if (await this.skip?.(p)) return; const st = onNas(p) ? await statNas(p) : await fs.stat(p); if (st.isFile()) loaded.push({ label, path: p }); } catch {} };
		await Promise.all([
			info?.path ? maybe(path.join(info.path, 'CLAUDE.md'), 'Project CLAUDE.md') : null,
			info?.path ? maybe(path.join(info.path, '.claude', 'CLAUDE.md'), 'Project .claude/CLAUDE.md') : null,
			maybe(path.join(this.configDir(a), 'CLAUDE.md'), `Profile CLAUDE.md (${a.name})`),
			this.sharedFile ? maybe(this.sharedFile, 'Shared notes (every profile)') : null,
		]);
		const order = ['Project CLAUDE.md', 'Project .claude/CLAUDE.md']; loaded.sort((x, y) => (order.indexOf(x.label) + 1 || 9) - (order.indexOf(y.label) + 1 || 9));
		if (r.index) loaded.push({ label: 'Memory index (MEMORY.md)', path: path.join(dir, INDEX) });
		const dr = this.dreamRuns().get(`${a.name}\0${folder}`);
		const dream = [];
		if (dr) for (const f of dr.runs.slice(-5).reverse()) { let text = ''; try { text = (await readNas(path.join(dr.root, f))).slice(0, 6000); } catch (e) { if (slow(e)) break; continue; } dream.push({ at: Memory.runTime(f), file: path.join(dr.root, f), text }); }
		return { account: a.name, folder, name: info?.name || folder, path: info?.path || null, project: info?.path && this.projectName ? this.projectName(info.path) : null, projectKey: this.keyOf(info), sharedEditable: Boolean(this.shared?.editable) && writable, dir, exists: r.exists, writable, chats, notes,
			index: idx == null ? null : { text: idx, lines: idx.split(/\r?\n/).length - (idx.endsWith('\n') ? 1 : 0), cap: INDEX_CAP },
			health: health(r.notes, idx ?? (r.notes.length ? '' : null)), loaded, activity: log.slice(0, 20), dream };
	}

	// GET /api/memory/note: one note's text, split for the editor
	async note(account, folder, file) {
		const a = this.acct(account); if (!validNote(file)) throw bad('bad note name');
		const p = path.join(this.memDir(a, folder), file);
		let text, st;
		try { // the mtime the editor sends back must belong to the text it shows: stat, read, stat again until they agree
			for (let i = 0; i < 3; i++) { st = await fs.stat(p); text = await fs.readFile(p, 'utf8'); const st2 = await fs.stat(p); if (st2.mtimeMs === st.mtimeMs && st2.size === st.size) break; st = null; }
		} catch (e) { if (errno(e, 'ENOENT')) throw new MemError(404, 'That note is gone.'); throw e; }
		if (!st) throw new MemError(409, 'This note keeps changing (a chat is writing it). Try again in a moment.');
		const pn = parseNote(text); let idx = ''; try { idx = await fs.readFile(path.join(this.memDir(a, folder), INDEX), 'utf8'); } catch {}
		const line = idx.split(/\r?\n/).find((L) => lineRefs(L).includes(file)) || null;
		return { account: a.name, folder, file, path: p, text, body: pn.body, hasFront: Boolean(pn.head), name: pn.front.name || '', description: pn.front.description || '', type: pn.front.type || '', mtime: st.mtimeMs, indexLine: line, writable: await this.writable(a) };
	}

	/* ---------- writing ---------- */
	async writeAtomic(p, text) {
		const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
		await fs.writeFile(tmp, text); await fs.rename(tmp, p);
	}
	async readIndex(dir) { try { return await fs.readFile(path.join(dir, INDEX), 'utf8'); } catch (e) { if (errno(e, 'ENOENT')) return null; throw e; } }
	// drop the index lines that link to file; answers the removed lines with their 0-based positions
	async unindex(dir, file) {
		const idx = await this.readIndex(dir); if (idx == null) return [];
		const lines = idx.split('\n'); const removed = []; const keep = [];
		lines.forEach((L, i) => { if (only(L, file)) removed.push({ at: i, text: L }); else keep.push(L); }); // a line that also links other notes stays
		if (removed.length) await this.writeAtomic(path.join(dir, INDEX), keep.join('\n'));
		return removed;
	}
	async appendIndex(dir, line) {
		const idx = (await this.readIndex(dir)) ?? '';
		await this.writeAtomic(path.join(dir, INDEX), idx + (idx && !idx.endsWith('\n') ? '\n' : '') + line + '\n');
	}
	async replaceIndexLine(dir, file, line) {
		const idx = await this.readIndex(dir);
		if (idx == null) return this.appendIndex(dir, line);
		const lines = idx.split('\n'); const i = lines.findIndex((L) => lineRefs(L).includes(file));
		if (i < 0) return this.appendIndex(dir, line);
		if (lines[i] === line) return; lines[i] = line; await this.writeAtomic(path.join(dir, INDEX), lines.join('\n'));
	}

	// PUT /api/memory/note {account, folder, file, mtime, name, description, type, body, indexLine?}
	save(b) {
		return this.serial(async () => {
			const a = this.acct(b.account); await this.mustWrite(a); if (!validNote(b.file)) throw bad('bad note name');
			const dir = this.memDir(a, b.folder); const p = path.join(dir, b.file);
			let st; try { st = await fs.stat(p); } catch (e) { if (errno(e, 'ENOENT')) throw new MemError(404, 'That note is gone.'); throw e; }
			if (typeof b.mtime !== 'number' || Math.abs(st.mtimeMs - b.mtime) > 1) throw new MemError(409, 'This note changed on disk since you opened it (a chat or the nightly tidy edited it). Reopen it and edit again.');
			if (typeof b.body !== 'string' || b.body.length > 200_000) throw bad('body: the note’s text');
			for (const k of ['name', 'description', 'type']) if (b[k] != null && (typeof b[k] !== 'string' || b[k].length > 2000)) throw bad(`${k}: text`);
			const pn = parseNote(await fs.readFile(p, 'utf8'));
			// only the fields that changed are rewritten (an unchanged value keeps its quoting); a field that was never there is not added empty
			const ch = {}; for (const k of ['name', 'description', 'type']) { const v = b[k] == null ? null : String(b[k]).trim(); if (v != null && v !== (pn.front[k] || '') && (v !== '' || pn.front[k] != null)) ch[k] = v; }
			let text = Object.keys(ch).length || !pn.head ? setFront(pn.head + b.body, ch) : pn.head + b.body;
			if (!text.endsWith('\n')) text += '\n';
			await this.writeAtomic(p, text);
			if (typeof b.indexLine === 'string') { const L = b.indexLine.replace(/[\r\n]+/g, ' ').trim(); if (L) await this.replaceIndexLine(dir, b.file, L); }
			this.log(a, 'write', [p]);
			return { ok: true, mtime: (await fs.stat(p)).mtimeMs };
		});
	}

	// the trash: DATA_DIR/memory-trash/<id>/{meta.json, note.md | dir/}
	async toTrash(meta, copy) {
		if (!this.trash) throw new MemError(500, 'no DATA_DIR for the trash');
		const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`; const d = path.join(this.trash, id);
		await fs.mkdir(d, { recursive: true }); await copy(d); await fs.writeFile(path.join(d, 'meta.json'), JSON.stringify({ ...meta, at: Date.now() }));
		return id;
	}
	async purge() {
		if (!this.trash || Date.now() - this.purged < 3600_000) return; this.purged = Date.now();
		try { for (const id of await fs.readdir(this.trash)) { if (!/^[a-z0-9]+-[0-9a-f]{6}$/.test(id)) continue; let m; try { m = JSON.parse(await fs.readFile(path.join(this.trash, id, 'meta.json'), 'utf8')); } catch { continue; } if (Date.now() - (m.at || 0) > this.trashDays * 86400_000) await fs.rm(path.join(this.trash, id), { recursive: true, force: true }); } } catch {} // state-ok: trash entries, read only
	}

	// POST /api/memory/delete {account, folder, file}: to the trash, with its index lines, for undo
	remove(b) {
		return this.serial(async () => {
			const a = this.acct(b.account); await this.mustWrite(a); if (!validNote(b.file)) throw bad('bad note name');
			const dir = this.memDir(a, b.folder); const p = path.join(dir, b.file);
			let text; try { text = await fs.readFile(p, 'utf8'); } catch (e) { if (errno(e, 'ENOENT')) throw new MemError(404, 'That note is gone.'); throw e; }
			const idx = await this.readIndex(dir); const lines = idx == null ? [] : idx.split('\n').map((t, at) => ({ at, text: t })).filter((x) => only(x.text, b.file));
			const id = await this.toTrash({ kind: 'note', account: a.name, folder: b.folder, file: b.file, lines }, (d) => fs.writeFile(path.join(d, 'note.md'), text));
			await fs.unlink(p); await this.unindex(dir, b.file);
			this.log(a, 'write', [p]);
			return { ok: true, undo: id };
		});
	}

	// POST /api/memory/undo {id}: a deleted note or folder back where it was (never over one that is there now)
	undo(b) {
		return this.serial(async () => {
			const id = String(b.id || ''); if (!/^[a-z0-9]+-[0-9a-f]{6}$/.test(id) || !this.trash) throw bad('bad undo id');
			const d = path.join(this.trash, id); let m; try { m = JSON.parse(await fs.readFile(path.join(d, 'meta.json'), 'utf8')); } catch { throw new MemError(410, 'Nothing to undo (already restored or expired).'); } // state-ok: a trash entry, read only; a bad one is an error
			const a = this.acct(m.account); await this.mustWrite(a); const dir = this.memDir(a, m.folder);
			if (m.kind === 'note') {
				if (!validNote(m.file)) throw bad('bad note name');
				const p = path.join(dir, m.file);
				try { await fs.access(p); throw new MemError(409, `${m.file} exists again; not overwriting it.`); } catch (e) { if (e instanceof MemError) throw e; }
				let sharedNote = '';
				if (m.shared && this.shared?.editable && await this.shared.busy?.()) throw new MemError(409, 'The nightly tidy (memory-dream-unify) is editing the shared notes right now. Try Undo again in a few minutes (the note stays in the trash).');
				if (m.shared && this.shared?.editable) { const cur = await this.shared.read(); const t = removePromoted(cur.text, m.shared); if (t == null) sharedNote = ' The lines it added to the shared notes were changed since, so they stay: edit them in Settings → Shared prompt.'; else await this.shared.write(t); }
				m.sharedNote = sharedNote;
				await fs.mkdir(dir, { recursive: true }); await this.writeAtomic(p, await fs.readFile(path.join(d, 'note.md'), 'utf8'));
				if (m.lines?.length) {
					const idx = (await this.readIndex(dir)) ?? ''; const lines = idx === '' ? [] : idx.split('\n');
					for (const x of m.lines) lines.splice(Math.min(x.at, lines.length), 0, x.text);
					await this.writeAtomic(path.join(dir, INDEX), lines.join('\n') + (lines.at(-1) === '' ? '' : '\n'));
				}
				this.log(a, 'write', [p]);
			} else if (m.kind === 'folder') {
				await fs.mkdir(dir, { recursive: true });
				for (const f of await fs.readdir(path.join(d, 'dir'))) { const to = path.join(dir, f); try { await fs.access(to); continue; } catch {} await fs.cp(path.join(d, 'dir', f), to, { recursive: true }); }
				this.log(a, 'write', [dir + '/']);
			} else throw bad('unknown trash entry');
			await fs.rm(d, { recursive: true, force: true });
			return { ok: true, account: a.name, folder: m.folder, file: m.file || null, note: m.sharedNote || undefined };
		});
	}

	// where a note may be moved to: a listed folder that is not a leftover, a project with chats and no memory yet, or a profile's Home
	async target(account, folder) {
		const a = this.acct(account); if (!validFolder(folder)) throw bad('bad folder');
		const L = await this.list();
		if (this.same(folder, encodeFolder(this.home)) || L.folders.some((f) => f.account === a.name && f.folder === folder) || L.gaps.some((g) => g.account === a.name && g.folder === folder)) return a;
		throw bad('You can only move notes into a project in the list, or Home.');
	}
	async moveOne(a, folder, file, to, toFolder) {
		const dir = this.memDir(a, folder), tdir = this.memDir(to, toFolder);
		if (this.same(dir, tdir)) throw bad('That is the folder it is in.');
		const p = path.join(dir, file), tp = path.join(tdir, file);
		let text; try { text = await fs.readFile(p, 'utf8'); } catch (e) { if (errno(e, 'ENOENT')) throw new MemError(404, 'That note is gone.'); throw e; }
		try { await fs.access(tp); throw new MemError(409, `${file} already exists there.`); } catch (e) { if (e instanceof MemError) throw e; }
		const idx = await this.readIndex(dir); const line = idx?.split('\n').find((L) => only(L, file)) || indexLineFor(file, parseNote(text).front);
		await fs.mkdir(tdir, { recursive: true }); await this.writeAtomic(tp, text); await this.appendIndex(tdir, line);
		await fs.unlink(p); await this.unindex(dir, file);
		this.log(a, 'write', [p]); this.log(to, 'write', [tp]);
	}
	// POST /api/memory/move {account, folder, file, toAccount, toFolder}
	async move(b) {
		const a = this.acct(b.account); const to = await this.target(b.toAccount || b.account, b.toFolder);
		return this.serial(async () => {
			await this.mustWrite(a); await this.mustWrite(to); if (!validNote(b.file)) throw bad('bad note name');
			await this.moveOne(a, b.folder, b.file, to, b.toFolder);
			return { ok: true };
		});
	}

	// POST /api/memory/fix {account, folder, kind: missing|unindexed, file}
	fix(b) {
		return this.serial(async () => {
			const a = this.acct(b.account); await this.mustWrite(a); const dir = this.memDir(a, b.folder);
			const file = String(b.file || ''); if (!lineRefs(`](${file})`).length || file.includes('/')) throw bad('bad note name');
			if (b.kind === 'missing') {
				try { await fs.access(path.join(dir, file)); throw new MemError(409, `${file} exists; nothing to fix.`); } catch (e) { if (e instanceof MemError) throw e; }
				const removed = await this.unindex(dir, file); return { ok: true, removed: removed.length };
			}
			if (b.kind === 'unindexed') {
				if (!validNote(file)) throw bad('bad note name');
				let text; try { text = await fs.readFile(path.join(dir, file), 'utf8'); } catch { throw new MemError(404, 'That note is gone.'); }
				const idx = await this.readIndex(dir); if (idx?.split('\n').some((L) => lineRefs(L).includes(file))) return { ok: true, already: true };
				await this.appendIndex(dir, indexLineFor(file, parseNote(text).front)); this.log(a, 'write', [path.join(dir, INDEX)]); return { ok: true };
			}
			throw bad('kind: missing or unindexed');
		});
	}

	// POST /api/memory/promote {account, folder, file, mtime, text}: text (Ben's edit of the note) into the shared notes, under the
	// "From memory" heading in his own part of the file, then the note to the trash; Undo takes the lines out again and restores it
	promote(b) {
		return this.serial(async () => {
			const a = this.acct(b.account); await this.mustWrite(a); if (!validNote(b.file)) throw bad('bad note name');
			if (!this.shared?.editable) throw new MemError(409, 'This instance does not manage the shared notes.');
			if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 8000) throw bad('text: the lines to add (at most 8000 characters)');
			if (await this.shared.busy?.()) throw new MemError(409, 'The nightly tidy (memory-dream-unify) is editing the shared notes right now. Try again in a few minutes.');
			const dir = this.memDir(a, b.folder); const p = path.join(dir, b.file);
			let st; try { st = await fs.stat(p); } catch (e) { if (errno(e, 'ENOENT')) throw new MemError(404, 'That note is gone.'); throw e; }
			if (typeof b.mtime !== 'number' || Math.abs(st.mtimeMs - b.mtime) > 1) throw new MemError(409, 'This note changed on disk since you opened it. Reopen it and try again.');
			let block; try { block = promotedBlock(b.text); } catch (e) { throw new MemError(e.status || 400, e.message); }
			const cur = await this.shared.read(); const next = addPromoted(cur.text, block);
			// the trash copy first, so a failure later leaves either nothing changed or something Undo can take back
			const text = await fs.readFile(p, 'utf8');
			const idx = await this.readIndex(dir); const lines = idx == null ? [] : idx.split('\n').map((t, at) => ({ at, text: t })).filter((x) => only(x.text, b.file));
			const id = await this.toTrash({ kind: 'note', account: a.name, folder: b.folder, file: b.file, lines, shared: block }, (d) => fs.writeFile(path.join(d, 'note.md'), text));
			try { await this.shared.write(next); } catch (e) { await fs.rm(path.join(this.trash, id), { recursive: true, force: true }).catch(() => {}); throw e; }
			await fs.unlink(p); await this.unindex(dir, b.file);
			this.log(a, 'write', [p, cur.path || 'shared notes']);
			return { ok: true, undo: id, shared: cur.path || null };
		});
	}

	async mustBeLeftover(a, folder) {
		const L = await this.list(); const row = L.leftovers.find((f) => f.account === a.name && f.folder === folder);
		if (!row) throw bad('Only a leftover folder can be merged or removed here.'); return row;
	}
	// POST /api/memory/drop {account, folder}: a leftover folder's memory/ to the trash (its transcripts are never touched)
	async drop(b) {
		const a = this.acct(b.account); await this.mustBeLeftover(a, b.folder);
		return this.serial(async () => {
			await this.mustWrite(a); const dir = this.memDir(a, b.folder);
			const id = await this.toTrash({ kind: 'folder', account: a.name, folder: b.folder }, (d) => fs.cp(dir, path.join(d, 'dir'), { recursive: true }));
			await fs.rm(dir, { recursive: true, force: true });
			this.log(a, 'write', [dir + '/']);
			return { ok: true, undo: id };
		});
	}
	// POST /api/memory/merge {account, folder, toAccount, toFolder}: a leftover's notes into a real project, then its memory/ to the trash
	async merge(b) {
		const a = this.acct(b.account); await this.mustBeLeftover(a, b.folder); const to = await this.target(b.toAccount || b.account, b.toFolder);
		return this.serial(async () => {
			await this.mustWrite(a); await this.mustWrite(to);
			const dir = this.memDir(a, b.folder); const { notes } = await this.readNotes(dir);
			const moved = [], skipped = [];
			for (const n of notes) { try { await this.moveOne(a, b.folder, n.file, to, b.toFolder); moved.push(n.file); } catch (e) { skipped.push({ file: n.file, why: e.message }); } }
			// the leftover's rest (its index) goes to the trash as a safety copy; no Undo is offered: undoing would not move the notes back
			if (!skipped.length) { await this.toTrash({ kind: 'folder', account: a.name, folder: b.folder }, (d) => fs.cp(dir, path.join(d, 'dir'), { recursive: true })); await fs.rm(dir, { recursive: true, force: true }); }
			return { ok: true, moved, skipped };
		});
	}
}
