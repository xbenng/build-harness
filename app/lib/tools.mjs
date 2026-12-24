/* Tools & connectors (Ben, 2026-11-23, task board: "an MCP, plugin, and connector manager for build ... list every MCP server,
   plugin, and connector per profile, show status and auth state, and let Ben turn each one on or off without deleting its
   config"; plan docs/research/mcp-manager-plan.md; he chose "whole profile" for the off switch).

   Where things live, per profile (config dir = the account's dir, or ~/.claude when it has none):
   - MCP servers: `.claude.json` (~/.claude.json for the default profile, <dir>/.claude.json otherwise) → `mcpServers` (user
     scope), `projects[<folder>].mcpServers` (local scope), and `<folder>/.mcp.json` (project scope).
   - Claude Code's own /mcp switch: `projects[<folder>].disabledMcpServers`, ONE folder only. Shown, never written here.
   - Plugins: `<dir>/plugins/installed_plugins.json` (+ each plugin's .claude-plugin/plugin.json and .mcp.json), switched by
     `<dir>/settings.json` → `enabledPlugins {"id@market": bool}`.
   - claude.ai connectors: not in any file; they come from claude.ai when a session starts (live status, scope `claudeai`), plus
     the `claudeAiMcpEverConnected` list and what build has seen before (`seen` in tools.json, so one turned off stays listed).
   - The profile-wide off switch for a server or connector: `<dir>/settings.json` → `deniedMcpServers [{serverName}]` (checked
     2026-11-23 on 2.1.330: a denied user server, plugin server or connector is gone from a new session; its config is kept).
   - Sign-in: `<dir>/.credentials.json` → `mcpOAuth` (only whether an access/refresh token is there and expiresAt are read;
     no value ever leaves this file) and `<dir>/mcp-needs-auth-cache.json`.
   Live status: every chat build runs reports `mcpServerStatus()` a little after it starts (`noteLive`), and "Check now"
   (`check()`) starts one throwaway SDK session in Home, asks mcpServerStatus() + reloadPlugins(), and closes it; it sends no
   message. Writes go through `setOne()`: settings.json read, changed, re-read and compared (409 when it changed meanwhile),
   written to a temp file and renamed, previous version kept as settings.json.bak-tools. Only exact `serverName` entries are
   ever removed (a URL or command rule stays, and the row says so).
   Insight (2026-12-05, docs/research/2026-12-05-mcp-and-providers-proposal.md stage 1, read-only): with each live status comes the
   session's getContextUsage({ detail: 'summary' }) (free, local estimates; 'full' counts deferred tools as 0), so a server row knows
   its tools (name, description, read-only/destructive/open-world), each tool's schema size, its total "in full" (what a chat without
   tool search, e.g. the local model, loads) and what is loaded now; the last 10 statuses (health) and the last error; plugins get
   Claude Code's own projected cost (lib/plugin-cost.mjs, on Check now, once per version); and the deny rules and per-folder /mcp
   switches are listed as a Blocked view. Tool lists go out only on request (`toolsOf`), not with every sheet read. */
import fsp from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const MAX_WHAT = 240;
const SECRETISH = /token|secret|passw|api[-_]?key|apikey|auth|bearer|credential|private/i;

export function paths(acct, home = os.homedir()) {
	const dir = acct.dir || path.join(home, '.claude');
	return {
		dir,
		claudeJson: acct.dir ? path.join(dir, '.claude.json') : path.join(home, '.claude.json'),
		settings: path.join(dir, 'settings.json'),
		plugins: path.join(dir, 'plugins'),
		creds: path.join(dir, '.credentials.json'),
		needsAuth: path.join(dir, 'mcp-needs-auth-cache.json'),
	};
}

async function readJson(file) {
	try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch (e) { return e.code === 'ENOENT' ? null : { __bad: e.message }; } // state-ok: a bad file comes back as __bad and is never saved over (load())
}
const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) && !x.__bad ? x : {});
const arr = (x) => (Array.isArray(x) ? x : []);

// Masking what is shown (review 2026-11-23): a token-looking word (16+ letters/digits/-_ with both letters and digits, or 32+
// of anything base64-ish), a URL's query, fragment and user info, URL path segments that look like tokens (Zapier-style
// /s/<key>), the value after an Authorization/Bearer/token header, and `KEY=value` / `--flag value` where the key looks secret.
const TOKENISH = /^(?=[A-Za-z0-9_\-.~+/=]*\d)(?=[A-Za-z0-9_\-.~+/=]*[A-Za-z])[A-Za-z0-9_\-.~+/=]{16,}$|^[A-Za-z0-9_\-+/=]{32,}$/;
function maskUrl(u) {
	try {
		const x = new URL(u);
		const p = x.pathname.split('/').map((seg) => (TOKENISH.test(seg) && !/\./.test(seg) ? '…' : seg)).join('/');
		return `${x.protocol}//${x.host}${p}${x.search ? '?…' : ''}${x.hash ? '#…' : ''}`;
	} catch { return String(u).replace(/[?#].*$/, '?…'); }
}
// any free text (an error message, a command argument): URLs masked, bearer/basic values and token-looking words cut out
export function scrub(text) {
	return String(text)
		.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, (u) => maskUrl(u))
		.replace(/\b(bearer|basic|token|authorization|api[-_]?key|x-api-key|password|secret)(\s*[:=]\s*|\s+)("?)(?:(?:bearer|basic)\s+)?([^\s"',;]+)/gi, (m, k, sep, q) => `${k}${sep}${q}…`)
		.replace(/(^|[\s/])([^\s:@/]+):([^\s@/]+)@/g, '$1$2:…@') // user:password@host
		.replace(/[A-Za-z0-9_\-.~+/=]{16,}/g, (w) => (TOKENISH.test(w) && !/^[./~]/.test(w) && !/\/[^/]*\//.test(w) && !/=[^=]/.test(w) ? '…' : w));
}

// What a server runs or calls, with nothing secret in it: env and header VALUES are never read out, URLs are masked
// (maskUrl), an argument after a secret-looking flag (or `KEY=…` with one, or a header-style `Name: value`) is cut out.
export function describe(cfg = {}) {
	const type = cfg.type || (cfg.url ? 'http' : 'stdio');
	let what = '';
	if (type === 'stdio') {
		const out = []; const args = [cfg.command, ...arr(cfg.args)].filter((a) => a != null).map(String);
		for (let i = 0; i < args.length; i++) {
			const a = args[i], prev = args[i - 1] || '';
			const kv = /^(-{0,2}[^=\s:]+)=(.+)$/.exec(a);
			if (kv && SECRETISH.test(kv[1])) out.push(`${kv[1]}=…`);
			else if (i > 0 && /^-/.test(prev) && !/=/.test(prev) && SECRETISH.test(prev) && !/^-/.test(a)) out.push('…');
			else if (i > 0 && /^(-H|--header|--headers)$/.test(prev)) out.push(a.includes(':') ? `${a.split(':')[0]}: …` : '…');
			else out.push(kv ? `${kv[1]}=${scrub(kv[2])}` : scrub(a));
		}
		what = out.join(' ');
	} else if (typeof cfg.url === 'string') what = maskUrl(cfg.url);
	if (what.length > MAX_WHAT) what = what.slice(0, MAX_WHAT - 1) + '…';
	return { type, what, envKeys: Object.keys(obj(cfg.env)), headerKeys: Object.keys(obj(cfg.headers)), headersHelper: Boolean(cfg.headersHelper) };
}

const wild = (pat, s) => new RegExp('^' + String(pat).split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(s);
// is a server blocked by the profile's deniedMcpServers? { by: 'name'|'url'|'command', rule } or null
export function denied(rules, name, cfg) {
	for (const r of arr(rules)) {
		if (!r || typeof r !== 'object') continue;
		if (r.serverName === name) return { by: 'name', rule: r.serverName };
		if (r.serverUrl && typeof cfg?.url === 'string' && wild(r.serverUrl, cfg.url)) return { by: 'url', rule: r.serverUrl };
		if (Array.isArray(r.serverCommand) && cfg?.command && JSON.stringify(r.serverCommand) === JSON.stringify([cfg.command, ...arr(cfg.args)])) return { by: 'command', rule: r.serverCommand.join(' ') };
	}
	return null;
}

// sign-in state of an http/sse server from the stored OAuth entries (by server name; values never leave)
function oauthState(creds, name) {
	let best = null;
	for (const [k, v] of Object.entries(obj(creds?.mcpOAuth))) {
		if (k.split('|')[0] !== name && v?.serverName !== name) continue;
		const has = Boolean(v?.accessToken), refresh = Boolean(v?.refreshToken);
		const st = !has ? 'none' : (typeof v.expiresAt === 'number' && v.expiresAt < Date.now() && !refresh) ? 'expired' : 'signed-in';
		if (!best || st === 'signed-in' || (st === 'expired' && best === 'none')) best = st;
	}
	return best;
}

function authOf({ kind, type, name, live, creds, needsAuth, headerKeys, headersHelper }) {
	if (live?.status === 'needs-auth') return { state: 'needs-sign-in', how: kind === 'connector' ? 'claude.ai' : 'mcp' };
	if (kind === 'connector') return live?.status === 'connected' ? { state: 'signed-in' } : { state: 'unknown' };
	if (type === 'stdio') return { state: 'none' };
	const o = oauthState(creds, name);
	if (o === 'signed-in') return { state: 'signed-in', via: 'oauth' };
	if (o === 'expired') return { state: 'expired', via: 'oauth', how: 'mcp' };
	if (needsAuth && Object.prototype.hasOwnProperty.call(obj(needsAuth), name)) return { state: 'needs-sign-in', how: 'mcp', cached: true };
	if (headerKeys?.length || headersHelper) return { state: 'headers' };
	if (live?.status === 'connected') return { state: 'signed-in' };
	return { state: o === 'none' ? 'needs-sign-in' : 'unknown', ...(o === 'none' ? { how: 'mcp' } : {}) };
}

// a plugin's MCP servers: plugin.json `mcpServers` (object, or a path to a JSON file), else .mcp.json beside it
async function pluginServers(dir, manifest) {
	let m = manifest?.mcpServers;
	if (typeof m === 'string') m = await readJson(path.resolve(dir, m));
	if (!m || Array.isArray(m)) m = await readJson(path.join(dir, '.mcp.json'));
	m = obj(m); if (m.mcpServers) m = obj(m.mcpServers);
	return Object.entries(m).filter(([, c]) => c && typeof c === 'object');
}

// mcpTools[].serverName is normalised by Claude Code ("claude.ai Gmail" -> "claude_ai_Gmail"): compare in that form
const norm = (n) => String(n).replace(/[^A-Za-z0-9_-]/g, '_').toLowerCase();
const MAX_TOOLS = 300, HIST = 10;
// getContextUsage() -> Map(norm(server) -> { full, loaded, instr, tools: { toolName: tokens } })
export function costByServer(usage) {
	const m = new Map(), get = (k) => (m.get(k) || (m.set(k, { full: 0, loaded: 0, instr: 0, tools: {} }), m.get(k)));
	for (const t of arr(usage?.mcpTools)) {
		if (!t || typeof t.serverName !== 'string' || typeof t.name !== 'string') continue;
		const e = get(norm(t.serverName)), n = Math.max(0, Number(t.tokens) || 0), pre = `mcp__${t.serverName}__`;
		e.full += n; if (t.isLoaded) e.loaded += n;
		e.tools[t.name.startsWith(pre) ? t.name.slice(pre.length) : t.name] = n;
	}
	for (const i of arr(usage?.mcpInstructions)) {
		if (!i || typeof i.serverName !== 'string') continue;
		const e = get(norm(i.serverName)), n = Math.max(0, Number(i.tokens) || 0); e.instr += n; e.full += n; e.loaded += n;
	}
	return m;
}
// what a status's tools[] keeps: name, a short description, the annotations that matter (tk: schema tokens when known)
const toolRows = (tools, cost) => tools.slice(0, MAX_TOOLS).filter((t) => t && typeof t.name === 'string').map((t) => {
	const a = obj(t.annotations), r = { n: t.name.slice(0, 120) };
	if (typeof t.description === 'string' && t.description.trim()) r.d = t.description.trim().replace(/\s+/g, ' ').slice(0, 160);
	if (a.readOnly === true || a.readOnlyHint === true) r.ro = 1;
	if (a.destructive === true || a.destructiveHint === true) r.de = 1;
	if (a.openWorld === true || a.openWorldHint === true) r.ow = 1;
	if (cost && Number.isFinite(cost.tools[t.name])) r.tk = cost.tools[t.name];
	return r;
});
const ruleText = (r) => (typeof r?.serverName === 'string' ? r.serverName : typeof r?.serverUrl === 'string' ? scrub(r.serverUrl) : Array.isArray(r?.serverCommand) ? scrub(r.serverCommand.join(' ')) : scrub(JSON.stringify(r)).slice(0, 200));

const rel = (home, f) => (f === home ? '~' : f.startsWith(home + '/') || f.startsWith(home + '\\') ? `~${f.slice(home.length)}` : f);

// Also run by build-agent on a paired machine, over that machine's own Claude folder (agent/tools.mjs), so nothing here may need more than Node.
// pluginCost: lib/plugin-cost.mjs (null: no costs); synced(account): the plugins claude.ai syncs into the profile, which no file lists
// (lib/plugins.mjs); skip(folder): a project folder whose .mcp.json must not be looked for
export class Tools {
	constructor({ accounts, dataDir, home = os.homedir(), editable = false, mayWrite = null, probe = null, onChange = null, pluginCost = null, envFor = null, synced = null, skip = null }) {
		this.accounts = accounts; this.home = home; this.editable = editable; this.mayWrite = mayWrite; this.probeFn = probe; this.onChange = onChange;
		this.pluginCostFn = pluginCost; this.envFor = envFor; this.syncedFn = synced; this.skip = skip;
		this.file = path.join(dataDir, 'tools.json');
		this.state = { live: {}, seen: {}, owned: {}, pcost: {} };
		this.loaded = this.load();
		this.checking = new Map(); // account -> promise
		this.costing = new Map(); // account -> plugin-cost run still going
		this.writing = Promise.resolve();
	}
	async load() { const j = await readJson(this.file); if (j && !j.__bad) this.state = { live: obj(j.live), seen: obj(j.seen), owned: obj(j.owned), pcost: obj(j.pcost) }; }
	save() {
		const run = (this.saving || Promise.resolve()).then(async () => {
			const tmp = `${this.file}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.tmp`;
			await fsp.writeFile(tmp, JSON.stringify(this.state), { mode: 0o600 }); await fsp.rename(tmp, this.file);
		});
		this.saving = run.catch(() => {});
		return run;
	}
	acct(name) { const a = this.accounts.find((x) => x.name === name); if (!a) throw Object.assign(new Error('unknown account'), { status: 400 }); return a; }

	// statuses from a chat or a probe: [{ name, status, error, scope, source, config: { type }, tools: [] }]
	// usage: that session's getContextUsage({ detail: 'summary' }) (or null): each tool's schema size
	async noteLive(account, list, { from = null, cwd = null, plugins = null, pluginErrors = null, usage = null, synced = null } = {}) {
		await this.loaded;
		if (!this.accounts.some((a) => a.name === account) || !Array.isArray(list)) return;
		const L = (this.state.live[account] ||= { servers: {} }); const at = Date.now();
		const seen = (this.state.seen[account] ||= {});
		const costs = usage ? costByServer(usage) : null;
		for (const s of list) {
			if (!s?.name || s.source === 'sdk' || s.source === 'dynamic' || s.scope === 'dynamic' || s.scope === 'sdk') continue;
			const prev = obj(L.servers[s.name]), c = costs?.get(norm(s.name)) || null;
			const error = s.error ? scrub(s.error).slice(0, 400) : null;
			// health: the statuses chats and checks saw, newest last (a server still starting tells nothing)
			const hist = [...arr(prev.hist), ...(['connected', 'failed', 'needs-auth'].includes(s.status) ? [{ s: s.status, at }] : [])].slice(-HIST);
			const toolList = Array.isArray(s.tools) && s.tools.length ? toolRows(s.tools, c) : Array.isArray(prev.toolList) ? prev.toolList : null;
			if (!c && toolList && toolList !== prev.toolList) { const was = new Map(arr(prev.toolList).map((x) => [x.n, x.tk])); for (const x of toolList) if (Number.isFinite(was.get(x.n))) x.tk = was.get(x.n); } // sizes kept until a session reports new ones
			const cost = c && (c.full || Object.keys(c.tools).length) ? { full: c.full, loaded: c.loaded, instr: c.instr, at } : prev.cost || null;
			L.servers[s.name] = { status: s.status, error, tools: Array.isArray(s.tools) ? s.tools.length : prev.tools ?? null, scope: s.scope || null, source: s.source || null, type: s.config?.type || null, at, from, cwd,
				toolList, cost, hist, lastError: error ? { text: error, at } : prev.lastError || null };
			if (s.scope === 'claudeai' || s.config?.type === 'claudeai-proxy') seen[s.name] = at;
		}
		if (plugins) { L.plugins = plugins.map((p) => p.source || p.name).filter(Boolean); L.pluginErrors = pluginErrors ?? null; L.pluginsAt = at; }
		if (Array.isArray(synced)) L.synced = synced.filter((p) => typeof p?.id === 'string').slice(0, 200).map((p) => ({ id: p.id.slice(0, 200), on: p.on !== false, version: p.version || null }));
		L.at = at; L.from = from;
		await this.save().catch(() => {});
		this.onChange?.({ account });
	}

	async view(only = null) {
		await this.loaded;
		const accounts = [];
		for (const a of this.accounts) if (!only || a.name === only) accounts.push(await this.one(a));
		return { editable: this.editable, accounts };
	}

	async one(a) {
		const P = paths(a, this.home);
		const [cj, settings, ip, creds, needsAuth] = await Promise.all([readJson(P.claudeJson), readJson(P.settings), readJson(path.join(P.plugins, 'installed_plugins.json')), readJson(P.creds), readJson(P.needsAuth)]);
		const problems = [cj?.__bad && `.claude.json could not be read (${cj.__bad})`, settings?.__bad && `settings.json could not be read (${settings.__bad})`].filter(Boolean);
		const S = obj(settings), deny = arr(S.deniedMcpServers), L = this.state.live[a.name] || { servers: {} }, live = obj(L.servers);
		const owned = obj(this.state.owned[a.name]);
		const projects = obj(cj?.projects);
		const folderOff = (name) => Object.entries(projects).filter(([, p]) => arr(p?.disabledMcpServers).includes(name)).map(([f]) => rel(this.home, f));
		const rows = [];
		// cost, health and whether a tool list is kept (the list itself: toolsOf)
		const insight = (lv) => {
			const h = arr(lv?.hist);
			return { cost: lv?.cost || null, health: h.length ? { starts: h.length, fails: h.filter((x) => x.s === 'failed').length, lastError: lv.lastError || null } : null, hasTools: arr(lv?.toolList).length > 0, destructive: arr(lv?.toolList).filter((t) => t.de).length };
		};
		const server = (kind, name, cfg, extra = {}) => {
			const d = describe(cfg), lv = live[name] || null, blk = denied(deny, name, cfg);
			rows.push({
				kind, id: name, name, ...extra, ...d,
				on: !blk && extra.pluginOn !== false, offBy: blk ? (blk.by === 'name' ? (arr(owned.deny).includes(name) ? 'build' : 'settings') : `settings-${blk.by}`) : extra.pluginOn === false ? 'plugin' : null,
				rule: blk && blk.by !== 'name' ? blk.rule : undefined,
				folderOff: folderOff(name),
				status: blk || extra.pluginOn === false ? 'off' : lv?.status || null, error: blk ? null : lv?.error || null, tools: lv?.tools ?? null, statusAt: lv?.at || null, statusIn: lv?.cwd ? rel(this.home, lv.cwd) : null,
				auth: authOf({ kind, type: d.type, name, live: blk ? null : lv, creds, needsAuth, headerKeys: d.headerKeys, headersHelper: d.headersHelper }),
				...insight(lv),
			});
		};
		for (const [name, cfg] of Object.entries(obj(cj?.mcpServers))) server('server', name, obj(cfg), { scope: 'user' });
		for (const [f, p] of Object.entries(projects)) for (const [name, cfg] of Object.entries(obj(p?.mcpServers))) server('server', name, obj(cfg), { scope: 'local', folder: rel(this.home, f) });
		// project .mcp.json files in the folders Claude Code knows (async reads: a NAS stall holds only this request)
		// (each read gives up after 1.5 s, at most 400 folders: a stalled NAS folder must not hold the sheet)
		const quick = (f) => Promise.race([readJson(f).catch(() => null), new Promise((r) => setTimeout(() => r(null), 1500).unref?.())]);
		const pj = await Promise.all(Object.keys(projects).slice(0, 400).map(async (f) => [f, path.isAbsolute(f) && !(await this.skip?.(f)) ? await quick(path.join(f, '.mcp.json')) : null]));
		for (const [f, j] of pj) if (j && !j.__bad) for (const [name, cfg] of Object.entries(obj(j.mcpServers))) if (cfg && typeof cfg === 'object') server('server', name, cfg, { scope: 'project', folder: rel(this.home, f) });

		// plugins: installed ones, built-ins named in settings or seen loaded
		const plugins = []; const enabled = obj(S.enabledPlugins); const loaded = Array.isArray(L.plugins) ? new Set(L.plugins) : null;
		const inst = obj(ip?.plugins || (ip && !ip.version ? ip : null));
		const ids = new Set([...Object.keys(inst), ...Object.keys(enabled).filter((k) => k.endsWith('@builtin')), ...(loaded ? [...loaded].filter((k) => k.endsWith('@builtin')) : [])]);
		for (const id of ids) {
			const recs = arr(inst[id]).length ? arr(inst[id]) : inst[id] ? [inst[id]] : [];
			const rec = recs.find((r) => r?.scope === 'user') || recs[0] || null;
			const builtin = id.endsWith('@builtin');
			let manifest = null, servers = [];
			if (rec?.installPath) {
				manifest = obj(await readJson(path.join(rec.installPath, '.claude-plugin', 'plugin.json')));
				if (!Object.keys(manifest).length) manifest = obj(await readJson(path.join(rec.installPath, 'plugin.json')));
				servers = await pluginServers(rec.installPath, manifest).catch(() => []);
			}
			const pname = manifest?.name || id.split('@')[0];
			const set = Object.prototype.hasOwnProperty.call(enabled, id) ? enabled[id] === true : null;
			const isLoaded = loaded ? loaded.has(id) : null;
			const on = set ?? (builtin ? isLoaded : false);
			const status = on === false ? 'off' : isLoaded === null ? null : isLoaded ? 'loaded' : 'not-loaded';
			plugins.push({
				kind: 'plugin', id, name: pname, market: id.split('@')[1] || '', builtin, version: rec?.version || manifest?.version || null,
				about: typeof manifest?.description === 'string' ? manifest.description.slice(0, 200) : '', scope: rec?.scope || (builtin ? 'builtin' : null),
				on: Boolean(on), set, status, statusAt: L.pluginsAt || null, offBy: on == null ? 'unknown' : on === false ? (owned.plugins?.[id] === false ? 'build' : set === false ? 'settings' : 'default') : null,
				servers: servers.map(([s]) => `plugin:${pname}:${s}`),
				cost: (() => { const c = obj(this.state.pcost[a.name])[id]; return c && c.v === (rec?.version || null) ? { alwaysOn: c.alwaysOn ?? null, onInvoke: c.onInvoke ?? null, parts: obj(c.parts), error: c.error || null, at: c.at } : null; })(),
			});
			for (const [s, cfg] of servers) {
				server('plugin-server', `plugin:${pname}:${s}`, cfg, { scope: 'plugin', plugin: id, pluginOn: Boolean(on) });
				const r = rows[rows.length - 1]; if (r.on && !r.statusAt && status === 'not-loaded') r.status = 'plugin-not-loaded';
			}
		}
		for (const p of arr(L.synced)) if (!plugins.some((x) => x.id === p.id)) plugins.push({ kind: 'plugin', id: p.id, name: p.id.split('@')[0], market: 'claude.ai', builtin: false, synced: true, version: p.version, about: '', scope: 'synced', on: p.on, set: null, status: p.on ? 'loaded' : 'off', statusAt: L.pluginsAt || null, offBy: p.on ? null : 'synced', servers: [], cost: null });

		// connectors: what live status has shown (scope claudeai), what build saw before, the ever-connected list, deny entries
		const names = new Set([...Object.keys(live).filter((n) => live[n].scope === 'claudeai' || live[n].type === 'claudeai-proxy'), ...Object.keys(obj(this.state.seen[a.name])), ...arr(cj?.claudeAiMcpEverConnected).filter((n) => typeof n === 'string'), ...deny.map((r) => r?.serverName).filter((n) => typeof n === 'string' && n.startsWith('claude.ai '))]);
		const connectors = [];
		for (const name of [...names].sort((x, y) => x.localeCompare(y))) {
			if (rows.some((r) => r.name === name)) continue;
			const lv = live[name] || null, blk = denied(deny, name, null) || (S.disableClaudeAiConnectors === true ? { by: 'all', rule: 'disableClaudeAiConnectors' } : null);
			connectors.push({
				kind: 'connector', id: name, name: name.replace(/^claude\.ai /, ''), type: 'claudeai', what: 'claude.ai connector',
				on: !blk, offBy: blk ? (blk.by === 'all' ? 'settings-all' : arr(owned.deny).includes(name) ? 'build' : 'settings') : null, rule: blk?.by === 'all' ? blk.rule : undefined, folderOff: folderOff(name),
				// listed before but not offered by claude.ai at the latest check: removed there, or never connected on this account
				status: blk ? 'off' : lv?.status || (L.at ? 'absent' : null), error: blk ? null : lv?.error || null, tools: lv?.tools ?? null, statusAt: lv?.at || null, statusIn: lv?.cwd ? rel(this.home, lv.cwd) : null,
				auth: authOf({ kind: 'connector', name, live: blk ? null : lv }),
				...insight(lv),
			});
		}
		const servers = rows.filter((r) => r.kind === 'server');
		const pservers = rows.filter((r) => r.kind === 'plugin-server');
		for (const p of plugins) p.serverRows = pservers.filter((r) => r.plugin === p.id);
		const allOff = S.disableClaudeAiConnectors === true;
		// Blocked: every deniedMcpServers rule (who added it, what it matches) and Claude Code's per-folder /mcp switches
		const everything = [...rows, ...connectors];
		const blocked = {
			rules: deny.filter((r) => r && typeof r === 'object').map((r) => ({
				text: ruleText(r), kind: typeof r.serverName === 'string' ? 'name' : r.serverUrl ? 'url' : r.serverCommand ? 'command' : 'other',
				by: typeof r.serverName === 'string' && arr(owned.deny).includes(r.serverName) ? 'build' : 'settings',
				matches: everything.filter((x) => denied([r], x.id, x.kind === 'server' ? this.cfgOf(cj, projects, x) : null)).map((x) => x.id),
			})),
			folders: Object.entries(projects).map(([f, p]) => ({ folder: rel(this.home, f), names: arr(p?.disabledMcpServers).filter((n) => typeof n === 'string') })).filter((x) => x.names.length),
		};
		// tool schemas of what is on: in full (no tool search, e.g. the local model) and loaded now (in a Claude chat)
		const onRows = everything.filter((x) => x.on && x.cost);
		const cost = onRows.length ? { full: onRows.reduce((n, x) => n + (x.cost.full || 0), 0), loaded: onRows.reduce((n, x) => n + (x.cost.loaded || 0), 0), of: onRows.length } : null;
		return {
			name: a.name, dir: rel(this.home, P.dir), settingsFile: rel(this.home, P.settings), claudeJson: rel(this.home, P.claudeJson), problems,
			servers, plugins, connectors, connectorsOff: allOff, blocked, cost,
			checkedAt: L.at || null, checkedFrom: L.from || null, pluginErrors: L.pluginErrors ?? null, checking: this.checking.has(a.name),
		};
	}

	// a server row's config again (URL and command rules match on it)
	cfgOf(cj, projects, x) {
		if (x.scope === 'user') return obj(obj(cj?.mcpServers)[x.id]);
		if (x.scope === 'local') for (const p of Object.values(projects)) { const c = obj(p?.mcpServers)[x.id]; if (Object.keys(c).length) return c; }
		return {};
	}

	// one server's or connector's tools as last seen: [{ n, d, ro, de, ow, tk }] (asked when its row is opened)
	async toolsOf(account, id) {
		await this.loaded; this.acct(account);
		const lv = obj(obj(this.state.live[account]?.servers)[id]);
		return { account, id, tools: arr(lv.toolList), cost: lv.cost || null, at: lv.at || null };
	}

	// may this instance change the profile's settings and plugins? Throws why not
	writable(account) {
		if (!this.editable) throw Object.assign(new Error('This instance does not manage the profiles\' settings (test instance: set TOOLS_WRITE=1 with stand-in ACCOUNTS dirs).'), { status: 409 });
		const a = this.acct(account);
		if (this.mayWrite && !this.mayWrite(a)) throw Object.assign(new Error(`Not writing ${a.name}'s settings from this instance: a test instance may only write stand-in profiles (an ACCOUNTS dir outside ~/.claude*).`), { status: 409 });
		return a;
	}

	// turn one thing on or off for the whole profile: { kind: 'server'|'plugin-server'|'connector'|'plugin', id, enabled }
	async set(account, { kind, id, enabled }) {
		if (!this.editable) throw Object.assign(new Error('This instance does not manage the profiles\' settings (test instance: set TOOLS_WRITE=1 with stand-in ACCOUNTS dirs).'), { status: 409 });
		if (typeof id !== 'string' || !id || id.length > 300) throw Object.assign(new Error('id: the server, connector or plugin name'), { status: 400 });
		if (typeof enabled !== 'boolean') throw Object.assign(new Error('enabled is true or false'), { status: 400 });
		if (!['server', 'plugin-server', 'connector', 'plugin'].includes(kind)) throw Object.assign(new Error('kind is server, plugin-server, connector or plugin'), { status: 400 });
		const a = this.writable(account);
		const run = this.writing.then(() => this.setOne(a, kind, id, enabled));
		this.writing = run.catch(() => {});
		const r = await run;
		this.onChange?.({ account });
		return r;
	}

	async setOne(a, kind, id, enabled) {
		await this.loaded;
		const P = paths(a, this.home);
		let file = P.settings; try { file = realpathSync(P.settings); } catch {}
		let before = null; try { before = await fsp.readFile(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
		let S; try { S = before == null || !before.trim() ? {} : JSON.parse(before); } catch (e) { throw Object.assign(new Error(`settings.json is not valid JSON (${e.message}); not touching it`), { status: 409 }); }
		if (!S || typeof S !== 'object' || Array.isArray(S)) throw Object.assign(new Error('settings.json is not a JSON object; not touching it'), { status: 409 });
		// what build turned off, changed on a copy and kept only once the file is written (a refused save changes nothing)
		const was = obj(this.state.owned[a.name]); const own = { deny: [...arr(was.deny)], plugins: { ...obj(was.plugins) } };
		const bad = (what) => Object.assign(new Error(`${what} in settings.json is not in the shape Claude Code uses; not touching it`), { status: 409 });
		let note = null;
		if (kind === 'plugin') {
			if (S.enabledPlugins != null && (typeof S.enabledPlugins !== 'object' || Array.isArray(S.enabledPlugins))) throw bad('enabledPlugins');
			S.enabledPlugins ||= {};
			if (S.enabledPlugins[id] === enabled) note = 'already so';
			S.enabledPlugins[id] = enabled;
			if (enabled) delete own.plugins[id]; else own.plugins[id] = false;
		} else {
			if (S.deniedMcpServers != null && !Array.isArray(S.deniedMcpServers)) throw bad('deniedMcpServers');
			const list = [...arr(S.deniedMcpServers)]; // entries of any shape are kept as they are
			const mine = (r) => r && typeof r === 'object' && r.serverName === id;
			const has = list.some(mine);
			if (enabled) {
				if (!has) {
					// still blocked by a URL or command rule? that one is his own: say so rather than remove it
					note = list.some((r) => r && typeof r === 'object' && !r.serverName) ? 'a URL or command rule in settings.json may still block it' : 'already on';
				}
				S.deniedMcpServers = list.filter((r) => !mine(r));
				if (!S.deniedMcpServers.length) delete S.deniedMcpServers;
				own.deny = own.deny.filter((n) => n !== id);
			} else {
				if (!has) { list.push({ serverName: id }); own.deny = [...new Set([...own.deny, id])]; } else note = 'already off';
				S.deniedMcpServers = list;
			}
		}
		const text = JSON.stringify(S, null, 2) + '\n';
		if (text !== before) {
			// re-read just before writing: Claude Code (or Ben) may have saved it meanwhile
			if (this.beforeWrite) await this.beforeWrite(file); // tests only
			let now = null; try { now = await fsp.readFile(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
			if (now !== before) throw Object.assign(new Error('settings.json changed while saving; try again'), { status: 409 });
			let mode = 0o644; try { mode = (await fsp.stat(file)).mode & 0o777; } catch {}
			if (before != null) await fsp.writeFile(file + '.bak-tools', before, { mode });
			await fsp.mkdir(path.dirname(file), { recursive: true });
			const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
			await fsp.writeFile(tmp, text, { mode }); await fsp.rename(tmp, file);
		}
		this.state.owned[a.name] = own;
		await this.save().catch(() => {});
		console.log(`[tools] ${a.name}: ${kind} ${id} ${enabled ? 'on' : 'off'}${note ? ` (${note})` : ''}`);
		return { ok: true, note, account: await this.one(a) };
	}

	// Claude Code's projected cost of each installed plugin (lib/plugin-cost.mjs), for versions not asked before; 3 at a time
	async pluginCosts(a) {
		if (!this.pluginCostFn) return;
		const P = paths(a, this.home), ip = await readJson(path.join(P.plugins, 'installed_plugins.json'));
		const inst = obj(ip?.plugins || (ip && !ip.version ? ip : null)), have = (this.state.pcost[a.name] ||= {});
		const todo = [];
		for (const [id, v] of Object.entries(inst)) {
			const rec = (Array.isArray(v) ? v.find((r) => r?.scope === 'user') || v[0] : v) || null;
			const was = have[id], same = was && was.v === (rec?.version || null);
			// a good answer holds for that version; an error is asked again after an hour, not on every check
			if (!rec?.installPath || (same && (!was.error || Date.now() - (was.at || 0) < 3600_000))) continue;
			if (todo.length < 30) todo.push([id, rec]);
		}
		const env = this.envFor ? this.envFor(a.name) : undefined;
		for (let i = 0; i < todo.length; i += 3) {
			await Promise.all(todo.slice(i, i + 3).map(async ([id, rec]) => {
				// Claude Code knows a loaded plugin by its manifest name (as the sheet shows it), which may differ from the id
				const man = obj(await readJson(path.join(rec.installPath, '.claude-plugin', 'plugin.json'))), alt = Object.keys(man).length ? man : obj(await readJson(path.join(rec.installPath, 'plugin.json')));
				const r = await this.pluginCostFn({ installPath: rec.installPath, name: typeof alt.name === 'string' && alt.name ? alt.name : id.split('@')[0], env });
				have[id] = { v: rec.version || null, alwaysOn: r.alwaysOn ?? null, onInvoke: r.onInvoke ?? null, parts: obj(r.parts), error: r.error ? scrub(r.error) : null, at: Date.now() };
			}));
		}
		if (ip && !ip.__bad) for (const id of Object.keys(have)) if (!inst[id]) delete have[id]; // uninstalled (only when the list was read)
		if (todo.length) await this.save().catch(() => {});
	}

	// "Check now": one throwaway session for that profile (no message sent), its status list and loaded plugins
	async check(account) {
		const a = this.acct(account);
		if (!this.probeFn) throw Object.assign(new Error('no probe'), { status: 501 });
		if (!this.checking.has(a.name)) {
			const p = (async () => {
				await null; // the entry is set before the probe runs, even if it throws at once
				// plugin costs beside the probe, waited for at most 40 s (a hung binary must not hold Check now); a late answer still lands
				// (one run per profile at a time: a check during a late run reuses it; a late answer repaints open sheets)
				let run = this.costing.get(a.name), late = false;
				if (!run) { run = this.pluginCosts(a).catch((e) => console.error('[tools] plugin costs', e.message)).finally(() => { this.costing.delete(a.name); if (late) this.onChange?.({ account: a.name }); }); this.costing.set(a.name, run); }
				let timer; const costs = Promise.race([run, new Promise((r) => { timer = setTimeout(() => { late = true; r(); }, 40_000); timer.unref?.(); })]).finally(() => clearTimeout(timer));
				try { const [r, synced] = await Promise.all([this.probeFn(a.name), Promise.resolve(this.syncedFn?.(a.name)).catch(() => null)]); await this.noteLive(a.name, r.servers, { from: 'check', cwd: r.cwd, plugins: r.plugins, pluginErrors: r.pluginErrors, usage: r.usage, synced }); return null; }
				catch (e) { return e.message || String(e); }
				finally { await costs; this.checking.delete(a.name); this.onChange?.({ account: a.name }); }
			})();
			this.checking.set(a.name, p);
			this.onChange?.({ account: a.name });
		}
		const err = await this.checking.get(a.name);
		const out = await this.one(a);
		return { ...out, checkError: err };
	}
}

// the probe the server uses: an SDK session in `cwd` with the profile's env, no prompt ever sent
export function makeProbe({ query, env, cwd, timeoutMs = 30_000, settleMs = 20_000, spawn }) {
	return async (account) => {
		let stop; const hold = new Promise((r) => (stop = r));
		async function* input() { await hold; }
		const e = env(account); delete e.BUILD_PROGRESS;
		const sp = spawn?.(); // a fresh one each time: a scope unit name can only be used once
		const q = query({ prompt: input(), options: { cwd, env: e, model: 'haiku', persistSession: false, settingSources: ['user', 'project', 'local'], permissionMode: 'default', ...(sp ? { spawnClaudeCodeProcess: sp } : {}), stderr: () => {} } });
		const pump = (async () => { for await (const _ of q) { /* nothing is ever asked */ } })().catch(() => {});
		let timer;
		const work = (async () => {
			// claude.ai connectors join the list a few seconds after start (work: ~3-6 s), servers start 'pending': wait until it
			// has settled (nothing pending, same names twice in a row, at least 3 s in), at most settleMs
			const t0 = Date.now(), nap = (ms) => new Promise((r) => setTimeout(r, ms));
			let list = await q.mcpServerStatus(), prev = '';
			while (Date.now() - t0 < settleMs) {
				const names = list.map((x) => x.name).sort().join('\n');
				if (!list.some((x) => x.status === 'pending') && names === prev && Date.now() - t0 >= 3000) break;
				prev = names; await nap(1500); list = await q.mcpServerStatus();
			}
			let usage = null; try { usage = await q.getContextUsage({ detail: 'summary' }); } catch {} // each tool's schema size (free, local)
			let plugins = null, pluginErrors = null;
			try { const r = await q.reloadPlugins(); plugins = r.plugins || []; pluginErrors = r.error_count ?? null; } catch {} // its own server list may be reconnecting: the one above is kept
			return { servers: list, plugins, pluginErrors, cwd, usage };
		})();
		try {
			return await Promise.race([work, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('the check took too long')), timeoutMs); })]);
		} finally { clearTimeout(timer); stop(); try { q.close?.(); } catch {} pump.catch(() => {}); }
	};
}
