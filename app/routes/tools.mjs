// Tools & connectors (lib/tools.mjs): GET the lists, GET one server's tools, PUT one switch, POST check = a live probe of one profile.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3). The same for a paired machine under
// /api/machines/:id/tools (lib/machine-tools.mjs), and plugins and marketplaces for either (lib/plugins.mjs). Switching something on a
// machine and installing anything anywhere are the person's, never a chat's.
import { json, body, HttpError } from '../lib/http.mjs';

const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
export function toolsRoutes({ tools, runningBy, plugins = null, commands = null, machines = () => null, restart = null }) {
	const skills = (a) => ({ ...a, skills: commands?.skills(a.machine ? { machine: a.machine } : { account: a.name }) || [] });
	const mt = () => { const m = machines(); if (!m) throw new HttpError(404, 'no such machine'); return m; };
	const or = async (fn) => { try { return await fn(); } catch (e) { throw e instanceof HttpError ? e : new HttpError(e.status || 500, e.message); } };
	// who a plugin call is about: { account } or { machine } -> [Plugins, key]
	const who = (g) => { const id = String(g('machine') || ''); return id ? [mt().plugins, id] : [plugins, String(g('account') || '')]; };
	const at = { where: { id: ID } }, mine = { ctl: 'never', where: { id: ID } };
	return [
		['GET', '/api/tools', async ({ res, url }) => { const v = await tools.view(url.searchParams.get('account') || null); return json(res, 200, { ...v, accounts: v.accounts.map(skills), running: runningBy(), machines: machines()?.list() || [] }); }],
		['PUT', '/api/tools', async ({ req, res }) => { const b = await body(req); return or(async () => { const r = await tools.set(String(b.account || ''), b); return json(res, 200, { ...r, account: skills(r.account), running: runningBy() }); }); }],
		// one server's or connector's tools as last seen (name, description, read-only/destructive, schema tokens), for its row's drawer
		['GET', '/api/tools/list', ({ res, url }) => or(async () => json(res, 200, await tools.toolsOf(String(url.searchParams.get('account') || ''), String(url.searchParams.get('id') || ''))))],
		['POST', '/api/tools/check', async ({ req, res }) => { const b = await body(req); return or(async () => json(res, 200, { account: skills(await tools.check(String(b.account || ''))), running: runningBy() })); }],
		// { account } or { machine }: its running chats start afresh, so they have what was changed here (lib/restart-chat.mjs)
		['POST', '/api/tools/restart', async ({ req, res }) => { const b = await body(req), m = String(b.machine || ''); return or(async () => { if (m) mt().machine(m); else tools.acct(String(b.account || '')); return json(res, 200, await restart((v) => (v.machine && v.machine !== 'local' ? v.machine === m : !m && v.account === b.account))); }); }, { ctl: 'never' }],
		// what the marketplaces offer (?q=), and { action: install|update|uninstall|market-add|market-remove|market-update }
		['GET', '/api/tools/plugins', ({ res, url }) => or(async () => { const [p, key] = who((k) => url.searchParams.get(k)); return json(res, 200, await p.search(key, String(url.searchParams.get('q') || '').slice(0, 200))); })],
		['POST', '/api/tools/plugins', async ({ req, res }) => { const b = await body(req); return or(async () => { const [p, key] = who((k) => b[k]); return json(res, 200, await p.act(key, b)); }); }, { ctl: 'never' }],
		['GET', '/api/machines/:id/tools', ({ res, params }) => or(async () => json(res, 200, { account: skills(await mt().view(params.id)) })), at],
		['PUT', '/api/machines/:id/tools', async ({ req, res, params }) => { const b = await body(req); return or(async () => { const r = await mt().set(params.id, b); return json(res, 200, { ...r, account: skills(r.account) }); }); }, mine],
		['GET', '/api/machines/:id/tools/list', ({ res, params, url }) => or(async () => json(res, 200, await mt().toolsOf(params.id, String(url.searchParams.get('id') || '')))), at],
		['POST', '/api/machines/:id/tools/check', ({ res, params }) => or(async () => json(res, 200, { account: skills(await mt().check(params.id)) })), at],
	];
}
