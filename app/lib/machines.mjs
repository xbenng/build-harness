// Remote machines, the build server's side (docs/dev/remote-machines.md): this server's identity, the list of paired machines,
// pairing, presence and the end-to-end channel to each machine through build-relay (MESH_RELAY). Owner of MESH_DIR/identity.json
// and MESH_DIR/machines.json (one writer: this module, writes chained, temp file renamed into place).
//
// Online means the relay has the machine's agent AND it answers. An agent can be connected and answer nothing that touches a file: macOS
// holds a read of Desktop or Documents until its permission prompt is answered, and four held reads are all of Node's file threads
// (2026-12-19, 20 minutes of "timed out" on a machine shown as online). So a call with no answer for a while (RemoteMachine.call) has
// the machine checked: see suspect(). Nothing runs for a machine that answers.
//
// Events: 'presence' ({ id, online }), 'paired' (machine), 'renamed' ({ id, name }), 'removed' (id), 'relay' ({ connected, error }).
import crypto from 'node:crypto';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import { loadState } from './store.mjs';
import { ensureIdentity, newPairing, checkPairMac, issueCert, checkCert, publicKeyOf, fingerprint } from './mesh/keys.mjs';
import { login, nextText } from './mesh/relay-client.mjs';
import { initiate } from './mesh/channel.mjs';
import { Mux } from './mesh/mux.mjs';

export const PAIRING_MS = 15 * 60_000;
const fail = (status, message, code = 'EMACHINE') => Object.assign(new Error(message), { status, code });
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'machine';

// A name chosen in build: safe inside single quotes in both bash and PowerShell, so the commands need no escaping.
export const MACHINE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/;
const q = (v) => { if (/['\r\n]/.test(v)) throw fail(500, `cannot quote ${JSON.stringify(v)} for a shell`); return `'${v}'`; };
// The commands Add a machine shows: pair (an agent already installed), and with the agent's SHA-256 a one-line download + check +
// install + start for Linux/macOS and for Windows (Node LTS through winget first if none is found). The download comes from this
// server through the relay (GET <relay>/v1/agent.tar.gz?t=<tag>, valid while the pairing key is), the same code agents update to;
// each command checks its SHA-256 before unpacking, in a fresh temp folder.
export function pairCommands({ relay, key, name = '', tag = '', sha = '' }) {
	const pair = `build-agent pair --relay ${q(relay)} --key ${q(key)}${name ? ` --name ${q(name)}` : ''}`;
	if (!sha || !tag) return { pair, unix: '', windows: '' };
	if (!/^[0-9a-f]{64}$/.test(sha) || !/^[0-9a-f]{32}$/.test(tag)) throw fail(500, 'bad agent checksum or pairing tag');
	const url = `${relay}/v1/agent.tar.gz?t=${tag}`;
	const unix = `(cd "$(mktemp -d)" && curl -fsSL ${q(url)} -o build-agent.tar.gz && { [ "$( (sha256sum build-agent.tar.gz 2>/dev/null || shasum -a 256 build-agent.tar.gz) | cut -d' ' -f1)" = ${q(sha)} ] || { echo 'build-agent: the download does not match its checksum; not installing' >&2; false; }; } && tar -xzf build-agent.tar.gz && ./build-agent/agent/install.sh --relay ${q(relay)} --key ${q(key)}${name ? ` --name ${q(name)}` : ''})`;
	const windows = [
		`if (-not ((Get-Command node -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\\nodejs\\node.exe"))) { winget install --id OpenJS.NodeJS.LTS --exact --silent --accept-source-agreements --accept-package-agreements }`,
		`$d = Join-Path $env:TEMP ('build-agent-' + [guid]::NewGuid()); New-Item -ItemType Directory $d | Out-Null`,
		`$ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest ${q(url)} -OutFile "$d\\build-agent.tar.gz"`,
		`if ((Get-FileHash "$d\\build-agent.tar.gz" -Algorithm SHA256).Hash -ne ${q(sha.toUpperCase())}) { Remove-Item -Recurse -Force $d; throw 'build-agent: the download does not match its checksum; not installing' }`,
		`tar -xzf "$d\\build-agent.tar.gz" -C $d`,
		`powershell -NoProfile -ExecutionPolicy Bypass -File "$d\\build-agent\\agent\\install.ps1" -Relay ${q(relay)} -Key ${q(key)}${name ? ` -Name ${q(name)}` : ''}`,
		`Remove-Item -Recurse -Force $d`,
	].join('; ');
	return { pair, unix, windows };
}

export class Machines extends EventEmitter {
	constructor({ relay, dir, download = async () => null, minBackoffMs = 1000, maxBackoffMs = 30_000, checkMs = 10_000, recheckMs = 30_000, now = Date.now }) {
		super();
		this.relay = relay || ''; this.download = download; this.dir = dir; this.now = now; // download(): { gz, sha } of the agent (lib/agent-update.mjs)
		this.min = minBackoffMs; this.max = maxBackoffMs;
		this.identity = null; this.machines = new Map(); this.revoked = new Set(); this.unsent = new Set();
		this.checkMs = checkMs; this.recheckMs = recheckMs; this.deaf = new Map(); this.checking = new Set(); // deaf: id -> its recheck timer
		this.online = new Set(); this.pairings = new Map(); this.links = new Map();
		this.control = null; this.calls = new Map(); this.stopped = false; this.relayError = '';
		this._write = Promise.resolve();
	}
	get enabled() { return Boolean(this.relay); }

	async start() {
		this.identity = await ensureIdentity(path.join(this.dir, 'identity.json'));
		const st = await loadState(path.join(this.dir, 'machines.json'), () => ({})), d = st.data; this.readOnly = !st.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		for (const m of Array.isArray(d.machines) ? d.machines : []) if (m?.id) this.machines.set(m.id, m);
		for (const id of Array.isArray(d.revoked) ? d.revoked : []) this.revoked.add(id);
		for (const id of Array.isArray(d.unsent) ? d.unsent : []) this.unsent.add(id);
		if (this.enabled) void this._controlLoop();
		return this;
	}
	stop() { this.stopped = true; for (const id of [...this.deaf.keys()]) this._hears(id); this.control?.close('stopping'); for (const l of this.links.values()) l.then((m) => m.close('stopping'), () => {}); clearTimeout(this._sleep); this._wake?.(); }

	_save() {
		if (this.readOnly) return this._write;
		const body = JSON.stringify({ v: 1, machines: [...this.machines.values()], revoked: [...this.revoked], unsent: [...this.unsent] }, null, '\t') + '\n';
		this._write = this._write.then(async () => {
			await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
			const f = path.join(this.dir, 'machines.json'), tmp = `${f}.${process.pid}.tmp`;
			await fsp.writeFile(tmp, body, { mode: 0o600 });
			await fsp.rename(tmp, f);
		}).catch((e) => console.error('[machines] could not save:', e.message));
		return this._write;
	}

	/* ---------- what the page shows ---------- */
	info() {
		const pub = this.identity?.pub.toString('base64') || '';
		return { enabled: this.enabled, relay: this.relay, connected: Boolean(this.control), error: this.relayError || null, key: pub, fingerprint: this.identity?.fingerprint || '', addOwner: pub ? `build-relay add-owner ${pub}` : '' };
	}
	list() {
		return [...this.machines.values()].map((m) => ({ id: m.id, name: m.name, platform: m.platform, paired: m.paired, fingerprint: fingerprint(Buffer.from(m.key, 'base64')), online: this.online.has(m.id) }));
	}
	get(id) { return this.machines.get(id) || null; }

	/* ---------- pairing ---------- */
	// A one-time pairing key for one machine. The person runs the returned command on that machine; the rest is automatic.
	// name: what build calls it (optional; else the agent's own --name or its host name).
	// replace: the id of a machine already paired, chosen in the page (issue #38): the agent that pairs with this key takes that id over
	// (a reinstall), with a new key, so its chats, jobs and projects stay with it; the old key stops working at once.
	async startPairing({ ttlMs = PAIRING_MS, name = '', replace = '' } = {}) {
		if (!this.enabled) throw fail(409, 'remote machines are off (set MESH_RELAY)');
		name = String(name || '').trim(); replace = String(replace || '');
		if (replace && !this.machines.has(replace)) throw fail(404, 'no such machine to pair again');
		if (replace && !name) name = this.machines.get(replace).name;
		if (name && !MACHINE_NAME.test(name)) throw fail(400, 'a machine name is up to 64 letters, digits, spaces and . _ ( ) -');
		const p = newPairing(this.identity);
		const until = this.now() + ttlMs;
		this.pairings.set(p.tag, { token: p.token, until, name, replace });
		for (const [tag, x] of this.pairings) if (x.until < this.now()) this.pairings.delete(tag);
		await this._call({ t: 'expect', tag: p.tag, ttlMs });
		const dl = await this.download().catch(() => null); // the install commands fetch it through the relay and check this SHA-256
		const commands = pairCommands({ relay: this.relay, key: p.key, name, tag: p.tag, sha: dl?.sha || '' });
		return { key: p.key, tag: p.tag, name, ...(replace ? { replace } : {}), expires: new Date(until).toISOString(), command: commands.pair, commands };
	}
	cancelPairing(tag) { this.pairings.delete(tag); }

	async _onPair({ pair, tag, req }) {
		const p = this.pairings.get(tag);
		const refuse = (error) => this._send({ t: 'reject', pair, error });
		if (!p || p.until < this.now()) return refuse('this pairing key expired; make a new one in build');
		if (!checkPairMac(p.token, req)) return refuse('the machine could not prove it holds the pairing key');
		this.pairings.delete(tag);
		let key;
		try { key = publicKeyOf(req.key); } catch { return refuse('bad machine key'); }
		const name = p.name || String(req.name || '').trim().slice(0, 64) || 'machine'; // the name chosen in build wins
		let id = p.replace && this.machines.has(p.replace) ? p.replace : null; // paired again as that machine: its id, a new key
		if (id) { this.online.delete(id); const l = this.links.get(id); this.links.delete(id); l?.then((mx) => mx.close('paired again with a new key'), () => {}); }
		else do id = `${slug(name)}-${crypto.randomBytes(3).toString('hex')}`; while (this.machines.has(id) || this.revoked.has(id));
		const m = { id, name, platform: String(req.platform || ''), key: key.der.toString('base64'), paired: new Date(this.now()).toISOString() };
		const cert = issueCert(this.identity, { machine: id, name, platform: m.platform, key: key.der });
		this.machines.set(id, m);
		await this._save();
		this._send({ t: 'approve', pair, cert });
		this.emit('paired', { id, name, platform: m.platform, again: p.replace === id });
	}

	// Forgets a machine: its certificate is refused here at once, and the relay is told to refuse it too (now, or when it is back).
	// what build calls a machine (issue #43): no pairing again; its chats and settings keep its id
	async rename(id, name) {
		const m = this.machines.get(id); if (!m) throw fail(404, 'no such machine');
		name = String(name || '').trim();
		if (!MACHINE_NAME.test(name)) throw fail(400, 'a machine name is up to 64 letters, digits, spaces and . _ ( ) -');
		m.name = name; await this._save(); this.emit('renamed', { id, name });
		return { id, name };
	}
	async remove(id) {
		if (!this.machines.has(id)) throw fail(404, 'no such machine');
		this.machines.delete(id); this.revoked.add(id); this.unsent.add(id); this.online.delete(id); this._hears(id);
		const l = this.links.get(id); this.links.delete(id); l?.then((m) => m.close('machine removed'), () => {});
		await this._save();
		await this._flushRevokes();
		this.emit('removed', id);
	}
	async _flushRevokes() {
		if (!this.control) return;
		for (const id of [...this.unsent]) {
			try { await this._call({ t: 'revoke', machine: id }); this.unsent.delete(id); } catch { return; }
		}
		await this._save();
	}

	/* ---------- the relay control connection ---------- */
	_send(m) { try { this.control?.send(JSON.stringify(m)); } catch {} }
	_call(m, timeoutMs = 15_000) {
		if (!this.control) return Promise.reject(fail(503, `not connected to the relay${this.relayError ? ` (${this.relayError})` : ''}`, 'ERELAYDOWN'));
		const id = crypto.randomBytes(6).toString('hex');
		return new Promise((resolve, reject) => {
			const t = setTimeout(() => { this.calls.delete(id); reject(fail(504, 'the relay did not answer', 'ETIMEDOUT')); }, timeoutMs); t.unref?.();
			this.calls.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
			this._send({ ...m, id });
		});
	}
	async _controlLoop() {
		let backoff = this.min;
		while (!this.stopped) {
			try {
				const { ws, reply } = await login(this.relay, 'control', this.identity, 'server', { t: 'auth', key: this.identity.pub.toString('base64') }, { ok: ['ready'] });
				backoff = this.min; this.control = ws; this.relayError = '';
				for (const id of [...this.deaf.keys()]) this._hears(id); // a new look at every machine
				this.online = new Set((reply.online || []).filter((id) => this.machines.has(id)));
				this.emit('relay', { connected: true });
				for (const id of this.machines.keys()) this.emit('presence', { id, online: this.online.has(id) });
				void this._flushRevokes();
				await new Promise((resolve) => {
					ws.on('message', (buf, text) => {
						if (!text) return;
						let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
						if (m.id && this.calls.has(m.id)) { const c = this.calls.get(m.id); this.calls.delete(m.id); return m.t === 'error' ? c.reject(fail(502, m.error || 'relay error')) : c.resolve(m); }
						if (m.t === 'presence' && this.machines.has(m.machine)) {
							this._hears(m.machine); // it connected anew, or left: what was known of it is out of date
							if (m.online) this.online.add(m.machine); else this.online.delete(m.machine);
							this.emit('presence', { id: m.machine, online: Boolean(m.online) });
						} else if (m.t === 'pair') void this._onPair(m).catch((e) => console.error('[machines] pairing failed:', e.message));
						else if (m.t === 'bundle') void this.download().then((d) => this._send(d ? { t: 'bundle', req: m.req, data: d.gz.toString('base64') } : { t: 'bundle', req: m.req, error: 'this build server does not have the agent\'s files' }), (e) => this._send({ t: 'bundle', req: m.req, error: e.message })); // a machine being added downloads the agent through the relay
					});
					ws.once('close', (why) => { this.relayError = String(why || ''); resolve(); });
				});
			} catch (e) { this.relayError = e.message; }
			this.control = null;
			for (const c of this.calls.values()) c.reject(fail(503, 'the relay connection closed', 'ERELAYDOWN'));
			this.calls.clear();
			const was = this.online; this.online = new Set();
			for (const id of was) this.emit('presence', { id, online: false });
			this.emit('relay', { connected: false, error: this.relayError });
			if (this.stopped) return;
			const wait = Math.round(backoff * (0.75 + Math.random() * 0.5)); backoff = Math.min(this.max, backoff * 2);
			await new Promise((r) => { this._wake = r; this._sleep = setTimeout(r, wait); this._sleep.unref?.(); });
		}
	}

	/* ---------- connected, but answering? ---------- */
	_hears(id) { clearTimeout(this.deaf.get(id)); return this.deaf.delete(id); }
	// One check: a call that has to read the disk there (cwd.check, in every agent so far). 'ok'; 'held': the agent answers, its file reads do
	// not; 'dead': nothing comes back, so the link itself is closed and the next call makes a fresh one.
	async _check(id) {
		const timeoutMs = this.checkMs; let mux = null, t;
		try {
			mux = await Promise.race([this.connect(id), new Promise((_, no) => { t = setTimeout(() => no(new Error('no link')), timeoutMs); t.unref?.(); })]).finally(() => clearTimeout(t));
			await mux.call('cwd.check', { path: '/' }, { timeoutMs }); return 'ok';
		} catch { if (!mux) return 'dead'; }
		if (await mux.call('ping', {}, { timeoutMs }).then(() => true, () => false)) return 'held'; // its running chats go on over this link
		mux.close('the machine stopped answering'); return 'dead';
	}
	// A call to machine `id` got no answer for a while. Two failed checks in a row: offline, checked again every recheckMs until it answers.
	async suspect(id) {
		if (!this.online.has(id) || this.checking.has(id) || this.stopped) return;
		this.checking.add(id);
		try {
			if (await this._check(id) === 'ok') return;
			const how = await this._check(id); if (how === 'ok' || !this.online.has(id) || this.stopped) return;
			console.error(`[machines] ${id} is connected but ${how === 'held' ? 'its file reads do not answer (on a Mac: a permission prompt may be waiting on its screen)' : 'does not answer; its link is made again'}: shown as offline until it does`);
			this.online.delete(id); this._again(id); this.emit('presence', { id, online: false });
		} finally { this.checking.delete(id); }
	}
	_again(id) {
		const t = setTimeout(async () => {
			const how = await this._check(id); if (this.deaf.get(id) !== t) return; // it reconnected, left or was removed meanwhile
			if (how !== 'ok') return this._again(id);
			this._hears(id); this.online.add(id); console.log(`[machines] ${id} answers again`); this.emit('presence', { id, online: true });
		}, this.recheckMs); t.unref?.(); this.deaf.set(id, t);
	}

	/* ---------- the channel to one machine ---------- */
	// Resolves a Mux to machine `id` (shared by every caller until it closes; the next call makes a new one).
	connect(id) {
		if (!this.machines.has(id)) return Promise.reject(fail(404, 'no such machine'));
		let p = this.links.get(id);
		if (!p) {
			p = this._link(id);
			this.links.set(id, p);
			p.then((mux) => mux.once('close', () => { if (this.links.get(id) === p) this.links.delete(id); }), () => { if (this.links.get(id) === p) this.links.delete(id); });
		}
		return p;
	}
	async _link(id) {
		if (!this.enabled) throw fail(409, 'remote machines are off (set MESH_RELAY)');
		const { ws } = await login(this.relay, 'link', this.identity, 'server', { t: 'auth', key: this.identity.pub.toString('base64'), machine: id }).catch((e) => { throw fail(503, e.message, 'EMACHINEOFFLINE'); });
		try { await nextText(ws, 15_000, { want: ['linked'] }); } catch (e) { ws.close('no link'); throw fail(503, e.message, 'EMACHINEOFFLINE'); }
		const link = Object.assign(new EventEmitter(), { send: (b) => ws.send(b), close: (why) => ws.close(why) });
		ws.on('message', (buf, text) => { if (!text) link.emit('message', buf); });
		ws.once('close', (why) => link.emit('close', why));
		const ch = await initiate(link, {
			identity: this.identity,
			accept: async (cert) => {
				const c = checkCert(cert, this.identity.pub);
				const m = this.machines.get(c.machine);
				if (c.machine !== id || !m || this.revoked.has(c.machine)) throw fail(403, 'this machine is not (or no longer) paired');
				if (publicKeyOf(m.key).id !== c.keyId) throw fail(403, 'the machine key does not match the one paired');
				return { keyDer: c.keyDer, machine: c.machine, name: m.name };
			}
		});
		const mux = new Mux(ch, 'server');
		this.onMux?.(mux, id); // what build serves to the machine on this channel (lib/machines-wire.mjs: build's control tools)
		return mux;
	}
}
