// Desktop screenshots saved for Ben (2026-12-05: "When build looks at a desktop, show a clickable link or inline preview of the exact
// image in the transcript ... Save each screenshot to a predictable path ... with a timestamp and desktop id"). Every picture the
// desktop tools take (desktop_screenshot, desktop_act with screenshot: true, remote_connect; lib/desktoptools.mjs, lib/remotetools.mjs)
// is written to <dir>/<id>/<id>-<YYYYMMDD-HHMMSS-mmm>.jpg (the box's local time) and the tool's text names it ("Picture saved: <path>"), which the
// page reads (js/transcript.js deskShot) to show the turn's newest picture under its chip and a "picture" link on each step.
// The folder is 0700 and each file 0600 (a screen can show anything); only the newest `keep` per desktop stay.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { deskShotConfig } from './config.mjs';

// the FIRST line of the tool's text (so the page's slim copy of a long result keeps it, and nothing typed on the desktop and echoed
// later in the text can pose as it); the page's DESK_SHOT in js/desk-host.js is the same pattern
export const SHOT_RE = /^Picture saved: (\/[^\n]*\.jpg)(?:\n|$)/;
const AGE_MS = 2 * 86400_000, SWEEP_MS = 3600_000; // /tmp is RAM here: pictures older than 2 days go, from every desktop's folder, at most hourly
const SAFE_ID = /^(?:[0-9]{1,4}|t-[a-z0-9._-]{1,40}|m-[a-z0-9-]{1,60}(?:\.[0-9]{1,4})?)$/; // lib/desktop.mjs ID_RE: a display number or t-<name>
const z = (n, w = 2) => String(n).padStart(w, '0');
const stamp = (d) => `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}-${z(d.getMilliseconds(), 3)}`; // local time: 20261205-183012-345

export class DeskShots {
	constructor({ dir, keep = 40, now = () => new Date() } = deskShotConfig()) { Object.assign(this, { dir, keep, now }); this.pruning = new Map(); this.swept = 0; }
	// a folder of ours: made 0700, and refused when it is a link or someone else's (another user could make it first in /tmp)
	async folder(p) {
		await fs.mkdir(p, { recursive: true, mode: 0o700 });
		const st = await fs.lstat(p);
		if (!st.isDirectory() || (typeof process.getuid === 'function' && st.uid !== process.getuid())) throw new Error(`${p} is not a folder of ours`);
		if ((st.mode & 0o077) !== 0) await fs.chmod(p, 0o700);
	}
	// save one JPEG; resolves to its path, or null when saving is off or failed (a picture is never lost to the caller over this)
	async save(id, jpg) {
		if (!this.dir || !Buffer.isBuffer(jpg) || !jpg.length) return null;
		const sid = String(id).replace(/^:/, ''); if (!SAFE_ID.test(sid)) return null;
		try {
			await this.folder(this.dir); const sub = path.join(this.dir, sid); await this.folder(sub);
			const base = `${sid}-${stamp(this.now())}`;
			for (let n = 0; n < 50; n++) {
				const file = path.join(sub, `${base}${n ? `-${n}` : ''}.jpg`);
				try { await fs.writeFile(file, jpg, { mode: 0o600, flag: 'wx' }); this.prune(sub); this.sweep(); return file; } catch (e) { if (e.code !== 'EEXIST') throw e; }
			}
			return null;
		} catch { return null; }
	}
	// the pictures in one folder, oldest first (by modified time: names are local time, which a DST change or a -1 suffix can misorder)
	async listed(sub) {
		const names = (await fs.readdir(sub)).filter((n) => n.endsWith('.jpg'));
		const st = await Promise.all(names.map((n) => fs.stat(path.join(sub, n)).then((s) => ({ n, t: s.mtimeMs }), () => null)));
		return st.filter(Boolean).sort((a, b) => a.t - b.t || (a.n < b.n ? -1 : 1));
	}
	// keep the newest `keep`; one sweep per folder at a time, never awaited by a tool call
	prune(sub) {
		if (this.pruning.has(sub)) return this.pruning.get(sub);
		const p = (async () => {
			const all = await this.listed(sub);
			for (const f of all.slice(0, Math.max(0, all.length - this.keep))) await fs.rm(path.join(sub, f.n), { force: true });
		})().catch(() => {}).finally(() => this.pruning.delete(sub));
		this.pruning.set(sub, p); return p;
	}
	// every desktop's folder: pictures older than AGE_MS go (a stopped desktop's folder is otherwise never pruned again), at most hourly
	sweep(force = false) {
		const at = this.now().getTime(); if (!force && at - this.swept < SWEEP_MS) return null; this.swept = at;
		return (async () => {
			for (const d of await fs.readdir(this.dir, { withFileTypes: true })) {
				if (!d.isDirectory() || !SAFE_ID.test(d.name)) continue;
				const sub = path.join(this.dir, d.name);
				for (const f of await this.listed(sub).catch(() => [])) if (at - f.t > AGE_MS) await fs.rm(path.join(sub, f.n), { force: true });
			}
		})().catch(() => {});
	}
}
let shared = null;
export const deskShots = () => (shared ||= new DeskShots());
// the text line a tool adds after saving ('' when not saved)
export const savedLine = (file) => (file ? `Picture saved: ${file}` : '');
// a tool's text with that line first ('' line: the text alone)
export const withSaved = (text, line) => (line ? `${line}\n${text}` : text);
