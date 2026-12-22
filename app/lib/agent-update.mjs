// Keeping paired machines' agents on this server's code (docs/dev/remote-machines.md, "Updating agents"). When a machine connects,
// build compares the agent's bundle id (agent info) with its own copy of the agent's files (agent/FILES beside app/, in the image too);
// a different one gets build's files over the end-to-end channel (agent.update), and the agent swaps them in and restarts. Build can
// already run anything on a paired machine, so sending code adds no power. A machine running a chat answers busy: asked again later.
// An agent too old to say its bundle id is left alone (it needs one manual update). MESH_AGENT_UPDATE=0 turns this off.
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
const gzip = promisify(zlib.gzip);
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RETRY_MS = 5 * 60_000, FIRST_RETRY_MS = 30_000; // the first busy is often build's own `claude auth status` check right after the link
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export class AgentUpdater {
	// remotes(): RemoteMachines; root: the folder holding agent/ (tests); log: console.log by default
	constructor({ remotes, root = ROOT, retryMs = RETRY_MS, log = (l) => console.log(`[machines] ${l}`) }) {
		this.remotes = remotes; this.root = root; this.retryMs = retryMs; this.log = log;
		this.own = null; this.timers = new Map(); this.tries = new Map(); this.state = new Map(); // id -> 'current' | 'updating' | 'busy' | 'old agent' | error text
		this.ran = new Map(); // id -> the bundle id its agent said it runs (Settings → Machines, issue #43)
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
		this.ran.set(id, info.bundle || null);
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
	// for the Machines page: { runs, latest, state, text } (null: never asked, e.g. offline since build started)
	async status(id) {
		const state = this.state.get(id); if (!state) return null;
		const runs = this.ran.get(id) || null, latest = (await this.bundle())?.id || null, short = (x) => (x ? String(x).slice(0, 7) : '');
		const text = state === 'current' ? `agent ${short(runs)}, up to date` : state === 'updating' ? `agent ${short(runs)}, updating to ${short(latest)}`
			: state === 'busy' ? `agent ${short(runs)}: an update to ${short(latest)} waits until no chat runs there` : state === 'old agent' ? 'an agent too old to update itself: install it again there (Add a machine shows the command)'
			: `agent ${short(runs)}: ${state}`;
		return { runs, latest, state, text };
	}
	stop() { for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
}

/* The install download (Add a machine's one-line command fetches it through the relay: GET /v1/agent.tar.gz): the same files an update
   sends, plus LICENSE, under build-agent/, as a .tar.gz made here. Byte-for-byte the same every time (fixed times and owners), so the
   command can carry its SHA-256 and check it before unpacking: the relay is not trusted with what runs on a new machine. */
function tarHeader(name, size, mode) {
	const b = Buffer.alloc(512), put = (s, at, len) => b.write(s, at, len, 'utf8'), oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
	if (Buffer.byteLength(name) > 100) throw new Error(`path too long for tar: ${name}`);
	put(name, 0, 100); put(oct(mode, 8), 100, 8); put(oct(0, 8), 108, 8); put(oct(0, 8), 116, 8); put(oct(size, 12), 124, 12); put(oct(0, 12), 136, 12);
	put('        ', 148, 8); put('0', 156, 1); put('ustar\0', 257, 6); put('00', 263, 2);
	let sum = 0; for (const x of b) sum += x; put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
	return b;
}
export async function tarGz(files) {
	const parts = [];
	for (const f of files) { parts.push(tarHeader(f.path, f.data.length, /\.sh$|^tools\/build-progress$/.test(f.path) ? 0o755 : 0o644), f.data, Buffer.alloc((512 - (f.data.length % 512)) % 512)); } // executable as agent/bundle-id.mjs EXEC
	parts.push(Buffer.alloc(1024));
	return gzip(Buffer.concat(parts), { level: 9 }); // gzip from zlib: no name, mtime 0
}
let dl = null;
// { gz, sha } for the agent of this server's code, or null when its files are not here (an image without agent/)
export async function agentDownload(root = ROOT) {
	if (!dl) dl = (async () => {
		const { readBundle } = await import('../../agent/bundle-id.mjs');
		const b = await readBundle(root); if (!b) return null;
		const license = await fsp.readFile(path.join(root, 'LICENSE')).catch(() => null);
		const gz = await tarGz([...b.files, ...(license ? [{ path: 'LICENSE', data: license }] : [])].map((f) => ({ path: `build-agent/${f.path}`, data: f.data })));
		return { gz, sha: crypto.createHash('sha256').update(gz).digest('hex') };
	})().catch(() => null);
	return dl;
}
