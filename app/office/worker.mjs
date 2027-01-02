/* The office converter service (compose.yaml "office"): lib/office-worker.mjs on a unix socket, alone in its container. Files are hostile
   until proven otherwise, and LibreOffice runs as the same user as this, so: after each file every other process is ended and the
   memory-backed folders are emptied; whatever cannot be cleaned up, or a socket that is no longer the one made here, ends this process; and
   IDLE_MS after the last file it ends anyway. Docker then starts the container again with new, empty folders and nothing running. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createOfficeWorker } from '../lib/office-worker.mjs';
import { officeConfig } from '../lib/config.mjs';

// more than 10 s: Docker waits longer before each start of a container that ended sooner than that
const IDLE_MS = 15_000, CLEAR = ['/tmp', '/dev/shm'];
const cfg = officeConfig(), home = path.dirname(cfg.socket || '/');
const stop = (why) => { console.error(`[office] ${why}`); process.exit(1); };
const there = (p) => fs.access(p).then(() => true, () => false);
// every other process; a dead one nobody collected counts apart (process 1 inherits them, and only a new start clears them)
let dead = 0;
const others = async () => {
	const out = []; dead = 0;
	for (const n of await fs.readdir('/proc')) {
		if (!/^\d+$/.test(n) || Number(n) === process.pid) continue;
		const st = await fs.readFile(`/proc/${n}/stat`, 'utf8').catch(() => '');
		if (/^[ZX]/.test(st.slice(st.lastIndexOf(')') + 2))) dead++; else if (st) out.push(Number(n));
	}
	return out;
};
// it ends every other process, so never where there are any it did not start: not on a computer, and not in the app's own container
if (!process.argv.includes('--alone') || !cfg.socket || !((await there('/.dockerenv')) || (await there('/run/.containerenv'))) || process.pid !== 1) stop('this runs only as the "office" service of compose.yaml, alone in its container');

// what is in a folder, gone for good: folders nobody may enter and names that are no valid text (so paths are bytes) included
async function empty(dir) {
	for (const n of await fs.readdir(dir, { encoding: 'buffer' })) {
		const p = Buffer.concat([Buffer.from(dir), Buffer.from('/'), n]);
		if ((await fs.lstat(p)).isDirectory()) { await fs.chmod(p, 0o700); await empty(p); await fs.rmdir(p); } else await fs.unlink(p);
	}
}
let mine = null;
async function clean() {
	for (let i = 0, left; (left = await others()).length; i++) {
		if (i === 20) stop('something a file started would not end: starting over');
		for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
		await new Promise((r) => setTimeout(r, 10));
	}
	for (const d of CLEAR) await empty(d);
	const st = await fs.lstat(cfg.socket).catch(() => null);
	if (!st?.isSocket() || st.ino !== mine || (await fs.readdir(home)).length !== 1) stop('the socket folder was changed: starting over');
}

const after = () => clean().catch((e) => stop(`could not clean up: ${e.message}: starting over`));

// this folder outlives a restart while the app has it mounted, so it is put right here, whatever was done to it
await fs.chmod(home, 0o755).then(() => empty(home)).catch((e) => stop(`${home} could not be emptied: ${e.message}`));
// nothing running and every answer out: start over soon, or at once when ended processes pile up (about 5 a file; the service's pids_limit is 256).
// The app asks again when it meets the restart (lib/office-remote.mjs)
let rest = null;
const idle = () => { clearTimeout(rest); if (dead > 150) process.exit(0); rest = setTimeout(() => process.exit(0), IDLE_MS); };
const srv = createOfficeWorker({ dir: '/tmp', cfg, after, stuck: () => stop('a file took far too long: starting over'), idle });
srv.on('request', () => clearTimeout(rest));
srv.on('error', (e) => stop(e.message));
srv.listen(cfg.socket, async () => {
	await fs.chmod(cfg.socket, 0o666); // the app may run as another user (BUILD_UID); only its container has this folder
	mine = (await fs.lstat(cfg.socket)).ino;
	console.log(`[office] ready on ${cfg.socket}`);
});
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
