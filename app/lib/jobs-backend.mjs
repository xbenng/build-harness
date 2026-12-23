// Which runner sits behind the Jobs panel (packaging, 2026-11-30). One panel, two backends (lib/config.mjs JOBS_BACKEND):
//   cjob     lib/jobs.mjs: cjob's own files and systemd timers, read by build (the maintainer's server: JOBS_BACKEND=cjob in his unit)
//   builtin  lib/jobs-builtin.mjs: build keeps the clock itself, no systemd (the packaged build). Claude jobs are build chats.
// A run starting or ending goes out on the feed as {t:'jobs'}; pushes go through the notification router (JOBS_NOTIFY=0 = none).
import path from 'node:path';
import { promises as fs, constants } from 'node:fs';
import { Jobs, upcoming as cjobTimes } from './jobs.mjs';
export { NAME_RE } from './jobs.mjs';
import { BuiltinJobs, upcoming as builtinTimes } from './jobs-builtin.mjs';
import { JobUnits } from './jobs-systemd.mjs';
import { catchUpJobChats } from './job-chats.mjs';
import { catchUpPushes } from './job-exec.mjs';
import { JOBS_BACKEND, JOBS_DIR, JOBS_CLOCK, JOBS_SYSTEMD, NAS_PROBE, jobsUnitConfig } from './config.mjs';

// chat: the chat manager; notifier: lib/notify.mjs's router; link(id): a chat's link (null = the Jobs page)
export function makeJobs({ chat, notifier, link, dataDir, home, projects, accounts, accountDirs, accountSpec = '', titleOf }) {
	const onChange = () => chat.feed.send({ t: 'jobs' });
	const dir = JOBS_DIR || path.join(dataDir, 'jobs'), state = path.join(dataDir, 'jobs-state');
	// JOBS_CLOCK=systemd: systemd keeps the time, build keeps the unit files (lib/jobs-systemd.mjs); the cjob backend never does
	const units = JOBS_BACKEND === 'builtin' && JOBS_SYSTEMD ? new JobUnits({ ...jobsUnitConfig(), accounts: accountSpec, dataDir, jobsDir: dir, stateDir: state }) : null;
	const jobs = JOBS_BACKEND === 'cjob' ? new Jobs({ onChange, titleOf }) : new BuiltinJobs({
		dir, state, dataDir, units, makeDir: !JOBS_DIR, chat, home, projects, accounts, accountDirs, onChange, autostart: JOBS_CLOCK,
		push: (args, { failed } = {}) => notifier().external(args, { kind: failed ? 'failed' : 'done', why: 'job push', sw: 'JOBS_NOTIFY' }), link,
	});
	// scheduled claude runs that finished while build was down: file their chats under Archived (lib/job-chats.mjs); late, off the boot path
	setTimeout(() => catchUpJobChats(chat, { stateDir: state, accounts }).catch((e) => console.error('[jobs] chat catch-up', e.message)), 5000).unref();
	// failure pushes `build-job exec` could not hand over (build down or restarting): sent now, marked late (lib/job-exec.mjs catchUpPushes)
	setTimeout(() => catchUpPushes({ stateDir: state, push: (args) => notifier().external(args, { kind: 'failed', why: 'job push (late)', sw: 'JOBS_NOTIFY' }) })
		.then((n) => { if (n) console.log(`[jobs] sent ${n} failure push(es) that build was down for`); }, (e) => console.error('[jobs] push catch-up', e.message)), 8000).unref();
	console.log(`[jobs] backend: ${JOBS_BACKEND}${jobs.dir ? ` (${jobs.dir})` : ''}`);
	// needs_nas jobs only skip during a NAS outage when this probe exists: say so once at boot if it does not
	if (JOBS_BACKEND === 'builtin') {
		const probe = NAS_PROBE.startsWith('~/') ? path.join(home, NAS_PROBE.slice(2)) : NAS_PROBE;
		(probe ? fs.access(probe, constants.X_OK).then(() => null, () => `NAS_PROBE ${probe} is not executable`) : Promise.resolve('NAS_PROBE is not set'))
			.then((why) => { if (why) console.warn(`[jobs] ${why}: needs_nas jobs will run (and fail) while the NAS is down instead of skipping`); });
	}
	return { jobs, jobTimes: JOBS_BACKEND === 'cjob' ? cjobTimes : builtinTimes };
}
