// Weekly recap (lane C, 2026-12-03): the Monday job (memory-recap) POSTs what the week's chats did and what was learned; build adds
// "waiting on you" from its own cached state (no model), stores DATA_DIR/recaps/<week>.json, sends ONE push through the notification
// router and the Projects page (js/memory-recap.js) shows it. Routes: routes/recap.mjs. Notes: docs/features/memory-explorer.md.
import fs from 'node:fs/promises';
import path from 'node:path';

export const KEEP = 52, MAX_PROFILES = 6, MAX_MD = 20 << 10, MAX_HEADLINE = 200;
export const COUNT_KEYS = ['sessions', 'projects', 'notesChanged', 'corrections', 'skills', 'auditReverts'];
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export function validWeek(w) {
	if (typeof w !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w)) return false;
	const d = new Date(w + 'T00:00:00Z');
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === w;
}

// the request body -> what is stored (without `waiting`/`at`), or a 400 before anything is written
export function clean(b) {
	if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('expected a JSON object');
	if (!validWeek(b.week)) throw bad('week must be a real date, YYYY-MM-DD');
	if (typeof b.headline !== 'string' || !b.headline.trim()) throw bad('headline must be a non-empty string');
	if (b.headline.length > MAX_HEADLINE) throw bad(`headline is longer than ${MAX_HEADLINE} characters`);
	if (!Array.isArray(b.profiles)) throw bad('profiles must be an array');
	if (b.profiles.length > MAX_PROFILES) throw bad(`at most ${MAX_PROFILES} profiles`);
	if (b.push !== undefined && typeof b.push !== 'boolean') throw bad('push must be true or false');
	const profiles = b.profiles.map((p, i) => {
		if (!p || typeof p !== 'object' || Array.isArray(p)) throw bad(`profiles[${i}] must be an object`);
		if (typeof p.name !== 'string' || !/^[\w.-]{1,40}$/.test(p.name)) throw bad(`profiles[${i}].name must be a short name`);
		const md = {};
		for (const k of ['chats', 'learned']) {
			const v = p[k] ?? '';
			if (typeof v !== 'string') throw bad(`profiles[${i}].${k} must be a string`);
			if (Buffer.byteLength(v) > MAX_MD) throw bad(`profiles[${i}].${k} is over 20 KB`);
			md[k] = v;
		}
		const c = p.counts ?? {};
		if (!c || typeof c !== 'object' || Array.isArray(c)) throw bad(`profiles[${i}].counts must be an object`);
		const counts = {};
		for (const k of COUNT_KEYS) {
			const v = c[k] ?? 0;
			if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw bad(`profiles[${i}].counts.${k} must be a number`);
			counts[k] = Math.round(v);
		}
		return { name: p.name, ...md, counts };
	});
	return { week: b.week, headline: b.headline.trim(), profiles, push: b.push !== false };
}

/* What is waiting on Ben right now, from state build already holds (no model, no rescan): board cards in Needs you and Review,
   chats with an open question card or secret form, jobs whose last real run failed.
   src: { cards() -> board cards (loaded), asks() -> [{ sid, title }], jobs() -> job rows ({ name, status }) } */
export async function waitingNow({ cards, asks, jobs }) {
	const all = (await cards()) || [];
	const card = (c) => ({ id: c.id, title: clip(c.title || c.text || 'card', 120) });
	const need = all.filter((c) => c.col === 'need').map(card), review = all.filter((c) => c.col === 'review').map(card);
	const onCard = new Set(all.filter((c) => c.col === 'need' && c.session).map((c) => c.session)); // its card already says so
	const questions = ((await asks()) || []).filter((a) => !onCard.has(a.sid)).map((a) => ({ sid: a.sid, title: clip(a.title || 'a chat', 120) }));
	const failing = ((await jobs()) || []).filter((j) => j.status === 'failed').map((j) => ({ name: j.name }));
	return { need, review, questions, jobs: failing };
}

// the push's body: the headline, then one line of what waits
export function waitingLine(w) {
	if (w.error) return 'Waiting list unavailable when this was sent';
	const cards = w.need.length + w.review.length, parts = [];
	if (cards) parts.push(`${cards} card${cards === 1 ? '' : 's'}`);
	if (w.questions.length) parts.push(`${w.questions.length} question${w.questions.length === 1 ? '' : 's'}`);
	if (w.jobs.length) parts.push(`${w.jobs.length} failing job${w.jobs.length === 1 ? '' : 's'}`);
	return parts.length ? `Waiting on you: ${parts.join(', ')}` : 'Nothing waiting on you';
}

export class Recaps {
	/* dir: DATA_DIR/recaps; waiting() -> waitingNow(...); send(argv) -> notify-style push through the notifier (or null);
	   link(week) -> the push's click URL; now() for tests */
	constructor({ dir, waiting, send = null, link = (w) => `/?recap=${w}#/projects`, now = () => Date.now() }) {
		Object.assign(this, { dir, waitingFn: waiting, sendFn: send, linkFn: link, now });
		this.writing = Promise.resolve();
	}
	file(week) { return path.join(this.dir, `${week}.json`); }

	async post(body) {
		const c = clean(body);
		let waiting; try { waiting = await this.waitingFn(); } catch (e) { console.error('[recap] waiting', e.message); waiting = { need: [], review: [], questions: [], jobs: [], error: true }; } // the recap still lands
		const rec = { week: c.week, at: this.now(), headline: c.headline, profiles: c.profiles, waiting };
		const w = this.writing.then(async () => {
			await fs.mkdir(this.dir, { recursive: true });
			const tmp = `${this.file(c.week)}.${process.pid}.tmp`;
			await fs.writeFile(tmp, JSON.stringify(rec), { mode: 0o600 });
			await fs.rename(tmp, this.file(c.week));
		});
		this.writing = w.catch(() => {});
		await w;
		let pushed = false;
		if (c.push && this.sendFn) {
			try { pushed = Boolean(await this.sendFn(['-t', 'Weekly recap', '--click', this.linkFn(c.week), `${c.headline}\n${waitingLine(waiting)}`])); } // false: off, quiet hours or nobody reached
			catch (e) { console.error('[recap] push', e.message); }
		}
		return { ok: true, week: c.week, waiting, pushed };
	}

	async list() {
		let names = []; try { names = await fs.readdir(this.dir); } catch {}
		const weeks = names.map((n) => /^(\d{4}-\d{2}-\d{2})\.json$/.exec(n)?.[1]).filter((w) => w && validWeek(w)).sort().reverse().slice(0, KEEP);
		const out = [];
		for (const w of weeks) { const r = await this.get(w); if (r) out.push({ week: r.week, headline: r.headline, at: r.at }); }
		return out;
	}

	async get(week) {
		if (!validWeek(week)) return null;
		try { return JSON.parse(await fs.readFile(this.file(week), 'utf8')); } catch { return null; } // state-ok: a weekly record, read only here
	}
}
