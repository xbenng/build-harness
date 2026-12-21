// Installing, updating and removing Claude Code plugins, and the marketplaces they come from, for a profile on this server or a paired
// machine: always Claude Code's own `claude plugin ... --json` run there, never files written by build. The person's only: the routes are
// `ctl: 'never'`, since a plugin runs code (hooks, MCP servers) in every later chat. A marketplace may declare a command to run during
// an install; Claude Code then refuses and names it, and build shows it and passes the approval of exactly that command back.
const ID = /^[A-Za-z0-9][\w.-]{0,100}@[A-Za-z0-9][\w.-]{0,100}$/, MARKET = /^[A-Za-z0-9][\w.-]{0,100}$/, SHA = /^[0-9a-f]{64}$/i;
const SOURCE = /^(?:[A-Za-z0-9][\w.-]*\/[\w.-]+(?:[#@][\w./-]+)?|https:\/\/[^\s'"`<>\\]+|git@[\w.-]+:[\w./-]+)$/;
const KEEP = 10 * 60_000, SHOWN = 40;
const err = (status, m) => Object.assign(new Error(m), { status });
const plain = (s) => String(s || '').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').trim();
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
// the result line of `--json`: the last line that is an object
export const resultOf = (out) => plain(out).split('\n').reverse().map(json).find((x) => x && typeof x === 'object' && !Array.isArray(x)) || null;
const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.join(' ') : null);

// a profile's plugins: claude with that profile's environment, only where this instance may write its settings
export const profilePlugins = ({ tools, run, env }) => (account, write) => { if (write) tools.writable(account); else tools.acct(account); return { name: account, run: (args, o) => run(args, { env: env(account), ...o }) }; };

export class Plugins {
	// target(key, write) -> { name, run(args, { timeout }) -> { code, stdout, stderr, timedOut, error } }, or throws
	constructor({ target, onChange = () => {}, now = Date.now }) { this.target = target; this.onChange = onChange; this.now = now; this.kept = new Map(); this.busy = new Map(); }

	async read(t, args, timeout) {
		const r = await t.run(args, { timeout }), j = json(r.stdout);
		if (!j) throw err(502, r.timedOut ? 'Claude Code took too long to answer.' : plain(r.stderr).split('\n')[0].slice(0, 300) || r.error?.message || 'Claude Code gave no answer.');
		return j;
	}
	// the plugins claude.ai syncs into it: [{ id, on, version }]
	async synced(key) {
		const l = await this.read(this.target(key, false), ['plugin', 'list', '--json'], 30_000);
		return (Array.isArray(l) ? l : []).filter((p) => p?.scope === 'synced').map((p) => ({ id: p.id, on: p.enabled !== false, version: p.version && p.version !== 'unknown' ? p.version : null }));
	}
	// everything its marketplaces offer (4 MB for the official one, so only what is shown is kept), once per ten minutes
	catalog(key) {
		const was = this.kept.get(key); if (was && this.now() - was.at < KEEP) return was.p;
		const p = (async () => {
			const t = this.target(key, false), [l, m] = await Promise.all([this.read(t, ['plugin', 'list', '--json', '--available'], 90_000), this.read(t, ['plugin', 'marketplace', 'list', '--json'], 60_000)]);
			// Claude Code leaves what is installed out of `available`: put back, so that it shows as installed instead of vanishing
			const mine = (l.installed || []).filter((x) => ID.test(x?.id || '') && !/@(?:builtin|synced)$/.test(x.id)), offered = new Set((l.available || []).map((x) => x?.pluginId));
			return {
				all: [...mine.filter((x) => !offered.has(x.id)).map((x) => ({ pluginId: x.id, name: x.id.split('@')[0], description: x.description, marketplaceName: x.id.split('@')[1] })), ...(l.available || [])].filter((x) => ID.test(x?.pluginId || '')).map((x) => ({ id: x.pluginId, name: String(x.name || ''), about: plain(x.description).replace(/\s+/g, ' ').slice(0, 300), market: String(x.marketplaceName || ''), installs: Number(x.installCount) || 0 })),
				have: new Set((l.installed || []).map((x) => x.id)),
				markets: (Array.isArray(m) ? m : []).map((x) => ({ name: String(x.name || ''), from: String(x.repo || x.url || x.path || x.source || '').replace(/\/\/[^/@]*@/, '//') }))
			};
		})();
		this.kept.set(key, { at: this.now(), p }); p.catch(() => { if (this.kept.get(key)?.p === p) this.kept.delete(key); });
		return p;
	}
	async search(key, q = '') {
		const c = await this.catalog(key), words = q.toLowerCase().split(/\s+/).filter(Boolean), whole = words.join(' ');
		const score = (p) => { const n = p.name.toLowerCase(); return n === whole ? 3 : n.startsWith(whole) ? 2 : words.every((w) => n.includes(w)) ? 1 : 0; };
		const hits = c.all.filter((p) => { const s = `${p.id} ${p.about}`.toLowerCase(); return words.every((w) => s.includes(w)); });
		hits.sort((a, b) => (whole ? score(b) - score(a) : 0) || b.installs - a.installs || a.name.localeCompare(b.name));
		return { total: c.all.length, found: hits.length, plugins: hits.slice(0, SHOWN).map((p) => ({ ...p, installed: c.have.has(p.id) })), markets: c.markets };
	}
	// { action, id | source | name, accept }: resolves { ok, message }, or { confirm: { sha256, command } } when a command needs the person's yes
	async act(key, { action, id = '', source = '', name = '', accept = '' } = {}) {
		const yes = accept ? ['--accept-command', String(accept)] : []; if (accept && !SHA.test(accept)) throw err(400, 'accept: the sha256 build was given');
		const need = (ok, v, m) => { if (!ok) throw err(400, m); return v; };
		const pid = () => need(ID.test(id), id, 'id: plugin@marketplace'), mk = () => need(MARKET.test(name), name, 'name: a marketplace');
		const args = { install: () => ['install', pid(), '-s', 'user', '--json', ...yes], update: () => ['update', pid(), '-s', 'user', '--json', ...yes], uninstall: () => ['uninstall', pid(), '-s', 'user', '--json'],
			'market-add': () => ['marketplace', 'add', need(SOURCE.test(source), source, 'A marketplace is owner/repo on GitHub, or an https or git@ address.'), '--json'],
			'market-remove': () => ['marketplace', 'remove', mk(), '--json'], 'market-update': () => ['marketplace', 'update', mk(), '--json'] };
		if (!Object.hasOwn(args, action)) throw err(400, `action: ${Object.keys(args).join(', ')}`);
		const a = ['plugin', ...args[action]()], t = this.target(key, true);
		const p = (this.busy.get(key) || Promise.resolve()).then(() => t.run(a, { timeout: 180_000 })); this.busy.set(key, p.catch(() => {})); // one at a time: they write the same files
		const r = await p, j = resultOf(r.stdout), shown = j?.shownCommand;
		if (shown?.sha256 && j.outcome !== 'ok') return { confirm: { sha256: shown.sha256, command: (text(shown.command) || text(shown.text) || JSON.stringify(shown)).slice(0, 4000) } };
		this.kept.delete(key);
		if (r.code !== 0 || (j && j.outcome !== 'ok')) throw err(r.timedOut ? 504 : 409, r.timedOut ? 'It took longer than three minutes and was stopped.' : plain(j?.message || r.stderr || r.error?.message || 'It did not work.').slice(0, 500));
		console.log(`[plugins] ${t.name}: ${action} ${id || source || name}`);
		this.onChange(t.name);
		return { ok: true, message: plain(j?.message).split('\n').pop() };
	}
}
