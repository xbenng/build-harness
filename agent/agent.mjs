// build-agent's core (docs/dev/remote-machines.md): pairing, and the connection loop that keeps this machine reachable from its build
// server through build-relay. The command line is build-agent.mjs; what the agent serves on a channel is handlers.mjs.
//
// State lives in one folder (configDir()): identity.json (this machine's ML-DSA-65 key, mode 600 / user-only ACL) and state.json
// (the relay, the owner's public key pinned at pairing, and the owner's certificate for this machine).
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import { ensureIdentity, parsePairingKey, pairMac, publicKeyOf, checkCert, fingerprint } from '../app/lib/mesh/keys.mjs';
import { login, nextText } from '../app/lib/mesh/relay-client.mjs';
import { respond } from '../app/lib/mesh/channel.mjs';
import { Mux } from '../app/lib/mesh/mux.mjs';

export const AGENT_VERSION = 1;
const fail = (message, code = 'EAGENT') => Object.assign(new Error(message), { code });

export function configDir(env = process.env, platform = process.platform, home = os.homedir()) {
	if (env.BUILD_AGENT_DIR) return path.resolve(env.BUILD_AGENT_DIR);
	if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'build-agent');
	if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'build-agent');
	return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'build-agent');
}
export const platformName = () => `${process.platform}-${process.arch}`;

async function writePrivate(file, text) {
	await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
	await fsp.writeFile(tmp, text, { mode: 0o600 });
	await fsp.rename(tmp, file);
}
export async function readState(dir) {
	try { return JSON.parse(await fsp.readFile(path.join(dir, 'state.json'), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

/* Pairs this machine: proves to the owner (through the relay) that it holds the one-time token from the pairing key, gets a
   certificate back, and checks both the owner's key (against the key id in the pairing key) and the certificate (for this key).
   Nothing the relay says is trusted on its own. Resolves the saved state. onWaiting() runs once the owner has the request. */
export async function pair({ dir, relay, pairingKey, name = os.hostname(), platform = platformName(), onWaiting, timeoutMs = 10 * 60_000 }) {
	const p = parsePairingKey(pairingKey);
	const identity = await ensureIdentity(path.join(dir, 'identity.json'));
	const key = identity.pub.toString('base64');
	const { ws } = await login(relay, 'pair', identity, 'pair', { t: 'pair', tag: p.tag, key, name, platform, mac: pairMac(p.token, { key, name, platform }) });
	try {
		const first = await nextText(ws, 30_000, { want: ['waiting', 'cert'] });
		if (first.t === 'waiting') onWaiting?.({ fingerprint: identity.fingerprint });
		const got = first.t === 'cert' ? first : await nextText(ws, timeoutMs, { want: ['cert'] });
		const owner = publicKeyOf(got.owner);
		if (owner.id !== p.owner) throw fail('the answer came from a different build server than the pairing key names (is the relay tampering?)');
		const c = checkCert(got.cert, owner.der);
		if (c.keyId !== identity.id) throw fail('the certificate is for a different key');
		const state = { v: 1, relay: String(relay), owner: owner.der.toString('base64'), cert: got.cert, machine: c.machine, name: c.name, paired: new Date().toISOString() };
		await writePrivate(path.join(dir, 'state.json'), JSON.stringify(state, null, '\t') + '\n');
		return { ...state, ownerFingerprint: fingerprint(owner.der), fingerprint: identity.fingerprint };
	} finally { ws.close('done'); }
}

/* Keeps this machine connected. Each link the relay announces gets a fresh end-to-end handshake and a Mux; serve(mux) registers
   what this agent offers on it (handlers.mjs). Reconnects with backoff (1 s doubling to 30 s, jittered) after any failure, and
   stops only on stop() or when the relay says the machine was removed (event 'revoked'). Events: 'online', 'offline' (why),
   'link' (mux), 'unlink', 'revoked' (why), 'log' (line). */
export class AgentLoop extends EventEmitter {
	constructor({ dir, state, identity, serve, minBackoffMs = 1000, maxBackoffMs = 30_000 }) {
		super();
		this.dir = dir; this.state = state; this.identity = identity; this.serve = serve;
		this.min = minBackoffMs; this.max = maxBackoffMs; this.backoff = minBackoffMs;
		this.stopped = false; this.ws = null; this.sub = null; this.mux = null;
	}
	static async open(dir, opts = {}) {
		const state = await readState(dir);
		if (!state?.cert) throw fail(`this machine is not paired yet (run: build-agent pair --relay <url> --key <pairing key>)`, 'ENOTPAIRED');
		const identity = await ensureIdentity(path.join(dir, 'identity.json'));
		return new AgentLoop({ dir, state, identity, ...opts });
	}
	start() { void this._loop(); return this; }
	stop() { this.stopped = true; this.ws?.close('stopping'); clearTimeout(this._sleep); this._wake?.(); }

	async _loop() {
		while (!this.stopped) {
			try {
				await this._session();
				this.backoff = this.min;
			} catch (e) {
				if (/removed from its build server/.test(e.message)) { this.stopped = true; this.emit('revoked', e.message); return; }
				this.emit('log', `relay: ${e.message}`);
			}
			if (this.stopped) return;
			const wait = Math.round(this.backoff * (0.75 + Math.random() * 0.5));
			this.backoff = Math.min(this.max, this.backoff * 2);
			await new Promise((r) => { this._wake = r; this._sleep = setTimeout(r, wait); }); // not unref'd: with the relay away it is all that keeps the agent alive (it used to exit 13)
		}
	}

	// one relay connection, until it closes
	async _session() {
		const { ws } = await login(this.state.relay, 'agent', this.identity, 'agent', { t: 'auth', cert: this.state.cert }, { ok: ['ok'] });
		this.ws = ws;
		this.backoff = this.min;
		this.emit('online');
		await new Promise((resolve, reject) => {
			ws.on('message', (buf, text) => {
				if (!text) { this.sub?.emit('message', buf); return; }
				let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
				if (m.t === 'link') this._link(m.gen);
				else if (m.t === 'unlink') this._unlink('the build server left');
				else if (m.t === 'error') reject(fail(m.error || 'relay error'));
			});
			ws.once('close', (why) => { this._unlink(`relay connection closed: ${why}`); this.emit('offline', why); resolve(); });
		});
		this.ws = null;
	}

	_link(gen) {
		this._unlink('replaced by a new link');
		const ws = this.ws;
		const sub = Object.assign(new EventEmitter(), {
			closed: false,
			send: (buf) => { if (!sub.closed) ws.send(buf); },
			close: (why) => { if (sub.closed) return; sub.closed = true; sub.emit('close', why); }
		});
		this.sub = sub;
		ws.send(JSON.stringify({ t: 'linked', gen }));
		respond(sub, { identity: this.identity, cert: this.state.cert, owner: Buffer.from(this.state.owner, 'base64') }).then((ch) => {
			if (sub.closed) return ch.close('link ended');
			const mux = new Mux(ch, 'agent');
			this.mux = mux;
			try { this.serve?.(mux, this); } catch (e) { this.emit('log', `serve: ${e.message}`); }
			mux.once('close', () => { if (this.mux === mux) this.mux = null; this.emit('unlink'); });
			this.emit('link', mux);
		}, (e) => this.emit('log', `link refused: ${e.message}`));
	}
	_unlink(why) { const s = this.sub; this.sub = null; s?.close(why); }
}
