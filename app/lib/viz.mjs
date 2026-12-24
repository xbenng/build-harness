// Agent visualizer (Ben, 2026-11-18: "a small visualizer for the agents, kept discrete for now, showing where files are being
// touched, what each agent is thinking, and CPU and RAM use"). A prototype page at /viz/ with no link from the app (he chose
// "own page, no link"; later a corner widget that opens into a bigger page). This module builds its one JSON answer,
// GET /api/viz, from what build already holds:
// - agents: every View that is awake, or did something in the last ACTIVE_MS (its stored events carry `at`).
// - touches: file paths from the tool calls in its events (Read/Edit/Write/NotebookEdit, Grep/Glob/LS folders, absolute or
//   ~/ paths inside Bash commands), resolved against the chat's cwd. A call with no result yet is `open` (happening now).
//   Subagents' calls carry `by` = the Agent tool_use id they run under.
// - thinking: the last thinking block (summarized thinking) and the last words of the main agent; per subagent, its last words.
// - cpu/ram: each chat's claude runs in its own systemd scope (lib/scope.mjs), named build-chat-<first 8 of the id>-<time>,
//   so the scope's cgroup counts the claude AND everything it runs. cpu.stat usage_usec between two readings = % of one core;
//   memory.current = bytes. CHAT_SCOPE=0 (no scopes) leaves both null.
import { placeOf } from './vizplace.mjs';
import { promises as fs } from 'node:fs';
import { readFileSync } from 'node:fs'; import { loadState } from './store.mjs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process'; import { isRemote } from './machine.mjs';
import { promises as dns } from 'node:dns';

const ACTIVE_MS = 30 * 60_000, MAX_TOUCHES = 160, MAX_CALLS = 120, SCAN_EVENTS = 4000;
const FILE_TOOLS = { Read: 'read', Edit: 'edit', MultiEdit: 'edit', Write: 'write', NotebookEdit: 'edit', NotebookRead: 'read' };
const DIR_TOOLS = { Grep: 'search', Glob: 'search', LS: 'search' };
const HOME = os.homedir();

function cgroupRoot() {
	const uid = process.getuid?.() ?? 1000;
	return `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/build.slice/build-chats.slice`;
}

// Not every file is on this machine (Ben, 2026-11-18: "should also account for file access/reads from remote machines ... may
// even be in cloud"). A place elsewhere is written `@<where>:<path>`: another machine (`@laptop.lan:/Users/me/x`, from
// `ssh host …`, `host:/path` in scp/rsync, a vstun call, or a bare /Users/… or C:\… path), the web (`@web:example.com/docs`,
// from WebFetch/WebSearch/curl), or a service reached through an MCP server (`@Gmail:search_threads`, `@Google Drive:…`).
// The page draws them as their own region of the mesh.
const HOSTISH = /^[A-Za-z0-9][A-Za-z0-9._-]{1,60}$/;
/* Commands that run on ANOTHER machine (Ben, 2026-11-18: "can you make tunnel and ssh and remote machine calls be
   represented? including their paths?"). A command line is cut into its simple commands (at ; && || | and newlines, outside
   quotes) and each into words; then:
   - `ssh [options] [user@]host [command...]`: the machine, and every path in the command it runs there;
   - `scp` / `rsync`: each `host:path` word (written to when it is the last word, read otherwise);
   - `vstun run|sh|exec|open|shell|info <tunnel>[/n] ...`: the machine and the paths in what it runs; `vstun cat|ls|stat|rm|
     mkdir <tunnel> <path>`, `vstun get <tunnel> <remote>`, `vstun put <tunnel> <local> <remote>`: that path.
   Answers `{ hosts: [{ where, paths: [{ p, op }] }], local }`, `local` being the command line with those commands taken
   out, so a path that lives on the other machine is not ALSO taken for a local one. */
const SSH_ARG = new Set('b c D E e F I i J L l m O o p Q R S W w B'.split(' ').map((x) => '-' + x));
function simpleCommands(cmd) {
	const out = []; let cur = '', q = null;
	for (let i = 0; i < cmd.length; i++) {
		const ch = cmd[i];
		if (q) { cur += ch; if (ch === q && cmd[i - 1] !== '\\') q = null; continue; }
		if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
		if (ch === ';' || ch === '\n' || ch === '|' || (ch === '&' && cmd[i + 1] === '&')) { out.push(cur); cur = ''; if (cmd[i + 1] === ch) i++; continue; }
		cur += ch;
	}
	out.push(cur); return out.map((x) => x.trim()).filter(Boolean);
}
function words(s) {
	const out = []; let cur = '', q = null, any = false;
	for (const ch of s) {
		if (q) { if (ch === q) q = null; else cur += ch; continue; }
		if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
		if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; continue; }
		cur += ch;
	}
	if (cur || any) out.push(cur);
	return out;
}
function remotePaths(text) { // paths inside what is run over there: /abs, ~/x, C:\x
	const out = [], re = /(?:^|[\s"'=(<>|;&])((?:~\/|\/)[\w.@+-]+(?:\/[\w.@+-]+)*\/?|[A-Za-z]:\\[\w.@+\\ -]*[\w.@+-])/g; let m;
	while ((m = re.exec(text)) && out.length < 6) {
		const p = m[1].replace(/\\/g, '/'); if (/^\/(dev|proc|sys|usr\/bin|bin|usr\/lib|lib)(\/|$)/.test(p) || p.length < 2) continue;
		const before = text.slice(Math.max(0, m.index - 24), m.index + 1);
		out.push({ p, op: /(^|[\s'";&|])(rm|mv|cp|tee|mkdir|touch|del|copy|move|sed\s+-i|Set-Content|Out-File|Remove-Item)\s[^|;&]*$|>>?\s*$/.test(before) ? 'write' : /(^|[\s'";&|])(cat|head|tail|less|type|Get-Content|grep|rg|ls|dir|find|stat|wc|Get-ChildItem)\s[^|;&]*$/.test(before) ? 'read' : 'bash' });
	}
	return out;
}
export function shellRemote(command) {
	const cmds = simpleCommands(String(command || '').slice(0, 4000)), hosts = [], local = [];
	const at = (where) => { where = where.replace(/^[\w.-]+@/, '').replace(/\/\d+$/, ''); if (!HOSTISH.test(where) || /^(localhost|127\.0\.0\.1)$/.test(where)) return null; let h = hosts.find((x) => x.where === where); if (!h) hosts.push(h = { where, paths: [] }); return h; };
	const put = (h, p, op) => { if (h && p && !h.paths.some((x) => x.p === p) && h.paths.length < 8) h.paths.push({ p, op }); };
	for (const c of cmds) {
		const w = words(c); let k = 0;
		while (k < w.length && (/^\w+=/.test(w[k]) || /^(sudo|nohup|time|exec|env|command|timeout)$/.test(w[k]) || (w[k - 1] === 'timeout' && /^[\d.]+[smh]?$/.test(w[k])))) k++;
		const prog = (w[k] || '').split('/').pop(); let h = null;
		if (prog === 'ssh') {
			let j = k + 1; while (j < w.length && w[j][0] === '-') j += SSH_ARG.has(w[j].slice(0, 2)) && w[j].length === 2 ? 2 : 1;
			h = w[j] ? at(w[j]) : null; if (h) for (const x of remotePaths(w.slice(j + 1).join(' '))) put(h, x.p, x.op);
		} else if (prog === 'scp' || prog === 'rsync') {
			w.slice(k + 1).forEach((x, i, all) => { const m = /^(?:[\w.-]+@)?([A-Za-z0-9][\w.-]{1,60}):(.*)$/.exec(x); if (m && !/^[A-Za-z]$/.test(m[1])) { const hh = at(m[1]); if (hh) { h = hh; put(hh, m[2] || '~', i === all.length - 1 ? 'write' : 'read'); } } });
		} else if (prog === 'vstun') {
			const sub = w[k + 1], rest = w.slice(k + 2).filter((x, i, all) => !(x[0] === '-' && x !== '-' && x !== '--') && !/^--(timeout|shell|cwd)$/.test(all[i - 1] || ''));
			if (/^(run|sh|exec|open|shell|info|wait|interrupt|cat|ls|stat|rm|mkdir|get|put)$/.test(sub) && rest[0]) {
				h = at(rest[0]); const norm = (x) => String(x || '').replace(/\\/g, '/');
				if (/^(cat|stat)$/.test(sub)) put(h, norm(rest[1]), 'read'); else if (sub === 'ls') put(h, norm(rest[1]), 'search'); else if (/^(rm|mkdir)$/.test(sub)) put(h, norm(rest[1]), 'write');
				else if (sub === 'get') put(h, norm(rest[1]), 'read'); else if (sub === 'put') put(h, norm(rest[2]), 'write');
				else if (h) for (const x of remotePaths(rest.slice(1).filter((y) => y !== '--').join(' '))) put(h, x.p, x.op);
			}
		}
		if (!h) local.push(c);
	}
	return { hosts, local: local.join(' ; ') };
}
function remoteOf(name, input) {
	const out = [], add = (where, p, op) => { const path = `@${where}:${String(p || '').replace(/^\/+/, '').slice(0, 200)}`; if (!out.some((x) => x.path === path)) out.push({ path, op, remote: where }); };
	const url = (u, op) => { try { const x = new URL(u); if (!x.hostname.includes('.') || /[$%{]/.test(x.host)) return; add('web', x.host + (x.pathname.split('/').filter(Boolean)[0] ? '/' + x.pathname.split('/').filter(Boolean)[0] : ''), op); } catch {} };
	if (name === 'WebFetch') url(input.url, 'read');
	else if (name === 'WebSearch') add('web', 'search', 'search');
	else if (name.startsWith('mcp__') && name !== 'mcp__build__run_script') {
		const [, server, ...tool] = name.split('__'), svc = server.replace(/^claude_ai_/, '').replace(/^plugin_([^_]+)_\1$/, '$1').replace(/^plugin_/, '').replace(/_/g, ' '), t = tool.join('_'); SERVICES.add(svc);
		add(svc, t, /^(get|read|list|search|query|fetch|find|download|check)/i.test(t) ? 'read' : /^(create|send|update|delete|write|upload|post|reply|trash|share)/i.test(t) ? 'write' : 'bash');
	} else if (name === 'Bash' && typeof input.command === 'string') {
		const cmd = input.command.slice(0, 4000); let m;
		for (const hst of shellRemote(cmd).hosts) { if (!hst.paths.length) add(hst.where, '', 'bash'); for (const x of hst.paths) add(hst.where, x.p, x.op); }
		const ur = /https?:\/\/[^\s"'<>)]+/g; let n = 0;
		while ((m = ur.exec(cmd)) && n++ < 3) if (!/\/\/(127\.0\.0\.1|localhost|10\.|192\.168\.)/.test(m[0])) url(m[0], 'bash');
	}
	if (typeof (input.file_path || input.path) === 'string') { const p = input.file_path || input.path; if (/^\/Users\//.test(p)) add('mac', p, FILE_TOOLS[name] || 'read'); else if (/^[A-Za-z]:\\/.test(p)) add('windows', p.replace(/\\/g, '/'), FILE_TOOLS[name] || 'read'); }
	return out;
}

/* One name per place (lib/vizplace.mjs; Ben, 2026-11-19: "represent elsewhere and web locations more consistently"): a place
   elsewhere is rewritten to its canonical `@` path, so one site or machine is one place however it was reached:
   `@web:www.office.com/x` and `@Microsoft 365:search` → `@web:office.com/…`, `@work-maclocal:/x` → `@work-mac:/x`,
   `@Gmail:search_threads` → `@web:mail.google.com/search_threads`; `@web:search` (WebSearch) stays. placeInfo() answers how the
   page groups and draws it: `web: true` for the web region of the map (sites, and connectors of a known company), else the
   region of other places (machines, local MCP servers). */
/* Is `@<where>:` a service (a connector or MCP server) or a machine? Seen-state alone is not enough (after a restart the history
   slider meets old `@Gmail:…` digests before any Gmail call), so: an MCP server seen in a tool name, one configured in either
   account's ~/.claude.json (read once), a name with a space (claude.ai connectors), or a known company's service. A place
   remoteOf() got from ssh/scp/vstun is a machine whatever its name (`Bens-MacBook-Pro`): pathsOf passes that hint. */
const SERVICES = new Set();
let MCP_CONF = null;
function mcpConfigured() {
	if (MCP_CONF) return MCP_CONF; MCP_CONF = new Set();
	for (const f of [path.join(HOME, '.claude.json'), path.join(HOME, '.claude-work', '.claude.json')]) {
		try { const j = JSON.parse(readFileSync(f, 'utf8')); const add = (o) => { for (const k of Object.keys(o || {})) MCP_CONF.add(k.replace(/[^A-Za-z0-9_-]/g, '_').replace(/_/g, ' ')); }; add(j.mcpServers); for (const pr of Object.values(j.projects || {})) add(pr?.mcpServers); } catch {} // state-ok: Claude Code's MCP settings, read only
	}
	return MCP_CONF;
}
const svcHint = (where) => (SERVICES.has(where) || /\s/.test(where) || mcpConfigured().has(where) || placeOf(where, 'service').brand || placeOf(where, 'service').kind === 'web' ? 'service' : 'machine');
const isLocalHost = (h) => /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\])(:\d+)?$/i.test(h || '');
export function canonPlace(p, hint) {
	if (typeof p !== 'string' || p[0] !== '@') return p;
	const i = p.indexOf(':'); if (i < 2) return p;
	const where = p.slice(1, i), rest = p.slice(i + 1);
	if (where === 'mac' || where === 'windows') return p;
	if (where === 'web') {
		const [host, ...more] = rest.split('/'); if (!host || host === 'search') return p;
		if (isLocalHost(host)) return null; // this machine is not a place elsewhere
		const pl = placeOf(host, 'web'), tail = more.length ? '/' + more.join('/') : '';
		return pl.kind === 'machine' || pl.kind === 'lan' ? `@${pl.key}:${more.join('/')}` : `@web:${pl.key}${tail}`;
	}
	const pl = placeOf(where, hint || svcHint(where));
	if (pl.kind === 'web') return `@web:${pl.key}${rest ? '/' + rest.replace(/^\/+/, '') : ''}`;
	return `@${pl.kind === 'service' ? where : pl.key}:${rest}`;
}
// key: 'web:<site>' or 'at:<where>' (from a canonical path) → { name, group, kind, web }
export function placeInfo(key) {
	if (key === 'web:search') return { name: 'Web search', group: 'Search', kind: 'web', web: true };
	if (key.startsWith('web:')) { const pl = placeOf(key.slice(4), 'web'); return { name: pl.name, group: pl.group, kind: pl.kind, web: pl.kind === 'web' }; }
	const where = key.slice(3), pl = placeOf(where, where === 'mac' || where === 'windows' ? 'machine' : svcHint(where));
	if (pl.kind === 'service') return { name: pl.name, group: pl.brand ? pl.group : 'Services', kind: 'service', web: Boolean(pl.brand) }; // a connector of a known company is web; a local MCP server is not
	return { name: pl.name, group: pl.group, kind: pl.kind, web: pl.kind === 'web' };
}
export const placeKeyOf = (p) => { if (typeof p !== 'string' || p[0] !== '@') return null; const i = p.indexOf(':'), where = p.slice(1, i); return where === 'web' ? 'web:' + (p.slice(i + 1).split('/')[0] || 'search') : 'at:' + where; };
export function placesFor(paths) { const out = {}; for (const p of paths) { const k = placeKeyOf(p); if (k && !out[k]) out[k] = placeInfo(k); } return out; }
// a network call (lib/viz.mjs netOf, after fillGit) as a place on the map, when its call put none there itself
export function netPlace(n) {
	if (n.url && !n.search) { try { const u = new URL(n.url), seg = u.pathname.split('/').filter(Boolean)[0]; return canonPlace(`@web:${u.host}${seg ? '/' + seg : ''}`); } catch { return null; } }
	if (n.search) return '@web:search';
	if (!n.host || isLocalHost(n.host)) return null;
	// no URL: the place itself, never the command's words as a "page" (git push, gh pr view …)
	if (n.machine) return canonPlace(`@${n.host}:`);
	return canonPlace(n.host.includes('.') && !/\s/.test(n.host) ? `@web:${n.host}` : `@${n.host}:`);
	return null;
}

// tool_use input -> [{path, op}]
export function pathsOf(name, input, cwd) {
	const out = [], add = (p, op) => { const r = resolve(p, cwd); if (r && !out.some((x) => x.path === r)) out.push({ path: r, op }); };
	if (!input || typeof input !== 'object') return out;
	const far = remoteOf(String(name || ''), input).map((x) => ({ ...x, path: canonPlace(x.path, x.remote === 'web' || String(name).startsWith('mcp__') ? undefined : 'machine') })).filter((x) => x.path);
	if (far.some((x) => x.remote === 'mac' || x.remote === 'windows')) return far; // the path itself is on another machine
	if (FILE_TOOLS[name]) add(input.file_path || input.notebook_path || input.path, FILE_TOOLS[name]);
	else if (DIR_TOOLS[name]) {
		if (name === 'Glob' && typeof input.pattern === 'string' && /^[/~]/.test(input.pattern)) add(input.pattern.replace(/\/[^/]*[*?[{].*$/, ''), 'search'); // an absolute pattern says where it looks
		else add(input.path || cwd, 'search');
	} else if (name === 'Bash' && typeof input.command === 'string') {
		const cmd = shellRemote(input.command).local; /* what runs on another machine is not looked through for local paths */
		const re = /(?:^|[\s"'=(<>|;&])((?:~|\/)(?:[\w.@+-]+\/?)+)/g; // not after a colon: host:/path is another machine's
		let m, n = 0;
		while ((m = re.exec(cmd)) && n < 6) {
			const p = m[1].replace(/\/$/, '');
			if (/^\/(dev|proc|sys|usr|bin|etc|lib|opt|var|run)(\/|$)/.test(p) || p === '/' || p === '~') continue;
			add(p, /(^|\s)(rm|mv|cp|tee|mkdir|touch|sed\s+-i)\s|>>?\s*$/.test(cmd.slice(Math.max(0, m.index - 30), m.index + 1)) ? 'write' : 'bash'); n++;
		}
		const cd = /(?:^|&&|;)\s*cd\s+("?)([^\s"&;]+)\1/.exec(cmd);
		if (cd && !n) add(cd[2], 'bash');
	}
	for (const x of far) out.push(x);
	return out;
}
function resolve(p, cwd) {
	if (typeof p !== 'string' || !p || p.length > 1000 || /[\n\0]/.test(p)) return null;
	if (p === '~' || p.startsWith('~/')) p = HOME + p.slice(1);
	else if (!p.startsWith('/')) { if (!cwd) return null; p = path.join(cwd, p); }
	return path.normalize(p).replace(/\/$/, '') || '/';
}
const clip = (s, n) => { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// how big a change was, in lines: the longer of what an Edit replaced and what it put there, or what a Write wrote
// (the page draws a change's line thicker for it; inputs are clipped upstream, so a very large one is a floor)
const nl = (x) => typeof x === 'string' && x ? x.split('\n').length : 0;
export function editLines(name, i) {
	i = i && typeof i === 'object' ? i : {};
	if (name === 'Write') return nl(i.content);
	if (Array.isArray(i.edits)) return i.edits.reduce((n, e) => n + Math.max(nl(e?.old_string), nl(e?.new_string)), 0);
	return Math.max(nl(i.old_string), nl(i.new_string), nl(i.new_source));
}

// What a shell command is, in a word (Ben, 2026-11-18: "commands that touch files should be a dot with its own file access
// branches. group command types"): the first real program of the command line (after `cd x &&`, VAR=…, sudo, env, nohup,
// time, `build-progress run --`), folded into a family so the page can group commands: git, node, python, search, read,
// files (things that change or move files), net, system, build; anything else is its own name.
const FAMILY = [['git', /^(git|gh)$/], ['node', /^(node|npm|npx|pnpm|yarn|bun|deno|tsc|vitest|jest)$/], ['python', /^(python[\d.]*|pip[\d.]*|uv|pytest|ipython|conda)$/], ['search', /^(rg|grep|egrep|find|fd|ls|tree|locate|which)$/],
	['read', /^(cat|head|tail|less|wc|diff|stat|file|jq|sort|cut|uniq|awk|xxd|strings|md5sum|sha256sum|du)$/], ['files', /^(sed|tee|cp|mv|rm|mkdir|touch|chmod|chown|ln|rsync|tar|zip|unzip|ar|zstd|dd|truncate)$/],
	['net', /^(curl|wget|ssh|scp|ping|nc|dig|vstun|ss|ip)$/], ['system', /^(systemctl|journalctl|ps|kill|pkill|fuser|docker|podman|df|free|top|uname|systemd-run|loginctl|cjob|notify)$/], ['build', /^(make|cmake|cargo|go|gcc|g\+\+|clang|xcodebuild|swift|javac|mvn|gradle)$/]];
export function cmdType(command) {
	let c = String(command || '').trim().slice(0, 2000);
	for (let i = 0; i < 6; i++) {
		const was = c;
		c = c.replace(/^\(+\s*/, '').replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/, '').replace(/^(\w+=("[^"]*"|'[^']*'|\S*)\s+)+/, '').replace(/^(sudo|nohup|time|exec|command)\s+(-\S+\s+)*/, '').replace(/^timeout\s+(-\S+\s+)*\S+\s+/, '')
			.replace(/^env\s+((-u\s+\S+|-i|\w+=\S*)\s+)*/, '').replace(/^build-progress\s+run\s+(-l\s+("[^"]*"|'[^']*'|\S+)\s+)?--\s+/, '').replace(/^(source|\.)\s+\S+\s*(&&|;)\s*/, '');
		if (c === was) break;
	}
	const bin = (/^[^\s|;&<>()]+/.exec(c)?.[0] || '').split('/').pop().replace(/^["']|["']$/g, '');
	if (!bin || !/^[\w.+][\w.+-]{0,29}$/.test(bin) || /^(for|while|if|until|case|echo|printf|true|false|test|set|export|read|sleep|wait)$/.test(bin)) return 'shell';
	for (const [name, re] of FAMILY) if (re.test(bin)) return name;
	return bin;
}

// every tool call by kind (Ben, 2026-11-18: "should also visualize tool calls. distinguish between edits, reads or commands and such")
export function kindOf(name) {
	if (name === 'Read' || name === 'NotebookRead') return 'read';
	if (name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit') return 'edit';
	if (name === 'Write') return 'write';
	if (/^(Grep|Glob|LS|ToolSearch)$/.test(name)) return 'search';
	if (/^(Bash|BashOutput|KillShell|KillBash|Monitor|TaskStop)$/.test(name) || name === 'mcp__build__run_script') return 'command';
	if (/^(WebFetch|WebSearch)$/.test(name) || /^mcp__.*(fetch|browser|chrome)/i.test(name)) return 'web';
	if (/^(Agent|Task|SendMessage|Workflow)$/.test(name)) return 'agent';
	if (/^(AskUserQuestion|ExitPlanMode)$/.test(name)) return 'ask';
	if (/^(TodoWrite|TaskCreate|TaskUpdate)$/.test(name)) return 'plan';
	return 'other';
}
/* What a call reaches over the network, and a link for it (Ben, 2026-11-19: "show more network I/O in the visualizer, meaning
   internet calls and network activity from processes and tool calls. Also show relevant links from them so Ben can click
   them"). From the call's own input only: a fetched page, a search (linked to the same search), URLs in a shell command,
   git / gh (the repository, filled in from the folder's remote by the snapshot: `git: true`), npm / pip installs (the
   package's page), ssh-like hosts, and the claude.ai connectors by their site. Secrets in a URL (userinfo, token-like query
   values) are cut out. At most 4 a call. */
const SITES = [[/(^|\.)github\.com$|(^|\.)githubusercontent\.com$/, 'GitHub'], [/(^|\.)anthropic\.com$|^claude\.ai$|(^|\.)claude\.com$/, (h) => (h === 'api.anthropic.com' ? 'Anthropic API' : h)], [/(^|\.)npmjs\.(com|org)$/, 'npm'], [/(^|\.)pypi\.org$|^files\.pythonhosted\.org$/, 'PyPI']];
export function siteName(host) {
	const h = String(host || '').toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '');
	for (const [re, name] of SITES) if (re.test(h)) return typeof name === 'function' ? name(h) : name;
	return h;
}
const SECRET_KEY = /(^|[_.-])(token|secret|passw(or)?d|pwd|pass|signature|sig|api[-_]?key|key|auth|authorization|credential|session|code|jwt|private[-_]?key|access[-_]?key)s?($|[_.-])/i;
export function cleanUrl(u) {
	if (typeof u !== 'string') return null;
	let x; try { x = new URL(u); } catch { return null; }
	if (!/^https?:$/.test(x.protocol) || !/^([a-z0-9-]+\.)+[a-z]{2,}$|^\d{1,3}(\.\d{1,3}){3}$/i.test(x.hostname)) return null; // a real name or address: not http://x/ or a shell variable
	if (/^(127(\.\d{1,3}){3}|0\.0\.0\.0)$/.test(x.hostname)) return null; // this machine itself is not the network
	x.username = ''; x.password = ''; x.hash = ''; // a fragment can carry a token too
	for (const k of [...new Set(x.searchParams.keys())]) if (SECRET_KEY.test(k)) x.searchParams.set(k, '…');
	// tokens that sit in the path: a bot token, a webhook's last parts, any long random-looking part that is not a plain hex id
	x.pathname = x.pathname.split('/').map((seg) => (/^bot\d+:[\w-]{20,}$/.test(seg) || (seg.length >= 32 && /^[\w-]+$/.test(seg) && !/^[0-9a-f]+$/i.test(seg) && /\d/.test(seg) && /[a-z]/i.test(seg)) ? '…' : seg)).join('/');
	if (/(^|\.)hooks\.slack\.com$/.test(x.hostname)) x.pathname = '/services/…';
	let out = x.href; if (out.length > 400) { x.search = ''; out = x.href; }
	return out.length > 400 ? x.origin + '/' : out; // never a cut-off address: that would be a broken link
}
const NET_CLIENT = /^(curl|wget|http|https|xh|aria2c|yt-dlp|gh|git|open|xdg-open|lynx|w3m|docker|podman|skopeo|pip3?|uv|npm|npx|pnpm|yarn|cargo|go|brew|rclone|aws|gcloud|az|kubectl)$/;
const CONNECTORS = [[/^mcp__claude_ai_Microsoft_365__/, 'https://www.office.com/'], [/^mcp__claude_ai_Notion__/, 'https://www.notion.so/'], [/^mcp__claude_ai_Linear__/, 'https://linear.app/'], [/^mcp__claude_ai_GitHub__/, 'https://github.com/'], [/^mcp__claude_ai_Gmail__/, 'https://mail.google.com/'], [/^mcp__claude_ai_Google_Calendar__/, 'https://calendar.google.com/'], [/^mcp__claude_ai_Google_Drive__/, 'https://drive.google.com/'], [/^mcp__claude_ai_Claude_Docs__/, 'https://claude.ai/'], [/^mcp__claude_ai_Slack__/, 'https://app.slack.com/'], [/^mcp__robinhood/, 'https://robinhood.com/'], [/^mcp__google-flights__/, 'https://www.google.com/travel/flights']];
export function netOf(name, input) {
	const i = input && typeof input === 'object' ? input : {}, out = [], seen = new Set();
	const add = (url, what, extra = {}) => { const u = url ? cleanUrl(url) : null; if (url && !u) return; const host = extra.host || (u ? new URL(u).host : null); if (!host && !extra.git) return; const k = u || host || 'git'; if (seen.has(k) || out.length >= 4) return; seen.add(k); out.push({ host: host || null, site: extra.search ? 'Web search' : extra.connector ? host : host ? siteName(host) : null, ...(u ? { url: u } : {}), what: clip(what, 90), ...extra }); };
	name = String(name || '');
	if (name === 'WebFetch' && typeof i.url === 'string' && i.url) add(/^https?:/i.test(i.url) ? i.url : 'https://' + i.url, 'fetched the page');
	else if (name === 'WebSearch' && i.query) add('https://duckduckgo.com/?q=' + encodeURIComponent(String(i.query).slice(0, 200)), 'searched: ' + i.query, { host: 'Web search', search: true, page: true });
	else if (name === 'Bash' && typeof i.command === 'string') {
		const c = i.command.slice(0, 6000); let away = null; // a `cd` earlier in the command: git then works in THAT folder
		// read per simple command, quotes respected, nothing after a heredoc starts: a URL counts only as an argument of something
		// that goes out (a script's or a test's text is full of URLs it never opens)
		for (const sc of simpleCommands(c)) {
			if (/(?<!<)<<-?(?!<)\s*['"]?\w/.test(sc)) break;
			const w = words(sc); while (w.length && (/^[A-Za-z_]\w*=/.test(w[0]) || /^(sudo|env|time|nohup|timeout|build-progress|run|--|-\S+|\d+[smh]?)$/.test(w[0]))) w.shift();
			const cmd = w[0] || '', args = w.slice(1), plain = args.filter((x) => !x.startsWith('-'));
			if (cmd === 'cd') { away = plain[0] && plain[0][0] === '/' ? plain[0] : false; continue; }
			if (!NET_CLIENT.test(cmd)) continue;
			let urls = 0; for (const u of args) if (/^https?:\/\//i.test(u) && !/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(u)) { add(u.replace(/[.,]+$/, ''), `${cmd}: requested by a command`); urls++; }
			if (cmd === 'git') {
				let k = 0, dir = away; while (k < args.length && args[k].startsWith('-')) { if (args[k] === '-C' && args[k + 1]) { dir = args[k + 1][0] === '/' ? args[k + 1] : false; k++; } else if (args[k] === '-c') k++; k++; }
				const sub = args[k], rest = args.slice(k + 1).filter((x) => !x.startsWith('-'));
				if (/^(push|pull|fetch|clone|ls-remote)$/.test(sub || '') && !urls && rest[0] !== '.' && !/^[./~]/.test(rest[0] || '')) add(null, 'git ' + sub, { git: true, ...(dir ? { dir } : dir === false ? { nodir: true } : {}) });
			} else if (cmd === 'gh' && /^(pr|issue|run|release|repo|api|workflow)$/.test(plain[0] || '')) {
				const num = plain.find((x) => /^#?\d+$/.test(x)), ri = args.findIndex((x) => x === '-R' || x === '--repo'), repo = ri >= 0 && /^[\w.-]+\/[\w.-]+$/.test(args[ri + 1] || '') ? args[ri + 1] : null;
				const ref = num && (plain[0] === 'pr' || plain[0] === 'issue') ? (plain[0] === 'pr' ? 'pull/' : 'issues/') + num.replace('#', '') : null, what = `gh ${plain[0]}${plain[1] && !/^#?\d+$/.test(plain[1]) ? ' ' + plain[1] : ''}${num ? ' #' + num.replace('#', '') : ''}`;
				if (repo) add(`https://github.com/${repo}${ref ? '/' + ref : ''}`, what); else add(null, what, { git: true, host: 'github.com', ...(ref ? { ref } : {}), ...(away ? { dir: away } : away === false ? { nodir: true } : {}) });
			} else if (/^(npm|pnpm|yarn)$/.test(cmd) && /^(install|i|add)$/.test(plain[0] || '')) {
				for (const p of plain.slice(1).filter((x) => /^(@[\w.-]+\/)?[a-z0-9][\w.-]*(@[\w.^~-]+)?$/i.test(x)).slice(0, 2)) add('https://www.npmjs.com/package/' + p.replace(/(?!^)@[^/]*$/, ''), 'npm: ' + p, { page: true });
			} else if (/^pip3?$/.test(cmd) && plain[0] === 'install' || cmd === 'uv' && plain[0] === 'pip' && plain[1] === 'install') {
				const from = args.indexOf('install') + 1, names = []; for (let k = from; k < args.length; k++) { if (/^(-r|-c|-e|--requirement|--constraint|--editable|-i|--index-url|--extra-index-url|-f|--find-links|--target|-t)$/.test(args[k])) { k++; continue; } if (!args[k].startsWith('-') && /^[a-z0-9][\w.-]*(\[[\w,.-]+\])?([=<>~!]=?[\w.*]+)?$/i.test(args[k]) && !/\.(txt|whl|gz|zip|toml)$/i.test(args[k])) names.push(args[k]); }
				for (const p of names.slice(0, 2)) add('https://pypi.org/project/' + p.replace(/[\[=<>~!].*$/, '') + '/', 'pip: ' + p, { page: true });
			}
		}
		for (const hst of shellRemote(c).hosts.slice(0, 2)) if (hst.where && !/^(tunnel|vstun)$/.test(hst.where)) add(null, 'ran on ' + hst.where, { host: hst.where, machine: true });
	} else {
		const con = CONNECTORS.find(([re]) => re.test(name));
		if (typeof i.url === 'string' && /^https?:/i.test(i.url)) add(i.url, name.startsWith('mcp__') ? name.split('__').slice(2).join(' ') : name);
		else if (con) add(con[1], name.split('__').slice(2).join(' ').replace(/_/g, ' '), { page: true });
		else { // any other claude.ai connector (Confluence and Jira through Atlassian, Microsoft 365, ...): a site by its own name, no link known
			const m = /^mcp__claude_ai_([A-Za-z0-9_]+?)__(.+)$/.exec(name);
			if (m) add(null, m[2].replace(/_/g, ' '), { host: m[1].replace(/_/g, ' '), page: true, connector: true });
		}
	}
	return out;
}
export function labelOf(name, i) {
	i = i && typeof i === 'object' ? i : {};
	const base = (p) => String(p || '').split('/').filter(Boolean).pop() || String(p || '');
	name = String(name || '');
	if (name === 'Bash') return clip(i.description || i.command, 90);
	if (i.file_path || i.notebook_path) return base(i.file_path || i.notebook_path);
	if (name === 'Grep' || name === 'Glob') return clip(i.pattern, 60);
	if (name === 'WebFetch') { try { return new URL(i.url).host; } catch { return clip(i.url, 60); } }
	if (name === 'WebSearch') return clip(i.query, 60);
	if (name === 'Agent' || name === 'Task') return clip(i.description || i.subagent_type, 60);
	if (name === 'mcp__build__run_script') return clip(i.description || 'script', 60);
	if (name.startsWith('mcp__')) return name.split('__').slice(2).join(' ') || name;
	return clip(i.subject || i.description || i.query || i.path || '', 60);
}

// The plan a chat keeps (Ben, 2026-11-18: "make sure subtasks are visualized and also subagents and their tasks"): the latest
// TodoWrite list, or the TaskCreate / TaskUpdate calls replayed in order (a created task's number is read from its result,
// "Task #3 created"; else they are counted). One list per author: the chat itself (`by` null) or a subagent.
export function planFrom(steps) { // steps oldest first: { name, input, result, by }
	const lists = new Map();
	const of = (by) => { let l = lists.get(by); if (!l) lists.set(by, l = { items: new Map(), n: 0 }); return l; };
	for (const s of steps) {
		const i = s.input && typeof s.input === 'object' ? s.input : {}, l = of(s.by || null);
		if (s.name === 'TodoWrite' && Array.isArray(i.todos)) { l.items = new Map(i.todos.slice(0, 60).map((t, k) => [String(k), { text: clip(t?.content || t?.activeForm, 140), status: STATUS.includes(t?.status) ? t.status : 'pending' }])); }
		else if (s.name === 'TaskCreate') { if (s.err) continue; l.n++; const id = /#(\d+)/.exec(s.result || '')?.[1] || String(l.n); l.items.set(id, { text: clip(i.subject || i.description, 140), status: 'pending' }); }
		else if (s.name === 'TaskUpdate') {
			const id = String(i.taskId), own = l.items.has(id) ? l : [...lists.values()].find((o) => o.items.has(id)), x = own?.items.get(id); if (!x) continue; // a subagent may update the chat's task
			if (i.status === 'deleted') own.items.delete(id); else { if (STATUS.includes(i.status)) x.status = i.status; if (i.subject) x.text = clip(i.subject, 140); }
		}
	}
	const out = [];
	for (const [by, l] of lists) for (const x of l.items.values()) if (out.length < 80) out.push({ ...x, by });
	return out;
}
const STATUS = ['pending', 'in_progress', 'completed'];

// Recent conversations build is not running (Ben, 2026-11-18: "should also account for each of the recent existing
// conversations as well ... continuously fading out as time passes"): the tail of a transcript, read straight from disk, as
// the same events a View holds, each with the time it really happened. It also gives a loaded chat's replayed history its
// times (by tool-use id). Kept per file until the file grows. Subagents' own transcripts (side files) are not read.
const TAIL_BYTES = 8 << 20, tails = new Map();
export async function tailEvents(file) {
	let st; try { st = await fs.stat(file); } catch { return null; }
	const was = tails.get(file); if (was && was.size === st.size) return was.res;
	const start = Math.max(0, st.size - TAIL_BYTES), fh = await fs.open(file, 'r');
	let text; try { const buf = Buffer.alloc(st.size - start); await fh.read(buf, 0, buf.length, start); text = buf.toString('utf8'); } finally { await fh.close(); }
	const events = [], times = new Map(); let seq = 0;
	const lines = text.split('\n'); if (start > 0) lines.shift();
	for (const line of lines) {
		if (line.length < 40 || line.startsWith('{"type":"api-request') || !(line.includes('"type":"assistant"') || line.includes('"tool_result"'))) continue;
		let m; try { m = JSON.parse(line); } catch { continue; }
		if (m.isSidechain || !Array.isArray(m.message?.content)) continue;
		const at = Date.parse(m.timestamp) || null;
		if (m.type === 'assistant') {
			const blocks = [];
			for (const b of m.message.content) {
				if (b?.type === 'tool_use') { blocks.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input }); if (at) times.set(b.id, at); }
				else if (b?.type === 'text' && b.text?.trim()) blocks.push({ type: 'text', text: b.text });
				else if (b?.type === 'thinking' && b.thinking?.trim()) blocks.push({ type: 'thinking', text: b.thinking });
			}
			if (blocks.length) events.push({ t: 'assistant', seq: ++seq, at, parent: null, blocks });
		} else if (m.type === 'user') for (const b of m.message.content) if (b?.type === 'tool_result') events.push({ t: 'tool_result', seq: ++seq, at, id: b.tool_use_id, isError: Boolean(b.is_error), text: typeof b.content === 'string' ? b.content.slice(0, 200) : (Array.isArray(b.content) ? b.content.find((x) => x?.type === 'text')?.text || '' : '').slice(0, 200) });
	}
	const res = { events, times, seq };
	if (tails.size > 80) tails.delete(tails.keys().next().value);
	tails.set(file, { size: st.size, res });
	return res;
}
// a conversation with no View (or an unloaded one), from its transcript alone: never running, so nothing is open
export async function agentFromFile(row, file) {
	const tail = await tailEvents(file); if (!tail || !tail.events.length) return null;
	const pseudo = tail.pseudo ||= { id: row.id, cwd: row.cwd, events: tail.events, seq: tail.seq, epoch: 'file', histSeq: 0 };
	pseudo.cwd = row.cwd;
	const { touches, calls, thinking, said, lastAt, plan } = scan(pseudo);
	const shut = (x) => x.open ? { ...x, open: false } : x;
	return { id: row.id, title: row.title || path.basename(row.cwd || '') || row.id.slice(0, 8), cwd: row.cwd, account: row.account, mark: row.mark || null, state: 'asleep', awake: false, working: false, since: null, activity: null,
		model: row.model || null, context: row.context ?? null, lastAt: lastAt || row.last || null, thinking, said, touches: touches.map(shut), calls: calls.map(shut), subagents: [], plan, tasks: [], progress: [] };
}

// What one View has been doing, from its event log. The scan is kept per view until its log grows (two pages polling every
// 2 s would otherwise walk up to 4000 events per chat each time). Events replayed from the transcript (seq <= v.histSeq)
// carry the time they were LOADED, so they get no time at all here.
const scans = new WeakMap();
function scan(v) {
	const was = scans.get(v);
	if (was && was.seq === v.seq && was.epoch === v.epoch && was.hist === v.histSeq) return was.res;
	const evs = Array.isArray(v.events) ? v.events : [], from = Math.max(0, evs.length - SCAN_EVENTS), hist = v.histSeq || 0;
	const done = new Map(), touches = [], calls = [], subs = new Map(), steps = [];
	let thinking = null, said = null, lastAt = 0;
	for (let i = evs.length - 1; i >= from; i--) {
		const e = evs[i]; if (!e) continue;
		const at = e.at && !(e.seq <= hist) ? e.at : null;
		if (at && at > lastAt) lastAt = at;
		if (e.t === 'tool_result') { done.set(e.id, { err: e.isError === true, text: typeof e.text === 'string' ? e.text.slice(0, 200) : '', at: e.at && !(e.seq <= hist) ? e.at : null }); continue; }
		if (e.t !== 'assistant' || !Array.isArray(e.blocks)) continue;
		for (let j = e.blocks.length - 1; j >= 0; j--) {
			const b = e.blocks[j]; if (!b) continue;
			if (!e.parent && b.type === 'thinking' && b.text && !thinking) thinking = { text: clip(b.text, 2000), at };
			else if (b.type === 'text' && b.text) {
				if (!e.parent && !said) said = { text: clip(b.text, 600), at };
				if (e.parent && !subs.get(e.parent)?.said) subs.set(e.parent, { ...(subs.get(e.parent) || {}), said: clip(b.text, 400) });
			} else if (b.type === 'tool_use' && typeof b.name === 'string') {
				const r = done.get(b.id), by = e.parent || null, open = !r && !(e.seq <= hist); // a replayed call with no result was cut off, it is not running
				if (calls.length < MAX_CALLS) calls.push({ id: b.id, kind: kindOf(b.name), tool: b.name, label: labelOf(b.name, b.input), at, open, err: Boolean(r?.err), ...(r?.err && r.text ? { errText: clip(r.text, 160) } : {}), ...(() => { const n = netOf(b.name, b.input); return n.length ? { net: n } : {}; })(), by, dur: at && r?.at && r.at >= at ? r.at - at : null, ...(b.name === 'Bash' ? { cmd: cmdType(b.input?.command), host: shellRemote(b.input?.command).hosts[0]?.where } : {}) });
				if (touches.length < MAX_TOUCHES) for (const t of pathsOf(b.name, b.input, v.cwd)) touches.push({ ...t, call: b.id, tool: b.name, at, open, by, ...(r?.err ? { err: true } : {}), ...(t.op === 'edit' || t.op === 'write' ? { lines: editLines(b.name, b.input) } : {}) });
				if (b.name === 'TodoWrite' || b.name === 'TaskCreate' || b.name === 'TaskUpdate') steps.push({ name: b.name, input: b.input, result: r?.text, err: Boolean(r?.err), by });
				if (b.name === 'Agent' || b.name === 'Task') subs.set(b.id, { ...(subs.get(b.id) || {}), desc: clip(b.input?.description || b.input?.subagent_type || 'subagent', 120), prompt: clip(b.input?.prompt, 900), agent: b.input?.subagent_type || null, bg: Boolean(b.input?.run_in_background), open, at });
			}
		}
	}
	const res = { touches, calls, subs, thinking, said, lastAt: lastAt || null, plan: planFrom(steps.reverse()) };
	scans.set(v, { seq: v.seq, epoch: v.epoch, hist: v.histSeq, res });
	return res;
}
export function agentFrom(v, times) {
	let { touches, calls, subs, thinking, said, lastAt, plan } = scan(v);
	if (times?.size) { // replayed history gets its real times from the transcript
		const fill = (key) => (x) => x.at == null && times.has(x[key]) ? { ...x, at: times.get(x[key]) } : x;
		touches = touches.map(fill('call')); calls = calls.map(fill('id'));
		if (!lastAt) lastAt = calls.reduce((m, c) => Math.max(m, c.at || 0), 0) || null;
	}
	const live = v.live, st = v.status(), tasks = st.tasks || [];
	// a subagent is running while its call is open or build still tracks its task; never on a chat that is asleep
	const subagents = !live ? [] : [...subs].filter(([id, s]) => s.desc && (s.open || tasks.some((t) => t.toolUseId === id))).map(([id, s]) => {
		const t = tasks.find((x) => x.toolUseId === id);
		return { id, desc: t?.description || s.desc, prompt: s.prompt || null, agent: t?.agent || s.agent || null, background: Boolean(t?.background ?? s.bg), said: t?.summary || s.said || null, lastTool: t?.lastTool || null, toolUses: t?.toolUses ?? null, since: t?.since || s.at || null };
	});
	return {
		id: v.id, title: st.title || path.basename(v.cwd || '') || v.id.slice(0, 8), cwd: v.cwd, account: v.account, mark: st.mark || null,
		state: st.state, awake: Boolean(live), working: Boolean(live?.working), since: st.since, activity: st.activity?.kind || null,
		model: st.model, context: st.context?.percent ?? null, lastAt, thinking, said, touches, calls, subagents, plan,
		tasks: tasks.filter((t) => t.type !== 'local_agent').map((t) => ({ id: t.id, type: t.type, description: clip(t.description, 160), since: t.since })),
		progress: (st.progress || []).map((p) => ({ label: p.label, frac: p.frac ?? p.fraction ?? null, done: Boolean(p.done), eta: p.eta ?? null }))
	};
}

// cgroup readings, keyed by the first 8 characters of the session id; cpu as % of one core since the previous call
let prev = new Map(), prevAt = 0, shared = null, sharedAt = 0;
// pages polling together share one reading (a second one a millisecond later would have no interval to measure over)
export function scopeUsage(root) {
	if (root) return readScopes(root);
	if (!shared || Date.now() - sharedAt > 900) { shared = readScopes(cgroupRoot()); sharedAt = Date.now(); }
	return shared;
}
// Per scope, per reading: cpu.stat and memory.current of the cgroup (the claude AND everything its tool calls run), and from
// its processes (cgroup.procs → /proc/<pid>/stat, /proc/<pid>/io): how much of the CPU is the tools' and not claude's own
// (`cpuTools`), disk bytes read and written per second (`io`: the scopes have no io controller, so this is per process, and a
// process that exits between two readings takes its last bytes with it), and how many processes the tools are (`procs`).
// Network (Ben, 2026-11-18: "should capture io and network utilization. tool call compute usage should be accounted for"):
// there is no per-cgroup counter, so one `ss -Htinp` lists every TCP socket with its owner pid and byte counters; the
// change per socket, summed over a scope's pids, is `net` {rx, tx} bytes/s (TCP only; a socket that opens and closes
// between two readings is missed). VIZ_NET=0 turns the ss call off.
const TICK_MS = 10, PAGE = 4096; // USER_HZ is 100 on Linux, pages are 4 kB on x86-64
let prevProc = new Map(), prevSock = new Map();
// `ss -Htinp` as sockets: who owns each (pids), how many bytes it has carried, and the far end it is connected to
export function parseSs(text) {
	const socks = new Map(); let head = null;
	for (const line of String(text || '').split('\n')) {
		if (!/^\s/.test(line)) { head = line; continue; }
		if (!head) continue;
		const pids = [...head.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1])), f = head.trim().split(/\s+/);
		const tx = Number(/bytes_acked:(\d+)/.exec(line)?.[1] || 0), rx = Number(/bytes_received:(\d+)/.exec(line)?.[1] || 0);
		const m = /^\[?(?:::ffff:)?([0-9a-fA-F:.]+?)\]?:(\d+)$/.exec(f[4] || '');
		if (pids.length) socks.set(f[3] + '>' + f[4], { pids, tx, rx, ip: m ? m[1] : null, port: m ? Number(m[2]) : null, state: f[0] });
		head = null;
	}
	return socks;
}
async function socketBytes() {
	if (process.env.VIZ_NET === '0') return null;
	const text = await new Promise((res) => execFile('ss', ['-Htinp'], { timeout: 1500, maxBuffer: 8 << 20 }, (err, out) => res(err ? null : out)));
	return text == null ? null : parseSs(text);
}
/* Who is at the other end (Ben, 2026-11-18, asked for "a better internet visualization" and chose destinations). A socket
   only gives an address, and TLS hides the name, so a name is the best of:
   1. `dns`: a site the chats themselves named (their `@web:` places) that resolves to this address;
   2. `known`: a short table of address ranges (Anthropic's API, GitHub);
   3. `ptr`: the address's reverse name, cut down to who runs it (… .cloudfront.net -> CloudFront, …1e100.net -> Google);
   4. `ip`: the bare address.
   Lookups run in the background and are remembered; a snapshot never waits for one. `lan` marks private addresses. */
const fwd = new Map(), rev = new Map(), fwdAt = new Map();
const KNOWN = [[/^160\.79\.10[45]\./, 'Anthropic API'], [/^140\.82\.1(1[2-9]|2[0-7])\./, 'GitHub'], [/^(185\.199\.10[89]|185\.199\.11[01])\./, 'GitHub Pages']];
const PTR = [[/\.bc\.googleusercontent\.com$/, 'Google Cloud'], [/\.1e100\.net$/, 'Google'], [/\.cloudfront\.net$/, 'CloudFront'], [/\.amazonaws\.com$/, 'AWS'], [/\.akamai(technologies|edge)?\.(com|net)$/, 'Akamai'], [/\.fastly\.net$/, 'Fastly'], [/\.azure\.com$|\.microsoft\.com$|\.msedge\.net$/, 'Microsoft'], [/\.github\.com$/, 'GitHub']];
export const isLan = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip || '');
export const isLoop = (ip) => /^(127\.|::1$|0\.0\.0\.0$)/.test(ip || '');
export function learnDomains(domains, now = Date.now()) {
	for (const d of domains) {
		if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d) || (fwdAt.get(d) || 0) > now - 600_000) continue;
		fwdAt.set(d, now); if (fwdAt.size > 400) fwdAt.delete(fwdAt.keys().next().value);
		dns.resolve4(d).then((ips) => { for (const ip of ips) fwd.set(ip, d); if (fwd.size > 2000) fwd.delete(fwd.keys().next().value); }).catch(() => {});
	}
}
export function nameOf(ip) {
	if (!ip) return { name: '?', kind: 'ip' };
	if (fwd.has(ip)) return { name: siteName(fwd.get(ip)), kind: 'dns', domain: fwd.get(ip) };
	for (const [re, name] of KNOWN) if (re.test(ip)) return { name, kind: 'known' };
	if (!rev.has(ip)) { rev.set(ip, null); if (rev.size > 3000) rev.delete(rev.keys().next().value); Promise.race([dns.reverse(ip), new Promise((_, no) => setTimeout(no, 2500))]).then((names) => { if (names?.[0]) rev.set(ip, names[0]); }).catch(() => {}); }
	const ptr = rev.get(ip);
	if (ptr) { for (const [re, name] of PTR) if (re.test(ptr)) return { name, kind: 'ptr', ptr }; return { name: isLan(ip) ? ptr.split('.')[0] : ptr.split('.').slice(-2).join('.'), kind: 'ptr', ptr }; }
	return { name: ip, kind: 'ip' };
}
const NOT_WORK = /^\/(dev|proc|sys|run|usr|lib|lib64|bin|sbin|etc|opt|var\/lib|memfd:)|\/node_modules\/|\/\.cache\/|\/site-packages\/|\.(so|pyc|ttf|woff2?)(\.|$)| \(deleted\)$|\/\.npm\/|^\/tmp\/claude-\d+\/|\/\.claude(-\w+)?\/|\/\.local\/(lib|share|opt)\//;
async function openFiles(pid) {
	let fds; try { fds = (await fs.readdir(`/proc/${pid}/fd`)).slice(0, 96); } catch { return []; }
	const out = new Set();
	await Promise.all(fds.map(async (fd) => { try { const t = await fs.readlink(`/proc/${pid}/fd/${fd}`); if (t[0] === '/' && !NOT_WORK.test(t) && t.length < 400) out.add(t); } catch {} }));
	return [...out].slice(0, 10);
}
async function readScopes(root) {
	const out = new Map(), now = Date.now(), next = new Map(), nextProc = new Map(), pidScope = new Map();
	let names = [];
	try { names = (await fs.readdir(root)).filter((n) => /^build-chat-[A-Za-z0-9]+-[a-z0-9]+\.scope$/.test(n)); } catch { return out; }
	const dtMs = now - prevAt, fresh = dtMs >= 500;
	await Promise.all(names.map(async (n) => {
		const key = n.split('-')[2];
		try {
			const [cpu, mem, procs] = await Promise.all([fs.readFile(path.join(root, n, 'cpu.stat'), 'utf8'), fs.readFile(path.join(root, n, 'memory.current'), 'utf8'), fs.readFile(path.join(root, n, 'cgroup.procs'), 'utf8').catch(() => '')]);
			const usec = Number(/usage_usec (\d+)/.exec(cpu)?.[1] || 0), bytes = Number(mem.trim()) || 0;
			next.set(n, usec);
			const was = prev.get(n), dt = dtMs * 1000;
			const pct = was != null && dt > 0 ? Math.max(0, (usec - was) / dt * 100) : null;
			const o = out.get(key) || { cpu: null, cpuTools: null, ram: 0, io: null, net: null, procs: 0 };
			o.ram += bytes;
			if (pct != null) o.cpu = (o.cpu || 0) + pct;
			out.set(key, o);
			const pids = procs.split('\n').filter(Boolean).slice(0, 400).map(Number);
			let main = null, own = 0, rd = 0, wr = 0, seen = false; const list = [];
			await Promise.all(pids.map(async (pid) => {
				pidScope.set(pid, key);
				const [st, io] = await Promise.all([fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => ''), fs.readFile(`/proc/${pid}/io`, 'utf8').catch(() => '')]);
				const close = st.lastIndexOf(')'); if (close < 0) return;
				const comm = st.slice(st.indexOf('(') + 1, close), f = st.slice(close + 2).split(' ');
				const ticks = Number(f[11]) + Number(f[12]), r = Number(/^read_bytes: (\d+)/m.exec(io)?.[1] || 0), w = Number(/^write_bytes: (\d+)/m.exec(io)?.[1] || 0);
				const p0 = prevProc.get(pid), start = Number(f[19]);
				// what it is, read once per process: its command line (clipped; the page shows it on hover)
				let cmd = p0 && p0.start === start ? p0.cmd : null;
				if (cmd == null) cmd = clip((await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).replace(/\0+/g, ' '), 160) || comm;
				nextProc.set(pid, { ticks, r, w, start, cmd });
				list.push({ pid, ppid: Number(f[1]), name: comm, cmd, rss: Number(f[21]) * PAGE, cpu: p0 && p0.start === start && dtMs > 0 ? Math.round(Math.max(0, ticks - p0.ticks) * TICK_MS / dtMs * 1000) / 10 : null, age: Math.max(0, Math.round(os.uptime() - start / 100)) });
				if (!p0) return;
				seen = true;
				if (comm === 'claude' && (main == null || pid < main)) { main = pid; own = Math.max(0, ticks - p0.ticks); }
				rd += Math.max(0, r - p0.r); wr += Math.max(0, w - p0.w);
			}));
			o.procs += Math.max(0, pids.length - 1);
			// its child processes (Ben, 2026-11-18: "can children processes be given visualization too?"): everything in the scope but
			// claude itself, with how deep under claude each one is; the 24 that weigh most
			const top = list.filter((x) => x.name === 'claude').sort((x, y) => x.pid - y.pid)[0]?.pid, byPid = new Map(list.map((x) => [x.pid, x]));
			const depth = (x, n = 0) => x.pid === top || n > 12 ? 0 : 1 + (byPid.has(x.ppid) ? depth(byPid.get(x.ppid), n + 1) : 0);
			const kids = list.filter((x) => x.pid !== top).map((x) => ({ ...x, depth: depth(x), ppid: x.ppid === top ? null : x.ppid })).sort((x, y) => (y.cpu || 0) * 5e7 + y.rss - (x.cpu || 0) * 5e7 - x.rss).slice(0, 24);
			// the files each has open right now (Ben: "we should be able to see what file io they are working on right?"): its
			// /proc/<pid>/fd links, regular files only. A snapshot: a file opened and closed between two readings is not seen.
			await Promise.all(kids.map(async (x) => { x.files = await openFiles(x.pid); }));
			o.kids = (o.kids || []).concat(kids);
			if (seen && dtMs > 0) {
				o.io = { read: (o.io?.read || 0) + rd * 1000 / dtMs, write: (o.io?.write || 0) + wr * 1000 / dtMs };
				if (pct != null) o.cpuTools = (o.cpuTools || 0) + Math.max(0, pct - own * TICK_MS / dtMs * 100);
			}
		} catch (e) { if (process.env.VIZ_DEBUG) console.error('[viz scope]', n, e); }
	}));
	const socks = out.size ? await socketBytes() : null;
	if (socks && dtMs > 0) {
		for (const [id, sk] of socks) {
			const key = sk.pids.map((p) => pidScope.get(p)).find(Boolean); if (!key) continue;
			const o = out.get(key), s0 = prevSock.get(id); o.net ||= { rx: 0, tx: 0 };
			const drx = s0 ? Math.max(0, sk.rx - s0.rx) * 1000 / dtMs : 0, dtx = s0 ? Math.max(0, sk.tx - s0.tx) * 1000 / dtMs : 0;
			o.net.rx += drx; o.net.tx += dtx;
			// and per far end: every address this chat's processes are connected to, loopback left out
			if (sk.ip && !isLoop(sk.ip)) { o.ends ||= new Map(); const ek = sk.ip + ':' + sk.port; let e = o.ends.get(ek); if (!e) o.ends.set(ek, e = { ip: sk.ip, port: sk.port, rx: 0, tx: 0, n: 0, pids: new Set() }); e.rx += drx; e.tx += dtx; e.n++; for (const p of sk.pids) if (pidScope.get(p) === key) e.pids.add(p); }
			if (drx + dtx > 0) { o.pidNet ||= new Map(); const p = sk.pids.find((q) => pidScope.get(q) === key); if (p == null) continue; const pn = o.pidNet.get(p) || { rx: 0, tx: 0 }; pn.rx += drx; pn.tx += dtx; o.pidNet.set(p, pn); } /* which process the bytes belong to */
		}
	}
	// readings closer together than 0.5 s are too noisy: keep the older base
	if (fresh) { prev = next; prevAt = now; prevProc = nextProc; if (socks) prevSock = socks; }
	return out;
}

// Does each touched path still exist? One `access` per path, remembered for 15 s, at most 500 new ones a reading, and never
// waited on for more than 0.4 s in all (the workspace is on a NAS that can stall): a path not checked yet counts as there.
// Only "no such file" (ENOENT, ENOTDIR) removes it; a path that cannot be read for another reason stays.
const exists = new Map();
// At most 8 probes of the workspace in flight at once, for this and repoRoot(), and a path being probed is marked at once (keeping what
// was known of it), so a stalled NAS is asked about each path once a window, not again on every poll (architecture review, 2026-11-25).
let probing = 0;
const PROBES_MAX = 8;
export async function checkExists(paths, now = Date.now()) {
	const queue = paths.filter((p) => !(exists.get(p)?.at > now - 15_000)).slice(0, 500);
	if (queue.length) {
		const worker = async () => {
			while (queue.length && probing < PROBES_MAX) {
				const p = queue.shift(); probing++;
				exists.set(p, { ok: exists.get(p)?.ok ?? true, at: Date.now() }); // in flight: not asked again for this window
				try { await fs.access(p); exists.set(p, { ok: true, at: Date.now() }); } catch (e) { exists.set(p, { ok: !(e?.code === 'ENOENT' || e?.code === 'ENOTDIR'), at: Date.now() }); } finally { probing--; }
			}
		};
		await Promise.race([Promise.all(Array.from({ length: PROBES_MAX }, worker)), new Promise((r) => setTimeout(r, 400))]);
	}
	if (exists.size > 6000) for (const [p, v] of exists) if (v.at < now - 60_000) exists.delete(p);
	return exists;
}
/* Git's view of the touched files (Ben, 2026-11-18, the per-file status marks): for every repository a touched file is in,
   `git status --porcelain` and the branch, at most once every 20 s per repository and NEVER waited for: a snapshot uses what
   the last run found and starts the next one in the background (the workspace is on a NAS; a slow status must not hold the
   feed). A file's code is M (changed), A (added to the index), ? (not tracked), D (deleted). VIZ_GIT=0 turns it off. */
const rootOf = new Map(), repos = new Map(), gitProbing = new Set();
async function repoRoot(file) {
	let d = path.dirname(file); const seen = [];
	for (let k = 0; k < 12 && d !== '/' && d !== '.'; k++, d = path.dirname(d)) {
		if (rootOf.has(d)) { const r = rootOf.get(d); for (const x of seen) rootOf.set(x, r); return r; }
		seen.push(d);
		const g = path.join(d, '.git');
		if (gitProbing.has(g) || probing >= PROBES_MAX) return null; // being asked already, or the probe slots are busy: unknown now, nothing cached
		gitProbing.add(g); probing++;
		try { await fs.access(g); for (const x of seen) rootOf.set(x, d); return d; } catch {} finally { gitProbing.delete(g); probing--; }
	}
	for (const x of seen) rootOf.set(x, null);
	if (rootOf.size > 8000) rootOf.clear();
	return null;
}
function refreshRepo(root, now) {
	let r = repos.get(root); if (!r) repos.set(root, r = { at: 0, busy: false, files: new Map(), branch: null });
	if (r.busy || now - r.at < 20_000) return r;
	r.busy = true; r.at = now;
	const git = (args) => new Promise((res) => execFile('git', ['--no-optional-locks', '-C', root, ...args], { timeout: 4000, maxBuffer: 4 << 20 }, (err, out) => res(err ? null : out)));
	Promise.all([git(['status', '--porcelain=v1', '-z', '--untracked-files=normal']), git(['rev-parse', '--abbrev-ref', 'HEAD'])]).then(([st, br]) => {
		if (st != null) { const m = new Map(); for (const ent of st.split('\0')) { if (ent.length < 4) continue; const xy = ent.slice(0, 2), f = ent.slice(3); m.set(path.join(root, f).replace(/\/$/, ''), xy === '??' ? '?' : xy.includes('D') ? 'D' : xy[0] === 'A' ? 'A' : 'M'); } r.files = m; }
		if (br != null) r.branch = br.trim() || null;
	}).finally(() => { r.busy = false; });
	return r;
}
// the web page of a folder's `origin` remote (git@github.com:a/b.git -> https://github.com/a/b), looked up in the background
const pages = new Map();
export function pageOfRemote(remote) {
	const r = String(remote || '').trim(); let m;
	if ((m = /^ssh:\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/([\w./~-]+?)(?:\.git)?\/?$/.exec(r))) return `https://${m[1]}/${m[2]}`;
	if ((m = /^git@([\w.-]+):([\w./~-]+?)(?:\.git)?\/?$/.exec(r))) return `https://${m[1]}/${m[2]}`;
	if ((m = /^https?:\/\/(?:[^@/]+@)?([\w.-]+(?::\d+)?)\/([\w./~-]+?)(?:\.git)?\/?$/.exec(r))) return `https://${m[1]}/${m[2]}`;
	return null;
}
/* Every network call ever seen, per site (Ben, 2026-11-19: "should be all time cumulative with a long fading tail"): a ledger
   in DATA_DIR/viz-net.json, added to by every snapshot (the server also takes one a minute with no page open). Per site:
   how many calls, how many failed, first and last time, and its latest links (one row a URL, with how often). A call is
   counted once (by chat and call id) and only once it has finished and has a real time. */
export class NetLedger {
	constructor(file) { this.file = file; this.sites = new Map(); this.seen = new Set(); this.loaded = false; this.dirty = false; this.savedAt = 0; this.saving = false; }
	async load() {
		if (this.loaded) return; this.loaded = true;
		const st = await loadState(this.file, () => ({})), j = st.data; this.readOnly = !st.writable; /* unreadable: never saved over (lib/store.mjs) */ for (const [k, v] of Object.entries(j.sites || {})) if (v && typeof v === 'object') this.sites.set(k, { n: v.n | 0, fails: v.fails | 0, first: Number(v.first) || 0, last: Number(v.last) || 0, lan: Boolean(v.lan), links: Array.isArray(v.links) ? v.links.filter((l) => l && typeof l.url === 'string' && cleanUrl(l.url) === l.url).slice(0, 40) : [], chats: Array.isArray(v.chats) ? v.chats.filter((q) => q && typeof q.id === 'string').slice(0, 12).map((q) => ({ id: q.id, n: q.n | 0, title: typeof q.title === 'string' ? q.title : '', at: Number(q.at) || 0 })) : [] }); if (Array.isArray(j.seen)) for (const id of j.seen) if (typeof id === 'string') this.seen.add(id);
	}
	add(agents) {
		// oldest first (the feed lists calls newest first): the latest call's time, outcome and place in the lists must win
		for (const a of agents) for (const c of [...(a.calls || [])].filter((q) => q && q.net && q.at).sort((x, y) => x.at - y.at)) {
			if (c.open) continue; // counted when it finishes (a call cut off for good is counted once its chat sleeps)
			const id = `${a.id}:${c.id}`; if (this.seen.has(id)) continue;
			if (c.net.some((n) => n.git && !n.url && !n.nodir) && !this.gitTried?.has(id)) { (this.gitTried ||= new Set()).add(id); if (this.gitTried.size > 5000) this.gitTried.clear(); continue; } // its remote is still being looked up: next time
			this.seen.add(id); if (this.seen.size > 20000) this.seen.delete(this.seen.values().next().value);
			for (const n of c.net) {
				const key = n.site || 'git remote'; let s0 = this.sites.get(key);
				if (!s0) this.sites.set(key, s0 = { n: 0, fails: 0, first: c.at, last: 0, lan: Boolean(n.machine), links: [], chats: [] });
				s0.n++; if (c.err) s0.fails++; if (c.at > s0.last) s0.last = c.at; if (c.at < s0.first) s0.first = c.at;
				const ci = s0.chats.findIndex((q) => q.id === a.id); const ch = ci >= 0 ? s0.chats.splice(ci, 1)[0] : { id: a.id, n: 0 }; ch.n++; ch.title = clip(a.title, 60); ch.at = c.at; s0.chats.unshift(ch); if (s0.chats.length > 12) s0.chats.pop();
				if (n.url) { const li = s0.links.findIndex((l) => l.url === n.url); const l = li >= 0 ? s0.links.splice(li, 1)[0] : { url: n.url, n: 0 }; l.n++; l.what = n.what; l.at = c.at; l.chat = clip(a.title, 60); if (c.err) l.err = true; else delete l.err; s0.links.unshift(l); if (s0.links.length > 40) s0.links.pop(); }
				this.dirty = true;
			}
		}
		if (this.sites.size > 400) for (const [k] of [...this.sites].sort((x, y) => x[1].last - y[1].last).slice(0, this.sites.size - 400)) this.sites.delete(k);
	}
	async save(now = Date.now()) {
		if (this.readOnly || !this.dirty || this.saving || now - this.savedAt < 20_000) return; this.saving = true; this.dirty = false; this.savedAt = now;
		try { const tmp = this.file + '.tmp'; await fs.writeFile(tmp, JSON.stringify({ sites: Object.fromEntries(this.sites), seen: [...this.seen].slice(-8000) }), { mode: 0o600 }); await fs.rename(tmp, this.file); } catch (e) { this.dirty = true; console.error('[viz] ledger:', e?.message); } finally { this.saving = false; }
	}
	out(max = 48) { return [...this.sites].sort((x, y) => y[1].last - x[1].last).slice(0, max).map(([site, v]) => ({ site, n: v.n, fails: v.fails, first: v.first, last: v.last, lan: v.lan, chats: v.chats.slice(0, 6), links: v.links.slice(0, 10) })); }
}
export function fillGit(n, cwd, now, page = repoPage) {
	if (!n.git) return n;
	const none = { ...n, site: n.host ? siteName(n.host) : 'git remote' };
	try {
		const base = n.nodir ? null : cleanUrl(page(n.dir || cwd, now) || ''); if (!base) return none;
		const url = cleanUrl(base.replace(/\/$/, '') + (n.ref && /^https:\/\/github\.com\//.test(base) ? '/' + n.ref : '')); if (!url) return none;
		const host = new URL(url).host; return { ...n, url, host, site: siteName(host) };
	} catch { return none; }
}
function repoPage(cwd, now) {
	if (!cwd) return null;
	const was = pages.get(cwd);
	if (!was || now - was.at > 600_000) {
		pages.set(cwd, { at: now, url: was?.url || null }); if (pages.size > 200) pages.delete(pages.keys().next().value);
		execFile('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { timeout: 1500 }, (err, out) => { pages.set(cwd, { at: now, url: err ? null : pageOfRemote(out) }); });
	}
	return was?.url || null;
}
export async function gitState(paths, now = Date.now()) {
	const out = { files: new Map(), repos: {} };
	if (process.env.VIZ_GIT === '0') return out;
	const roots = new Map();
	await Promise.race([Promise.all(paths.slice(0, 600).map(async (p) => { const r = await repoRoot(p); if (r) roots.set(p, r); })), new Promise((r) => setTimeout(r, 300))]);
	for (const root of [...new Set(roots.values())].slice(0, 12)) { const r = refreshRepo(root, now); if (r.branch) out.repos[root] = r.branch; }
	for (const [p, root] of roots) { const code = repos.get(root)?.files.get(p); if (code) out.files.set(p, code); }
	return out;
}
const RECENT_MS = Number(process.env.VIZ_RECENT_MS || 6 * 3600_000), MAX_RECENT = 18;
let rowsAt = 0, rowsBusy = null;
function recentRows(chat) { // the sidebar's own list, asked for at most every 10 s
	if (typeof chat.list !== 'function') return Promise.resolve([]);
	if (!rowsBusy || Date.now() - rowsAt > 10_000) { rowsAt = Date.now(); rowsBusy = chat.list({ scope: 'main', limit: 60 }).catch(() => []); }
	return rowsBusy;
}
export async function vizSnapshot(chat, { hostStats, captions, ledger } = {}) {
	const now = Date.now(), use = await scopeUsage();
	const agents = [], have = new Set();
	const file = (id, cwd, account) => { try { return chat.pathFor?.(id, cwd, account) || null; } catch { return null; } };
	for (const v of chat.views.values()) {
		if (!v.live) continue; // asleep ones come from their transcripts below, with real times
		let a;
		try {
			// its history's times are read once per loaded log: everything after that is live and timed already
			if (v.vizTimesFor !== v.epoch) { const f = file(v.id, v.cwd, v.account); v.vizTimes = (f && (await tailEvents(f).catch(() => null))?.times) || null; v.vizTimesFor = v.epoch; tails.delete(f); }
			a = agentFrom(v, v.vizTimes); if (isRemote(v.machine)) a.machine = v.machine; // a chat on a paired machine: its paths are that computer's (issue #45)
		}
		catch (e) { console.error('[viz]', v.id, e?.message); continue; } // one odd log must not blank the page
		const u = use.get(v.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8));
		const r1 = (x) => x == null ? null : Math.round(x * 10) / 10;
		a.cpu = r1(u?.cpu); a.cpuTools = r1(u?.cpuTools); a.ram = u ? u.ram : null; a.procs = u ? u.procs : null; a.kids = (u?.kids || []).map((k) => { const pn = u.pidNet?.get(k.pid); return pn ? { ...k, net: { rx: Math.round(pn.rx), tx: Math.round(pn.tx) } } : k; });
		a.io = u?.io ? { read: Math.round(u.io.read), write: Math.round(u.io.write) } : null;
		a.net = u?.net ? { rx: Math.round(u.net.rx), tx: Math.round(u.net.tx) } : null;
		a.conns = u?.ends ? [...u.ends.values()].sort((x, y) => y.rx + y.tx - x.rx - x.tx || y.n - x.n).slice(0, 12).map((e) => ({ ip: e.ip, port: e.port, ...nameOf(e.ip), lan: isLan(e.ip), rx: Math.round(e.rx), tx: Math.round(e.tx), n: e.n, pids: [...e.pids].slice(0, 6) })) : [];
		agents.push(a); have.add(v.id);
	}
	let n = 0;
	for (const row of await recentRows(chat)) {
		if (have.has(row.id) || !row.last || now - row.last > RECENT_MS || n >= MAX_RECENT) continue;
		try { const f = file(row.id, row.cwd, row.account), a = f && await agentFromFile(row, f); if (a && isRemote(row.machine)) a.machine = row.machine; if (a && a.calls.length) { /* a chat that only talked has nothing to show */ Object.assign(a, { cpu: null, cpuTools: null, ram: null, procs: null, io: null, net: null }); agents.push(a); have.add(row.id); n++; } }
		catch (e) { console.error('[viz]', row.id, e?.message); }
	}
	// a file that is no longer there leaves the map (Ben, 2026-11-18: "removed files should go away"), but what was done
	// there still counts for its folder ("the directories may stay hot, though"): the touch moves to the nearest folder
	// above it that still exists, so that folder keeps its glow and its lines
	const local = new Set(); for (const a of agents) if (!a.machine) for (const t of a.touches) if (t.path[0] === '/') local.add(t.path); // only this computer's (a machine chat's files are there)
	await checkExists([...local]);
	const gone = [...local].filter((p) => exists.get(p)?.ok === false), ups = new Set();
	const above = (p) => { const out = []; for (let d = path.dirname(p), k = 0; d !== '/' && d !== '.' && k < 5; d = path.dirname(d), k++) out.push(d); return out; };
	for (const p of gone) for (const d of above(p)) ups.add(d);
	await checkExists([...ups]);
	const removed = new Set();
	for (const a of agents) if (!a.machine) a.touches = a.touches.flatMap((t) => {
		if (t.path[0] !== '/' || exists.get(t.path)?.ok !== false) return [t];
		removed.add(t.path);
		const dir = above(t.path).find((d) => exists.get(d)?.ok === true);
		return dir ? [{ ...t, path: dir, was: t.path, open: false }] : [];
	});
	{ const doms = new Set(); for (const a of agents) { for (const t of a.touches) if (t.path.startsWith('@web:')) doms.add(t.path.slice(5).split('/')[0]); for (const c of a.calls) for (const n of c.net || []) if (n.url && !n.page && !n.git) { try { doms.add(new URL(n.url).hostname); } catch {} } /* only sites the call itself contacted: not a package's or a connector's page */ } learnDomains([...doms], now); }
	// a git or gh call reaches the folder's remote: its page, once that has been looked up (never waited for)
	for (const a of agents) for (const c of a.calls) if (c.net?.some((n) => n.git)) c.net = c.net.map((n) => fillGit(n, a.cwd, now, a.machine ? () => null : undefined)); // a machine's folder: its remote is not asked here
	/* every call that reaches out is on the map as a place, like a WebFetch already was (git, gh, npm and pip, a connector, another
	   machine): its net entries become touches, unless the call put that place there itself. Each net entry also carries its
	   place key (`pk`), so the band names a far end the same way. */
	for (const a of agents) {
		const have = new Set(a.touches.filter((t) => t.path[0] === '@').map((t) => t.call + '|' + placeKeyOf(t.path)));
		for (const c of a.calls) for (const n of c.net || []) {
			const p = netPlace(n); if (!p) continue; n.pk = placeKeyOf(p);
			const k = c.id + '|' + n.pk; if (have.has(k) || a.touches.length >= MAX_TOUCHES + 40) continue; have.add(k); /* some room above the cap: a busy chat's places still reach the map */
			a.touches.push({ path: p, op: c.kind === 'web' ? 'read' : n.search ? 'search' : 'bash', call: c.id, tool: c.tool, at: c.at, open: c.open, by: c.by, net: true, ...(c.err ? { err: true } : {}) });
		}
	}
	const kept = new Set(); for (const a of agents) if (!a.machine) for (const t of a.touches) if (t.path[0] === '/') kept.add(t.path);
	const git = await gitState([...kept], now).catch(() => ({ files: new Map(), repos: {} }));
	if (git.files.size) for (const a of agents) if (!a.machine) a.touches = a.touches.map((t) => git.files.has(t.path) ? { ...t, git: git.files.get(t.path) } : t);
	agents.sort((a, b) => Number(b.awake) - Number(a.awake) || (b.lastAt || 0) - (a.lastAt || 0));
	const host = hostStats ? await hostStats().catch(() => null) : null;
	let sites = []; if (ledger) { try { await ledger.load(); ledger.add(agents); ledger.save(now).catch(() => {}); sites = ledger.out(); } catch (e) { console.error('[viz] ledger:', e?.message); } }
	try { captions?.apply(agents)?.catch?.(() => {}); } catch {} /* lib/vizcap.mjs: attaches what Haiku has said so far (a.caption), may start one background call */
	const places = placesFor(agents.flatMap((a) => a.touches.map((t) => t.path)));
	for (const st of sites) { const p = netPlace({ host: st.site, machine: st.lan, url: st.links?.[0]?.url && !/duckduckgo\.com/.test(st.links[0].url) ? st.links[0].url : null, search: st.site === 'Web search' }); if (p) { st.pk = placeKeyOf(p); st.path = st.pk.startsWith('web:') ? '@' + st.pk : '@' + st.pk.slice(3) + ':'; /* the place itself, not one of its pages */ places[st.pk] ||= placeInfo(st.pk); } }
	for (const a of agents) for (const c of a.conns || []) { const pl = placeOf(c.kind === 'ip' ? c.ip : c.name, c.lan ? 'machine' : undefined); const pk = pl.kind === 'web' ? 'web:' + pl.key : 'at:' + pl.key; c.pk = pk; places[pk] ||= placeInfo(pk); }
	return { now, places, cores: os.cpus().length, home: HOME, workspace: process.env.PROJECTS_DIR || null, recentMs: RECENT_MS, removed: [...removed].slice(0, 300), repos: git.repos, host: host && { cpu: host.cpu, ram: host.ram }, sites, agents };
}
