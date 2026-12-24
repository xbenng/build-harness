// History for the agent visualizer (Ben, 2026-11-19: "the graph should be representative of all historical work. maybe this
// can be controlled with a slider"; he chose "files first" and a window that ends now). The live feed (lib/viz.mjs) reads
// the tail of a few recent transcripts; this keeps, per chat, a small digest of EVERY file it ever touched, built once from
// the whole transcript and continued from where it stopped when the transcript grows.
//
// - A digest: DATA_DIR/cache/vizhist/<id>.json = { v, id, off (bytes read), cwd, files: { <path>: { n, r, e, c, s, lines,
//   first, last } } } (r reads, e edits and writes, c commands, s searches; times from the transcript's own lines).
// - Built in the background, one transcript at a time, as a stream that only parses lines holding a tool call and gives the
//   event loop a turn every few hundred lines; subagents' own transcripts are not read.
// - query({ since, max }): the files touched in the window, most work first, with the chats that touched each. Answers
//   are kept 20 s. Files that no longer exist are left out (checked a few hundred at a time, kept 10 min).
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { pathsOf, editLines, canonPlace, placesFor } from './viz.mjs';
import { mapCwd } from './host-history.mjs'; // a Windows host's chat: its C:\\ "cwd" as the container folder (lib/host-history.mjs)

const VERSION = 1, MAX_FILES = 800, LINE_MAX = 4 << 20, REFRESH_MS = 120_000, QUERY_MS = 20_000, EXIST_MS = 600_000;
const OPK = { read: 'r', edit: 'e', write: 'e', command: 'c', bash: 'c', search: 's' }; // anything else (a path a command named) counts as a command
const SYSTEM = /^\/(usr|bin|sbin|lib|lib64|proc|sys|dev|etc|opt|run|var|boot)(\/|$)|^\/$|\/node_modules\/|\/\.venv\/|\/site-packages\//;
const tick = () => new Promise((r) => setImmediate(r));

// one transcript line -> [{ path, op, at, lines }]
export function touchesOf(line, cwd0) {
	if (line.length > LINE_MAX || !line.includes('"tool_use"')) return null;
	let m; try { m = JSON.parse(line); } catch { return null; }
	if (m.type !== 'assistant' || m.isSidechain || !Array.isArray(m.message?.content)) return null;
	const at = m.timestamp ? Date.parse(m.timestamp) || 0 : 0, cwd = (m.cwd && mapCwd(m.cwd)) || cwd0 || '', out = [];
	for (const b of m.message.content) {
		if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
		let ps; try { ps = pathsOf(b.name, b.input, cwd); } catch { continue; }
		for (const t of ps) { if ((t.path[0] === '@' && b.name.startsWith('mcp__')) || t.path.startsWith('@web:') || SYSTEM.test(t.path)) continue; /* connectors and sites are the network view's; system folders are not his work */ out.push({ path: t.path, op: t.op, at, lines: t.op === 'edit' || t.op === 'write' ? editLines(b.name, b.input) || 0 : 0 }); }
	}
	return out.length ? { out, cwd } : null;
}

// read a transcript from byte `off`, folding its touches into `dg`; returns the offset after the last whole line
export async function digestFile(file, dg, { pace = tick } = {}) {
	let off = dg.off || 0, n = 0, buf = Buffer.alloc(0);
	const rs = createReadStream(file, { start: off, highWaterMark: 1 << 18 });
	const take = (lineBuf) => {
		if (lineBuf.length <= LINE_MAX) { const r = touchesOf(lineBuf.toString('utf8'), dg.cwd); if (r) { dg.cwd ||= r.cwd; for (const t of r.out) { let f = dg.files[t.path]; if (!f) f = dg.files[t.path] = { n: 0, r: 0, e: 0, c: 0, s: 0, lines: 0, first: t.at, last: 0 }; f.n++; f[OPK[t.op] || 'c']++; f.lines += t.lines; if (t.at > f.last) f.last = t.at; if (t.at && (!f.first || t.at < f.first)) f.first = t.at; } } }
	};
	for await (const chunk of rs) {
		buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
		let i; while ((i = buf.indexOf(10)) >= 0) { take(buf.subarray(0, i)); off += i + 1; buf = buf.subarray(i + 1); if (++n % 300 === 0) await pace(); }
		if (buf.length > LINE_MAX * 8) { off += buf.length; buf = Buffer.alloc(0); } // a line past every limit: skipped, and the partial line after it is dropped by the JSON check
	}
	dg.off = off; // a last line with no newline yet is read next time
	const keys = Object.keys(dg.files);
	if (keys.length > MAX_FILES) for (const k of keys.sort((x, y) => dg.files[y].n - dg.files[x].n).slice(MAX_FILES)) delete dg.files[k];
	return dg;
}

export class History {
	constructor({ dir, list, pathFor, titleOf = () => null, exists = null, now = () => Date.now(), log = () => {} } = {}) {
		Object.assign(this, { dir, list, pathFor, titleOf, exists, now, log });
		this.digests = new Map(); // id -> digest (+ title, account, at: last touch)
		this.queue = []; this.running = false; this.listedAt = 0; this.total = 0; this.cache = new Map(); this.gone = new Map(); this.rev = 0;
	}
	// which transcripts there are and which need (more) reading; starts the background run. Never waited for by a query.
	async refresh(force = false) {
		const now = this.now(); if (!force && now - this.listedAt < REFRESH_MS) return; this.listedAt = now;
		let rows; try { rows = await this.list(); } catch (e) { this.log(`[viz] history: ${e?.message}`); return; }
		await fs.mkdir(this.dir, { recursive: true }).catch(() => {});
		this.total = rows.length; const want = [];
		for (const row of rows) {
			const id = row.sessionId || row.id; if (!id || !/^[\w-]{6,80}$/.test(id)) continue;
			let file = null; try { file = this.pathFor(id, row.cwd, row.account); } catch {}
			if (!file) continue;
			want.push({ id, file, row });
		}
		const queued = new Set(this.queue.map((q) => q.id));
		for (const w of want) if (!queued.has(w.id)) this.queue.push(w);
		this.run().catch((e) => this.log(`[viz] history: ${e?.message}`));
	}
	async run() {
		if (this.running) return; this.running = true; let changed = 0;
		try {
			while (this.queue.length) {
				const { id, file, row } = this.queue.shift();
				let st; try { st = await fs.stat(file); } catch { continue; }
				let dg = this.digests.get(id);
				if (!dg) { try { const j = JSON.parse(await fs.readFile(path.join(this.dir, id + '.json'), 'utf8')); if (j?.v === VERSION && j.id === id && j.files && typeof j.files === 'object') dg = j; } catch {} } // state-ok: a cache
				if (!dg || dg.off > st.size || (dg.ino && dg.ino !== st.ino)) dg = { v: VERSION, id, off: 0, cwd: row.cwd || '', files: {} }; // a transcript that shrank or is another file now was rewritten (a rewind, a move): read it again
				dg.ino = st.ino;
				dg.title = this.titleOf(id, row) || row.customTitle || row.summary || dg.title || id.slice(0, 8); dg.account = row.account || dg.account || null;
				if (dg.off < st.size) {
					// read into a copy: a read that fails halfway must not leave counts in with the old offset (they would be counted again)
					try { const work = { ...dg, files: structuredClone(dg.files) }; await digestFile(file, work); dg = work; } catch (e) { this.log(`[viz] history ${id.slice(0, 8)}: ${e?.message}`); }
					const { title, account, at, ...keep } = dg; await fs.writeFile(path.join(this.dir, id + '.json.tmp'), JSON.stringify(keep)).then(() => fs.rename(path.join(this.dir, id + '.json.tmp'), path.join(this.dir, id + '.json'))).catch(() => {});
					this.rev++; changed++;
				}
				if (!this.digests.has(id)) { this.rev++; changed++; }
				dg.at = 0; for (const f of Object.values(dg.files)) if (f.last > dg.at) dg.at = f.last;
				this.digests.set(id, dg);
				if (changed >= 40 || !this.queue.length) { if (changed) this.cache.clear(); changed = 0; } // answers are redone as the reading goes, not after every transcript
				await tick();
			}
		} finally { this.running = false; }
	}
	// the files touched since `since` (0 = ever), most work first
	async query({ since = 0, max = 400 } = {}) {
		this.refresh().catch(() => {});
		const now = this.now(), key = `${since ? Math.round(since / 60_000) : 0}|${max}`, was = this.cache.get(key);
		if (was && now - was.at < QUERY_MS) return { ...was.res, building: this.building() };
		const agg = new Map(); let chats = 0;
		for (const dg of this.digests.values()) {
			if (since && dg.at < since) continue; let any = false;
			for (const [p0, f] of Object.entries(dg.files)) {
				if (since && f.last < since) continue; any = true;
				const p = canonPlace(p0); if (!p) continue; // older digests name places the old way (`@web:www.x.com`, `@Gmail:…`): one place, one row
				let a = agg.get(p); if (!a) agg.set(p, a = { path: p, n: 0, r: 0, e: 0, c: 0, s: 0, lines: 0, first: 0, last: 0, chats: [] });
				a.n += f.n; a.r += f.r; a.e += f.e; a.c += f.c; a.s += f.s; a.lines += f.lines; if (f.last > a.last) a.last = f.last; if (f.first && (!a.first || f.first < a.first)) a.first = f.first;
				const ch = a.chats.find((c) => c.id === dg.id); if (ch) { ch.n += f.n; ch.last = Math.max(ch.last, f.last); } else a.chats.push({ id: dg.id, title: dg.title, n: f.n, last: f.last });
			}
			if (any) chats++;
		}
		// most work first: a change counts three times a look; a slight lift for what is recent, so a tie goes to the newer
		// a command that merely ran in a folder counts least
		const score = (a) => (a.r + 3 * a.e + .5 * a.s + .25 * a.c + Math.min(40, a.lines / 25)) * (1 + .5 * Math.exp(-(now - a.last) / (7 * 86400_000)));
		let top = [...agg.values()].filter((a) => a.r + a.e + a.s > 0) /* a path only commands named (an interpreter, a folder to cd into) is not a file he worked on */.map((a) => [score(a), a]).sort((x, y) => y[0] - x[0]).slice(0, Math.max(max * 2, max + 100)).map((x) => x[1]);
		if (this.exists) { // leave out what is no longer there (local paths only; a few hundred checks at most, remembered ten minutes)
			const need = top.filter((a) => a.path[0] === '/' && !(this.gone.get(a.path)?.at > now - EXIST_MS)).slice(0, 120);
			if (need.length) { try { const ok = await this.exists(need.map((a) => a.path)); need.forEach((a, i) => this.gone.set(a.path, { at: now, gone: ok[i] === false })); } catch {} }
			if (this.gone.size > 8000) for (const [p, v] of this.gone) if (v.at < now - EXIST_MS) this.gone.delete(p);
			top = top.filter((a) => !this.gone.get(a.path)?.gone);
		}
		const files = top.slice(0, max).map((a) => ({ ...a, nchats: a.chats.length, chats: a.chats.sort((x, y) => y.last - x.last).slice(0, 5) }));
		const res = { since, files, all: agg.size, chats, places: placesFor(files.map((f) => f.path)) };
		this.cache.set(key, { at: now, res }); if (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value);
		return { ...res, building: this.building() };
	}
	building() { return { left: this.queue.length + (this.running ? 1 : 0), total: this.total, read: this.digests.size }; }
}
