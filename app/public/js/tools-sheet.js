// Tools & connectors sheet and its App Settings summary (Ben, 2026-11-23; lib/tools.mjs, routes/tools.mjs). Moved out of settings.js on
// 2026-12-05 (it outgrew that file) and loaded only when App Settings opens (settings.js tsMod()), so it costs nothing at boot. That day's
// stage 1 of docs/research/2026-12-05-mcp-and-providers-proposal.md added, read-only: each row's tool-schema cost (in full / loaded in a
// Claude chat), health (failed starts, last error), a drawer listing its tools (GET /api/tools/list), plugins' projected cost, and a
// Blocked group (deniedMcpServers rules, per-folder /mcp switches). Its few styles are added by initToolsSheet (the rest are in app.css).
import { h, $, api, ago, trunc, toast, fail } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';
import { tabKeys } from '/js/tabkeys.js';

const STYLE = `#tools-sheet .tscost { display: flex; align-items: center; gap: 8px; }
#tools-sheet .tsbar { flex: none; width: 56px; height: 4px; border-radius: 2px; background: var(--line); overflow: hidden; }
#tools-sheet .tsbar i { display: block; height: 100%; background: var(--accent); }
#tools-sheet .tswarn { color: var(--warn, #d9a441); }
#tools-sheet .tsmore { align-self: flex-start; margin-top: 2px; padding: 2px 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: var(--fs-13); cursor: pointer; }
#tools-sheet .tsmore:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
#tools-sheet .tstools { margin-top: 4px; padding-top: 6px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 4px; }
#tools-sheet .tstool { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 6px; font-size: var(--fs-13); }
#tools-sheet .tstool code { font-family: var(--mono, monospace); overflow-wrap: anywhere; }
#tools-sheet .tstag { font-size: var(--fs-12); padding: 0 6px; border-radius: var(--r-pill); border: 1px solid var(--line); color: var(--muted); }
#tools-sheet .tstag.de { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 50%, transparent); }
#tools-sheet .tstk { margin-left: auto; color: var(--muted); font-variant-numeric: tabular-nums; }
#tools-sheet .tsdesc { flex-basis: 100%; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#tools-sheet .tsskills summary { cursor: pointer; padding: 4px 0; }`;

export function initToolsSheet(ctx) {
const { S, st, openSheet, acctTag } = ctx;
if (!document.getElementById('tools-sheet-css')) document.head.append(h('style', { id: 'tools-sheet-css' }, STYLE));
/* Tools & connectors (Ben, 2026-11-23; lib/tools.mjs): every MCP server, plugin and claude.ai connector of each profile with its
   status and sign-in state, each switched on or off for the whole profile (settings.json deniedMcpServers / enabledPlugins;
   nothing is deleted). Opened from App Settings; `GET /api/tools`, `PUT /api/tools`, `POST /api/tools/check`; the feed's
   {t:'tools'} repaints an open sheet. */
// a paired machine is one more tab, named `machine:<id>`, read when it is chosen (lib/machine-tools.mjs)
const who = (a) => a.label || a.name, urlOf = (a, sub = '') => (a.machine ? `/api/machines/${a.machine}/tools${sub}` : `/api/tools${sub}`);
const keep = (a) => { if (a.machine) TS.mach.set(a.name, a); else { const i = TS.data.accounts.findIndex((x) => x.name === a.name); if (i >= 0) TS.data.accounts[i] = a; } };
const TS = { open: false, mach: new Map(), acct: null, data: null, q: '', busy: new Set(), timer: null, openTools: new Set(), maxc: 1 };
const TS_STATUS = { connected: 'connected', failed: 'failed', 'needs-auth': 'needs sign-in', pending: 'connecting', disabled: 'off in a folder', off: 'off', loaded: 'loaded', 'not-loaded': 'on, but did not load', absent: 'not offered by claude.ai at the latest check', 'plugin-not-loaded': 'its plugin did not load' };
function tsTone(r) {
	if (!r.on || r.status === 'off') return 'off';
	if (r.kind === 'connector' && (r.status === 'needs-auth' || r.status === 'absent')) return 'unk'; // claude.ai lists connectors never connected on this account as needing sign-in: not a fault
	if (r.status === 'failed' || r.status === 'not-loaded' || r.status === 'needs-auth' || r.auth?.state === 'needs-sign-in' || r.auth?.state === 'expired') return 'bad';
	if (r.status === 'connected' || r.status === 'loaded') return 'ok';
	if (r.status === 'disabled') return 'off';
	return 'unk';
}
const tsWhen = (t) => { const x = ago(t); return x === 'now' ? 'just now' : /\d[mhd]$/.test(x) ? `${x} ago` : x; };
function tsAuth(r, acct) {
	const a = r.auth || {}, run = acct.machine ? `run “claude mcp login ${r.name}” in a terminal on ${who(acct)}` : 'run /mcp in a terminal session of this profile';
	if (a.state === 'signed-in') return 'signed in';
	if (a.state === 'expired') return `sign-in expired: ${run}`;
	if (a.state === 'needs-sign-in') return a.how === 'claude.ai' ? 'connect it at claude.ai → Settings → Connectors' : `needs sign-in: ${run}`;
	if (a.state === 'headers') return 'signs in with headers';
	return '';
}
function tsLine(r, acct) {
	const parts = [];
	if (r.kind === 'plugin') {
		if (!r.on) parts.push(r.offBy === 'build' ? 'turned off here' : r.offBy === 'default' ? 'not switched on' : r.offBy === 'unknown' ? 'built-in · not checked yet' : 'off in settings.json');
		else parts.push(r.status ? TS_STATUS[r.status] : 'on · not checked yet');
		if (r.version) parts.push(`v${trunc(r.version, 16)}`);
		if (r.servers?.length) parts.push(`${r.servers.length} MCP server${r.servers.length > 1 ? 's' : ''}`);
		return parts.join(' · ');
	}
	if (!r.on) parts.push(r.offBy === 'settings-all' ? 'all connectors are off for this profile' : r.offBy === 'plugin' ? 'its plugin is off' : r.offBy === 'build' ? 'turned off here' : r.offBy?.startsWith('settings-') ? 'blocked by a rule in settings.json' : 'off in settings.json');
	else if (r.kind === 'connector' && r.status === 'needs-auth') parts.push('not connected on this account');
	else if (r.status) parts.push(r.status === 'connected' && r.tools != null ? `connected · ${r.tools} tool${r.tools === 1 ? '' : 's'}` : r.status === 'disabled' ? `off in ${r.statusIn || 'that folder'} (/mcp)` : TS_STATUS[r.status] || r.status);
	else parts.push('not checked yet');
	if (r.on && r.statusAt) parts.push(tsWhen(r.statusAt));
	const au = r.on ? tsAuth(r, acct) : ''; if (au) parts.push(au);
	return parts.join(' · ');
}
function tsSwitch(r, acct, disabled, why) {
	const key = `${acct.name}|${r.kind}|${r.id}`;
	const b = h('button', { class: `tsw${r.on ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(r.on), 'aria-label': `${r.name}: ${r.on ? 'on' : 'off'}`, title: why || (acct.machine ? `Turn ${r.on ? 'off' : 'on'} on ${who(acct)}` : r.on ? 'Turn off for this profile' : 'Turn on for this profile'), disabled: disabled || TS.busy.has(key) || (acct.machine ? !acct.online : !TS.data?.editable), 'data-k': key },
		h('span', { class: 'sw' }));
	b.onclick = () => tsToggle(acct, r, b);
	return b;
}
// Insight (2026-12-05, stage 1 of docs/research/2026-12-05-mcp-and-providers-proposal.md): schema cost, health, tools, Blocked
const kTok = (n) => (n == null ? '?' : n >= 9500 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const PART = { skills: 'skill', agents: 'agent', hooks: 'hook', mcp: 'MCP server', lsp: 'LSP server', commands: 'command', styles: 'output style' };
function tsCost(r) {
	const c = r.cost; if (!c) return null;
	if (r.kind === 'plugin') {
		if (c.error) return h('div', { class: 'tsx' }, `Cost unknown: ${trunc(c.error, 140)}`);
		const parts = Object.entries(c.parts || {}).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${PART[k] || k}${n > 1 ? 's' : ''}`);
		return h('div', { class: 'tsx tscost' }, [`~${kTok(c.alwaysOn ?? 0)} tokens in every chat`, c.onInvoke ? `up to ~${kTok(c.onInvoke)} when one of its skills or agents runs` : null, parts.length ? parts.join(', ') : null, c.parts?.hooks ? 'its hooks run on tool calls' : null, c.parts?.mcp ? 'its servers\' tools are counted on their own rows' : null].filter(Boolean).join(' · '));
	}
	return h('div', { class: 'tsx tscost', title: 'Tool schemas, as Claude Code estimates them. In full: what a chat without tool search (such as the local model) loads. Loaded: what a Claude chat had up front at the last look (tool search defers the rest).' },
		h('span', { class: 'tsbar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(2, Math.min(100, Math.round((c.full / Math.max(1, TS.maxc)) * 100)))}%` })),
		`~${kTok(c.full)} tokens in full · ${kTok(c.loaded)} loaded in a Claude chat`);
}
function tsHealth(r) {
	const x = r.health; if (!r.on || !x) return null;
	const bits = [];
	if (x.fails) bits.push(`failed in ${x.fails} of the last ${x.starts} start${x.starts > 1 ? 's' : ''}`);
	if (x.lastError && r.status === 'connected') bits.push(`last error ${tsWhen(x.lastError.at)}: ${trunc(x.lastError.text, 160)}`);
	return bits.length ? h('div', { class: x.fails ? 'tsx tswarn' : 'tsx' }, bits.join(' · ')) : null;
}
function tsToolList(d) {
	if (!d.tools.length) return [h('div', { class: 'sub' }, 'No tools seen yet: Check now, or start a chat in this profile.')];
	const rows = [...d.tools].sort((x, y) => (y.de ? 1 : 0) - (x.de ? 1 : 0) || (y.tk || 0) - (x.tk || 0) || x.n.localeCompare(y.n));
	return [h('div', { class: 'sub' }, `As seen ${tsWhen(d.at)}; sizes are Claude Code's estimates of each tool's schema in tokens.`),
		...rows.map((t) => h('div', { class: 'tstool' }, h('code', null, t.n), t.de ? h('span', { class: 'tstag de' }, 'changes things') : null, t.ro ? h('span', { class: 'tstag' }, 'read-only') : null,
			t.ow ? h('span', { class: 'tstag' }, 'open world') : null, t.tk != null ? h('span', { class: 'tstk' }, kTok(t.tk)) : null, t.d ? h('div', { class: 'tsdesc', title: t.d }, t.d) : null))];
}
// "N tools ›": the server's tools, read when first opened (GET /api/tools/list); stays open over repaints (TS.openTools)
function tsTools(r, acct) {
	if (!r.hasTools) return [];
	const key = `${acct.name}|${r.id}`, drawer = h('div', { class: 'tstools', hidden: true });
	const b = h('button', { class: 'tsmore', type: 'button', 'aria-expanded': 'false' }, `${r.tools ?? ''} tool${r.tools === 1 ? '' : 's'}${r.destructive ? ` · ${r.destructive} can change things` : ''} ›`);
	const open = async (show) => {
		drawer.hidden = !show; b.setAttribute('aria-expanded', String(show));
		if (show) TS.openTools.add(key); else TS.openTools.delete(key);
		if (!show || drawer.dataset.done) return;
		drawer.replaceChildren(h('div', { class: 'sub' }, 'Reading…'));
		try { const d = await api('GET', `${urlOf(acct, '/list')}?account=${encodeURIComponent(acct.name)}&id=${encodeURIComponent(r.id)}`); drawer.dataset.done = '1'; drawer.replaceChildren(...tsToolList(d)); }
		catch (e) { drawer.replaceChildren(h('div', { class: 'tserr' }, `Could not read them (${e.message}).`)); }
	};
	b.onclick = () => open(drawer.hidden);
	if (TS.openTools.has(key)) open(true);
	return [b, drawer];
}
function tsBlocked(a) {
	const B = a.blocked || { rules: [], folders: [] };
	const row = (title, line, name) => h('div', { class: 'tsrow tsblk', 'data-name': name.toLowerCase() }, h('span', { class: 'tsdot off', 'aria-hidden': 'true' }), h('span', { class: 'tsmain' }, h('b', null, title), h('span', { class: 'tsline' }, line)));
	return [
		...B.rules.map((r) => row(r.text, [r.kind === 'name' ? 'by name' : r.kind === 'url' ? 'by URL' : r.kind === 'command' ? 'by command' : 'a rule', r.by === 'build' ? 'turned off here' : `in ${a.settingsFile}`,
			r.matches.length ? (r.matches.length === 1 && r.matches[0] === r.text ? 'blocks it' : `blocks ${r.matches.join(', ')}`) : 'matches nothing listed here'].join(' · '), `${r.text} ${r.matches.join(' ')}`)),
		...B.folders.map((f) => row(`${f.names.length} off in ${f.folder}`, `Claude Code's /mcp switch, that folder only: ${f.names.join(', ')}`, `${f.folder} ${f.names.join(' ')}`)),
	];
}
function tsRow(r, acct, nested = false) {
	const lock = r.synced ? 'Synced from the claude.ai account; change it at claude.ai.' : r.offBy === 'settings-all' ? `disableClaudeAiConnectors is set in ${acct.settingsFile}; remove it to use connectors.` : r.offBy?.startsWith('settings-') ? `Blocked by "${r.rule}" in ${acct.settingsFile}; edit that rule to turn it on.` : r.offBy === 'plugin' ? 'Turn its plugin on first.' : null;
	const meta = r.kind === 'plugin' ? (r.builtin ? 'built-in' : r.market)
		: [r.kind === 'connector' ? 'claude.ai connector' : r.type, r.what && r.kind !== 'connector' ? r.what : null, r.scope === 'local' ? `local to ${r.folder}` : r.scope === 'project' ? `.mcp.json in ${r.folder}` : null].filter(Boolean).join(' · ');
	const extra = [
		r.kind === 'plugin' && r.about ? h('div', { class: 'tsx tsabout', title: r.about }, r.about) : null,
		r.on && r.error ? h('div', { class: 'tserr' }, trunc(r.error, 300)) : null,
		r.envKeys?.length ? h('div', { class: 'tsx' }, `env: ${r.envKeys.join(', ')}`) : null,
		r.headerKeys?.length ? h('div', { class: 'tsx' }, `headers: ${r.headerKeys.join(', ')}`) : null,
		r.folderOff?.length ? h('div', { class: 'tsx' }, `Also off in ${r.folderOff.join(', ')} through /mcp (that folder only; turn it back on with /mcp there).`) : null,
		lock ? h('div', { class: 'tsx' }, lock) : null,
		r.on ? tsCost(r) : null, tsHealth(r), ...tsTools(r, acct), pluginActs(r, acct),
	].filter(Boolean);
	return h('div', { class: `tsrow${nested ? ' nested' : ''}`, 'data-name': `${r.name} ${r.id} ${meta}`.toLowerCase() },
		h('span', { class: `tsdot ${tsTone(r)}`, 'aria-hidden': 'true' }),
		h('span', { class: 'tsmain' }, h('b', null, r.name), h('span', { class: 'tsmeta', title: meta }, meta), h('span', { class: 'tsline' }, tsLine(r, acct)), ...extra),
		tsSwitch(r, acct, Boolean(lock) && (r.synced || !r.on), lock));
}
async function tsToggle(acct, r, btn) {
	const key = `${acct.name}|${r.kind}|${r.id}`; if (TS.busy.has(key)) return;
	const want = !r.on;
	if (r.kind === 'plugin' && !want && r.serverRows?.length === 0 && r.builtin && !(await askConfirm({ title: `Turn off “${r.name}”?`, body: `The built-in plugin is turned off for ${who(acct)}.`, ok: 'Turn off', danger: true }))) return;
	const hadFocus = document.activeElement === btn; // a disabled button loses focus: give it back after the repaint
	TS.busy.add(key); btn.classList.toggle('on', want); btn.setAttribute('aria-checked', String(want)); btn.disabled = true;
	try {
		const res = await api('PUT', urlOf(acct), { account: acct.name, kind: r.kind, id: r.id, enabled: want });
		TS.busy.delete(key); keep(res.account);
		TS.data.running = res.running || TS.data.running;
		const run = TS.data.running?.[acct.name] || 0;
		toast(`${r.name} ${want ? 'on' : 'off'} for ${who(acct)}.${res.note ? ` (${res.note})` : ''} New chats ${want ? 'load' : 'skip'} it${run ? `; ${run} running chat${run > 1 ? 's keep' : ' keeps'} what ${run > 1 ? 'they' : 'it'} started with` : ''}.`);
		tsPaint(hadFocus ? key : true);
	} catch (e) { TS.busy.delete(key); btn.classList.toggle('on', r.on); btn.setAttribute('aria-checked', String(r.on)); btn.disabled = false; if (hadFocus) btn.focus(); fail(e); }
}
// running chats keep the servers and plugins they started with: new processes on the same conversations (lib/restart-chat.mjs)
async function restartRunning(a, btn) {
	btn.disabled = true; btn.textContent = 'Restarting…';
	try { const r = await api('POST', '/api/tools/restart', a.machine ? { machine: a.machine } : { account: a.name }); toast([r.restarted ? `${r.restarted} restart${r.restarted > 1 ? '' : 's'} with the next message.` : null, r.queued ? `${r.queued} still busy: restart${r.queued > 1 ? '' : 's'} when done.` : null].filter(Boolean).join(' ') || 'No chat is running.'); } catch (e) { fail(e); }
	refresh().catch(() => {});
}
async function tsCheck(acct, btn) {
	btn.disabled = true; btn.textContent = 'Checking…';
	try {
		const res = await api('POST', urlOf(acct, '/check'), { account: acct.name }); keep(res.account);
		TS.data.running = res.running || TS.data.running;
		if (res.account.checkError) toast(`The check failed: ${res.account.checkError}`);
		tsPaint(true);
	} catch (e) { fail(e); btn.disabled = false; btn.textContent = 'Check now'; }
}
// Update and Remove on a plugin installed for the user; "Add plugins" and the marketplaces: js/plugins-sheet.js, loaded when used
const plugMod = () => import('/js/plugins-sheet.js');
const plugCtx = (a) => ({ who: a.machine ? { machine: a.machine } : { account: a.name }, name: who(a), openSheet, back: () => toolsSheet(a.name) });
function pluginActs(r, acct) {
	if (r.kind !== 'plugin' || r.scope !== 'user' || r.builtin || (acct.machine ? !acct.online : !TS.data?.editable)) return null;
	const act = (action, label) => h('button', { class: 'tsmore', type: 'button', 'aria-label': `${label} ${r.name}`, onclick: async (e) => {
		const b = e.currentTarget; if (action === 'uninstall' && !(await askConfirm({ title: `Remove “${r.name}”?`, body: `The plugin and its saved data are deleted from ${who(acct)}. To keep it for later, turn it off instead.`, ok: 'Remove', danger: true }))) return;
		b.disabled = true; b.textContent = action === 'update' ? 'Updating…' : 'Removing…';
		try { if (await (await plugMod()).pluginAct(plugCtx(acct), { action, id: r.id })) await refresh(); } catch (err) { fail(err); }
		b.disabled = false; b.textContent = label;
	} }, label);
	return h('div', { class: 'row gap-2' }, act('update', 'Update'), act('uninstall', 'Remove'));
}
// skills, as the chats of this profile or machine listed them when they started
function tsSkills(a) {
	const L = a.skills || []; if (!L.length) return h('div', { class: 'sub' }, `None seen yet: they are listed once a chat ${a.machine ? `on ${who(a)}` : 'in this profile'} has started.`);
	const rows = L.map((s) => h('div', { class: 'tstool tsrow-skill' }, h('code', null, `/${s.name}`), s.folder ? h('span', { class: 'tstag', title: s.folder }, `only in ${s.folder.split(/[\\/]/).pop()}`) : null, s.desc ? h('div', { class: 'tsdesc', title: s.desc }, s.desc) : null));
	return h('details', { class: 'tsskills', open: TS.skillsOpen, ontoggle: (e) => { TS.skillsOpen = e.currentTarget.open; } }, h('summary', null, `${L.length} skill${L.length === 1 ? '' : 's'}`), h('div', { class: 'tstools' }, rows));
}
function tsCounts(a) {
	if (!a.servers) return { on: 0, total: 0, bad: 0 };
	const all = [...a.servers, ...a.plugins, ...a.plugins.flatMap((p) => p.serverRows || []), ...a.connectors];
	return { on: all.filter((r) => r.on).length, total: all.length, bad: all.filter((r) => tsTone(r) === 'bad').length };
}
function tsFilter() {
	const box = $('tools-sheet'); if (!box) return; const q = TS.q.trim().toLowerCase();
	for (const g of box.querySelectorAll('.tsgroup')) {
		let n = 0; const rows = g.querySelectorAll('.tsrow');
		for (const r of rows) { const m = !q || r.dataset.name.includes(q); r.hidden = !m; if (m) n++; }
		const none = g.querySelector('.tsnone'); if (none) none.hidden = !q || !rows.length || n > 0;
	}
}
function tsPaint(keepFocus) {
	const box = $('tools-sheet'); if (!box || !TS.data || box.classList.contains('plug')) return; // plug: js/plugins-sheet.js is on screen
	const focusKey = typeof keepFocus === 'string' ? keepFocus : keepFocus && document.activeElement?.dataset?.k;
	const accts = [...TS.data.accounts, ...(TS.data.machines || []).map((m) => ({ ...(TS.mach.get(m.name) || {}), name: m.name, label: m.label, online: m.online, machine: m.id }))];
	const a = accts.find((x) => x.name === TS.acct) || accts[0]; if (!a) return; TS.acct = a.name;
	const tabs = accts.length > 1 ? h('div', { class: 'tstabs', role: 'tablist' }, accts.map((x) => { const c = tsCounts(x); return h('button', { type: 'button', role: 'tab', class: `tstab${x.name === a.name ? ' on' : ''}${x.machine ? ' tsmach' : ''}`, title: x.machine ? `${x.label}${x.online ? '' : ' (offline)'}` : null, 'aria-selected': String(x.name === a.name), tabindex: x.name === a.name ? '0' : '-1', style: st.ACOL[x.name] ? `--ac:${st.ACOL[x.name]}` : null, onclick: () => { TS.acct = x.name; tsPaint(); if (x.machine) loadMachine(x); } }, x.machine ? null : h('span', { class: 'tsdotp', 'aria-hidden': 'true' }), who(x), x.machine && !x.online ? h('span', { class: 'sub' }, 'offline') : null, c.bad ? h('span', { class: 'tsbad' }, String(c.bad)) : null); })) : null;
	if (!a.servers) return box.replaceChildren(...[h('h2', null, 'Tools & connectors'), tabs, h('div', { class: 'sub' }, a.failed || (a.online ? `Asking ${who(a)}…` : `${who(a)} is offline.`))].filter(Boolean)); // a machine not read yet
	const group = (title, rows, empty) => h('div', { class: 'tsgroup' }, h('h3', null, title), rows.length ? h('div', { class: 'tslist' }, rows) : h('div', { class: 'sub' }, empty), h('div', { class: 'sub tsnone', hidden: true }, 'Nothing matches.'));
	const srv = a.servers.map((r) => tsRow(r, a));
	const plg = a.plugins.flatMap((p) => [tsRow(p, a), ...(p.serverRows || []).map((r) => tsRow(r, a, true))]);
	TS.maxc = Math.max(1, ...[...a.servers, ...a.plugins.flatMap((p) => p.serverRows || []), ...a.connectors].map((r) => r.cost?.full || 0));
	const con = a.connectors.map((r) => tsRow(r, a));
	const blk = tsBlocked(a);
	const run = TS.data.running?.[a.name] || 0;
	const again = run ? h('button', { class: 'pill-btn', type: 'button', onclick: (e) => restartRunning(a, e.currentTarget) }, `Restart ${run} running chat${run > 1 ? 's' : ''}`) : null;
	const checkBtn = h('button', { class: 'pill-btn', type: 'button', disabled: a.checking || (a.machine && !a.online), onclick: (e) => tsCheck(a, e.target) }, a.checking ? 'Checking…' : 'Check now');
	const total = srv.length + plg.length + con.length + blk.length;
	// the filter hides rows in place (rebuilding the sheet per key broke IME input and dropped fast typing)
	const filter = total > 12 ? h('input', { class: 'field tsq', type: 'text', role: 'searchbox', enterkeyhint: 'search', placeholder: 'Filter', value: TS.q, 'aria-label': 'Filter tools', autocomplete: 'off', spellcheck: 'false', oninput: (e) => { TS.q = e.target.value; tsFilter(); } }) : null;
	box.replaceChildren(...[
		h('h2', null, 'Tools & connectors'),
		tabs,
		a.machine && !a.online ? h('div', { class: 'sub tsnote' }, `${who(a)} is offline: this is what it had when it was last asked.`) : null,
		h('div', { class: 'tshead' }, h('span', { class: 'sub' }, a.checkedAt ? `Live status from ${a.checkedFrom === 'check' ? 'a check' : 'a chat'} ${tsWhen(a.checkedAt)}${a.pluginErrors ? ` · ${a.pluginErrors} plugin error${a.pluginErrors > 1 ? 's' : ''} at the last check` : ''}.` : 'No live status yet: Check now starts every server once.'), checkBtn),
		h('div', { class: 'sub tsnote' }, `On/off is for ${a.machine ? `every chat on ${who(a)}, whatever its profile` : `the whole ${a.name} profile`}, kept in ${a.settingsFile} (servers and connectors under deniedMcpServers, plugins under enabledPlugins); nothing is deleted. New chats follow it${run ? `; ${run} running chat${run > 1 ? 's keep' : ' keeps'} what ${run > 1 ? 'they' : 'it'} started with until ${run > 1 ? 'they' : 'it'} next start${run > 1 ? '' : 's'}` : ''}.`),
		again,
		TS.data.editable || a.machine ? null : h('div', { class: 'sub tsnote' }, 'Read-only here: this instance does not manage the profiles\' settings.'),
		a.cost ? h('div', { class: 'sub tsnote' }, `Tool schemas of what is on (${a.cost.of} with sizes seen): ~${kTok(a.cost.full)} tokens in full, what a chat without tool search such as the local model loads; ${kTok(a.cost.loaded)} loaded up front in a Claude chat.`) : null,
		a.problems?.length ? h('div', { class: 'tserr' }, a.problems.join('; ')) : null,
		a.connectorsOff ? h('div', { class: 'sub tsnote' }, 'claude.ai connectors are switched off for this profile as a whole (disableClaudeAiConnectors in settings.json).') : null,
		filter,
		group('MCP servers', srv, 'None. Add one with claude mcp add.'),
		group('Plugins', plg, 'None installed.'),
		(a.machine ? a.online : TS.data.editable) ? h('button', { class: 'pill-btn', type: 'button', onclick: () => plugMod().then((m) => m.pluginsSheet(plugCtx(a)), fail) }, 'Add plugins') : null,
		h('div', { class: 'tsgroup' }, h('h3', null, 'Skills'), tsSkills(a)),
		group('claude.ai connectors', con, 'None seen yet. Check now lists them.'),
		blk.length ? group('Blocked', blk, '') : null].filter(Boolean));
	if (filter && TS.q) { tsFilter(); if (document.activeElement === document.body || !document.activeElement) filter.focus(); }
	if (focusKey) box.querySelector(`[data-k="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}
async function loadMachine(a) {
	if (!a.online && TS.mach.get(a.name)?.servers) return;
	try { keep((await api('GET', urlOf(a))).account); } catch (e) { if (!TS.mach.get(a.name)?.servers) TS.mach.set(a.name, { failed: `Could not read it: ${e.message}` }); }
	if (TS.acct === a.name) tsPaint(true);
}
// everything on screen again: the profiles, and the machine whose tab is open
async function refresh() {
	TS.data = await api('GET', '/api/tools'); const m = TS.data.machines?.find((x) => x.name === TS.acct);
	if (m) await loadMachine({ ...m, machine: m.id }); else tsPaint(true);
}
async function toolsSheet(acct) {
	TS.acct = acct || TS.acct || S.status?.account || S.defaultAccount; TS.q = ''; TS.openTools.clear();
	const box = h('div', { id: 'tools-sheet' }, h('h2', null, 'Tools & connectors'), h('div', { class: 'sub' }, 'Reading…'));
	tabKeys(box, '.tstab'); // ←/→ between the profile tabs (2026-12-14)
	// ↑↓ walk the switches (and the filter box), Space/Enter toggles
	box.addEventListener('keydown', (e) => {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		const all = [...box.querySelectorAll('.tsq, .tsw:not([disabled])')].filter((x) => !x.closest('[hidden]')); const i = all.indexOf(document.activeElement);
		if (i < 0 && document.activeElement !== box && !box.contains(document.activeElement)) return;
		e.preventDefault(); const n = all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; n?.focus(); n?.scrollIntoView({ block: 'nearest' });
	});
	openSheet(box); TS.open = true;
	try { TS.data = await api('GET', '/api/tools'); tsPaint(); const m = TS.data.machines?.find((x) => x.name === TS.acct); if (m) loadMachine({ ...m, machine: m.id }); } catch (e) { if (e.message !== 'Locked') box.replaceChildren(h('h2', null, 'Tools & connectors'), h('div', { class: 'sub' }, `Could not read them (${e.message}).`)); }
}
function toolsSoon() {
	if (!$('tools-sheet') || $('sheet').hidden) { TS.open = false; return; }
	clearTimeout(TS.timer); TS.timer = setTimeout(() => refresh().catch(() => {}), 400);
}
function toolsSummary(box) {
	api('GET', '/api/tools').then((d) => box.replaceChildren(
		...d.accounts.map((a) => { const c = tsCounts(a); return h('div', { class: 'acct' }, h('span', { class: 'ol' }, h('b', null, [S.accounts.length > 1 ? acctTag(a.name, 'margin-right:6px;display:inline-block;width:auto') : null, `${a.servers.length} MCP server${a.servers.length === 1 ? '' : 's'}, ${a.plugins.length} plugin${a.plugins.length === 1 ? '' : 's'}, ${a.connectors.length} connector${a.connectors.length === 1 ? '' : 's'}`]),
			h('span', null, `${c.on} of ${c.total} on${c.bad ? ` · ${c.bad} need${c.bad === 1 ? 's' : ''} attention` : ''}`)), h('button', { class: 'pill-btn', type: 'button', onclick: () => toolsSheet(a.name) }, 'Manage')); }),
		...(d.machines || []).map((m) => h('div', { class: 'acct' }, h('span', { class: 'ol' }, h('b', null, m.label), h('span', null, m.online ? 'Its own servers, plugins and skills' : 'offline')), h('button', { class: 'pill-btn', type: 'button', onclick: () => toolsSheet(m.name) }, 'Manage')))),
	(e) => { if (e.message !== 'Locked') box.replaceChildren(h('div', { class: 'sub' }, `Could not read them (${e.message}).`)); });
	return box;
}
return { toolsSheet, toolsSoon, toolsSummary };
}
