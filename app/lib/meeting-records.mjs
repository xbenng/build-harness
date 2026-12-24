/* Meeting records (Ben, 2026-11-30: "have an agent monitor the transcript and keep a persistent meeting minutes markdown file up to
   date", "the raw transcript should also be accessible", "browse meetings view, and also be able to move and organize meetings to
   projects"; storage: build's own data folder). Design: docs/research/2026-11-30-meeting-minutes-plan.md, notes in
   docs/features/meeting.md "Meeting records".

   A meeting is a stretch of ONE chat's transcript (DATA_DIR/meetings/<session>.jsonl, which this module only reads): lines
   `from` (inclusive) .. `to` (exclusive) of that file. Each has its own folder
       DATA_DIR/meetings/<project>/<YYYY-MM-DD>-<title-slug>/
           meeting.json      the record {mid, session, title, project, start, end, last, from, to, minutesAt, speakers, lines}
           transcript.md     GENERATED: header + `[hh:mm:ss] Name: text` lines, current speaker names
           minutes.md        GENERATED: .minutes.src.md with the speaker tokens swapped for current names
           .minutes.src.md   written by the minutes keeper (part B) and by the chat; tokens {S3} = speaker number 3
   Boundaries: the first line of a chat with no open meeting opens one; a line more than GAP_MS after the last one, End & summarize
   and meeting mode going off close it. `end` is null while a meeting is open.

   Everything addresses a meeting by its mid, never by a cached path: a move renames the folder, and every write runs in the
   meeting's own promise chain (run()/withDir()), looking the folder up when it executes. Nothing here uses sync IO after boot. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fuzzyHas } from './search.mjs';
import { linkFiles, CLIP_RE, MIME } from './meeting-audio.mjs';
import { peopleOf } from './meeting-edit.mjs';
import { meetingGapMs, meetingRenderMs, meetingRelabelMs } from './config.mjs';

export const MARKER = '.records-v1';
export const MARKER2 = '.records-v2'; // screenshots linked into the meeting folders (Ben, 2026-12-01)
const SHOT_RE = /^\d+-[a-z0-9]{1,8}\.(jpg|png)$/; // the names Meeting.shot() makes (also what routes may serve)
export const shotNamesOf = (lines) => { const out = []; for (const l of lines) if (l.src === 'screen' && SHOT_RE.test(l.img || '') && !out.includes(l.img)) out.push(l.img); return out; };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UNFILED = 'unfiled';
const NO_PROJECT = new Set(['Home', 'Scratch', '']);

/* ---------- pure helpers ---------- */
// a project name for a meeting: just a name (nothing is made in the workspace). -> {value} or {error}
export function checkProject(p) {
	if (typeof p !== 'string') return { error: 'project must be a string' };
	const v = p.trim();
	if (!v) return { error: 'project is empty' };
	if (v.length > 80) return { error: 'project name is longer than 80 characters' };
	if (v.includes('/') || v.includes('\\')) return { error: 'project name cannot contain a slash' };
	if (v.includes('..')) return { error: 'project name cannot contain ..' };
	if (v.startsWith('.')) return { error: 'project name cannot start with a dot' };
	if (/[\u0000-\u001f]/.test(v)) return { error: 'project name has control characters' };
	if (UUID_RE.test(v) || /\.(shots|audio)$/i.test(v)) return { error: 'project name cannot look like a chat id' };
	return { value: v };
}
// a name taken from a chat's folder: made valid, else unfiled
export function projectFor(name) {
	if (NO_PROJECT.has(name || '')) return UNFILED;
	const v = String(name).replace(/[\/\\\u0000-\u001f]/g, '-').replace(/\.{2,}/g, '.').replace(/^\.+/, '').trim().slice(0, 80);
	return checkProject(v).value || UNFILED;
}
export function checkTitle(t) {
	if (typeof t !== 'string') return { error: 'title must be a string' };
	const v = t.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
	if (!v) return { error: 'title is empty' };
	return { value: v.slice(0, 120) };
}
export const slug = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || 'meeting';
const day = (t) => new Date(t).toLocaleDateString('en-CA'); // YYYY-MM-DD, local
const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour12: false }); // hh:mm:ss
const clockHM = (t) => clock(t).slice(0, 5);

// speaker number -> current name. `state`: {lines, names, alias, auto} as Meeting keeps them (live or read from <session>.json)
export function nameTable(state) {
	const by = new Map();
	for (const l of state.lines) if (l.spk) by.set(l.spk, l.who); // last resort: a label a line carries
	const alias = state.alias || {}, names = state.names || {}, auto = state.auto || {};
	const root = (n) => { const seen = new Set(); while (alias[n] && !seen.has(n)) { seen.add(n); n = alias[n]; } return n; };
	return (n) => {
		const r = root(Number(n));
		return names[r] || (auto[r] ? `${auto[r].name}${auto[r].sure ? '' : '?'}` : by.get(r) || `Speaker ${r}`); // as Meeting.name(): his name, a voice match, else Speaker N
	};
}
// minutes source -> minutes.md text: every {S<n>} token becomes that speaker's current name (a merged speaker's tokens all give one name)
export const applyTokens = (src, nameOf) => String(src).replace(/\{S(\d+)\}/g, (_, n) => nameOf(Number(n)));
const GEN_COMMENT = '<!-- generated from .minutes.src.md; edit by asking in the chat -->\n\n';
// a chat's lines for a stretch, labelled with the current speaker names
export const labelled = (lines, nameOf) => lines.map((l) => (l.spk ? { ...l, who: nameOf(l.spk) } : l));
export const stripGenerated = (md) => md.replace(/^<!--[^]*?-->\n*/, '');
// unchecked `- [ ]` items under an "Action items" heading (until the next heading)
export function openActionsOf(md) {
	let on = false, n = 0;
	for (const l of String(md).split('\n')) {
		if (/^#{1,6}\s/.test(l)) { on = /^#{1,6}\s*action items?\b/i.test(l); continue; }
		if (on && /^\s*[-*+]\s+\[ \]/.test(l)) n++;
	}
	return n;
}
// the search text of a meeting: title, minutes and the first part of the transcript (bounded)
const head = (title, minutes) => `${title}\n${String(minutes ?? '').slice(0, 100_000)}`.toLowerCase();
const tail = (tr) => String(tr).slice(0, 200_000).replace(/!\[[^\]]*\]\(shots\/[^)]*\)/g, '[screenshot]').toLowerCase();
const speakersOf = (lines) => { const seen = []; for (const l of lines) if (l.src !== 'screen' && !l.unsure && l.who && !seen.includes(l.who)) seen.push(l.who); return seen; }; // Unclear is not a person
// `have`: the screenshot names present in the meeting's shots/ folder: those lines get a picture (a relative link, so the folder stays self-contained)
const lineText = (l, have) => (l.src === 'screen' || l.img ? (have?.has(l.img) && SHOT_RE.test(l.img) ? `${l.who}: ![${l.who} ${clockHM(l.at)}](shots/${l.img})` : `[screenshot of ${l.who}]`) : `${l.who}${l.ovl ? " (overlapping)" : ""}: ${l.text}`);
export function transcriptMd(rec, lines, have) {
	const head = [`# ${rec.title}`, '', '> Generated from the chat\'s transcript; edit by asking in the chat.', '',
		`- Date: ${rec.start ? day(rec.start) : ''}${rec.start ? ` ${clockHM(rec.start)}` : ''}${rec.end || rec.last ? `-${clockHM(rec.end || rec.last)}` : ''}`,
		`- Project: ${rec.project}`, `- Speakers: ${speakersOf(lines).join(', ') || 'none'}`, '', '---', ''];
	return head.join('\n') + lines.map((l) => `[${clock(l.at)}] ${lineText(l, have)}`).join('\n') + (lines.length ? '\n' : '');
}

/* ---------- reading a chat's meeting files without Meeting (not loaded: migration, old meetings) ---------- */
async function readLines(file) {
	let raw; try { raw = await fs.readFile(file, 'utf8'); } catch { return []; }
	const out = [];
	for (const l of raw.split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)); } catch {} }
	return out;
}
async function readJ(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; } } // state-ok: records read to list and render; never rewritten from what was read here
async function putAtomic(file, data) { const tmp = `${file}.tmp`; await fs.writeFile(tmp, data); await fs.rename(tmp, file); }
const exists = (p) => fs.access(p).then(() => true, () => false);
const tick = () => new Promise((r) => setImmediate(r));

export class MeetingRecords {
	/* dir: DATA_DIR/meetings. meeting: the Meeting (lib/meeting.mjs). info(session) -> {title, project} for a chat as it is now
	   (project = projectName(cwd), Home/Scratch -> unfiled). */
	constructor({ dir, meeting, info = () => ({}), gapMs = meetingGapMs(), renderMs = meetingRenderMs(), relabelMs = meetingRelabelMs(), now = () => Date.now(), log = console } = {}) {
		Object.assign(this, { dir, meeting, info, gapMs, renderMs, relabelMs, now, log });
		this.byMid = new Map();      // mid -> entry {rec, dir, meta}
		this.bySession = new Map();  // session -> [mid] in start order
		this.open = new Map();       // session -> mid of its open meeting
		this.chains = new Map();     // mid -> promise tail (writes in order)
		this.timers = new Map();     // mid -> {t, due}
		this.search = null;          // mid -> lowercase text blob, built on the first q (then kept up to date by render)
		this.writeMinutes = null;    // part B sets: async (mid) => any; POST /api/meetings/:mid/minutes calls it
		this.onRendered = null;      // part B sets: (mid) => void, after each render (names may have changed minutes.md)
		this.onEvent = null;         // server sets: (session, ev) => void; ev = {t:'meeting', mid, title, project, paths, live}
		this.retranscriber = null;   // the server sets (lib/meeting-audio.mjs): its status goes into detail()
		this.shotFails = 0;          // screenshots that could not be linked or copied (the v2 migration keeps its marker away while this rises)
		this.ready = null;
		this.loaded = false;         // the index and open meetings are restored: lines wait until then (#when)
		this.waiting = [];
		this.pre = new Map();        // session -> parsed state, only while that chat is being migrated
		this.fq = Promise.resolve(); // folder creation, rename and removal, one at a time (#folderOp)
		meeting?.on('line', (id, line, idx) => this.line(id, line, idx));
		meeting?.on('relabel', (id) => this.relabeled(id));
		meeting?.on('end', (id) => this.close(id));
		meeting?.on('audio', (id, n) => this.#audioSaved(id, n)); // a kept clip: linked into the open meeting's folder at once
		if (meeting) { meeting.current = (id) => this.currentEvent(id); meeting.folderOf = (id) => this.openFolder(id); }
	}

	/* ---------- boot ---------- */
	init() { return (this.ready ||= this.#init().catch((e) => { this.log.warn?.(`[meeting-records] boot failed: ${e?.stack || e}`); })); }
	async #init() {
		try { await this.#load(); } finally { this.#drain(); } // lines and closes never wait forever, even if the boot read failed
		if (!(await exists(path.join(this.dir, MARKER)))) { if (await this.#migrate()) await putAtomic(path.join(this.dir, MARKER), `${new Date().toISOString()}\n`); } // the marker only once every chat made it
		if (!(await exists(path.join(this.dir, MARKER2)))) { if (await this.#migrateShots()) await putAtomic(path.join(this.dir, MARKER2), `${new Date().toISOString()}\n`); }
	}
	#drain() { this.loaded = true; const w = this.waiting; this.waiting = []; for (const f of w) { try { f(); } catch (e) { this.log.warn?.(`[meeting-records] ${e.message}`); } } }
	async #load() {
		await fs.mkdir(this.dir, { recursive: true });
		for (const p of await fs.readdir(this.dir, { withFileTypes: true })) {
			if (!p.isDirectory() || p.name.startsWith('.') || /\.(shots|audio)$/.test(p.name)) continue;
			let subs; try { subs = await fs.readdir(path.join(this.dir, p.name), { withFileTypes: true }); } catch { continue; }
			for (const d of subs) {
				if (!d.isDirectory()) continue;
				const folder = path.join(this.dir, p.name, d.name), rec = await readJ(path.join(folder, 'meeting.json'));
				if (!rec?.mid || this.byMid.has(rec.mid)) continue;
				this.#add(rec, folder);
			}
			await tick();
		}
		// a meeting left open by a stopped server: closed when it has been quiet for GAP_MS (else the next line carries on in it)
		for (const e of this.byMid.values()) {
			if (e.rec.end != null) continue;
			if (this.now() - (e.rec.last || e.rec.start) > this.gapMs) { e.rec.end = e.rec.last || e.rec.start; this.#save(e.rec.mid); }
			else this.open.set(e.rec.session, e.rec.mid);
		}
	}
	// work that needs the index waits for boot (a line must not open a second meeting beside one the boot is about to restore)
	#when(fn) { if (this.loaded) return fn(); this.waiting.push(fn); }
	#folderOp(fn) { const next = this.fq.then(fn, fn); this.fq = next.then(() => {}, () => {}); return next; }
	#add(rec, folder) { // folder null until the meeting's chain has made it (#place)
		this.byMid.set(rec.mid, { rec, dir: folder, meta: null });
		const l = this.bySession.get(rec.session) || []; l.push(rec.mid); l.sort((a, b) => this.byMid.get(a).rec.start - this.byMid.get(b).rec.start); this.bySession.set(rec.session, l);
	}

	/* One-off: a record per stretch of each stored chat transcript, split at 2 h gaps (an End & summarize point is not stored
	   anywhere: the file only has lines). Never touches the old files; a chat that already has records is skipped. */
	async #migrate() {
		const names = (await fs.readdir(this.dir)).filter((f) => /\.jsonl$/.test(f) && !/\.emb\.jsonl$/.test(f) && !/\.corrupt$/.test(f)).map((f) => f.slice(0, -6));
		let ok = true;
		for (const session of names) {
			try { await this.#migrateOne(session); } catch (e) { ok = false; this.log.warn?.(`[meeting-records] migrating ${session}: ${e.message}`); }
			this.pre.delete(session);
			await tick();
		}
		return ok;
	}
	async #migrateOne(session) {
		const j = (await readJ(path.join(this.dir, `${session}.json`))) || {};
		const lines = await readLines(path.join(this.dir, `${session}.jsonl`));
		if (!lines.length) return;
		this.pre.set(session, { lines, names: j.names || {}, alias: j.alias || {}, auto: j.auto || {} }); // parsed once for every render below
		const { title: t0, project: p0 } = this.info(session) || {};
		const stretches = []; let from = 0, prev = lines[0].at;
		for (let i = 1; i < lines.length; i++) { if (lines[i].at - prev > this.gapMs) { stretches.push([from, i]); from = i; } prev = Math.max(prev, lines[i].at); }
		stretches.push([from, lines.length]);
		for (const [a0, b0] of stretches) {
			// only what no record covers yet (a crash after the first stretch, or a meeting that opened while this ran)
			const have = (this.bySession.get(session) || []).map((m) => this.byMid.get(m).rec).sort((x, y) => x.from - y.from);
			const parts = []; let cur = a0;
			for (const r of have) { if (r.to <= cur || r.from >= b0) continue; if (r.from > cur) parts.push([cur, r.from]); cur = Math.max(cur, r.to); }
			if (cur < b0) parts.push([cur, b0]);
			for (const [a, b] of parts) {
				let lastAt = lines[a].at; for (let k = a; k < b; k++) if (lines[k].at > lastAt) lastAt = lines[k].at;
				const rec = this.#newRec({ session, title: this.#titleFor(t0, lines[a].at), project: projectFor(p0), start: lines[a].at, from: a, to: b });
				rec.end = rec.last = lastAt;
				this.#add(rec, null);
				await this.run(rec.mid, () => this.#place(rec));
				await this.render(rec.mid);
			}
		}
	}
	/* One-off (v2): every meeting that has screenshot lines gets them in its folder (render links them and writes the picture links). Resume-safe:
	   linking skips what is there; the marker only when every meeting made it. The chat's own <session>.shots/ files are never touched. */
	async #migrateShots() {
		let ok = true;
		for (const session of [...this.bySession.keys()]) {
			try {
				const st = await this.#state(session); this.pre.set(session, st); // parsed once for every render below
				for (const mid of this.bySession.get(session) || []) {
					const e = this.byMid.get(mid); if (!e?.dir || !shotNamesOf(st.lines.slice(e.rec.from, e.rec.to)).length) continue;
					const f0 = this.shotFails;
					try { await this.render(mid); if (this.shotFails > f0) ok = false; } catch (err) { ok = false; this.log.warn?.(`[meeting-records] screenshots of ${mid}: ${err.message}`); }
				}
			} catch (err) { ok = false; this.log.warn?.(`[meeting-records] screenshots of ${session}: ${err.message}`); }
			this.pre.delete(session);
			await tick();
		}
		return ok;
	}
	/* Hard-link (copy when linking fails, e.g. EXDEV) the screenshots of `names` into <folder>/shots/. Idempotent, never touches the originals.
	   -> the Set of names present in the folder afterwards (a source that is gone is simply left out). Runs inside the meeting's chain. */
	async #linkShots(folder, session, names) {
		const have = new Set(); if (!names.length) return have;
		const to = path.join(folder, 'shots'), from = path.join(this.dir, `${session}.shots`);
		try { for (const n of await fs.readdir(to)) if (SHOT_RE.test(n)) have.add(n); } catch {}
		for (const n of names) {
			if (have.has(n)) continue;
			try {
				await fs.mkdir(to, { recursive: true });
				try { await fs.link(path.join(from, n), path.join(to, n)); }
				catch (err) {
					if (err.code === 'EEXIST') { have.add(n); continue; }
					if (err.code === 'ENOENT' && !(await exists(path.join(from, n)))) continue; // the original is gone: nothing to keep
					const tmp = path.join(to, `${n}.tmp`); // copy then rename: a crash mid-copy never leaves a truncated shot that later runs take as present
					await fs.copyFile(path.join(from, n), tmp); await fs.rename(tmp, path.join(to, n));
				}
				have.add(n);
			} catch (err) { if (err.code === 'EEXIST') have.add(n); else { this.shotFails++; this.log.warn?.(`[meeting-records] screenshot ${n}: ${err.message}`); } }
		}
		return have;
	}
	// the file of one of this meeting's screenshots (its shots/ copy; else the chat's own file when the name is in the meeting's stretch) or null
	async shotFile(mid, name) {
		const e = this.byMid.get(mid); if (!e?.dir || !SHOT_RE.test(name || '')) return null;
		const mine = path.join(e.dir, 'shots', name); if (await exists(mine)) return mine;
		const st = await this.stretch(mid); if (!st || !shotNamesOf(st.lines).includes(name)) return null;
		const orig = path.join(this.dir, `${e.rec.session}.shots`, name); return (await exists(orig)) ? orig : null;
	}
	/* ---------- kept audio (lib/meeting-audio.mjs) ---------- */
	// link the clips of `lines` (this meeting's) into <folder>/audio/; runs inside the meeting's chain
	async #linkClips(e, lines) {
		const a = this.meeting?.audio, clips = a && await a.clips(e.rec.session); if (!clips?.size) return;
		await linkFiles(a.dirOf(e.rec.session), path.join(e.dir, 'audio'), lines.filter((l) => clips.has(l.n)).map((l) => `${l.n}.${clips.get(l.n)}`));
	}
	#audioSaved(session, n) { // the clip's meeting is the one whose stretch holds the line (the open one, unless the meeting closed while it was encoded)
		const idx = this.meeting?.m?.get(session)?.lines.findLastIndex((l) => l.n === n) ?? -1;
		const mid = (this.bySession.get(session) || []).find((m) => { const r = this.byMid.get(m).rec; return idx >= r.from && idx < r.to; });
		if (!mid) return;
		this.run(mid, async () => { const x = this.byMid.get(mid); if (x?.dir) await this.#linkClips(x, [{ n }]); }).catch((err) => this.log.warn?.(`[meeting-records] audio ${mid}: ${err.message}`));
	}
	// one clip of this meeting: {file, type, size} or null (not a line of this meeting, or no clip). Its folder link first, else the chat's original.
	async audioFile(mid, n) {
		const e = this.byMid.get(mid), a = this.meeting?.audio; n = Number(n);
		if (!e?.dir || !a || !Number.isInteger(n) || n < 0) return null;
		const st = this.meeting.m.get(e.rec.session) || await this.#state(e.rec.session);
		if (!st.lines.slice(e.rec.from, e.rec.to).some((l) => l.n === n)) return null;
		const ext = (await a.clips(e.rec.session)).get(n); if (!ext || !CLIP_RE.test(`${n}.${ext}`)) return null;
		for (const f of [path.join(e.dir, 'audio', `${n}.${ext}`), path.join(a.dirOf(e.rec.session), `${n}.${ext}`)]) { const s = await fs.stat(f).catch(() => null); if (s?.isFile()) return { file: f, type: MIME[ext], size: s.size }; }
		return null;
	}
	// delete this meeting's clips (the chat's originals of its lines and the folder's links); the transcript stays. -> clips removed
	async deleteAudio(mid) {
		await this.init();
		const e0 = this.byMid.get(mid), a = this.meeting?.audio; if (!e0?.dir) throw Object.assign(new Error('no such meeting'), { status: 404 });
		if (!a) return 0;
		return this.run(mid, async () => {
			const e = this.byMid.get(mid), st = await this.stretch(mid);
			const n = await a.remove(e.rec.session, st.lines.map((l) => l.n));
			await fs.rm(path.join(e.dir, 'audio'), { recursive: true, force: true });
			return n;
		});
	}
	#titleFor(t, at) { return checkTitle(t || '').value || `Meeting ${day(at)}`; }
	#newRec({ session, title, project, start, from, to }) {
		let mid; do mid = randomBytes(4).toString('hex'); while (this.byMid.has(mid));
		return { mid, session, title, project, start, end: null, last: start, from, to, minutesAt: null, speakers: [], lines: 0, titledBy: 'auto' }; // titledBy: 'auto' (the chat's title) or 'ben' (renamed through update())
	}
	// make the folder (the first free name) and register the record
	async #place(rec) {
		let err;
		for (let attempt = 0; attempt < 3; attempt++) {
			try {
				return await this.#folderOp(async () => {
					const base = `${day(rec.start)}-${slug(rec.title)}`, parent = path.join(this.dir, rec.project);
					await fs.mkdir(parent, { recursive: true });
					for (let n = 1; ; n++) {
						const folder = path.join(parent, n === 1 ? base : `${base}-${n}`);
						try { await fs.mkdir(folder); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
						try { await putAtomic(path.join(folder, 'meeting.json'), JSON.stringify(rec)); this.byMid.get(rec.mid).dir = folder; }
						catch (e) { await fs.rm(folder, { recursive: true, force: true }).catch(() => {}); throw e; } // no orphan folder for the retry to number past
						return folder;
					}
				});
			} catch (e) { err = e; }
		}
		// never leave a meeting with no folder: drop it from the index (its lines stay in the chat's transcript) and say so
		this.log.warn?.(`[meeting-records] no folder for ${rec.mid}: ${err?.message}`);
		this.#unschedule(rec.mid); this.byMid.delete(rec.mid);
		const l = this.bySession.get(rec.session); if (l) l.splice(l.indexOf(rec.mid), 1);
		if (this.open.get(rec.session) === rec.mid) this.open.delete(rec.session);
		throw err;
	}

	/* ---------- serialised writes by mid ---------- */
	// runs fn after earlier work on this meeting; fn finds the folder through `this.dirOf(mid)` when it runs, never earlier
	run(mid, fn) {
		const prev = this.chains.get(mid) || Promise.resolve();
		const next = prev.then(fn, fn);
		const tail = next.then(() => {}, () => {});
		this.chains.set(mid, tail);
		tail.then(() => { if (this.chains.get(mid) === tail) this.chains.delete(mid); });
		return next;
	}
	async idle() { while (this.chains.size) await Promise.all([...this.chains.values()]); } // every queued write done (tests, shutdown)
	dirOf(mid) { return this.byMid.get(mid)?.dir || null; }
	// for part B: `await records.withDir(mid, (dir) => fs.writeFile(path.join(dir, '.minutes.src.md'), …))`: in order with moves and renders
	withDir(mid, fn) { return this.run(mid, async () => { const d = this.dirOf(mid); if (!d) throw Object.assign(new Error('no such meeting'), { status: 404 }); return fn(d); }); }
	#save(mid) { return this.run(mid, async () => { const e = this.byMid.get(mid); if (e) await putAtomic(path.join(e.dir, 'meeting.json'), JSON.stringify(e.rec)); }).catch((err) => this.log.warn?.(`[meeting-records] save ${mid}: ${err.message}`)); }
	// a chat started from this meeting (lib/meeting-host.mjs): `chats` in the record, oldest first
	async linkChat(mid, session) { const e = this.byMid.get(mid); if (!e?.dir) throw Object.assign(new Error('no such meeting'), { status: 404 }); e.rec.chats = [...(e.rec.chats || []).filter((x) => x !== session), session]; await this.#save(mid); return this.view(mid); }
	// part B: minutes written / read now
	async patch(mid, { minutesAt }) { const e = this.byMid.get(mid); if (!e?.dir) return null; if (minutesAt !== undefined) e.rec.minutesAt = minutesAt; await this.#save(mid); return this.view(mid); }

	/* ---------- boundaries ---------- */
	line(session, line, idx) { return this.#when(() => this.#line(session, line, idx)); }
	#line(session, line, idx) {
		let mid = this.open.get(session), e = mid && this.byMid.get(mid);
		if (e && line.at - e.rec.last > this.gapMs) { this.#closeEntry(e, e.rec.last); e = null; }
		if (!e) {
			const { title, project } = this.info(session) || {};
			const rec = this.#newRec({ session, title: this.#titleFor(title, line.at), project: projectFor(project), start: line.at, from: idx, to: idx + 1 });
			mid = rec.mid; this.open.set(session, mid);
			// the entry exists at once (the next lines find it); the folder is made in the meeting's chain
			this.#add(rec, null);
			this.run(mid, () => this.#place(rec))
				.then(() => { this.#emitCurrent(mid); return this.render(mid); }).then(() => {}, (err) => this.log.warn?.(`[meeting-records] open ${mid}: ${err.message}`));
			e = this.byMid.get(mid);
		}
		e.rec.to = idx + 1; e.rec.last = Math.max(e.rec.last, line.at);
		if (!this.timers.has(mid)) this.#schedule(mid, this.renderMs);
		if (line.src === 'screen' && SHOT_RE.test(line.img || '')) this.run(mid, async () => { const x = this.byMid.get(mid); if (x?.dir) await this.#linkShots(x.dir, session, [line.img]); }).catch((err) => this.log.warn?.(`[meeting-records] screenshot ${mid}: ${err.message}`)); // in the folder as it arrives; render writes the picture link
	}
	#closeEntry(e, endAt) {
		const rec = e.rec;
		this.open.delete(rec.session);
		this.#unschedule(rec.mid);
		rec.end = endAt; rec.last = endAt;
		this.render(rec.mid).catch((err) => this.log.warn?.(`[meeting-records] close ${rec.mid}: ${err.message}`));
	}
	// End & summarize, meeting mode off: the open meeting of this chat is over
	close(session) { if (!this.loaded) { this.#when(() => this.close(session)); return false; } const mid = this.open.get(session), e = mid && this.byMid.get(mid); if (e) this.#closeEntry(e, e.rec.last); return Boolean(e); }
	// speaker names or groups changed: regenerate every meeting of the chat soon
	relabeled(session) { for (const mid of this.bySession.get(session) || []) this.#schedule(mid, this.relabelMs); }
	#schedule(mid, ms) {
		const due = this.now() + ms, t = this.timers.get(mid);
		if (t && t.due <= due) return;
		if (t) clearTimeout(t.t);
		const h = setTimeout(() => { this.timers.delete(mid); this.render(mid).catch((err) => this.log.warn?.(`[meeting-records] render ${mid}: ${err.message}`)); }, ms);
		h.unref?.();
		this.timers.set(mid, { t: h, due });
	}
	#unschedule(mid) { const t = this.timers.get(mid); if (t) { clearTimeout(t.t); this.timers.delete(mid); } }

	/* ---------- generated files ---------- */
	// the chat's lines and speaker state: the live Meeting's when loaded, else read from its files
	async #state(session) {
		const s = this.meeting?.m?.get(session);
		if (s) return s;
		const pre = this.pre.get(session); if (pre) return pre;
		const j = (await readJ(path.join(this.dir, `${session}.json`))) || {};
		return { lines: await readLines(path.join(this.dir, `${session}.jsonl`)), names: j.names || {}, alias: j.alias || {}, auto: j.auto || {} };
	}
	// regenerates transcript.md and minutes.md (and the record's speakers/lines) for the meeting as it is now. -> the record view
	render(mid) {
		this.#unschedule(mid);
		return this.run(mid, async () => {
			const e = this.byMid.get(mid); if (!e?.dir) throw Object.assign(new Error('no such meeting'), { status: 404 });
			const { rec } = e, st = await this.#state(rec.session);
			const nameOf = nameTable(st), lines = labelled(st.lines.slice(rec.from, rec.to), nameOf);
			rec.speakers = speakersOf(lines); rec.lines = lines.length;
			let minutes = null;
			try { minutes = applyTokens(await fs.readFile(path.join(e.dir, '.minutes.src.md'), 'utf8'), nameOf); } catch {}
			const have = await this.#linkShots(e.dir, rec.session, shotNamesOf(lines));
			await this.#linkClips(e, lines);
			const tr = transcriptMd(rec, lines, have);
			await putAtomic(path.join(e.dir, 'transcript.md'), tr);
			if (minutes !== null) await putAtomic(path.join(e.dir, 'minutes.md'), GEN_COMMENT + minutes);
			await putAtomic(path.join(e.dir, 'meeting.json'), JSON.stringify(rec));
			e.meta = minutes !== null ? { hasMinutes: true, openActions: openActionsOf(minutes) } : null; // null: read lazily (#meta)
			// title, minutes and the (capped) transcript text on every render: renders of a live meeting are throttled, so this stays cheap
			if (this.search) { const o = this.search.get(mid); this.search.set(mid, { head: head(rec.title, minutes), tail: tail(tr) }); }
			return this.view(mid);
		}).then((v) => { try { this.onRendered?.(mid); } catch {} return v; });
	}
	// part B: the record (a copy), the meeting's raw lines (`from`..`to` of its chat's transcript) and the current speaker names
	async stretch(mid) {
		const e = this.byMid.get(mid); if (!e) return null;
		const st = await this.#state(e.rec.session), rec = { ...e.rec };
		return { rec, lines: st.lines.slice(rec.from, rec.to), nameOf: nameTable(st) };
	}
	async #meta(mid) {
		const e = this.byMid.get(mid); if (!e) return { hasMinutes: false, openActions: 0 };
		if (!e.meta) {
			let md = null; try { md = await fs.readFile(path.join(e.dir, 'minutes.md'), 'utf8'); } catch {}
			e.meta = md === null ? { hasMinutes: false, openActions: 0 } : { hasMinutes: true, openActions: openActionsOf(md) };
		}
		return e.meta;
	}

	/* ---------- views ---------- */
	paths(mid) { const d = this.dirOf(mid); return d ? { folder: d, minutes: path.join(d, 'minutes.md'), transcript: path.join(d, 'transcript.md') } : null; }
	view(mid) { // the record as the API shows it (no meta; see list())
		const e = this.byMid.get(mid); if (!e) return null;
		const r = e.rec;
		return { ...r, live: this.open.get(r.session) === mid, durationMs: Math.max(0, (r.end ?? r.last) - r.start), paths: this.paths(mid) };
	}
	currentEvent(session) {
		const mid = this.open.get(session), v = mid && this.dirOf(mid) && this.view(mid);
		return v ? { t: 'meeting', mid, title: v.title, project: v.project, paths: v.paths, live: true } : null;
	}
	#emitCurrent(mid) { const e = this.byMid.get(mid); if (!e) return; const ev = this.currentEvent(e.rec.session); if (ev?.mid === mid) try { this.onEvent?.(e.rec.session, ev); } catch {} }
	openFolder(session) { const mid = this.open.get(session); return mid ? this.dirOf(mid) : null; } // the open meeting's folder only (brief())
	folderOfSession(session) { const mid = this.open.get(session) || this.bySession.get(session)?.at(-1); return mid ? this.dirOf(mid) : null; }
	// the project a chat's meeting words belong to: its open meeting's, else the project its folder gives (no file IO)
	projectOfSession(session) { const mid = this.open.get(session); const v = mid && this.byMid.get(mid); return v?.rec.project || projectFor(this.info(session)?.project); }
	latestOf(session) { const mid = this.open.get(session) || this.bySession.get(session)?.at(-1); return mid || null; }
	async #ensureSearch() {
		if (this.search) return this.search;
		const m = new Map(); this.search = m; // updates from render() land in it while it fills
		for (const [mid, e] of [...this.byMid]) {
			if (m.has(mid)) continue;
			const rd = (f) => fs.readFile(path.join(e.dir, f), 'utf8').catch(() => '');
			const b = { head: head(e.rec.title, await rd('minutes.md')), tail: tail(await rd('transcript.md')) };
			if (!m.has(mid)) m.set(mid, b);
		}
		return m;
	}
	// newest first
	async list({ project, q, session, limit = 100 } = {}) {
		await this.init();
		let recs = [...this.byMid.values()].filter((e) => e.dir).map((e) => e.rec);
		if (project) recs = recs.filter((r) => r.project === project);
		if (session) recs = recs.filter((r) => r.session === session || r.chats?.includes(session)); // the chat's own meetings and the ones started from it
		const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
		if (terms.length) { const idx = await this.#ensureSearch(); const all = recs; recs = all.filter((r) => { const b = idx.get(r.mid); return terms.every((t) => b?.head.includes(t) || b?.tail.includes(t)); });
			// (almost) nothing: a word a typo away in the title or minutes counts too
			if (recs.length < 3) recs = all.filter((r) => { const b = idx.get(r.mid); return recs.includes(r) || terms.every((t) => b?.head.includes(t) || b?.tail.includes(t) || fuzzyHas(t, b?.head || '')); }); }
		recs.sort((a, b) => b.start - a.start);
		limit = Math.max(1, Math.min(500, Number(limit) || 100));
		return Promise.all(recs.slice(0, limit).map(async (r) => ({ ...this.view(r.mid), ...(await this.#meta(r.mid)) })));
	}
	// record + minutes (text or null) + transcript lines with current names + paths
	async detail(mid) {
		await this.init();
		const e = this.byMid.get(mid); if (!e?.dir) return null;
		const st = await this.#state(e.rec.session);
		let minutes = null; try { minutes = stripGenerated(await fs.readFile(path.join(e.dir, 'minutes.md'), 'utf8')); } catch {}
		const clips = await this.meeting?.audio?.clips(e.rec.session);
		const transcript = labelled(st.lines.slice(e.rec.from, e.rec.to), nameTable(st)).map((l) => ({ n: l.n, at: l.at, who: l.who, spk: l.spk ?? null, src: l.src, text: l.text, ...(l.img ? { img: l.img } : {}), ...(clips?.has(l.n) ? { audio: true } : {}),
			...(l.unsure ? { unsure: true, guess: l.guess ?? null } : {}), ...(l.ovl ? { ovl: true } : {}), ...(l.pin ? { pin: true } : {}) }));
		const people = this.meeting ? peopleOf(this.meeting, st, e.rec.from, e.rec.to) : []; // the speakers of this stretch (the Meetings page's speaker list and sheet)
		return { ...this.view(mid), ...(await this.#meta(mid)), minutes, transcript, people, audioLines: transcript.filter((l) => l.audio).length, retranscribe: this.retranscriber?.status(mid) || null };
	}
	// what ⌃G's meaning search embeds per meeting (lib/semantic.mjs): its title and the files holding its minutes and transcript
	semanticDocs() { const out = []; for (const [mid, e] of this.byMid) if (e.dir) out.push({ id: 'm:' + mid, title: e.rec.title || 'Meeting', paths: [path.join(e.dir, 'minutes.md'), path.join(e.dir, 'transcript.md')] }); return out; }
	projects() { const c = {}; for (const e of this.byMid.values()) c[e.rec.project] = (c[e.rec.project] || 0) + 1; return c; }

	/* ---------- move / rename ---------- */
	// {title?, project?} validated (throws status 400). -> {record, previous:{title, project}}; folder renamed in the meeting's chain
	// `by` 'auto': the minutes keeper retitling a meeting nobody named (it never overrides a 'ben' title)
	async update(mid, { title, project, by = 'ben' } = {}) {
		await this.init();
		const e0 = this.byMid.get(mid); if (!e0?.dir) throw Object.assign(new Error('no such meeting'), { status: 404 });
		let t, p;
		if (title !== undefined) { const c = checkTitle(title); if (c.error) throw Object.assign(new Error(c.error), { status: 400 }); t = c.value; }
		if (project !== undefined) { const c = checkProject(project); if (c.error) throw Object.assign(new Error(c.error), { status: 400 }); p = c.value; }
		return this.run(mid, async () => {
			const e = this.byMid.get(mid), rec = e.rec, previous = { title: rec.title, project: rec.project };
			const newTitle = t ?? rec.title, newProject = p ?? rec.project;
			if (t !== undefined) rec.titledBy = by;
			if (newTitle !== rec.title || newProject !== rec.project) {
				const old = e.dir, oldBase = path.basename(old);
				const prefix = /^\d{4}-\d{2}-\d{2}/.test(oldBase) ? oldBase.slice(0, 10) : day(rec.start); // the date prefix stays
				const base = newTitle === rec.title ? oldBase : `${prefix}-${slug(newTitle)}`;
				const parent = path.join(this.dir, newProject);
				const dest = await this.#folderOp(async () => {
					await fs.mkdir(parent, { recursive: true });
					for (let n = 1; n < 1000; n++) {
						const cand = path.join(parent, n === 1 ? base : `${base}-${n}`);
						if (cand === old) return old;
						if (await exists(cand)) continue;
						try { await fs.rename(old, cand); return cand; } catch (err) { if (!['ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err; }
					}
					return null;
				});
				if (!dest) throw Object.assign(new Error('could not find a free folder name'), { status: 409 });
				e.dir = dest; rec.title = newTitle; rec.project = newProject;
				if (newProject !== previous.project) this.#folderOp(() => fs.rmdir(path.join(this.dir, previous.project))).catch(() => {}); // only when empty; in line with folder creation
				await putAtomic(path.join(dest, 'meeting.json'), JSON.stringify(rec));
			}
			return { record: this.view(mid), previous };
		}).then(async (r) => {
			await this.render(mid); // the header names title and project
			this.#emitCurrent(mid);
			return { ...r, record: this.view(mid) };
		});
	}
}
