// A test file that never ends is stopped and named. npm test and scripts/check.sh load this into every test file (node --import).
// node waits for a file's process to end, not for its tests: a server left open after the last test passed holds the whole run until
// whatever runs it gives up. CI's unit job sat silent for its full 20 minutes that way, with no failed test to read, because a cleanup
// hook that fails skips the hooks after it (one of them closed the server). --test-timeout does not help there: it is per test, and
// every test had finished. So a file still running after TEST_FILE_LIMIT_MS (default 3 minutes; the slowest file takes 80 s) says what it
// has open and ends as a failure through end(), which the runner reports under the file's name.
// Only the test files' own processes: not the runner, a worker thread or a process a test forks. A file whose main thread is blocked
// never gets to run this timer; scripts/check.sh and the CI job have a limit on the whole run for that.
import { isMainThread } from 'node:worker_threads';
import path from 'node:path';
import { end } from './end.mjs';

const LIMIT_MS = Number(process.env.TEST_FILE_LIMIT_MS) || 180_000;

const describe = (h) => {
	const a = typeof h.address === 'function' ? h.address() : null;
	if (h.listening) return `a server listening on ${a?.port ? `${a.address}:${a.port}` : a}`;
	if (h.spawnfile) return `a child process (${path.basename(h.spawnfile)}, pid ${h.pid})`;
	return h.remotePort ? `a connection to ${h.remoteAddress}:${h.remotePort}` : h.constructor?.name || 'a handle';
};
function whatIsOpen() {
	const open = process._getActiveHandles().filter((h) => !(h.fd >= 0 && h.fd <= 2)).map(describe); // not the file's own stdin, stdout and stderr
	const timers = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
	if (timers) open.push(timers === 1 ? 'a timer' : `${timers} timers`);
	return open.join(', ') || 'nothing node lists, perhaps a worker thread';
}

if (isMainThread && process.env.NODE_TEST_CONTEXT && /\.test\.mjs$/.test(process.argv[1] || '')) {
	setTimeout(() => {
		process.stderr.write(`file-limit: ${path.basename(process.argv[1])} was still running after ${LIMIT_MS / 1000} s, so it was stopped. Still open: ${whatIsOpen()}\n`);
		for (const h of process._getActiveHandles()) if (h.spawnfile) h.kill('SIGKILL'); // its own children: one that shares this file's output would keep the runner waiting after the file has ended
		end(1);
	}, LIMIT_MS).unref(); // unref'd: a file that is done is not kept waiting for it
}
