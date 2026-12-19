// Keeping paired machines' agents on this server's code (docs/dev/remote-machines.md, "Updating agents"). When a machine connects,
// build compares the agent's bundle id (agent info) with its own copy of the agent's files (agent/FILES beside app/, in the image too);
// a different one gets build's files over the end-to-end channel (agent.update), and the agent swaps them in and restarts. Build can
// already run anything on a paired machine, so sending code adds no power. A machine running a chat answers busy: asked again later.
// An agent too old to say its bundle id is left alone (it needs one manual update). MESH_AGENT_UPDATE=0 turns this off.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RETRY_MS = 5 * 60_000, FIRST_RETRY_MS = 30_000; // the first busy is often build's own `claude auth status` check right after the link
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export class AgentUpdater {
	// remotes(): RemoteMachines; root: the folder holding agent/ (tests); log: console.log by default
	constructor({ remotes, root = ROOT, retryMs = RETRY_MS, log = (l) => console.log(`[machines] ${l}`) }) {
		this.remotes = remotes; this.root = root; this.retryMs = retryMs; this.log = log;
		this.own = null; this.timers = new Map(); this.tries = new Map(); this.state = new Map(); // id -> 'current' | 'updating' | 'busy' | 'old agent' | error text
	}
	async bundle() {
		if (!this.own) this.own = import('../../agent/bundle-id.mjs').then((b) => b.readBundle(this.root)).catch(() => null); // an image without agent/: off
		return this.own;
	}
	// a machine connected (or a retry): bring its agent to this server's code
	async onLink(id) {
		clearTimeout(this.timers.get(id)); this.timers.delete(id);
		const m = this.remotes()?.get(id); if (!m?.online) return;
		const own = await this.bundle(); if (!own) return;
		const info = await m.call('info', {}).catch(() => null); if (!info) return;
		if (!info.bundle) { this.state.set(id, 'old agent'); return; }
		if (info.bundle === own.id) { this.state.set(id, 'current'); this.tries.delete(id); return; }
		this.state.set(id, 'updating');
		const r = await m.call('agent.update', { id: own.id, files: own.files.map((f) => ({ path: f.path, data: f.data.toString('base64') })) }).catch((e) => ({ error: e.message }));
		if (r?.ok) { this.log(`updating the agent on ${m.label} (${info.bundle} -> ${own.id})`); return; } // it restarts and connects again: checked then
		this.state.set(id, r?.busy ? 'busy' : `could not update: ${r?.error || 'no answer'}`);
		if (!r?.busy) this.log(`could not update the agent on ${m.label}: ${r?.error || 'no answer'}`);
		const n = (this.tries.get(id) || 0) + 1; this.tries.set(id, n);
		const t = setTimeout(() => void this.onLink(id), n === 1 && r?.busy ? Math.min(FIRST_RETRY_MS, this.retryMs) : this.retryMs); t.unref?.(); this.timers.set(id, t);
	}
	stop() { for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
}
