// end(code): finish a test script WITHOUT process.exit().
// On Node 26.13 process.exit() can deadlock: the main thread joins a V8 worker that waits for the main thread, so a script printed
// its verdict and then hung, deaf to SIGINT and SIGTERM (found in the smoke runner, 2026-11-28: 12 of 456 burst runs; 0 of 432 once it
// let the event loop empty instead). In smoke such a hang shows as a check that passed reported "timed out after 200 s".
// So end() sets the exit code and lets the event loop empty, which disposes the isolate before the platform joins its workers. What the
// script left open (a server, a socket, a child process: the handles node hands out) is unref'd, so it cannot hold the process up, the
// same as process.exit() never waited for it. Timers and worker threads cannot be unref'd from outside: if something still holds the
// process END_FAILSAFE_MS (default 10 s) later, end() names what node lists as open ("Timeout" is a timer the script left running; an
// empty list usually means a worker thread) and falls back to process.exit(), so a leak costs seconds, not a hang. The script's own
// output still draining into a slow pipe reader is the exception: while that is all that is left (and stdout/stderr still hold bytes),
// the failsafe waits longer (up to 60 more rounds), because process.exit() would cut the output short; a write stuck on any other
// stream does not get that wait. When that drain has just finished and nothing is left at all, the process is a moment from ending by
// itself (under load the timer can fire in that gap, 2026-12-19: a release gate failed on it), so it gets one more round before process.exit().
// summary() in lib/browser.mjs ends through this; a script that prints its own verdict calls end(failed ? 1 : 0) as its last line.
const WRITES = new Set(['WriteWrap', 'SimpleWriteWrap', 'ShutdownWrap']), ROUNDS = 60;
function failsafe(code, ms, rounds, drained = false) {
	setTimeout(() => {
		const open = (process.getActiveResourcesInfo?.() || []).filter((r) => r !== 'TTYWrap');
		const queued = (process.stdout.writableLength || 0) + (process.stderr.writableLength || 0); /* the script's OWN output still waiting for a reader */
		if (open.length && open.every((r) => WRITES.has(r)) && queued > 0 && rounds > 0) return failsafe(code, ms, rounds - 1, true); /* only that output draining */
		if (drained && !open.length && !queued && rounds > 0) return failsafe(code, ms, rounds - 1); /* it just finished draining: the loop is emptying */
		process.stderr.write(`end: the script was still running ${(ROUNDS + 1 - rounds) * ms} ms after its end (open: ${open.join(', ') || 'nothing node lists, perhaps a worker thread'}); ending it with process.exit()\n`);
		process.exit(code);
	}, ms).unref(); /* unref'd: it never holds the process up by itself */
}
export function end(code) {
	process.exitCode = code;
	setImmediate(() => { /* after the script's own last synchronous step */
		void process.stdout; void process.stderr; /* create both now, so they are unref'd below: a first write after end() must not add a ref'd stdio handle */
		for (const h of process._getActiveHandles?.() || []) { try { h.unref?.(); } catch {} }
		failsafe(code, Number(process.env.END_FAILSAFE_MS) || 10000, ROUNDS, (process.stdout.writableLength || 0) + (process.stderr.writableLength || 0) > 0); /* output still queued now counts as a drain */
	});
}
