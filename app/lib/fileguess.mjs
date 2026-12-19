// Where a RELATIVE file reference in a chat probably lives when it is not under the chat's own folder (Ben, 2026-11-17:
// "lots are returning not found"). Measured over a day and a half of chats, about half of the relative paths Claude wrote
// did not resolve against the session's folder: it names files relative to a subfolder ("lib/board.mjs" for
// app/lib/board.mjs), to the worktree it is working in, or (from a Home chat) to the project it is talking about.
// guessRel() answers existing candidates, best first; server.mjs applies the viewer's access rules to each.
import fs from 'node:fs/promises';
import path from 'node:path';
import { mapCwd } from './host-history.mjs';
import { within } from './files.mjs';

const PATH_CH = /[\w@+.\-/~]/;
const SCAN_MAX = 16 << 20; // of a transcript, from its end
const exists = async (p) => { try { return await fs.stat(p); } catch { return null; } };

// absolute paths in `text` that end with "/<rel>", latest mention first; plus every "cwd" the transcript recorded
export function mentions(text, rel, home) {
	const needle = '/' + rel, out = [], cwds = [];
	for (let i = text.lastIndexOf(needle); i >= 0 && out.length < 40; i = i > 0 ? text.lastIndexOf(needle, i - 1) : -1) {
		const after = text[i + needle.length];
		if (after && (/[\w/-]/.test(after) || (after === '.' && /\w/.test(text[i + needle.length + 1] || '')))) continue; // part of a longer name
		let s = i; while (s > 0 && PATH_CH.test(text[s - 1])) s--;
		let p = text.slice(s, i + needle.length);
		if (p.startsWith('~/') && home) p = path.join(home, p.slice(2));
		if (!p.startsWith('/') || p.includes('/../')) continue;
		p = path.resolve(p);
		if (!out.includes(p)) out.push(p);
	}
	for (const m of text.matchAll(/"cwd":"(\/[^"\\]+)"/g)) if (!cwds.includes(m[1])) cwds.push(m[1]);
	// a Windows host's chat (lib/host-history.mjs): its C:\\ "cwd" counts as the container folder it is mapped to
	for (const m of text.matchAll(/"cwd":"([A-Za-z]:\\\\(?:[^"\\]|\\\\)*)"/g)) { let c; try { c = mapCwd(JSON.parse(`"${m[1]}"`)); } catch { continue; } if (c.startsWith('/') && !cwds.includes(c)) cwds.push(c); }
	return { paths: out, cwds: cwds.reverse() };
}

async function readTail(file) {
	let fh; try { fh = await fs.open(file, 'r'); } catch { return ''; }
	try {
		const { size } = await fh.stat(); const len = Math.min(size, SCAN_MAX);
		const buf = Buffer.allocUnsafe(len); await fh.read(buf, 0, len, size - len);
		return buf.toString('utf8');
	} catch { return ''; } finally { await fh.close(); }
}
// The decoded tail is shared by concurrent and repeated calls (a files check can ask about 200 paths at once): keyed by
// file + size + mtime, two entries, 15 s.
const TAIL_TTL = 15e3, tails = [];
export const tailStats = { reads: 0 };
export async function tail(file) {
	let st; try { st = await fs.stat(file); } catch { return ''; }
	const key = `${file}|${st.size}|${st.mtimeMs}`, now = Date.now();
	for (let i = tails.length - 1; i >= 0; i--) if (now - tails[i].at > TAIL_TTL) tails.splice(i, 1);
	let e = tails.find((x) => x.key === key);
	if (!e) { tailStats.reads++; e = { key, at: now, p: readTail(file) }; tails.push(e); if (tails.length > 2) tails.shift(); }
	return e.p;
}
async function kids(dir) {
	try { return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => (e.isDirectory() || e.isSymbolicLink()) && e.name !== 'node_modules' && e.name !== '.git').slice(0, 300).map((e) => path.join(dir, e.name)); } catch { return []; }
}
// the existing ones of `cands`, newest file first
async function alive(cands) {
	const got = (await Promise.all(cands.map(async (p) => ({ p, st: await exists(p) })))).filter((x) => x.st);
	return got.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).map((x) => x.p);
}

/* rel: the path as written (no :line). cwd: the session's folder. transcript: its .jsonl (may be null).
   roots: folders a guess may lie in. projects: the workspace folder. Tiers, each newest first:
   1. a file the chat itself named or touched by absolute path ending in rel (latest mention first, not by age)
   2. rel under a folder the chat has worked in (its recorded cwds), or under a parent of the session's folder
   3. rel one folder down: under the session's folder, its .claude/worktrees, its parent (sibling checkouts), the workspace */
export async function guessRel(rel, { cwd, transcript, roots, projects, home }) {
	rel = path.normalize(rel).replace(/^(\.\/)+/, '');
	if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return [];
	const ok = (p) => roots.some((r) => within(p, r));
	const out = [], add = (ps) => { for (const p of ps) if (ok(p) && !out.includes(p)) out.push(p); };
	const m = transcript ? mentions(await tail(transcript), rel, home) : { paths: [], cwds: [] };
	add((await Promise.all(m.paths.map(async (p) => ((await exists(p)) ? p : null)))).filter(Boolean));
	const ups = [];
	if (cwd) for (let d = path.dirname(cwd), n = 0; n < 5 && d !== path.dirname(d) && ok(d); d = path.dirname(d), n++) ups.push(d);
	add(await alive([...m.cwds, ...ups].map((d) => path.join(d, rel))));
	const bases = [...new Set([cwd, cwd && path.join(cwd, '.claude', 'worktrees'), cwd && path.dirname(cwd), projects].filter((d) => d && ok(d)))];
	const down = (await Promise.all(bases.map(kids))).flat();
	add(await alive(down.map((d) => path.join(d, rel))));
	return out.slice(0, 12);
}

/* The same for a chat on a paired machine (routes/files.mjs): its files are over there, so this only names candidates from build's copy of
   the transcript, best first, and the machine's agent says which exists and may be read. Windows paths have backslashes, spaces and no
   fixed case, so the lines are parsed instead of scanned for path characters:
   1. absolute paths ending in rel: what its tools opened or wrote, then any in their text, each latest first
   2. rel under another folder the chat worked in; then a longer relative path ending in rel ("docs/a.md" for "a.md"), in the chat's folder */
const isAbs = (p) => /^(?:[A-Za-z]:[\\/]|\/|~[\\/])/.test(p), reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const relName = (rel) => { const r = String(rel || '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''); return !r || isAbs(String(rel)) || r.split('/').includes('..') ? null : r; };
export const under = (dir, rel) => { const win = /^[A-Za-z]:/.test(dir), d = dir.replace(/[\\/]+$/, ''); return win ? `${d}\\${rel.replace(/\//g, '\\')}` : `${d}/${rel}`; };
export function guessOnMachine(text, rel, cwd) {
	rel = relName(rel); if (!rel || !cwd) return [];
	const win = /^[A-Za-z]:/.test(cwd), key = (p) => (win ? p.replace(/\\/g, '/').toLowerCase() : p), tailKey = '/' + key(rel), base = rel.split('/').pop();
	const tools = [], said = [], cwds = [], longer = [], name = win ? base.toLowerCase() : base;
	const body = rel.split('/').map(reEsc).join('[\\\\/]') + '(?![\\w-]|\\.\\w)', fl = win ? 'gi' : 'g';
	const absRe = new RegExp(win ? `[A-Za-z]:[\\\\/](?:[^"'\`<>|*?:\\r\\n]*?[\\\\/])??${body}` : `(?<![\\w.~/-])/(?:[\\w@+.~-]+/)*${body}`, fl), relRe = new RegExp(`(?<![\\w@+.:~\\\\/-])(?:[\\w@+.-]+[\\\\/])+${body}`, fl);
	const str = (x) => { if (!x.includes(base) && !(win && x.toLowerCase().includes(name))) return; for (const m of x.matchAll(absRe)) said.push(m[0]); for (const m of x.replace(absRe, ' ').matchAll(relRe)) if (relName(m[0])) longer.push(under(cwd, relName(m[0]))); };
	const walk = (x, k) => { if (typeof x === 'string') { if (/^(?:file_?path|notebook_path|path)$/i.test(k || '') && isAbs(x) && key(x).endsWith(tailKey)) tools.push(x); else str(x); } else if (x && typeof x === 'object') for (const [kk, y] of Object.entries(x)) walk(y, Array.isArray(x) ? k : kk); };
	for (const l of text.split('\n')) {
		const c = /"cwd":"((?:[^"\\]|\\.)+)"/.exec(l); if (c) { try { const d = JSON.parse(`"${c[1]}"`); if (key(d) !== key(cwd)) cwds.push(d); } catch {} }
		if (!(win ? l.toLowerCase() : l).includes(name)) continue;
		let o; try { o = JSON.parse(l); } catch { continue; }
		walk(o.message?.content); walk(o.toolUseResult);
	}
	const out = [], seen = new Set([key(under(cwd, rel))]); // the chat's own folder was looked in first
	for (const p of [...tools.reverse(), ...said.reverse(), ...cwds.reverse().filter((d) => /^[A-Za-z]:/.test(d) === win && isAbs(d)).map((d) => under(d, rel)), ...longer.reverse()]) { const k = key(p); if (!seen.has(k)) { seen.add(k); out.push(p); } }
	return out.slice(0, 12);
}
