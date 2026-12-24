// Claude profiles: the list, adding one, spare logins (lib/spares.mjs: tokens from `claude setup-token` that pay when a chat's own
// login hits a usage limit) and each profile's sign-in (lib/login.mjs). Moved out of server.mjs's route chain unchanged
// (architecture review, stage 3); the two catch-all rows keep the chain's own method and path handling inside.
import { promises as fs, mkdirSync } from 'node:fs';
import { loadState } from '../lib/store.mjs';
import path from 'node:path';
import { json, body, HttpError } from '../lib/http.mjs';
import { checkApiKey } from '../lib/spares.mjs';

export function accountsRoutes({ chat, ACCOUNTS, DEFAULT_ACCOUNT, FILE_HOME, SP, SP_LINK, ACCT_FILE, loginFor, loginExpiry }) {
	return [
		['GET', '/api/accounts', ({ res }) => json(res, 200, { accounts: ACCOUNTS.map((a) => a.name), default: DEFAULT_ACCOUNT })],
		['POST', '/api/accounts', async ({ req, res }) => {
			const b = await body(req); const name = String(b.name || '').trim().toLowerCase();
			if (!/^[a-z][a-z0-9-]{1,23}$/.test(name)) throw new HttpError(400, 'Use 2-24 letters, digits or dashes, starting with a letter.');
			if (ACCOUNTS.some((a) => a.name === name)) throw new HttpError(409, 'There is already a profile with that name.');
			const st = await loadState(ACCT_FILE, () => [], { isOk: Array.isArray }); // never saved over when it cannot be read (lib/store.mjs)
			if (!st.writable) throw new HttpError(503, 'The list of added profiles could not be read, so a new one cannot be saved. Restart build once the file is readable again.');
			const dir = path.join(FILE_HOME, `.claude-${name}`);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			ACCOUNTS.push({ name, dir });
			if (SP_LINK) SP.ensureImport(dir);
			const list = st.data.filter((a) => a.name !== name).concat({ name, dir, addedAt: Date.now() });
			await fs.writeFile(ACCT_FILE + '.tmp', JSON.stringify(list, null, 2)); await fs.rename(ACCT_FILE + '.tmp', ACCT_FILE);
			chat.listCache = null;
			return json(res, 201, { name, dir, accounts: ACCOUNTS.map((a) => a.name) });
		}],
		// spare logins: any method, as the chain had it (a body is read before the method is judged)
		['*', '/api/spares/**', async ({ req, res, M, seg }) => {
			const S = chat.spares;
			const profiles = ACCOUNTS.map((a) => a.name);
			if (!seg[2] && M === 'GET') return json(res, 200, S.view(profiles));
			const b = await body(req); const name = String(b.name || '').trim().toLowerCase();
			// PUT: { on } (switch automatically), { policy: { profile, apiAll?, apiModel?, modelFallback? } } (Allow API fallback, per profile,
			// 2026-12-10), { alerts: { every } } (a push every $N of API spend)
			if (!seg[2] && M === 'PUT') {
				if (b.policy && typeof b.policy === 'object') { if (!profiles.includes(b.policy.profile)) throw new HttpError(400, 'no such profile'); const { profile, ...patch } = b.policy; S.setPolicy(profile, patch); }
				else if (b.alerts && typeof b.alerts === 'object') S.setAlerts(b.alerts);
				else { if (typeof b.on !== 'boolean') throw new HttpError(400, 'on is true or false'); S.setOn(b.on); }
				return json(res, 200, S.view(profiles));
			}
			if (M !== 'POST') throw new HttpError(405, 'method not allowed');
			if (seg[2] === 'start') { if (S.names().includes(name) && !b.again) throw new HttpError(409, 'There is already a spare login with that name.'); return json(res, 200, await S.start(name)); }
			if (seg[2] === 'code') { const r = await S.finish(name, typeof b.code === 'string' ? b.code.slice(0, 4000) : ''); return json(res, 200, { ...r, ...S.view(profiles) }); }
			if (seg[2] === 'cancel') { S.cancel(name); return json(res, 200, { ok: true }); }
			// an Anthropic API key (Ben, 2026-11-18): the last spare, after every login; checked with a free /v1/models call
			if (seg[2] === 'key') {
				if (S.names().includes(name)) throw new HttpError(409, 'There is already a spare with that name.');
				const key = String(b.key || '').trim();
				S.add(name, key, 'api'); // validates the name and the shape
				const c = await checkApiKey(key); if (!c.ok) { S.remove(name); throw new HttpError(400, c.why); }
				return json(res, 200, { name, checked: c.checked, ...S.view(profiles) });
			}
			if (seg[2] === 'remove') { if (!S.remove(name)) throw new HttpError(404, 'no such spare login'); return json(res, 200, S.view(profiles)); }
			throw new HttpError(404, 'no such endpoint');
		}],
		// when each profile's Claude sign-in ends (lib/login-expiry.mjs): the monitor's last answer (no claude run), and a fresh check of one profile or all
		['GET', '/api/claude-login/expiry', async ({ res }) => { await loginExpiry.load(); return json(res, 200, loginExpiry.view()); }],
		['POST', '/api/claude-login/expiry', async ({ req, res }) => {
			const b = await body(req); const one = typeof b.account === 'string' && b.account ? b.account : null;
			if (one && !ACCOUNTS.some((a) => a.name === one)) throw new HttpError(400, 'unknown account');
			return json(res, 200, await loginExpiry.check(one));
		}],
		['*', '/api/claude-login/**', async ({ req, res, url, M, seg }) => {
			if (!seg[2] && M === 'GET') {
				const one = url.searchParams.get('account');
				if (one) return json(res, 200, { account: one, ...(await loginFor(one).status()) });
				return json(res, 200, { accounts: await Promise.all(ACCOUNTS.map(async (a) => ({ account: a.name, dir: a.dir || null, ...(await loginFor(a.name).status()) }))) });
			}
			if (M !== 'POST') throw new HttpError(405, 'method not allowed');
			const b = await body(req); const login = loginFor(typeof b.account === 'string' && b.account ? b.account : DEFAULT_ACCOUNT);
			if (seg[2] === 'start') return json(res, 200, await login.start());
			if (seg[2] === 'code') return json(res, 200, await login.finish(typeof b.code === 'string' ? b.code.slice(0, 4000) : ''));
			if (seg[2] === 'cancel') { login.cancel(); return json(res, 200, { ok: true }); }
			throw new HttpError(404, 'no such endpoint');
		}],
	];
}
