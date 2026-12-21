// Short sidebar titles (Ben, 2026-12-04, "shorten names"): about 24 characters, so the row shows the whole title.
//  - shortOf(): the board's short chat title from the dispatcher's "short" field (fallback: the card title cut to 32)
//  - eligible() / retitleOnce(): after a chat's first turn, a chat Ben has not named is renamed by the small model
//    (nameChat with the folder name, so it does not repeat it). The title stays "not Ben's" (meta.titleAuto); a rename by Ben
//    (PATCH title, or /rename in Claude Code) clears titleAuto and always wins. Fire and forget.
//  - recheckable() (Ben, 2026-12-08: "only when the chat's topic really changes"): an automatic title is not redone each turn.
//    It is checked again at a few turn counts that grow (CHECK_FIRST, then x CHECK_GROWTH: turns 4, 10, 25, 63, ...); the model
//    answers KEEP unless the topic of the whole chat really changed (nameChat keep: true), so a check costs one call and
//    usually renames nothing. Turns are counted in the store (nameTurns), never by reading the transcript.
import path from 'node:path';
import { cleanTitle, cutTitle, nameChat, noSeparators, TITLE_SOFT } from './autoname.mjs';
import { isAppSession, transcriptPath, userTitle } from './transcripts.mjs';
import { autoRetitle } from './config.mjs';

// the board's short title: the model's "short" field, cleaned and cut; else the card's own title cut at a word boundary
export function shortOf(short, cardTitle) {
	return cleanTitle(typeof short === 'string' ? short : '') || cutTitle(noSeparators(cardTitle)) || 'New chat';
}
// the rules-only path (no model): the thought's first words that fit the soft budget
export function shortFromText(text) {
	const t = String(text || '').replace(/\s+/g, ' ').trim();
	return cutTitle(t, TITLE_SOFT) || 'New chat';
}

// does this chat qualify for the one automatic retitle? meta = the store's entry for it
export function eligible(meta, { id, appSession = isAppSession(id) } = {}) {
	if (!meta || appSession) return false;
	if (meta.autoNamed || meta.concierge || meta.job || meta.origin === 'job' || meta.meeting) return false;
	return !meta.titleByUser || Boolean(meta.titleAuto); // a title Ben chose (titleByUser without titleAuto) is never replaced
}

// a chat already named automatically, whose title Ben has not taken over: it may be checked again at its next checkpoint
// (nameRetry: the first naming failed, so its checkpoint names it afresh instead of checking a title it never gave)
export function recheckable(meta, { id, appSession = isAppSession(id) } = {}) {
	if (!meta || appSession || !meta.autoNamed || !(meta.titleAuto || meta.nameRetry)) return false;
	if (meta.titleByUser && !meta.titleAuto) return false; // Ben's own title: never checked or retried
	return !(meta.concierge || meta.job || meta.origin === 'job' || meta.meeting);
}
export const CHECK_FIRST = 4, CHECK_GROWTH = 2.5;
const nextCheck = (n) => Math.max(n + 1, Math.ceil(n * CHECK_GROWTH));

// two at a time: each call is a claude process inside build.service's memory cap
let busy = 0; const wait = [];
async function slot(fn) {
	if (busy >= 2) await new Promise((r) => wait.push(r)); else busy++;
	try { return await fn(); } finally { const next = wait.shift(); if (next) next(); else busy--; }
}

// A rename that never overwrites Ben's: the rename sequence (bumped by every rename) and the transcript's own name are checked
// before the title is written and the sequence again right before the store write. `stale(afterWrite)` is true when it must give up.
export function staleCheck(mgr, v, file, { userTitleOf = userTitle } = {}) {
	const seq = (mgr.renames ||= new Map()).get(v.id) || 0, named0 = userTitleOf(file); // a /rename in a terminal meanwhile counts too
	return (afterWrite = false) => (mgr.renames.get(v.id) || 0) !== seq || (!afterWrite && userTitleOf(file) !== named0); // our own write changes the transcript's name: only the sequence counts after it
}
// ChatManager.rename()'s body: renames of one chat run one after another (so the transcript's last write is the last asked), and with
// `stale` (an automatic rename) it gives up, without writing, when Ben renamed meanwhile. Returns whether it renamed.
export function queuedRename(mgr, v, { stale, write, done }) {
	if (!mgr.renames) mgr.renames = new Map();
	if (!stale) mgr.renames.set(v.id, (mgr.renames.get(v.id) || 0) + 1);
	const q = (mgr.renameQ ||= new Map()), prev = q.get(v.id) || Promise.resolve();
	const run = prev.catch(() => {}).then(async () => {
		if (stale?.(false)) return false;
		await write();
		if (stale?.(true)) return false;
		if (stale) mgr.renames.set(v.id, (mgr.renames.get(v.id) || 0) + 1); // no await between this check and the store write
		done(); return true;
	});
	q.set(v.id, run); const clear = () => { if (q.get(v.id) === run) q.delete(v.id); }; run.then(clear, clear);
	return run;
}

// call at the end of a turn: `mgr` is the ChatManager, v the chat's view. Never throws, never awaited by the caller.
// `on` is the AUTO_RETITLE switch (lib/config.mjs autoRetitle()). The first turn names the chat; later turns only count, and at a
// checkpoint the title is checked against the whole chat and kept unless the topic changed.
export function retitleOnce(mgr, v, { on = autoRetitle(), ask, name = nameChat, envFor, home = '', fileOf = transcriptPath } = {}) {
	let meta, first, keep = false, n = 0;
	const nameFrom = (file) => {
		// set before the call, so a second turn ending meanwhile starts nothing
		mgr.store.upsertSession(v.id, first ? { autoNamed: true, nameTurns: 1, nameNext: CHECK_FIRST } : { nameTurns: n, nameNext: nextCheck(n) });
		const stale = staleCheck(mgr, v, file), project = folderOf(v.cwd, home);
		return slot(() => name(file, { env: envFor ? envFor(v.account) : undefined, cwd: home || undefined, current: meta.title || null, project, ...(keep ? { keep } : {}), ...(ask ? { ask } : {}) })).then(async (title) => {
			// the topic check kept the title: it still gets the house style (Title Case, no separator), words unchanged
			if (!title && keep) title = cleanTitle(meta.title);
			if (!title || title === meta.title) return null;
			const none = () => { const now = mgr.store.session(v.id) || {}; return now.titleByUser && !now.titleAuto; }; // Ben's title
			if (none()) return null;
			const ok = await mgr.rename(v, title, { stale: (w) => stale(w) || none() });
			if (ok) mgr.store.upsertSession(v.id, { titleAuto: true, autoNamed: true, nameRetry: false }); // rename() marks it Ben's; this one is not
			return ok ? title : null;
		}).catch((e) => {
			if (e?.status !== 409) console.error('[retitle]', v.id.slice(0, 8), e?.message || e);
			if (!keep && !mgr.store.session(v.id)?.titleAuto) mgr.store.upsertSession(v.id, { nameRetry: true }); // the first naming failed: its next checkpoint tries again
			return null;
		});
	};
	try {
		if (!on) return null;
		meta = mgr.store.session(v.id);
		first = eligible(meta, v);
		if (!first) {
			if (!recheckable(meta, v)) return null;
			n = (meta.nameTurns || 1) + 1;
			if (n < (meta.nameNext || CHECK_FIRST)) { mgr.store.upsertSession(v.id, { nameTurns: n }); return null; }
			keep = Boolean(meta.titleAuto); // a failed first naming (nameRetry) is named afresh, not checked
		}
		const found = fileOf(v.id, v.cwd, v.account); // a chat on a paired machine: a promise of build's copy (lib/transcript-file.mjs)
		if (!found) return null; // no transcript yet: nothing counted or marked, the next turn tries again
		if (typeof found.then === 'function') return found.then((f) => (f ? nameFrom(f) : null), () => null);
		return nameFrom(found);
	} catch (e) { console.error('[retitle]', v.id.slice(0, 8), e?.message || e); return null; }
}
// the chat's folder name for the naming prompt ('' for the home folder)
export const folderOf = (cwd, home = '') => (cwd && path.resolve(cwd) !== path.resolve(home || '/nonexistent') ? path.basename(cwd) : '');
