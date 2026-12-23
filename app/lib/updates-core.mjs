// The pure parts of the updater (docs/features/packaging.md "Updates"): version order, where each channel's index and bundles live, the
// quiet-hours decision, the history and "bad version" bookkeeping, which runner files a bundle changed, and the small .env editing the
// updater sidecar does. Used by lib/updates.mjs (in the app) and updater/updater.mjs (the sidecar, same image). Nothing here touches the
// network, the disk or the clock: callers pass what they read, so test/updates.test.mjs covers all of it without Docker.

export const VERSION_RE = /^(\d{4})\.(\d{2})\.(\d{2})-(\d+)$/;
export const CHANNELS = ['stable', 'edge'];
export const MODES = ['auto', 'notify', 'off'];
export const HISTORY_MAX = 30;
export const BAD_MAX = 20;

/* ---------- versions ---------- */
export const parseVersion = (v) => { const m = VERSION_RE.exec(String(v || '')); return m ? m.slice(1).map(Number) : null; };
export const validVersion = (v) => typeof v === 'string' && VERSION_RE.test(v);
// -1, 0 or 1; null when either is not a release version (a dev build or a commit hash is never compared)
export function cmpVersion(a, b) {
	const x = parseVersion(a), y = parseVersion(b); if (!x || !y) return null;
	for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
	return 0;
}

/* ---------- where things are (the same addresses install.sh uses; BUILD_RELEASE_BASE / BUILD_RELEASE_RAW override them) ---------- */
const trim = (s) => String(s || '').replace(/\/+$/, '');
// Both channels read the ONE signed releases.json on main: edge = channels.edge, stable = channels.stable. (Until 2026-12-18 stable read the
// latest GitHub Release's own copy; releases are immutable once published now, so promote can no longer re-upload it there.)
export function indexUrl(channel, { raw }) {
	if (!CHANNELS.includes(channel)) throw new Error(`unknown channel ${channel}`);
	if (!trim(raw)) throw new Error('no release address configured');
	return `${trim(raw)}/releases.json`;
}
// stable.json (a stable key's statement: version + the bundle's sha256) and revoked.json (key ids a stable key revoked) sit next to it on main
export const stableUrl = (cfg) => indexUrl('stable', cfg).replace(/releases\.json$/, 'stable.json');
export const revokedUrl = (cfg) => indexUrl('edge', cfg).replace(/releases\.json$/, 'revoked.json');
// the index as pickUpdate should see it for channel: its channels[channel] is the version resolveChannel (lib/release-sign.mjs) trusted, and that
// version is listed even when the edge-signed list left it out (its notes are then empty)
export function channelView(r, channel) {
	const releases = Array.isArray(r.index?.releases) ? r.index.releases : [];
	const listed = !r.version || releases.some((x) => x.version === r.version);
	return { ...r.index, channels: { ...(r.index?.channels || {}), [channel]: r.version }, releases: listed ? releases : [{ version: r.version, date: null, changes: [] }, ...releases] };
}
export function bundleUrl(version, { base }) {
	if (!validVersion(version)) throw new Error(`odd version ${version}`);
	if (!trim(base)) throw new Error('no release address configured');
	const n = `build-${version}.tar.gz`, d = `${trim(base)}/download/v${version}`;
	return { name: n, tar: `${d}/${n}`, sha: `${d}/${n}.sha256` };
}
// "<hex>  name" or just "<hex>" -> the hex, or null
export function parseSha(text) { const m = /^\s*([0-9a-fA-F]{64})\b/.exec(String(text || '')); return m ? m[1].toLowerCase() : null; }

/* ---------- what to update to ---------- */
// index: releases.json ({channels:{edge,stable}, releases:[{version,date,changes,...}]}). The channel's version, if it is a real
// release, newer than the running one, in the index, and not one this install already rolled back from (bad). A release that is
// not newer than the running version is never offered, so choosing stable on a newer edge install waits for stable to catch up.
export function pickUpdate({ current, channel, index, bad = [] }) {
	const v = index?.channels?.[channel];
	if (!validVersion(v) || !validVersion(current)) return null;
	if (cmpVersion(v, current) !== 1 || bad.includes(v)) return null;
	const rel = (index.releases || []).find((r) => r.version === v);
	if (!rel) return null;
	return { version: v, date: rel.date || null, changes: Array.isArray(rel.changes) ? rel.changes.map(String).slice(0, 60) : [] };
}
// the notes of one release in the index (for "what's new" after an update)
export const notesOf = (index, version) => { const r = (index?.releases || []).find((x) => x.version === version); return r && Array.isArray(r.changes) ? r.changes.map(String).slice(0, 60) : []; };

/* ---------- when ---------- */
// "01:00-06:00" (local time; may wrap midnight) -> { from, to } minutes since midnight; 'any'/'' -> null (no window: idle decides)
export function parseWindow(spec) {
	const s = String(spec ?? '').trim().toLowerCase();
	if (!s || s === 'any' || s === 'always') return null;
	const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(s); if (!m) return undefined; // undefined = unusable
	const [a, b, c, d] = m.slice(1).map(Number);
	if (a > 23 || c > 23 || b > 59 || d > 59) return undefined;
	return { from: a * 60 + b, to: c * 60 + d };
}
const minutesOf = (date) => date.getHours() * 60 + date.getMinutes();
export function inWindow(date, spec) {
	const w = parseWindow(spec); if (!w) return false; // no (or unusable) window is never "inside" it
	const t = minutesOf(date);
	return w.from <= w.to ? t >= w.from && t < w.to : t >= w.from || t < w.to;
}
// the start of the next window at or after `date` (a Date), or null without one
export function nextWindowStart(date, spec) {
	const w = parseWindow(spec); if (!w) return null;
	if (inWindow(date, spec)) return new Date(date);
	const d = new Date(date); d.setSeconds(0, 0); d.setHours(Math.floor(w.from / 60), w.from % 60, 0, 0);
	if (d <= date) d.setDate(d.getDate() + 1);
	return d;
}
/* Apply now? Inputs: mode, paused, force ("Update now": skips the window, never the wait for idle), the window spec, how long nothing has
   been busy (idleMs; null = busy now or unknown) and the idle threshold. The wait for idle itself (the hold) is a separate step. */
export function decideApply({ mode, paused, force = false, now, windowSpec, idleMs, idleMin = 30 }) {
	if (mode === 'off') return { go: false, why: 'updates are off' };
	if (force) return { go: true, why: 'asked for now' };
	if (mode === 'notify') return { go: false, why: 'updates only tell (UPDATE_MODE=notify)' };
	if (paused) return { go: false, why: 'updates are paused' };
	const w = parseWindow(windowSpec);
	if (w && inWindow(now, windowSpec)) return { go: true, why: 'inside the update window' };
	if (idleMs != null && idleMs >= idleMin * 60_000) return { go: true, why: `nothing busy for ${idleMin} minutes` };
	const next = nextWindowStart(now, windowSpec);
	return { go: false, why: next ? 'waiting for the update window or a quiet half hour' : 'waiting for a quiet half hour' };
}

/* ---------- history, rollback, bad versions ---------- */
export const newState = () => ({ v: 1, channel: null, paused: false, lastCheck: null, lastCheckError: null, available: null, bad: [], history: [], phase: 'idle', target: null, applying: null, retryAfter: 0, whatsNew: null, notices: {}, notified: {} });
export function addHistory(state, entry) {
	const e = { at: entry.at || Date.now(), type: entry.type, from: entry.from || null, to: entry.to || null, reason: entry.reason ? String(entry.reason).slice(0, 300) : null };
	return { ...state, history: [e, ...(state.history || [])].slice(0, HISTORY_MAX) };
}
export const markBad = (state, version) => ({ ...state, bad: [...new Set([...(state.bad || []), version])].slice(-BAD_MAX) });
/* The updater's last result for the apply this app started -> the new state. result: { to, from, ok, rolledBack, rollbackHealthy, reason,
   runnerChanged: [paths], hostMode, finishedAt }. ok = the new version is running and healthy; otherwise it was rolled back (or tried to)
   and is skipped from now on (until a newer release). `changes` are the release notes for the sheet's "What's new". */
export function applyResult(state, result, { changes = [], now = Date.now() } = {}) {
	let s = { ...state, applying: null, phase: 'idle', target: null };
	if (result.ok) {
		s = addHistory(s, { at: now, type: 'updated', from: result.from, to: result.to });
		s.whatsNew = { version: result.to, changes: changes.slice(0, 60), at: now, seen: false };
		s.available = null;
		if (result.hostMode && result.runnerChanged?.length) s.notices = { ...s.notices, runner: { files: result.runnerChanged.slice(0, 10), version: result.to, at: now, windows: Boolean(result.windows) } };
	} else {
		s = addHistory(s, { at: now, type: 'rolled back', from: result.from, to: result.to, reason: result.reason || 'the new version did not start' });
		s = markBad(s, result.to);
	}
	return s;
}
/* Which runner-side files differ between the installed bundle and the new one. oldH / newH: { path: sha256 | null } (null = missing).
   A file only in the new bundle counts as changed too (a runner added by the release). */
export const RUNNER_FILES = ['runner/windows/build-runner.mjs', 'runner/windows/install-runner.ps1', 'runner/build-runner', 'runner/install-runner.sh', 'runner/build-runner.service'];
export function runnerChanged(oldH = {}, newH = {}, files = RUNNER_FILES) { return files.filter((f) => (newH[f] ?? null) !== null && (newH[f] ?? null) !== (oldH[f] ?? null)); }
// the words of the notice for a host-mode install: the Windows runner (scheduled task) or the Linux one (systemd user unit)
export function runnerNotice(files, { windows }) {
	if (!files?.length) return null;
	return windows ? 'The Windows runner changed: re-run install.ps1 (or restart the build-runner task).' : 'The host runner changed: re-run install.sh (or restart the build-runner service).';
}

/* ---------- .env (the updater edits it as text, keeping comments and order; install.sh / install.ps1 write the same file) ---------- */
export function envGet(text, key) {
	let v; for (const line of String(text).split(/\r?\n/)) { const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line); if (m && m[1] === key) v = m[2]; }
	return v === undefined ? undefined : v.trim().replace(/^(['"])(.*)\1$/, '$2');
}
// set KEY=VALUE: replaces the first KEY= line (else a commented #KEY= line, else appends); keeps the file's line ending
export function envSet(text, key, value) {
	const nl = /\r\n/.test(text) ? '\r\n' : '\n', lines = String(text).split(/\r?\n/);
	const had = lines.length && lines[lines.length - 1] === '' ? lines.pop() === '' : false;
	let at = lines.map((l, i) => (l.startsWith(`${key}=`) ? i : -1)).filter((i) => i >= 0).pop() ?? -1; // the last one: envGet reads the last
	if (at < 0) at = lines.findIndex((l) => l.startsWith(`#${key}=`));
	const row = `${key}=${value}`;
	if (at >= 0) lines[at] = row; else lines.push(row);
	return lines.join(nl) + (had || at < 0 ? nl : '');
}
// COMPOSE_FILE in .env: ';' between files on Windows, ':' elsewhere (docker compose's COMPOSE_PATH_SEPARATOR)
export function composeFiles(value) { const v = String(value || '').trim(); if (!v) return { files: ['compose.yaml'], sep: ':' }; const sep = v.includes(';') ? ';' : ':'; return { files: v.split(sep).filter(Boolean), sep }; }
export const hostModeOf = (files) => files.some((f) => /^compose\.host(-windows)?\.yaml$/.test(f));
export const windowsOf = (files) => files.some((f) => /windows\.yaml$/.test(f));
// a BUILD_TAG that follows releases (a hand-picked tag such as latest, edge or test-2 is left alone, as install.sh does)
export const tagMoves = (tag) => validVersion(tag);
