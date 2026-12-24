// What's new (docs/features/release-notes.md; task board, 2026-12-15): every deploy and every update becomes an entry with the
// user-facing notes of its commits; the #/whats-new page lists them, an open page shows a toast, and a push goes out when no page is
// open (batched: held HOLD, at most one per GAP, never in quiet hours, replaced on the lock screen by the next one).
//
// Files in DATA_DIR/release-notes/ (all small, read once at boot, appended to; no git on the request path):
//   inbox/*.json      drop files from deploy.sh and scripts/release-notes.mjs (temp + rename); read at boot, on a nudge and every POLL
//   entries.jsonl     one entry per line: { id, kind, at, from, to, version, commits: [{ sha, at, subject, notes, none, chat }], notes }
//   generated.jsonl   { sha, notes, none, fallback } for commits that came with no Release-Note line (Haiku, or the subject when it fails)
//   state.json        { seq, seenUpTo, pushedUpTo, lastPushAt, tell }
import fs from 'node:fs/promises';
import { loadState } from './store.mjs';
import path from 'node:path';
import { parseGenerated, entryNotes, pendingShas, tellable, AREAS, NOTE_MAX } from './release-notes-core.mjs';
import { inQuiet } from './notify.mjs';
import { releaseNotesConfig } from './config.mjs';

export const KINDS = ['deploy', 'page', 'rollback', 'update', 'history'];
export const TELL = ['push', 'app', 'off'];
const MAX_COMMITS = 400, MAX_INBOX = 200, BATCH = 25;
const SHA = /^[0-9a-f]{40}$/, SHORT = /^[0-9a-f]{7,40}$/, VERSION = /^[\w.+-]{1,40}$/;
const bad = (m) => Object.assign(new Error(m), { status: 400 });


// a drop file's or POST's entry -> the stored shape (without id), or a 400
export function cleanEntry(b) {
	if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('expected an object');
	if (!KINDS.includes(b.kind)) throw bad(`kind must be one of ${KINDS.join(', ')}`);
	const at = Number(b.at); if (!Number.isFinite(at) || at <= 0) throw bad('at must be a time in ms');
	const e = { kind: b.kind, at };
	for (const k of ['from', 'to']) if (b[k] != null && b[k] !== '') { if (!SHORT.test(b[k])) throw bad(`${k} must be a commit`); e[k] = b[k]; }
	if (b.version != null && b.version !== '') { if (!VERSION.test(String(b.version))) throw bad('bad version'); e.version = String(b.version); }
	if (b.reason) e.reason = String(b.reason).slice(0, 300);
	const commits = Array.isArray(b.commits) ? b.commits : [];
	if (commits.length > MAX_COMMITS) throw bad(`at most ${MAX_COMMITS} commits`);
	e.commits = commits.filter((c) => c && SHA.test(c.sha)).map((c) => {
		const notes = Array.isArray(c.notes) ? c.notes.filter((x) => x && typeof x.text === 'string' && x.text.trim()).slice(0, 8).map((x) => ({ text: x.text.trim().slice(0, NOTE_MAX), area: AREAS.includes(x.area) ? x.area : null, fixed: Boolean(x.fixed) })) : [];
		return { sha: c.sha, at: Number(c.at) || at, subject: String(c.subject || '').slice(0, 400), notes, none: Boolean(c.none) && !notes.length, ...(typeof c.chat === 'string' && /^[0-9a-f-]{36}$/.test(c.chat) ? { chat: c.chat } : {}) };
	});
	// an update's own notes (the release index's lines, already parsed by the caller)
	if (Array.isArray(b.notes)) e.notes = b.notes.filter((x) => x && typeof x.text === 'string' && x.text.trim()).slice(0, 60).map((x) => ({ text: x.text.trim().slice(0, NOTE_MAX), area: AREAS.includes(x.area) ? x.area : null, fixed: Boolean(x.fixed) }));
	return e;
}

const readLines = async (f) => { try { return (await fs.readFile(f, 'utf8')).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };

export class ReleaseNotes {
	/* dir: DATA_DIR/release-notes; notifier: lib/notify.mjs (external, active, settings.quiet); feed: { send(ev) } (the global feed);
	   link: the push's click URL; ask(prompt) -> the model's text (the generated fallback) or null; now() for tests */
	constructor({ dir, notifier = null, feed = null, link = '/#/whats-new', ask = null, version = () => undefined, cfg = releaseNotesConfig(), now = () => Date.now(), log = console.error }) {
		Object.assign(this, { dir, notifier, feed, link, ask, version, cfg, now, log });
		this.inbox = path.join(dir, 'inbox');
		this.entries = []; this.gen = new Map(); this.shas = new Set();
		this.state = { seq: 0, seenUpTo: 0, pushedUpTo: 0, lastPushAt: 0, tell: 'push' };
		this.writing = Promise.resolve(); this.timers = []; this.pushTimer = null; this.genRunning = false; this.genFails = new Map();
	}
	loadOnce() { return (this.loadP ||= this.load()); }
	async load() {
		await fs.mkdir(this.inbox, { recursive: true });
		this.entries = (await readLines(path.join(this.dir, 'entries.jsonl'))).filter((e) => Number.isInteger(e.id));
		for (const e of this.entries) for (const c of e.commits || []) this.shas.add(c.sha);
		for (const g of await readLines(path.join(this.dir, 'generated.jsonl'))) if (SHA.test(g.sha)) this.gen.set(g.sha, g);
		const st = await loadState(path.join(this.dir, 'state.json'), () => ({})); Object.assign(this.state, st.data); this.readOnly = !st.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		this.state.seq = Math.max(this.state.seq || 0, ...this.entries.map((e) => e.id));
		this.sort();
		this.latest = 0; for (const e of this.entries) if (tellable(e) && e.id > this.latest) this.latest = e.id;
	}
	sort() { this.entries.sort((a, b) => b.at - a.at || b.id - a.id); }
	genOf = (sha) => this.gen.get(sha) || null;
	queue(fn) { const w = this.writing.then(fn); this.writing = w.catch((e) => this.log('[release-notes] write', e.message)); return w; }
	async append(file, obj) { await this.queue(() => fs.appendFile(path.join(this.dir, file), JSON.stringify(obj) + '\n', { mode: 0o600 })); }
	async saveState() {
		if (this.readOnly) return;
		const f = path.join(this.dir, 'state.json'), s = JSON.stringify(this.state);
		await this.queue(async () => { const t = `${f}.${process.pid}.tmp`; await fs.writeFile(t, s, { mode: 0o600 }); await fs.rename(t, f); });
	}

	/* ----- in ----- */
	async add(raw) {
		await this.loadOnce();
		const e = cleanEntry(raw);
		// a commit is told about once: a later deploy of the same commits (a rollback and back, a page install then the full one) adds nothing
		e.commits = e.commits.filter((c) => !this.shas.has(c.sha));
		if (!e.commits.length && !e.notes?.length && !['rollback', 'update'].includes(e.kind)) return null;
		if (e.kind === 'update' && e.version && this.entries.some((x) => x.kind === 'update' && x.version === e.version)) return null;
		const entry = { id: ++this.state.seq, ...e };
		for (const c of entry.commits) this.shas.add(c.sha);
		this.entries.push(entry); this.sort(); if (tellable(entry)) this.latest = Math.max(this.latest || 0, entry.id);
		await this.append('entries.jsonl', entry); await this.saveState();
		// with the page version: a page-only install makes the page stale first, so it reloads before the toast
		if (tellable(entry)) { if (this.feed) this.feed.send({ t: 'notes', id: entry.id, version: this.version() }); this.schedulePush(); }
		this.generateSoon();
		return entry;
	}
	ingest() { // one at a time: the boot read, the nudge and the poll can overlap, and an entry with no commits is not deduped
		const run = (this.ingesting || Promise.resolve()).then(() => this.ingestNow());
		this.ingesting = run.catch(() => {}); return run;
	}
	async ingestNow() {
		await this.loadOnce();
		let names = []; try { names = (await fs.readdir(this.inbox)).filter((n) => n.endsWith('.json')).sort().slice(0, MAX_INBOX); } catch { return 0; }
		let n = 0;
		for (const name of names) {
			const f = path.join(this.inbox, name);
			let body; try { body = JSON.parse(await fs.readFile(f, 'utf8')); } catch (err) { if (err.code === 'ENOENT') continue; await fs.rename(f, `${f}.bad`).catch(() => {}); this.log(`[release-notes] ${name}: ${err.message}`); continue; } // state-ok: an inbox drop file: a bad one is moved aside as .bad
			try { for (const item of Array.isArray(body) ? body : body.entries || [body]) if (await this.add(item)) n++; await fs.rm(f, { force: true }); }
			catch (err) { await fs.rename(f, `${f}.bad`).catch(() => {}); this.log(`[release-notes] ${name}: ${err.message}`); }
		}
		return n;
	}

	/* ----- the generated fallback: commits with no Release-Note line, a batch at a time, newest first ----- */
	retryLater(ms) { clearTimeout(this.genRetry); this.genRetry = setTimeout(() => { this.genRetry = null; this.generateSoon(0); }, ms); this.genRetry.unref?.(); }
	generateSoon(ms = 2000) {
		if (!this.ask || !this.cfg.generate || this.genRunning || this.genTimer || this.genRetry) return; // a retry already waiting covers new commits too
		this.genTimer = setTimeout(() => { this.genTimer = null; this.generate().catch((e) => this.log('[release-notes] generate', e.message)); }, ms); this.genTimer.unref?.();
	}
	pending() {
		const out = [];
		for (const e of this.entries) for (const sha of pendingShas(e, this.genOf)) if ((this.genFails.get(sha) || 0) < 3) out.push(e.commits.find((c) => c.sha === sha));
		return out;
	}
	async generate() {
		if (this.genRunning) return; this.genRunning = true;
		try {
			for (;;) {
				const batch = this.pending().slice(0, BATCH); if (!batch.length) return;
				let said = null;
				try { said = await this.ask(generatePrompt(batch)); } catch (e) { this.log(`[release-notes] model: ${e.message}`); }
				// the model was not there (a sign-in that expired, a limit): no strike against these commits; try again later, waiting longer each time
				if (!String(said || '').trim()) { this.backoff = Math.min((this.backoff || this.cfg.retryMs / 2) * 2, 4 * 3600_000); this.retryLater(this.backoff); return; }
				this.backoff = 0;
				const got = parseGenerated(said, batch.map((c) => c.sha));
				for (const c of batch) {
					let g = got.get(c.sha);
					if (!g) { const f = (this.genFails.get(c.sha) || 0) + 1; this.genFails.set(c.sha, f); if (f < 3) continue; g = { notes: fallbackNote(c.subject), none: false, fallback: true }; }
					const rec = { sha: c.sha, ...g }; this.gen.set(c.sha, rec); await this.append('generated.jsonl', rec);
				}
				if (!got.size) { this.retryLater(this.cfg.retryMs); return; } // an answer with nothing usable: strikes counted, try again later
			}
		} finally { this.genRunning = false; }
	}

	/* ----- out ----- */
	view(e) {
		const notes = entryNotes(e, this.genOf);
		const quiet = (e.commits || []).filter((c) => !c.notes?.length && (c.none || this.genOf(c.sha)?.none)).length;
		const pending = pendingShas(e, this.genOf).length;
		return { id: e.id, kind: e.kind, at: e.at, ...(e.from ? { from: e.from } : {}), ...(e.to ? { to: e.to } : {}), ...(e.version ? { version: e.version } : {}), ...(e.reason ? { reason: e.reason } : {}),
			commits: (e.commits || []).length, notes, quiet, pending, unseen: TELLABLE(e) && e.id > this.state.seenUpTo };
	}
	async list({ offset = 0, limit = 30 } = {}) {
		await this.loadOnce();
		const o = Math.max(0, Number(offset) || 0), l = Math.max(1, Math.min(100, Number(limit) || 30));
		return { entries: this.entries.slice(o, o + l).map((e) => this.view(e)), more: o + l < this.entries.length, next: o + l, ...this.summary() };
	}
	latestTold() { return this.latest || 0; } // kept by load() and add(): every beat of every open stream asks
	summary() { return { latest: this.latestTold(), seenUpTo: this.state.seenUpTo, tell: this.state.tell, areas: AREAS }; }
	async unseen(after, { fresh = false } = {}) {
		await this.loadOnce();
		const base = Math.max(Number(after) || 0, this.state.seenUpTo), since = fresh ? this.now() - 24 * 3600_000 : 0; // fresh: a device with nothing stored yet toasts the last day only, not months of entries
		const list = this.entries.filter((e) => tellable(e) && e.id > base && e.at > since);
		const notes = list.flatMap((e) => entryNotes(e, this.genOf).filter((n) => !n.generated));
		return { ...this.summary(), entries: list.length, count: notes.length, first: notes.slice(0, 3).map((n) => ({ text: n.text, area: n.area, fixed: n.fixed })) };
	}
	async seen(upTo) {
		await this.loadOnce();
		const n = Math.min(Number(upTo) || 0, this.state.seq);
		if (n > this.state.seenUpTo) { this.state.seenUpTo = n; await this.saveState(); if (this.feed) this.feed.send({ t: 'notes', id: this.latestTold(), seen: n, version: this.version() }); }
		return this.summary();
	}
	async setTell(tell) {
		if (!TELL.includes(tell)) throw bad(`tell is ${TELL.join(', ')}`);
		await this.loadOnce(); this.state.tell = tell; await this.saveState();
		if (tell !== 'push') { clearTimeout(this.pushTimer); this.pushTimer = null; } else this.schedulePush(); // what waited while it was off goes out
		return this.summary();
	}

	/* ----- the push: one at a time, held, spaced, never in quiet hours; nothing while a page is in use (it showed the toast) ----- */
	schedulePush() {
		if (this.state.tell !== 'push' || !this.notifier || this.pushTimer) return;
		const t = this.now(), due = Math.max(t + this.cfg.holdMs, (this.state.lastPushAt || 0) + this.cfg.gapMs);
		this.pushTimer = setTimeout(() => { this.pushTimer = null; this.pushNow().catch((e) => this.log('[release-notes] push', e.message)); }, Math.max(0, due - t)); this.pushTimer.unref?.();
	}
	async pushNow() {
		if (this.state.tell !== 'push' || !this.notifier) return 0;
		const base = Math.max(this.state.pushedUpTo || 0, this.state.seenUpTo || 0);
		const list = this.entries.filter((e) => tellable(e) && e.id > base); if (!list.length) return 0;
		const top = Math.max(...list.map((e) => e.id)), t = this.now();
		if (t - (this.state.lastPushAt || 0) < this.cfg.gapMs) { this.schedulePush(); return 0; }
		if (inQuiet(this.notifier.settings?.quiet, t)) { this.pushTimer = setTimeout(() => { this.pushTimer = null; this.pushNow().catch(() => {}); }, 15 * 60_000); this.pushTimer.unref?.(); return 0; }
		if (this.notifier.active?.()) { this.state.pushedUpTo = top; await this.saveState(); return 0; } // a page in use showed the toast
		const notes = list.flatMap((e) => entryNotes(e, this.genOf).filter((n) => !n.generated));
		const body = pushBody(notes);
		const r = await this.notifier.external(['-t', 'build updated', '--click', this.link, body], { kind: 'done', why: 'release notes', sw: 'RELEASE_NOTES_NOTIFY', toast: false });
		this.state.pushedUpTo = top; this.state.lastPushAt = t; await this.saveState();
		return r;
	}

	start() {
		const first = setTimeout(() => this.ingest().then(() => { this.schedulePush(); this.generateSoon(); }).catch((e) => this.log('[release-notes]', e.message)), 1500);
		const every = setInterval(() => this.ingest().catch((e) => this.log('[release-notes]', e.message)), this.cfg.pollMs);
		first.unref?.(); every.unref?.(); this.timers = [first, every];
		return this;
	}
	stop() { for (const t of this.timers) { clearTimeout(t); clearInterval(t); } clearTimeout(this.pushTimer); clearTimeout(this.genTimer); clearTimeout(this.genRetry); this.timers = []; }
}
const TELLABLE = tellable;

// server.mjs's one call: the store started, the beat carrying the newest entry worth a toast, a Docker install's updates and rollbacks
// told through it (false = lib/updates.mjs says "Updated to X" itself), and Haiku writing a line for a commit that came without one
export function wireReleaseNotes({ dir, notifier, feed, link, updates, setBeatExtra, ask, version }) {
	const rn = new ReleaseNotes({ dir, notifier, feed, link, version, ask: ask && ((prompt) => ask(prompt, { system: 'You write short release notes. Answer only in the format asked for.', what: 'Release notes', timeoutMs: 180_000 })) }).start();
	setBeatExtra?.(() => ({ notes: rn.latestTold() }));
	if (updates) updates.onUpdated = async (e) => Boolean(await rn.add(e)) && (e.kind !== 'update' || e.notes.length > 0);
	return rn;
}

export function noteLine(n) { return `${n.fixed ? 'Fixed: ' : n.area ? `${n.area}: ` : ''}${n.text}`; }
export function pushBody(notes) {
	if (!notes.length) return 'See what changed.';
	const first = noteLine(notes[0]).replace(/[.\s]+$/, '');
	return notes.length > 1 ? `${first}, and ${notes.length - 1} more` : first;
}
// when the model gives nothing three times: the subject's first sentence, as a plain note (shown as summarised)
export function fallbackNote(subject) {
	const s = String(subject || '').replace(/\s*\(.*$/, '').split(/(?<=[.;])\s|: /)[0].replace(/[.;\s]+$/, '').trim();
	return s ? [{ text: s.slice(0, 160), area: null, fixed: false }] : [];
}
export function generatePrompt(commits) {
	const list = commits.map((c) => `{"sha": "${c.sha.slice(0, 10)}", "subject": ${JSON.stringify(c.subject.slice(0, 400))}}`).join('\n');
	return `Each line below is a commit to "build", a phone-first chat app for running Claude Code sessions (chats, voice conversation mode, file viewer, virtual desktops, meetings, notifications, task board, scheduled jobs, an iPhone app, Docker install). For each commit write ONE release-note line for the person who uses the app: what they will notice, in plain English, one sentence, at most 25 words, no file names, function names, commit hashes, test or reviewer details. Start it with one area from this list and a colon when one fits: ${AREAS.join(', ')}; or with "Fixed:" for a bug fix. If a user would not notice the change at all (docs, tests, refactors, build scripts, internal tooling), the note is "none".
Answer with exactly one JSON object per line and nothing else: {"sha": "<the sha as given>", "note": "<the line or none>"}

${list}`;
}
