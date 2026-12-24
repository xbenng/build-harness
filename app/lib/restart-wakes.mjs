// Chats a deploy restart cut short wake up by themselves (Ben's task board, 2026-12-05: "Update build to deploy script to queue
// wakes after restarts for chats that are in progress (working)"). A deploy normally waits until nothing is busy, but "Restart
// now" in the page, --force, a server that stopped answering, or a turn that started in the last seconds still get cut, and those
// chats used to sit there until someone noticed.
//
// How: deploy/deploy.sh writes DATA/restart-wakes.json right before `systemctl restart build`:
//   { at (epoch ms), commit, from (the chat that asked for the deploy), by (the tree), max (cap on wakes; 0 = off) }
// The dying server reads it in its SIGTERM handler (server.mjs), BEFORE the sessions are put to sleep, and gives every chat that
// is working at that moment an after-restart wake hook (lib/wakes.mjs, the same as wake_me with after_restart and the deploy's
// commit), saved in wakes.json. The next server's Wakes.start() fires them (7 s after boot), and the reason line says which commit
// is live and whether it is the one deployed (a rollback says so). The marker is then rewritten with what was done (recordedAt,
// chats, skipped), so deploy.sh can print it and a second SIGTERM (a rollback restart) does nothing more.
// No marker, a stale one (older than FRESH_MS), max 0, or nothing working: nothing happens, so a quiet deploy is exactly as before,
// and a restart that is not a deploy (Restart now with no deploy waiting, a hand-run systemctl restart, a host shutdown) wakes no one.
//
// The self-heal watchdog (deploy/watchdog/build-selfheal.sh, DOPS-3 2026-12-23) writes the same marker with by "selfheal" before it
// restarts a build that stopped answering. A hung server cannot run its SIGTERM handler, so it would never see it: the server keeps
// DATA/working-chats.json (keepWorkingSnapshot: the chats working now, rewritten when that list changes, removed when it is empty and
// at a clean stop), and the next server reads both at boot (recordAtBoot) and gives those chats the same after-restart wake. A marker
// the old server already recorded (recordedAt) is left alone, so nothing is woken twice; a deploy restart whose old server hung is
// covered the same way.
//
// Working = a running or starting turn, a question or approval waiting inside one, background tasks (killed with the process; a
// monitor too, though the deploy does not wait for one: its chat is told which stopped), or
// messages of Ben's queued to go after a turn or for a free slot. Not: idle chats, chats with only "After the update restart" chips or
// build's own queued messages (a wake-up behind the turn: those go out by themselves after the boot), asleep chats, /btw side chats
// (store meta sideOf: a quick hidden answer, not work to resume), meeting hosts (they have no view), and chats that already have an
// after-restart wake (the deploying chat's own).
import path from 'node:path';
import { writeFile, rename, rm } from 'node:fs/promises';
import { loadState, writeJsonAtomic } from './store.mjs';
import { workTasks, monitors } from './failover.mjs';

export const MARKER = 'restart-wakes.json';
export const SNAPSHOT = 'working-chats.json';
export const SNAPSHOT_MS = 15_000; // how often the working list is compared (and rewritten only when it changed)
export const FRESH_MS = 10 * 60_000; // deploy.sh writes it seconds before the restart; anything older is left over from a failed run
export const HARD_MAX = 50, DEFAULT_MAX = 10;
export const DEADLINE_S = 6 * 3600; // a backstop only: an after-restart hook fires at the next boot whatever its deadline


// what each view was doing, newest first; only views that were doing something
export function interruptedChats(mgr, { exclude = () => false } = {}) {
	const out = [];
	for (const v of mgr.views.values()) {
		if (!v?.id || exclude(v.id)) continue;
		let meta = null; try { meta = mgr.store?.session?.(v.id) || null; } catch {}
		if (meta?.sideOf) continue;
		const l = v.live, why = [];
		if (v.starting || l?.working) why.push('running a turn');
		if (l?.pending?.size) why.push('waiting for an answer');
		if (workTasks(l).length) why.push('running background tasks');
		// a deploy does not wait for a monitor (issue #127), so the wake-up says which ones stopped
		const mon = monitors(l).map((t) => t.description || 'a monitor'); if (mon.length) why.push(`watching with ${mon.length === 1 ? 'a monitor' : `${mon.length} monitors`} (${mon.map((d) => String(d).slice(0, 80)).join('; ')})`);
		if ((v.queued || []).some((q) => !q.system && (q.reason === 'after' || q.reason === 'slot'))) why.push('with a message queued');
		if (!why.length) continue;
		let title = null; try { title = v.status?.()?.title || meta?.title || null; } catch {}
		out.push({ id: v.id, title, why, last: Number(l?.lastActivity) || 0 });
	}
	return out.sort((a, b) => b.last - a.last);
}

export function message({ why, commit, by, cause }) {
	const doing = why.join(', ');
	const what = by === 'selfheal' ? `build stopped answering${cause ? ` (${cause})` : ''} and its self-heal watchdog restarted it`
		: `build restarted to install a deploy${commit ? ` (commit ${commit.slice(0, 9)})` : ''}`;
	if (why.length && why.every((w) => w.startsWith('watching with'))) // nothing else was cut: a deploy does not wait for a monitor (issue #127)
		return `${what[0].toUpperCase()}${what.slice(1)} and stopped this chat's ${doing.replace(/^watching with (a )?/, '')}. Start it again if you still need it (or wake_me for a long wait); if not, say so in one line. The line above says which commit is live now.`;
	return `Your turn was cut short: ${what} while this chat was ${doing}. `
		+ 'Pick up where you left off: look at your last steps above, redo anything the restart killed (running commands, background tasks and subagents all stopped; '
		+ 'a question card or approval you were waiting on was lost, so ask again if you still need it; a monitor stopped too, so start it again if you still need it), and finish the task. '
		+ 'If it was already done, say so in one line. The line above says which commit is live now.';
}

// Called once from the SIGTERM handler. Returns what it did (also written into the marker), or null when there was nothing to do.
export async function recordInterrupted({ chat, wakes, dataDir, now = Date.now, log = console.log }) {
	const file = path.join(dataDir, MARKER);
	const r = await loadState(file, null), m = r.data; // a marker: read once, acted on, then written as recorded (never from an empty one)
	if (!m || m.recordedAt || !r.writable) return null;
	if (!fresh(m, now)) return null;
	const max = capOf(m);
	const hooked = (id) => wakes.waiting(id).some((w) => w.when?.after_restart);
	const all = max ? interruptedChats(chat, { exclude: hooked }) : [];
	const out = await wakeAll({ wakes, m, all, max, now });
	try { writeJsonAtomic(file, out); } catch (e) { console.error('[restart wakes] cannot write', file, e.message); }
	report(out, log, 'the restart cuts short wake after it');
	return out;
}

const capOf = (m) => Math.max(0, Math.min(HARD_MAX, Number.isFinite(Number(m.max)) ? Math.floor(Number(m.max)) : DEFAULT_MAX));
const fresh = (m, now) => { const at = Number(m.at); return Number.isFinite(at) && now() - at <= FRESH_MS && at - now() <= 60_000; };
function report(out, log, said) {
	const { chats: done = [], failed = [], skipped = [], max } = out;
	if (done.length || failed.length || skipped.length) log(`[restart wakes] ${done.length} chat(s) ${said}${skipped.length ? `, ${skipped.length} over the cap of ${max} do not` : ''}${failed.length ? `, ${failed.length} failed` : ''}: ${done.map((c) => c.title || c.id.slice(0, 8)).join(', ')}`);
}
// one after-restart wake per chat, up to max; boot: the wake belongs to the server before this one, so this server's start() fires it
async function wakeAll({ wakes, m, all, max, now, boot }) {
	const commit = typeof m.commit === 'string' && /^[0-9a-f]{7,64}$/i.test(m.commit) ? m.commit.toLowerCase() : null;
	const by = m.by === 'selfheal' ? 'selfheal' : 'deploy', cause = typeof m.why === 'string' ? m.why.replace(/[^\w .,:()-]/g, '').slice(0, 200) : '';
	const done = [], failed = [];
	for (const c of all.slice(0, max)) {
		try {
			const r = await wakes.create(c.id, { message: message({ why: c.why, commit, by, cause }), after_restart: true, ...(commit ? { commit } : {}), deadline_s: DEADLINE_S }, { by: 'restart', ...(boot ? { boot } : {}) });
			done.push({ id: c.id, title: c.title, why: c.why, wake: r.id });
		} catch (e) { failed.push({ id: c.id, title: c.title, error: String(e?.message || e).slice(0, 200) }); }
	}
	const skipped = all.slice(max).map((c) => ({ id: c.id, title: c.title }));
	return { ...m, recordedAt: now(), max, chats: done, ...(failed.length ? { failed } : {}), ...(skipped.length ? { skipped } : {}) };
}

async function readJsonFile(file) { return (await loadState(file, null)).data; } // a bad one is set aside and told; unreadable or missing: null
async function writeJsonFile(file, data) { const tmp = `${file}.tmp`; await writeFile(tmp, `${JSON.stringify(data)}\n`); await rename(tmp, file); }

// At boot, before Wakes.start(): a fresh marker the old server never recorded (it was hung, or killed before its SIGTERM handler ran)
// plus the working-chats snapshot it left = the chats that restart cut short. Returns what it did, or null.
export async function recordAtBoot({ wakes, dataDir, now = Date.now, log = console.log }) {
	const file = path.join(dataDir, MARKER);
	const m = await readJsonFile(file);
	if (!m || typeof m !== 'object' || m.recordedAt || !fresh(m, now)) return null;
	const sn = await loadState(path.join(dataDir, SNAPSHOT), null), snap = sn.data; if (!sn.writable) return null; // the snapshot could not be read: leave the marker unrecorded rather than wake nobody
	const max = capOf(m);
	const hooked = (id) => wakes.waiting(id).some((w) => w.when?.after_restart);
	const all = max && Array.isArray(snap?.chats) ? snap.chats.filter((c) => c && typeof c.id === 'string' && /^[\w-]{8,64}$/.test(c.id) && !hooked(c.id))
		.map((c) => ({ id: c.id, title: typeof c.title === 'string' ? c.title.slice(0, 200) : null, why: Array.isArray(c.why) && c.why.length ? c.why.filter((w) => typeof w === 'string').slice(0, 4).map((w) => w.slice(0, 80)) : ['running a turn'] })) : [];
	const out = { ...(await wakeAll({ wakes, m, all, max, now, boot: 'before' })), atBoot: true };
	try { await writeJsonFile(file, out); } catch (e) { console.error('[restart wakes] cannot write', file, e.message); }
	report(out, log, `the ${m.by === 'selfheal' ? 'self-heal' : 'deploy'} restart cut short (the old server did not record them) wake now`);
	return out;
}

// Keeps DATA/working-chats.json true to within everyMs: written only when the list changes, removed when nothing is working.
// clear() at a clean stop (after recordInterrupted): only a server that stopped without its handler leaves one behind.
export function keepWorkingSnapshot({ chat, dataDir, everyMs = SNAPSHOT_MS, now = Date.now }) {
	const file = path.join(dataDir, SNAPSHOT);
	let last = null, inflight = null, stopped = false;
	const run = async () => {
		try {
			const chats = interruptedChats(chat).map(({ id, title, why }) => ({ id, title, why }));
			const key = JSON.stringify(chats);
			if (key === last || stopped) return;
			if (chats.length) await writeJsonFile(file, { at: now(), pid: process.pid, chats });
			else await rm(file, { force: true });
			last = key;
		} catch (e) { console.error('[restart wakes] snapshot:', e.message); }
	};
	const tick = () => (stopped ? Promise.resolve() : (inflight ||= run().finally(() => { inflight = null; })));
	const timer = setInterval(tick, everyMs); timer.unref?.();
	tick();
	return { tick, async clear() { stopped = true; clearInterval(timer); await inflight; await rm(file, { force: true }).catch(() => {}); } };
}

// server.mjs wiring: the boot read first (so the old snapshot is read before it is replaced), then the snapshot keeper.
// ready: resolves when the boot read is done (Wakes.start() waits for it); clear(): at a clean stop, never throws.
export function startRestartWakes({ chat, wakes, dataDir }) {
	const ready = recordAtBoot({ wakes, dataDir }).catch((e) => console.error('[restart wakes] boot', e.message));
	const keeper = ready.then(() => keepWorkingSnapshot({ chat, dataDir }));
	return { ready, async clear() { try { await (await keeper).clear(); } catch {} } };
}
