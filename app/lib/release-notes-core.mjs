// What's new (docs/features/release-notes.md): the pure parts shared by the server (lib/release-notes.mjs), deploy.sh's helper
// (scripts/release-notes.mjs) and the release pipeline (scripts/release-lib.mjs). No IO here.
//
// A commit carries its user-facing recap in a trailer, written by the agent that made the change:
//   Release-Note: Voice: Conversation mode waits 2 seconds of silence before it answers.
//   Release-Note: Fixed: A chat whose folder was renamed says so instead of a launch error.
//   Release-Note: none          (nothing a user would notice: docs, tests, refactors, scripts)
// Several lines on one commit are fine. The area is optional and comes from AREAS; anything else is "Other".

export const TRAILER = 'Release-Note';
export const AREAS = ['Chats', 'Voice', 'Files', 'Desktop', 'Meetings', 'Notifications', 'Settings', 'Search', 'Jobs', 'Phone app', 'Install'];
const AREA_OF = new Map(AREAS.map((a) => [a.toLowerCase(), a]));
export const NOTE_MAX = 300;

const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s);
const upper = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// one trailer value -> { text, area, fixed } | { none: true } | null (empty)
export function parseNote(raw) {
	let s = tidy(raw);
	if (!s) return null;
	if (/^(none|-|n\/a)\.?$/i.test(s)) return { none: true };
	let fixed = false, area = null;
	for (let i = 0; i < 2; i++) { // "Fixed: Voice: ..." and "Voice: Fixed: ..." both work
		const m = /^([A-Za-z][A-Za-z ]{1,18}?)\s*:\s+(.+)$/.exec(s);
		if (!m) break;
		const k = m[1].toLowerCase();
		if (!fixed && (k === 'fixed' || k === 'fix')) { fixed = true; s = m[2]; continue; }
		if (!area && AREA_OF.has(k)) { area = AREA_OF.get(k); s = m[2]; continue; }
		break;
	}
	s = upper(clip(s.trim(), NOTE_MAX));
	return s ? { text: s, area, fixed } : null;
}

// a commit's trailer values -> { notes: [...], none } (none: it said "none" and nothing else); notes: [] and none: false = no line at all
export function notesOf(values) {
	const notes = [], seen = new Set(); let none = false;
	for (const v of values || []) {
		const n = parseNote(v);
		if (!n) continue;
		if (n.none) { none = true; continue; }
		const k = n.text.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
		notes.push(n);
	}
	return { notes, none: none && !notes.length };
}

// the git log format scripts use, and its parser: one record per commit, fields split by \x1f, records by \x1e
export const LOG_FORMAT = `%H%x1f%ct%x1f%s%x1f%(trailers:key=${TRAILER},valueonly,separator=%x1d)%x1f%(trailers:key=Build-Chat,valueonly,separator=%x1d)%x1e`;
export function parseLog(out) {
	const list = [];
	for (const rec of String(out || '').split('\x1e')) {
		const f = rec.replace(/^\n+/, '').split('\x1f');
		if (f.length < 5 || !/^[0-9a-f]{40}$/.test(f[0])) continue;
		const { notes, none } = notesOf(f[3].split('\x1d'));
		const chat = /#\/s\/([0-9a-f-]{36})/.exec(f[4] || '')?.[1] || null;
		list.push({ sha: f[0], at: Number(f[1]) * 1000, subject: tidy(f[2]).slice(0, 400), notes, none, ...(chat ? { chat } : {}) });
	}
	return list;
}
// a commit has said what it is: notes, or "none"
export const hasNote = (c) => Boolean(c && (c.none || c.notes?.length));

// The ship lane's rule (2026-12-15: refuse it): a branch that changes app/ (other than app/test/) or voice-svc/ (other than its
// tests) carries at least one Release-Note line somewhere in its commits. `changed` = file paths, `commits` = parseLog() of the branch.
export const USER_PATHS = (p) => (/^app\//.test(p) && !/^app\/test\//.test(p)) || (/^voice-svc\//.test(p) && !/(^|\/)tests?\//.test(p));
export function branchNeedsNote(changed, commits) {
	if (!(changed || []).some(USER_PATHS)) return false;
	return !(commits || []).some(hasNote);
}

// The model's answer for a batch of commits (the fallback for commits with no line): one JSON object per line
// {"sha": "<first 10>", "note": "Area: text" | "none"}. Unknown shas and junk are ignored; returns Map(shaPrefix -> {notes, none}).
export function parseGenerated(said, shas) {
	const out = new Map(), want = new Map((shas || []).map((s) => [s.slice(0, 10), s]));
	for (const line of String(said || '').split('\n')) {
		const m = /\{.*\}/.exec(line); if (!m) continue;
		let o; try { o = JSON.parse(m[0]); } catch { continue; }
		const full = want.get(String(o?.sha || '').slice(0, 10)); if (!full) continue;
		const r = notesOf([].concat(o.note ?? o.notes ?? []).map(String));
		if (r.notes.length || r.none) out.set(full, { notes: r.notes.slice(0, 3), none: r.none });
	}
	return out;
}

// Is an entry worth telling about: it has at least one written (not generated) note, and is a live change (not the backfilled history)
export const TELLS = new Set(['deploy', 'page', 'update']);
export function tellable(entry) {
	if (!TELLS.has(entry?.kind)) return false;
	return (entry.notes || []).length > 0 || (entry.commits || []).some((c) => c.notes?.length);
}
// the notes an entry shows, in order: its own (an update's release notes), then each commit's written or generated notes
export function entryNotes(entry, gen = () => null) {
	const list = [];
	for (const n of entry?.notes || []) list.push({ ...n });
	for (const c of entry?.commits || []) {
		const g = hasNote(c) ? null : gen(c.sha);
		const src = hasNote(c) ? c.notes : g?.notes || [];
		for (const n of src) list.push({ ...n, sha: c.sha, ...(c.chat ? { chat: c.chat } : {}), subject: c.subject, ...(g ? { generated: true } : {}) });
	}
	return list;
}
// commits that still need a generated line
export const pendingShas = (entry, gen = () => null) => (entry?.commits || []).filter((c) => !hasNote(c) && !gen(c.sha)).map((c) => c.sha);

// release notes for a public release: the written notes of the range, private words dropped (never rewritten), "Area: text" strings.
// Order (audit 2026-12-23 DEXP-1: a 30-line cap, newest first, once let 29 imported pull-request titles push every "Fixed:" line out):
// "Fixed:" lines, then the other written notes, then contributors' pull-request titles (scripts/pr-import.sh writes them as
// "<title> (by <author>)"), each group newest first. RELEASE_MAX matches what installs show (lib/updates-core.mjs keeps 60); a longer list
// ends with "And N more changes." so nothing is cut without saying so. The `extra` words (owner's first name, host names) are checked
// against the note without its "(by <author>)" credit: that is the public author's name, so the owner's own pull requests are kept.
export const RELEASE_MAX = 60;
export const CREDIT = /\s\(by [^()]{1,80}\)$/;
export function releaseLines(commits, guard, extra, { max = RELEASE_MAX } = {}) {
	const fixed = [], written = [], credited = [], seen = new Set();
	for (const c of commits || []) for (const n of c.notes || []) {
		const line = `${n.fixed ? 'Fixed: ' : ''}${n.area ? `${n.area}: ` : ''}${n.text}`;
		const byLine = !n.fixed && !n.area && CREDIT.test(n.text); // pr-import.sh's shape only: a "Fixed: ... (by design)" note stays a fix
		if ((guard && guard.test(line)) || (extra && extra.test(byLine ? line.replace(CREDIT, '') : line))) continue;
		const k = line.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
		(byLine ? credited : n.fixed ? fixed : written).push(line);
	}
	const all = [...fixed, ...written, ...credited];
	if (all.length <= max) return all;
	const keep = all.slice(0, Math.max(0, max - 1));
	return [...keep, `And ${all.length - keep.length} more changes.`];
}
// "Area: text" strings (a release index's changes) -> notes
export const fromLines = (lines) => notesOf(lines).notes;
