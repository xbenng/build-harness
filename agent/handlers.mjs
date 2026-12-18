// What build-agent serves on a channel from its build server (docs/dev/remote-machines.md, "Inside the channel: streams").
// Milestone 1: who this machine is. Later milestones add claude processes, file operations, terminals and the buildctl bridge here.
import os from 'node:os';
import { AGENT_VERSION } from './agent.mjs';

export function info() {
	return {
		agent: AGENT_VERSION, node: process.versions.node, platform: process.platform, arch: process.arch,
		hostname: os.hostname(), home: os.homedir(), sep: process.platform === 'win32' ? '\\' : '/'
	};
}

export function serve(mux) {
	mux.handle('info', () => info());
	mux.handle('ping', (p) => ({ pong: p?.n ?? null, at: Date.now() }));
}
