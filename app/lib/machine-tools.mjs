// Tools & connectors for paired machines (docs/dev/remote-machines.md, "Tools and plugins"): each machine's MCP servers, plugins and
// claude.ai connectors, read and switched by its agent (agent/tools.mjs) in that machine's own Claude folder. A machine is one more
// "profile" on the page, named `machine:<id>`. Its plugins are installed and removed with `claude plugin ...` run there (lib/plugins.mjs).
import { query } from '@anthropic-ai/claude-agent-sdk';
import { makeProbe } from './tools.mjs';
import { askCommands } from './commands.mjs';
import { Plugins } from './plugins.mjs';
import { isRemote } from './machine.mjs';

const err = (status, m) => Object.assign(new Error(m), { status });
const OLD = 'Its build-agent is not up to date yet. It updates by itself once no chat is running there.';
const cut = (s, n) => (typeof s === 'string' ? s.slice(0, n) : undefined);
// what the agent keeps of a session's statuses (lib/tools.mjs noteLive), without the rest: configs may carry secrets, schemas are large
export const slim = (list) => (Array.isArray(list) ? list : []).slice(0, 300).map((s) => ({ name: s.name, status: s.status, error: cut(s.error, 1000), scope: s.scope, source: s.source, config: { type: s.config?.type },
	...(Array.isArray(s.tools) ? { tools: s.tools.slice(0, 300).map((t) => ({ name: t.name, description: cut(t.description, 400), annotations: t.annotations })) } : {}) }));
const slimUsage = (u) => (u ? { mcpTools: (u.mcpTools || []).map((t) => ({ name: t.name, serverName: t.serverName, tokens: t.tokens, isLoaded: t.isLoaded })), mcpInstructions: (u.mcpInstructions || []).map((t) => ({ serverName: t.serverName, tokens: t.tokens })) } : null);

export const nameOf = (id) => `machine:${id}`;
// run claude there to its end -> { code, stdout, stderr, timedOut } (as lib/runner.mjs claudeRun)
export function runThere(m, args, { timeout = 60_000 } = {}) {
	return new Promise((resolve) => {
		const p = m.claudeRun(args), out = [], bad = []; let timedOut = false, error = null;
		const t = setTimeout(() => { timedOut = true; p.kill('SIGTERM'); }, timeout); t.unref?.();
		p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => bad.push(d)); p.on('error', (e) => { error = e; });
		Promise.all([new Promise((r) => p.once('exit', r)), ...[p.stdout, p.stderr].map((s) => new Promise((r) => s.once('end', r)))]).then(([code]) => {
			clearTimeout(t); resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(bad).toString('utf8'), timedOut, error });
		});
	});
}

export class MachineTools {
	constructor({ remotes, ids, onChange = () => {}, probe = null }) {
		this.remotes = remotes; this.ids = ids; this.onChange = onChange; this.last = new Map(); this.checking = new Map();
		this.probe = probe || ((m, cwd) => makeProbe({ query, env: () => ({}), cwd, spawn: () => m.spawner('tools'), timeoutMs: 45_000 })(m.id));
		this.plugins = new Plugins({ onChange: (name) => this.onChange(name), target: (id) => { const m = this.up(id); return { name: nameOf(id), run: (args, o) => runThere(m, args, o) }; } });
	}
	machine(id) { const m = this.remotes()?.get(id); if (!m) throw err(404, 'no such machine'); return m; }
	up(id) { const m = this.machine(id); if (!m.online) throw err(409, `${m.label} is offline.`); return m; }
	list() { return this.ids().map((id) => this.remotes()?.get(id)).filter(Boolean).map((m) => ({ id: m.id, name: nameOf(m.id), label: m.label, online: m.online })); }
	ask(m, method, params = {}, timeoutMs = 30_000) {
		return m.call(`tools.${method}`, params, { timeoutMs }).catch((e) => { throw err(e.status || 409, e.code === 'ENOMETHOD' || /^no method /.test(e.message) ? OLD : e.message); });
	}
	dress(m, a) { const v = { ...a, name: nameOf(m.id), label: m.label, machine: m.id, online: m.online, profile: m.profile || null, checking: this.checking.has(m.id) }; this.last.set(m.id, a); return v; }
	// offline: what it had when it was last asked (since build started), else just its name
	async view(id) {
		const m = this.machine(id);
		if (!m.online) return { ...this.dress(m, this.last.get(id) || null), offline: true };
		return this.dress(m, await this.ask(m, 'view'));
	}
	async set(id, { kind, id: what, enabled }) { const m = this.up(id), r = await this.ask(m, 'set', { kind, id: what, enabled }); this.onChange(nameOf(id)); return { ...r, account: this.dress(m, r.account) }; }
	async toolsOf(id, what) { return { ...(await this.ask(this.up(id), 'list', { id: what })), account: nameOf(id) }; }
	// what a chat there reported a little after it started (lib/chat.mjs)
	async note(id, list, info = {}) {
		const m = this.remotes()?.get(id); if (!m?.online) return;
		await this.ask(m, 'note', { list: slim(list), info: { ...info, usage: slimUsage(info.usage), machine: undefined } });
		this.onChange(nameOf(id));
	}
	// what claude there lists before any chat ran on it (lib/commands.mjs fill)
	async commands(id) { const m = this.up(id); return askCommands({ query, env: {}, cwd: (await m.call('info', {})).home, spawn: m.spawner('tools') }); }
	// Check now: one session on that machine that is never asked anything, as for a profile here (lib/tools.mjs check)
	async check(id) {
		const m = this.up(id);
		if (!this.checking.has(id)) {
			const p = (async () => {
				await null;
				try {
					const cwd = (await m.call('info', {})).home;
					const [r, synced] = await Promise.all([this.probe(m, cwd), this.plugins.synced(id).catch(() => null)]);
					await this.ask(m, 'note', { list: slim(r.servers), info: { from: 'check', cwd: r.cwd, plugins: (r.plugins || []).map((x) => ({ name: x.name, source: x.source })), pluginErrors: r.pluginErrors, usage: slimUsage(r.usage), synced } });
					return null;
				} catch (e) { return e.message || String(e); }
				finally { this.checking.delete(id); this.onChange(nameOf(id)); }
			})();
			this.checking.set(id, p); this.onChange(nameOf(id));
		}
		const checkError = await this.checking.get(id);
		return { ...(await this.view(id)), checkError };
	}
}

// A chat's MCP server statuses (lib/chat.mjs onMcpStatus): a paired machine's chat tells about that machine's servers, a chat here (its
// machine is 'local', lib/machine.mjs) about this server's (lib/tools.mjs noteLive). machineTools(): ChatManager.machineTools, set once
// machines are wired (none with machines off).
export const mcpStatusTo = ({ machineTools, noteLive }) => (account, list, info = {}) =>
	(isRemote(info.machine) ? machineTools()?.note(info.machine, list, info) : noteLive(account, list, info))?.catch?.(() => {});
