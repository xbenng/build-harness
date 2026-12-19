#!/usr/bin/env node
/* build-agent: makes this computer a machine build can run chats on (docs/dev/remote-machines.md).

     build-agent pair --relay https://relay.example.com --key <pairing key> [--name NAME]
         Pairs with the build server that made the pairing key (build: Settings, Machines, Add a machine shows this whole line).
     build-agent run
         Stays connected to the relay and serves the build server (run it as a service; build-agent install does that).
     build-agent status
         Shows what this machine is paired with.
     build-agent service
         Runs `run` and starts it again whenever it exits with an error (an update exits 75), writing its output to agent.log in the
         state folder. The Windows scheduled task runs this: Task Scheduler only restarts a task that fails to start, not a program
         that exits. systemd and launchd restart `run` themselves.

   State: BUILD_AGENT_DIR, else ~/.config/build-agent (Linux), ~/Library/Application Support/build-agent (macOS),
   %APPDATA%\build-agent (Windows). Needs Node 24.7 or newer (ML-KEM and ML-DSA in node:crypto). */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { promises as fsp, openSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { configDir, pair, readState, AgentLoop, AGENT_VERSION } from './agent.mjs';
import { serve, resetProcs } from './handlers.mjs';
import { stopAll as stopDesks } from './desktop.mjs';
import { fingerprint } from '../app/lib/mesh/keys.mjs';

const log = (...a) => console.log(new Date().toISOString(), ...a);

function nodeOk() {
	const [maj, min] = process.versions.node.split('.').map(Number);
	return maj > 24 || (maj === 24 && min >= 7);
}

async function main(argv) {
	const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
	const dir = configDir();
	const cmd = argv[0];
	if (!nodeOk()) { console.error(`build-agent needs Node 24.7 or newer for post-quantum keys (this is ${process.versions.node})`); return 1; }
	if (cmd === 'pair') {
		const relay = opt('--relay'), key = opt('--key');
		if (!relay || !key) { console.error('usage: build-agent pair --relay <url> --key <pairing key> [--name NAME]'); return 2; }
		const old = await readState(dir); // a new key replaces it (re-adding a machine), but only once the new server has approved: pair() writes last
		if (old) console.log(`Now paired as "${old.name}" (${old.machine}) via ${old.relay}; this replaces that pairing once the new one is accepted.`);
		const st = await pair({
			dir, relay, pairingKey: key, ...(opt('--name') ? { name: opt('--name') } : {}),
			onWaiting: ({ fingerprint: fp }) => console.log(`Waiting for the build server to accept this machine (key ${fp})...`)
		});
		console.log(`Paired as "${st.name}" (${st.machine}) with the build server whose key is ${st.ownerFingerprint}.`);
		console.log('Start it with: build-agent run (the installers set it up to start at login).');
		return 0;
	}
	if (cmd === 'status') {
		const st = await readState(dir);
		if (!st) { console.log(`not paired (${dir})`); return 1; }
		console.log(`machine ${st.name} (${st.machine}), relay ${st.relay}, server key ${fingerprint(Buffer.from(st.owner, 'base64'))}, paired ${st.paired}`);
		return 0;
	}
	if (cmd === 'service') {
		const logFile = path.join(dir, 'agent.log');
		await fsp.mkdir(dir, { recursive: true });
		if ((await fsp.stat(logFile).catch(() => null))?.size > 5 << 20) await fsp.rename(logFile, logFile + '.1').catch(() => {}); // one old log kept
		for (;;) {
			const fd = openSync(logFile, 'a');
			const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run'], { stdio: ['ignore', fd, fd], windowsHide: true, env: { ...process.env, BUILD_AGENT_SUPERVISOR: String(process.pid) } });
			const code = await new Promise((r) => { child.once('exit', (c) => r(c ?? 1)); child.once('error', () => r(1)); });
			closeSync(fd);
			if (code === 0) return 0; // stopped on purpose (removed from its build server, or stopped)
			await new Promise((r) => setTimeout(r, code === 75 ? 500 : 5000)); // 75: updated, start the new code now
		}
	}
	if (cmd === 'run') {
		// under `service`: when the supervisor is gone (Stop-ScheduledTask ends only it), stop too, so a restarted task never runs two agents
		const sup = Number(process.env.BUILD_AGENT_SUPERVISOR || 0);
		if (sup) setInterval(() => { try { process.kill(sup, 0); } catch { log('the service supervisor is gone; stopping'); resetProcs(); process.exit(0); } }, 5000).unref();
		const loop = await AgentLoop.open(dir, { serve: (mux) => serve(mux, { dir, log: (l) => log(l) }) });
		loop.on('online', () => log('connected to the relay'));
		loop.on('offline', (why) => log(`relay connection lost: ${why}`));
		loop.on('link', () => log('build server connected'));
		loop.on('unlink', () => log('build server disconnected'));
		loop.on('log', (l) => log(l));
		const revoked = new Promise((r) => loop.once('revoked', (why) => { log(`stopping: ${why}`); r(0); })); // exit 0: every service setup (systemd on-failure, launchd SuccessfulExit=false, the task's restart-on-failure) leaves it stopped
		const stop = () => { log('stopping'); loop.stop(); resetProcs(); stopDesks(); setTimeout(() => process.exit(0), 300).unref(); };
		process.on('SIGTERM', stop); process.on('SIGINT', stop);
		log(`build-agent ${AGENT_VERSION} for ${loop.state.name} (${loop.state.machine}), relay ${loop.state.relay}`);
		loop.start();
		return revoked;
	}
	console.error('usage: build-agent pair --relay <url> --key <key> [--name N] | run | service | status');
	return 2;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2)).catch((e) => { console.error(`build-agent: ${e.message}`); return 1; });
