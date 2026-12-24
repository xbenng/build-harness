// "Open in VS Code" for a folder or file on a paired machine (docs/dev/remote-machines.md, "VS Code"). Two ways, chosen per machine in
// Settings, Machines: the machine's own VS Code tunnel (found by its agent, agent/code.mjs, or a name typed here) or an ssh host that the
// computer showing the page can reach. Kept in <MESH_DIR>/code.json: { <machine>: { use, ssh, tunnel } }.
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { loadStateSync } from './store.mjs';

export const USES = ['auto', 'tunnel', 'ssh', 'off'];
const TUNNEL = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/, SSH = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/;
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const FRESH = 60_000;
// build's own computer as a "machine" with id `local` (issue #49): the same VS Code calls, answered here by agent/code.mjs
const HERE = { label: 'this server', platform: process.platform, online: true, local: true,
	async call(method, params) {
		const C = await import('../../agent/code.mjs'), f = { 'code.status': C.status, 'code.tunnel': C.tunnel, 'code.login': C.login, 'code.install': C.install }[method];
		if (!f) throw Object.assign(new Error(`no method ${method}`), { code: 'ENOMETHOD' });
		return f(params || {});
	} };
let onLocalName = () => {}; // site.mjs: the page's tunnel name when VSCODE_TUNNEL is not set
export const watchLocalName = (fn) => { onLocalName = fn; HERE.call('code.status').then((s) => onLocalName(s?.name || null), () => {}); }; // and look once now

export class MachineCode {
	constructor({ dir, remotes, now = Date.now }) {
		this.file = path.join(dir, 'code.json'); this.remotes = remotes; this.now = now; this.seen = new Map(); this.writing = Promise.resolve();
		const r = loadStateSync(this.file, () => ({})); this.d = r.data; this.readOnly = !r.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
	}
	machine(id) { if (id === 'local') return HERE; const m = this.remotes()?.get(id); if (!m) throw Object.assign(new Error('no such machine'), { status: 404 }); return m; }
	set(id, { use = 'auto', ssh = '', tunnel = '' } = {}) {
		this.machine(id); ssh = String(ssh || '').trim(); tunnel = String(tunnel || '').trim();
		if (!USES.includes(use)) throw bad(`use: ${USES.join(', ')}`);
		if (ssh && !SSH.test(ssh)) throw bad('The SSH host is a name from your SSH settings, or user@host.');
		if (tunnel && !TUNNEL.test(tunnel)) throw bad('A tunnel name is up to 20 letters, digits and hyphens.');
		if (use === 'ssh' && !ssh) throw bad('Type the SSH host first.');
		this.d[id] = { use, ssh, tunnel };
		const text = JSON.stringify(this.d, null, 1), tmp = `${this.file}.${process.pid}.tmp`;
		if (this.readOnly) return this.writing;
		return (this.writing = this.writing.catch(() => {}).then(async () => { await fsp.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 }); await fsp.writeFile(tmp, text, { mode: 0o600 }); await fsp.rename(tmp, this.file); }));
	}
	// what the machine's agent finds; the last answer for a minute, and while it is offline. old: an agent from before this
	async found(id, fresh = false) {
		const m = this.machine(id), was = this.seen.get(id);
		if (!m.online || (was && !fresh && this.now() - was.at < FRESH)) return was?.s || null;
		try { const s = await m.call('code.status', {}, { timeoutMs: 45_000 }); this.seen.set(id, { at: this.now(), s }); if (id === 'local') onLocalName(s?.name || null); return s; }
		catch (e) { return e.code === 'ENOMETHOD' || /^no method /.test(e.message) ? { old: true } : was?.s || null; }
	}
	async view(id, { fresh = false } = {}) {
		const m = this.machine(id), set = { use: 'auto', ssh: '', tunnel: '', ...this.d[id] }, found = set.use === 'off' && !fresh ? null : await this.found(id, fresh);
		return { id, name: m.label, platform: m.platform, online: m.online, ...(m.local ? { local: true } : {}), ...set, found, target: target(set, found) };
	}
	ask(id, method, params, timeoutMs) {
		const m = this.machine(id); if (!m.online) throw Object.assign(new Error(`${m.label} is offline.`), { status: 409 });
		return m.call(method, params, { timeoutMs }).catch((e) => { throw Object.assign(new Error(e.message), { status: e.status || 409 }); });
	}
	// signing the tunnel in: start -> { url, code }, state -> { waiting, error }, cancel
	login(id, action, provider) { return this.ask(id, 'code.login', { action, ...(provider ? { provider } : {}) }, 60_000); }
	async act(id, action, name = '') {
		const s = action === 'install' ? await this.ask(id, 'code.install', {}, 200_000) : await this.ask(id, 'code.tunnel', { action, ...(name ? { name } : {}) }, 150_000);
		this.seen.set(id, { at: this.now(), s }); if (id === 'local') onLocalName(s?.name || null); return this.view(id);
	}
}
// where a click goes: { kind: 'tunnel'|'ssh', host, state? } or null. Automatic: the machine's tunnel when it has one, else its ssh host
export function target({ use, ssh, tunnel }, found) {
	const name = tunnel || found?.name, tun = name ? { kind: 'tunnel', host: name, ...(found?.name === name ? { state: found.state } : {}) } : null, sh = ssh ? { kind: 'ssh', host: ssh } : null;
	return use === 'off' ? null : use === 'ssh' ? sh : use === 'tunnel' ? tun : tun && (tun.state !== 'stopped' || !sh) ? tun : sh;
}
