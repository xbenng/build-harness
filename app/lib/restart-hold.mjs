// The restart hold of a ChatManager, moved out of chat.mjs (Stage 7). Each function takes the ChatManager as its first argument;
// state stays on it (restart, restartWas, restartHold, halting, haltTimer, nowTimer), and ChatManager keeps one-line delegates with
// the same names.
import path from 'node:path';
import { watchFile, readFileSync, writeFileSync, renameSync, unlinkSync, statSync } from 'node:fs';

export const UNSENT = { after: 'after', slot: 'slot', held: 'held', restart: 'restart' };

/* ----- deploys wait for the work (2026-11-16: "interrupting a build or deploy does not interrupt the ongoing work of other agents") -----
   A restart kills every claude this service started (one cgroup). deploy/deploy.sh therefore writes DATA/restart-pending.json
   ({ until, by, ... }), waits until /healthz reports nothing busy (busy()), restarts, then removes the file. While the file is
   there and `until` has not passed, no NEW turn starts: messages to idle chats (and the board's dispatches) are kept as
   'restart' chips, which survive the restart and go out by themselves once the file is gone, on this server or the next one.
   Words into a turn that is already running still go in. A deploy that gives up or is cancelled removes the file (its trap),
   and `until` bounds it if even that fails. */
export function watchRestart(mgr) {
	const file = path.join(mgr.dataDir, 'restart-pending.json');
	const read = () => {
		let r = null; try { r = JSON.parse(readFileSync(file, 'utf8')); } catch {} // state-ok: a restart marker, read only here
		const sig = (x) => JSON.stringify(x ? [x.since, x.going, x.now] : null), changed = sig(r) !== sig(mgr.restart);
		mgr.restart = r; mgr.restartHeld(); if (changed) mgr.restartPing();
	};
	read(); watchFile(file, { interval: 1000 }, read).unref?.();
	setInterval(() => mgr.restartHeld(), 10_000).unref();
}
export function restartHeld(mgr) {
	const on = Boolean(mgr.halting || (mgr.restart && mgr.restart.until > Date.now()));
	const was = mgr.restartWas; mgr.restartWas = on; // before releasing: releaseRestart() -> drain() asks again
	if (!on && was) mgr.releaseRestart();
	return on;
}
// does the pending restart hold new turns back? Yes by default. App Settings, "Messages while an update waits" (Ben, 2026-11-18:
// "a setting to globally bypass the queued restart message block") turns the hold off (prefs.json `restartHold: false`): new turns
// start at once and the deploy, which restarts only when /healthz shows nothing busy, waits for them like any running work (and
// gives up after DEPLOY_WAIT if the chats never go quiet). Still held once the deploy is installing (`going`): that turn would be cut.
// The chat that asked for the deploy (`from`) stays held either way: deploy.sh does not wait for it, so its new turn would be cut.
export function restartBlocks(mgr, v = null) { if (!mgr.restartHeld()) return false; return mgr.restartHold !== false || (v && v.id === mgr.restart?.from) || mgr.restartGoing(); }
export function setRestartHold(mgr, on) { const was = mgr.restartHold !== false; mgr.restartHold = Boolean(on); if (was && !on && mgr.restartHeld() && !mgr.restartGoing()) mgr.releaseRestart(); }
// the deploy has stopped waiting and is installing; read from the file itself, the watcher can be a second behind
// (or "restart now" was pressed: the deploy stops waiting within a second, so a turn started now would be cut too)
export function restartGoing(mgr) { if (mgr.halting) return true; try { const r = JSON.parse(readFileSync(path.join(mgr.dataDir, 'restart-pending.json'), 'utf8')); return Boolean(r.going || r.now); } catch { return false; } } // state-ok: a restart marker, read only
// every open page redraws its restart bar (GET /api/restart)
export function restartPing(mgr) { mgr.feed.restart(); }
// what the page shows: a deploy waiting (or installing), who asked for it, and what it waits for
export function restartInfo(mgr) {
	const r = mgr.restart && mgr.restart.until > Date.now() ? mgr.restart : null;
	return { pending: Boolean(r || mgr.halting), going: Boolean(mgr.halting || r?.going), now: Boolean(mgr.halting || r?.now), since: r?.since || null,
		by: r?.by ? path.basename(path.dirname(r.by)) : null, from: r?.from || null, hold: mgr.restartHold !== false, busy: [...mgr.busy(), ...(mgr.jobsBusy?.() || [])] }; // jobsBusy: running scheduled jobs (server.mjs), which deploy.sh also waits for
}
/* "Halt everything and restart now" (Ben, 2026-11-18). A deploy that is waiting for the running work is told to stop waiting
   (`now` in restart-pending.json, which deploy/deploy.sh checks each round); it then installs and restarts, cutting every running
   turn short. With no deploy waiting, build restarts itself through `run()` (a detached systemd job, see server.mjs). Until the
   process ends nothing new starts (`halting` makes restartHeld() true), so messages sent meanwhile wait as restart chips and go out
   after it. A deploy started by an older deploy.sh does not know `now`: if it has not moved on in 40 s, build restarts itself. */
export async function restartNow(mgr, run) {
	const file = path.join(mgr.dataDir, 'restart-pending.json'), readIt = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } }; // state-ok: a restart marker, read only here
	// a file whose deploy is gone (killed before its trap ran) must not outlive this restart, or the next server holds every message
	const drop = () => { try { unlinkSync(file); } catch {} mgr.restart = null; };
	if (mgr.halting) return { how: 'going' };
	const r = readIt(); let age = 0; try { age = Date.now() - statSync(file).mtimeMs; } catch {}
	// an installing deploy restarts within seconds; one that has said so for 3 minutes died mid-way: restart over it
	if (r?.going && age < 180_000) return { how: 'going' };
	if (r && !r.going && r.until > Date.now()) {
		writeFileSync(file + '.now', JSON.stringify({ ...r, now: true, nowAt: Date.now() }) + '\n'); renameSync(file + '.now', file);
		mgr.restart = { ...r, now: true }; mgr.restartPing();
		clearTimeout(mgr.nowTimer);
		// the same deploy (since), still not installing 40 s later: an older deploy.sh that ignores "now", or one that died. Only
		// that one: a deploy cancelled meanwhile and a new one waiting (no "now") is left alone.
		mgr.nowTimer = setTimeout(() => {
			const x = readIt(); if (!x || x.going || !x.now || x.since !== r.since || mgr.halting) return;
			console.log('[restart now] the deploy did not move on; restarting build directly'); drop();
			mgr.halt(run).catch((e) => console.error('[restart now]', e.message));
		}, 40_000);
		mgr.nowTimer.unref?.();
		return { how: 'deploy' };
	}
	if (r) drop();
	await mgr.halt(run); return { how: 'restart' };
}
export async function halt(mgr, run) {
	const undo = () => { mgr.halting = false; clearTimeout(mgr.haltTimer); mgr.restartHeld(); mgr.restartPing(); };
	mgr.halting = true; mgr.restartHeld(); mgr.restartPing();
	try { await run(); } catch (e) { undo(); throw e; }
	// the restart is two seconds out; if this process is still here after 3 minutes it never came: stop holding messages
	clearTimeout(mgr.haltTimer);
	mgr.haltTimer = setTimeout(() => { console.error('[restart now] no restart came within 3 min; holding nothing any more'); undo(); }, 180_000);
	mgr.haltTimer.unref?.();
}
export function releaseRestart(mgr) {
	for (const v of mgr.views.values()) { let n = 0; for (const q of v.queued) if (q.reason === UNSENT.restart) { q.reason = UNSENT.after; n++; } if (n) { v.saveQueue(); v.pushStatus(); } }
	mgr.releaseSlots();
	mgr.pingFeed?.(); // the board's waiting thoughts start too (Board.sync), even when no chat had a restart chip
}
// at boot: chats that had messages waiting for this restart are loaded, so releaseRestart() sends them
export async function resumeAfterRestart(mgr) {
	for (const [id, m] of Object.entries(mgr.store.data.sessions || {})) if (m?.queued?.some((q) => q.reason === UNSENT.restart || (q.system && (q.reason === UNSENT.after || q.reason === UNSENT.slot)))) await mgr.view(id).catch(() => null);
	mgr.restartWas = true; mgr.restartHeld();
	if (mgr.restartHeld() && !mgr.restartBlocks()) mgr.releaseRestart(); // hold switched off (App Settings): send them now
}

/* A meeting that is being recorded is busy too (Ben, 2026-12-02: a queued deploy would have restarted build in the middle of his
   meeting; the rule until then was only in agents' notes: "never deploy while a meeting chat is receiving clips"). A restart
   reloads every page, which ends the panel's capture (a parked live meeting never comes back by itself), and drops the clips in
   flight. Recorded = a meeting panel reports a source on (lib/mics.mjs, refreshed every 15 s) or a transcript line arrived in the
   last MEETING_QUIET_MS (a panel on another server version, or a source that posts lines without a mic entry). Hosts have no
   view, so the title comes from the store. */
export const MEETING_QUIET_MS = 3 * 60_000;
export function meetingsBusy(mgr, out, now = Date.now()) {
	for (const [id, s] of mgr.meeting?.m || []) {
		if (out.some((b) => b.id === id)) continue;
		// a recent line is the cheap answer; only then ask the mics registry (its list() also expires stale entries)
		const recording = now - (s.heardAt || 0) < MEETING_QUIET_MS || (mgr.mics?.list(id) || []).some((e) => e.kind === 'meeting' && (e.mic || e.call));
		if (recording) out.push({ id, title: mgr.store?.session(id)?.title || mgr.views.get(id)?.status?.()?.title || 'Meeting', why: 'a meeting is being recorded' });
	}
	return out;
}
