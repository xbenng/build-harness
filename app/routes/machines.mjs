// Remote machines (lib/machines.mjs; docs/dev/remote-machines.md): the list, pairing a new one, removing one. Pairing and removing are
// never from a chat's own tools (ctl: 'never'): only the person decides which computers build may run chats on.
import { HttpError, json, body } from '../lib/http.mjs';
import { profileKey } from '../lib/remote-machine.mjs';

const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const asHttp = (e) => (e instanceof HttpError ? e : new HttpError(e.status || 500, e.message));

// machines(): the Machines instance, or null when the feature is off (MESH_RELAY empty)
export function machinesRoutes({ machines, remotes = () => null, projects = () => null, code = () => null, updater = () => null }) {
	const on = () => { const m = machines(); if (!m) throw new HttpError(404, 'Remote machines are off. Set MESH_RELAY to a build-relay to use them.'); return m; };
	const vs = () => { const c = code(); if (!c) throw new HttpError(404, 'no such machine'); return c; };
	return [
		['GET', '/api/machines', async ({ res }) => {
			const m = machines();
			const u = updater(), list = m ? await Promise.all(m.list().map(async (x) => ({ ...x, agent: (await u?.status(x.id).catch(() => null)) || null, listCut: remotes()?.get(x.id)?.listCut || null }))) : []; // which agent each runs (issue #43)
			return json(res, 200, m ? { ...m.info(), machines: list } : { enabled: false, machines: [] });
		}],
		// a new name for a machine, without pairing it again (issue #43)
		['POST', '/api/machines/:id/rename', async ({ req, res, params }) => {
			const b = await body(req);
			try { return json(res, 200, await on().rename(params.id, typeof b.name === 'string' ? b.name.slice(0, 200) : '')); } catch (e) { throw asHttp(e); }
		}, { ctl: 'never', where: { id: ID } }],
		['POST', '/api/machines/pair', async ({ req, res }) => {
			const b = await body(req);
			try { return json(res, 201, await on().startPairing({ name: typeof b.name === 'string' ? b.name.slice(0, 200) : '', replace: typeof b.replace === 'string' ? b.replace.slice(0, 100) : '' })); } catch (e) { throw asHttp(e); }
		}, { ctl: 'never' }],
		// folders on a machine completing a typed path, for New chat's folder box (lib/machine-projects.mjs complete())
		['GET', '/api/machines/:id/folders', async ({ res, params, url }) => {
			const p = projects(); if (!p || !remotes()?.get(params.id)) throw new HttpError(404, 'no such machine');
			return json(res, 200, await p.complete(params.id, url.searchParams.get('q') || ''));
		}, { where: { id: ID } }],
		// signing a machine in to Claude (lib/remote-machine.mjs login(); the same steps as Settings → Claude account for this server)
		['GET', '/api/machines/:id/login', async ({ res, params }) => {
			const m = remotes()?.get(params.id); if (!m) throw new HttpError(404, 'no such machine');
			if (!m.online) return json(res, 200, { known: false, offline: true });
			const [st, claude] = await Promise.all([m.login().status(), m.claudeVersion().catch(() => null)]); // claude: which Claude Code runs there (issue #42)
			const profile = st.email ? await m.profileOf(st.email) : null; // the profile whose account it is: limits and spares are shared with it
			// build's other profiles, each with its own Claude folder there or not (issue #41, step 2)
			const others = (await remotes().list?.().catch(() => []) || []).filter((p) => p.name && p.name !== profile);
			const folders = await Promise.all(others.map(async (p) => { const f = await m.folderFor(p.name).catch(() => null); return { name: p.name, ...(f ? { loggedIn: f.loggedIn, email: f.email, mine: f.profile === p.name } : { none: true }) }; }));
			return json(res, 200, { ...st, profile, claude, folders });
		}, { where: { id: ID } }],
		['POST', '/api/machines/:id/login/:step', async ({ req, res, params }) => {
			const m = remotes()?.get(params.id); if (!m) throw new HttpError(404, 'no such machine');
			const b = await body(req);
			// profile: sign that build profile in on its own Claude folder there (issue #41), not the machine's own sign-in
			let key = '';
			if (typeof b.profile === 'string' && b.profile) {
				if (!(await remotes().list()).some((p) => p.name === b.profile)) throw new HttpError(400, 'no such profile');
				key = profileKey(b.profile); if (!key) throw new HttpError(400, 'that profile name cannot name a folder');
			}
			const login = m.login(key);
			try {
				if (params.step === 'start') return json(res, 200, await login.start());
				if (params.step === 'code') return json(res, 200, await login.finish(typeof b.code === 'string' ? b.code.slice(0, 4000) : ''));
				login.cancel(); return json(res, 200, { ok: true });
			} catch (e) { const err = asHttp(e); if (e.restart) err.restart = true; throw err; }
		}, { ctl: 'never', where: { id: ID, step: /^(start|code|cancel)$/ } }],
		// Claude Code there is older than this build expects: `claude update` on it (issue #42). The person's, never a chat's
		['POST', '/api/machines/:id/claude/update', async ({ res, params }) => {
			const m = remotes()?.get(params.id); if (!m) throw new HttpError(404, 'no such machine');
			if (!m.online) throw new HttpError(409, `${m.label} is offline.`);
			try { return json(res, 200, await m.updateClaude()); } catch (e) { throw asHttp(e); }
		}, { ctl: 'never', where: { id: ID } }],
		// VS Code on a machine (lib/machine-code.mjs): how a folder there opens, and its tunnel. Changing either is the person's, never a chat's
		['GET', '/api/machines/:id/code', async ({ res, params, url }) => { try { return json(res, 200, await vs().view(params.id, { fresh: url.searchParams.get('fresh') === '1' })); } catch (e) { throw asHttp(e); } }, { where: { id: ID } }],
		['PUT', '/api/machines/:id/code', async ({ req, res, params }) => { const b = await body(req); try { await vs().set(params.id, b); return json(res, 200, await vs().view(params.id)); } catch (e) { throw asHttp(e); } }, { ctl: 'never', where: { id: ID } }],
		['POST', '/api/machines/:id/code/tunnel', async ({ req, res, params }) => { const b = await body(req); try { return json(res, 200, await vs().act(params.id, String(b.action || ''), typeof b.name === 'string' ? b.name.trim().slice(0, 60) : '')); } catch (e) { throw asHttp(e); } }, { ctl: 'never', where: { id: ID } }],
		['POST', '/api/machines/:id/code/login', async ({ req, res, params }) => { const b = await body(req); try { return json(res, 200, await vs().login(params.id, String(b.action || ''), typeof b.provider === 'string' ? b.provider : '')); } catch (e) { throw asHttp(e); } }, { ctl: 'never', where: { id: ID } }],
		['DELETE', '/api/machines/:id', async ({ res, params }) => {
			try { await on().remove(params.id); return json(res, 200, { ok: true }); } catch (e) { throw asHttp(e); }
		}, { ctl: 'never', where: { id: ID } }]
	];
}
