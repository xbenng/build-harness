// How the server stops (public issue #121, 2026-12-23).
//
// A normal stop (SIGTERM/SIGINT, server.mjs): chat.shutdown() puts the sessions to sleep and flushes meta.json, then
// drainWriters() waits for the state files other modules write in the background (board, prefs, follows, outbox, ...), each
// through its own promise chain, with one short cap for all of them, so a stop no longer cuts a write that was under way.
// A writer that is still going at the cap is named in the log; the stop goes on.
//
// An error nothing caught (a throw in a timer or an event callback, outside any request): the process state is suspect, so the
// full async stop is NOT run. crashStop() works synchronously, within a time budget: log the error, give every chat that was
// working an after-restart wake (the same as a deploy's restart, lib/restart-wakes.mjs, with a message that says it was an error),
// write DATA/last-crash.json (the record), flush the chat store, and exit non-zero, so systemd (Restart=on-failure) starts it again.
//
// guard(label, fn): the wrapper for timer and event callbacks in server code. A throw (or a rejected promise) is logged with the
// label and goes no further, so one bad callback no longer ends every chat. Used for ChatManager's timers (lib/chat.mjs).
import path from 'node:path';
import { writeJsonAtomic } from './store.mjs';
import { interruptedChats, DEFAULT_MAX, DEADLINE_S } from './restart-wakes.mjs';

export const DRAIN_MS = 2000;
export const CRASH_FILE = 'last-crash.json';

export function guard(label, fn, log = console.error) {
	return function guarded(...args) {
		try {
			const r = fn.apply(this, args);
			if (r && typeof r.then === 'function') r.then(null, (e) => log(`[${label}]`, e?.stack || e));
			return r;
		} catch (e) { log(`[${label}]`, e?.stack || e); return undefined; }
	};
}

// writers: [[name, () => promise | value], ...]. Each is started at once (a throw counts as done, logged); the whole wait is capped.
export async function drainWriters(writers, { capMs = DRAIN_MS, log = console.error } = {}) {
	const late = new Set(writers.map(([name]) => name));
	const runs = writers.map(([name, fn]) => {
		let p; try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
		return p.then(() => late.delete(name), (e) => { late.delete(name); log(`[stop] ${name}: ${e?.message || e}`); });
	});
	let timer;
	const cap = new Promise((r) => { timer = setTimeout(r, capMs); }); // ref'd: the cap itself keeps the process up until the writers are done or it runs out
	try { await Promise.race([Promise.all(runs), cap]); } finally { clearTimeout(timer); }
	if (late.size) log(`[stop] still writing after ${capMs} ms, not waited for: ${[...late].join(', ')}`);
	return [...late];
}

// The background state files server.mjs owns, as drainWriters() entries: each object's own write chain, and a pending debounce
// (commands, devices) written now. A new module with a background state file belongs here (until the shared state-file helper lands).
export function stateWriters(o) {
	const w = [['board', () => o.board?.writing], ['prefs', () => o.prefs?.()], ['follows', () => o.follows?.saving], ['outbox', () => o.outbox?.chain], ['bg-replies', () => o.bgReplies?.writing],
		['concierge notes', () => o.cnotes?.saving], ['commands', () => (o.commands?.timer ? o.commands.flush() : o.commands?.writing)], ['devices', () => (o.devices?.timer ? o.devices.save() : o.devices?.writing)],
		['tools', () => o.tools?.writing], ['login expiry', () => o.loginExpiry?.saving], ['recent files', () => o.recentFiles?.saving], ['compaction log', () => o.compactLog?.chain],
		['meetings', () => o.records?.idle?.()], ['glossary', () => o.glossary?.idle?.()]];
	return w;
}

export function crashMessage(why) {
	return `Your turn was cut short: build stopped on an error while this chat was ${why.join(', ')}, and has started again. `
		+ 'Pick up where you left off: look at your last steps above, redo anything the stop killed (running commands, background tasks and subagents all stopped; '
		+ 'a question card or approval you were waiting on was lost, so ask again if you still need it), and finish the task. '
		+ 'If it was already done, say so in one line.';
}

// Synchronous on purpose (see above). Returns the record it wrote. Never throws.
export function crashRecord({ err, origin, chat, wakes, dataDir, budgetMs = 1500, max = DEFAULT_MAX, now = Date.now, log = console.error }) {
	const t0 = now();
	const error = String(err?.stack || err?.message || err).split('\n').slice(0, 12).join('\n').slice(0, 4000);
	log(`[crash] ${origin || 'uncaughtException'}: ${error}`);
	const chats = [], failed = [];
	let all = [];
	try {
		const hooked = (id) => { try { return wakes.waiting(id).some((w) => w.when?.after_restart); } catch { return false; } };
		all = interruptedChats(chat, { exclude: hooked });
	} catch (e) { log('[crash] cannot list working chats:', e?.message || e); }
	for (const c of all.slice(0, max)) {
		if (now() - t0 > budgetMs) { failed.push({ id: c.id, error: 'out of time' }); continue; }
		try {
			// create() with only after_restart has no await before it saves wakes.json (writeJsonAtomic), so the hook is on disk when it returns
			const p = wakes.create(c.id, { message: crashMessage(c.why), after_restart: true, deadline_s: DEADLINE_S }, { by: 'restart' });
			p.then(null, (e) => log('[crash] wake for', c.id.slice(0, 8), e?.message || e));
			chats.push({ id: c.id, title: c.title, why: c.why });
		} catch (e) { failed.push({ id: c.id, error: String(e?.message || e).slice(0, 200) }); }
	}
	const rec = { at: t0, origin: origin || 'uncaughtException', error, chats, ...(failed.length ? { failed } : {}), ...(all.length > max ? { skipped: all.slice(max).map((c) => c.id) } : {}) };
	try { writeJsonAtomic(path.join(dataDir, CRASH_FILE), rec, 0o600); } catch (e) { log('[crash] cannot write the record:', e?.message || e); }
	try { chat.store?.flush?.(); } catch (e) { log('[crash] cannot flush the store:', e?.message || e); }
	log(`[crash] ${chats.length} working chat(s) wake after the restart${failed.length ? `, ${failed.length} could not be recorded` : ''}; exiting`);
	return rec;
}

// process.on('uncaughtException', crashStop({ ... })): a second error while it runs exits at once
// the exit: a backstop SIGKILL (still a failure to systemd, so it restarts) if process.exit() itself hangs
export function hardExit(code) { const t = setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000); t.unref(); process.exitCode = code; process.exit(code); }
export function crashStop(opts, exit = hardExit) {
	let crashing = false;
	return (err, origin) => {
		if (crashing) { try { (opts.log || console.error)('[crash] another error while stopping:', err?.stack || err); } catch {} exit(1); return; }
		crashing = true;
		try { crashRecord({ ...opts, err, origin }); } finally { exit(1); }
	};
}
