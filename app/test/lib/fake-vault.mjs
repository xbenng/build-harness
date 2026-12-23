// A stand-in for the vault daemon (workspace/build-vault, PROTOCOL.md v1) on a unix socket: the same requests and answers for list,
// put, meta, delete, check, use (run / type / file), grants, grant, revoke, audit and ping. Everything is "build" to it. `run` does not
// execute anything: it answers exit 0 with stdout "ran: <argv>" (and "[value]" when the secret is injected on stdin, so a test can
// see the injection happened without a value ever being printed). It records each request in `seen`.
//   const v = await startFakeVault(sock); v.put('openai/api_key', 'sk-…', { label: 'OpenAI' }); … await v.close();
// Stage 2 (PROTOCOL.md "Face ID signatures checked by the vault"), off until a test turns it on (`v.stage2.use = true`, `.admin = true`) and
// pins a passkey (`v.pin(authenticator)`, test/lib/authenticator.mjs): `check` answers an ask with a challenge bound to {chat, name, mode,
// what}; `use` then needs `assertion` (approved:true is ignored); admin ops from build need an assertion over a challenge made for the exact
// request (`challenge` op); sudo requests (`v.sudoRequest({chat, command, cwd})`) wait in sudo_pending until sudo_answer. The check follows
// vaultd.verify_assertion: pinned key, type, origin, RP id hash, UP+UV flags, ES256 over authData||sha256(clientDataJSON), counter,
// single-use challenge (expires after `challengeMs`) with purpose and binding. A failed check uses the challenge up.
// `v.exec = true` makes `run` really run argv (env, cwd, timeout_s; the value on stdin for inject stdin) and answer its exit and output with
// the value scrubbed, like vaultd; `v.execValue = (s) => …` changes what it injects (a test of a copy that does not match).
// As a script: node test/lib/fake-vault.mjs <socket> (an e2e instance's VAULT_SOCKET).
import net from 'node:net';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createHash, randomBytes, createVerify } from 'node:crypto';
import { end } from './end.mjs';

export async function startFakeVault(sock) {
	const secrets = new Map(), grants = [], audit = [], seen = [];
	const bwItems = [{ id: 'item-1', name: 'GitHub', type: 'login', username: 'ben', uris: ['https://github.com'], has: ['password', 'totp', 'field:deploy key'] }, { id: 'item-2', name: 'Stripe', type: 'login', username: 'ben@example.com', uris: ['https://dashboard.stripe.com'], has: ['password', 'notes'] }];
	const state = { secrets, grants, audit, seen, down: false, stage2: { use: false, admin: false, sudo: false }, pinned: new Map(), challenges: new Map(), counters: new Map(), sudo: new Map(), challengeMs: 120_000, sudoWaitMs: 120_000, rpId: 'build.example.com', origin: 'https://build.example.com', verified: [], delayMs: 0, bw: { ready: true, status: 'unlocked', serverUrl: 'https://vault.example', userEmail: 'ben@example.com', lastSync: Date.now() - 60_000 }, bwItems };
	const meta = (s) => { const { value, ...m } = s; return m; };
	const put = (name, value, o = {}) => {
		const kind = o.kind || 'other', hi = kind === 'card' || kind === 'bank';
		const s = { name, value, label: o.label || name, kind, sensitivity: o.sensitivity || (hi ? 'high' : 'normal'), policy: o.policy || (hi ? 'ask-each-use' : 'ask-once-per-chat'), file_ok: Boolean(o.file_ok), grant_hours: o.grant_hours || 8, source: o.source || 'local', ...(o.item ? { item: o.item, field: o.field || 'password' } : {}), services: [], created: Date.now(), rotated: Date.now(), last_used: null, uses: 0 };
		secrets.set(name, s); return s;
	};
	// ---- stage 2 ----
	const b64u = (b) => Buffer.from(b).toString('base64url');
	// Python's json.dumps(obj, sort_keys=True, separators=(',', ':')) (ensure_ascii): what the vault hashes
	const canon = (v) => (v === null || typeof v !== 'object' ? (typeof v === 'string' ? JSON.stringify(v).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) : JSON.stringify(v)) : Array.isArray(v) ? `[${v.map(canon).join(',')}]` : `{${Object.keys(v).sort().map((k) => `${canon(k)}:${canon(v[k])}`).join(',')}}`);
	const bindingOf = (o) => createHash('sha256').update(canon(o)).digest('hex');
	const newChallenge = (purpose, binding) => { const c = b64u(randomBytes(32)); state.challenges.set(c, { purpose, binding, exp: Date.now() + state.challengeMs }); return c; };
	const useBinding = (chat, name, mode, req) => mode === 'generate' ? bindingOf({ chat, name, mode, what: { site: req.site, username: req.username, policy: req.policy, replace: Boolean(req.replace) } }) : bindingOf({ chat, name, mode, what: { ...(mode === 'run' ? { argv: req.run?.argv, cwd: req.run?.cwd, inject: req.run?.inject } : mode === 'type' ? { display: req.type?.display } : { ttl_min: req.file?.ttl_min ?? 10 }), ...(req.which && req.which !== 'current' ? { which: req.which } : {}) } });
	const adminBinding = (req) => { const { assertion, _from, for: _f, ...rest } = req; return bindingOf(rest); };
	class Refused extends Error {}
	function verify(assertion, purpose, binding) {
		const fail = (why) => new Refused(`Face ID check failed: ${why}`);
		if (!assertion || typeof assertion !== 'object' || !assertion.response) throw fail('no signature came with the call');
		const key = state.pinned.get(assertion.id); if (!key) throw fail('that passkey is not pinned for the vault');
		let cdj, cd, ad, sig;
		try { cdj = Buffer.from(assertion.response.clientDataJSON, 'base64url'); cd = JSON.parse(cdj); ad = Buffer.from(assertion.response.authenticatorData, 'base64url'); sig = Buffer.from(assertion.response.signature, 'base64url'); } catch { throw fail('malformed signature'); }
		const e = state.challenges.get(cd.challenge); state.challenges.delete(cd.challenge);
		if (!e || e.exp < Date.now()) throw fail('unknown or expired challenge');
		if (e.purpose !== purpose || e.binding !== binding) throw fail('the signature is for a different request');
		if (cd.type !== 'webauthn.get') throw fail('wrong type');
		if (cd.origin !== state.origin) throw fail('wrong origin');
		if (ad.length < 37 || !ad.subarray(0, 32).equals(createHash('sha256').update(state.rpId).digest())) throw fail('wrong site');
		if (!(ad[32] & 1 && ad[32] & 4)) throw fail('user presence and verification are required');
		const count = ad.readUInt32BE(33);
		if (!createVerify('sha256').update(Buffer.concat([ad, createHash('sha256').update(cdj).digest()])).verify({ key, dsaEncoding: 'der' }, sig)) throw fail('bad signature');
		const old = state.counters.get(assertion.id) || 0;
		if (count && old && count <= old) throw fail('replayed signature (counter)');
		if (count) state.counters.set(assertion.id, count);
		state.verified.push({ purpose, id: assertion.id });
		return assertion.id;
	}
	state.pin = (authenticator) => { state.pinned.set(authenticator.id, authenticator.publicKey); return authenticator; };
	// a sudo request as the gate would send it: waits in sudo_pending until answered or expired; resolves with {approved, reason}
	state.sudoRequest = ({ chat, command, cwd = '/tmp', user = 'root' }) => {
		const id = randomBytes(8).toString('hex'), body = { chat, command, cwd, user, id };
		const w = { req: body, challenge: newChallenge('sudo', bindingOf(body)), exp: Date.now() + state.sudoWaitMs, result: null };
		w.done = new Promise((r) => { w.finish = (res) => { w.result = res; r(res); }; });
		state.sudo.set(id, w); setTimeout(() => { if (!w.result) { w.finish({ approved: false, reason: 'no answer' }); } state.sudo.delete(id); }, state.sudoWaitMs).unref();
		return { id, done: w.done, finish: w.finish, entry: w };
	};
	const ADMIN_OPS = new Set(['meta', 'delete', 'grant', 'link', 'migrate', 'sudo_protect']); // bw_status / bw_search are never gated (vaultd cd36f9a)
	// exempt (vaultd cd36f9a): a replace Ben typed into a secret form (`form: true`), and a delete of a secret made < 120 s ago and never rotated (a failed multi-field save's rollback)
	const exempt = (req) => (req.op === 'put' && req.form === true) || (req.op === 'delete' && secrets.has(req.name) && Date.now() - secrets.get(req.name).created < 120_000 && !secrets.get(req.name).replacedAt);
	const id8 = (c) => String(c || '').slice(0, 8);
	const live = (chat, name) => grants.find((g) => g.chat === id8(chat) && g.name === name && g.until > Date.now());
	const decide = (s, mode, chat) => {
		if (mode === 'file' && (!s.file_ok || s.sensitivity === 'high')) return { decision: 'deny', reason: 'file mode is not allowed for this secret' };
		if (s.policy === 'deny-agents') return { decision: 'deny', reason: 'policy deny-agents' };
		if (s.policy === 'allow') return { decision: 'allow', reason: 'policy allow' };
		if (s.policy === 'ask-each-use') return { decision: 'ask', reason: 'policy ask-each-use' };
		const g = live(chat, s.name);
		return g ? { decision: 'allow', reason: 'granted', grant_until: g.until } : { decision: 'ask', reason: 'no grant in this chat yet' };
	};
	const log = (row) => audit.unshift({ at: Date.now(), ...row });
	const execRun = (run, value, name) => new Promise((resolve) => {
		const t0 = Date.now(), inj = run.inject || {};
		const env = { ...(run.env || {}), ...(inj.how === 'env' ? { [inj.var]: value } : {}) };
		const p = spawn(run.argv[0], run.argv.slice(1), { cwd: run.cwd || '/', env, stdio: ['pipe', 'pipe', 'pipe'] });
		let so = '', se = '';
		p.stdout.on('data', (d) => { so += d; }); p.stderr.on('data', (d) => { se += d; });
		const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, (run.timeout_s || 120) * 1000);
		const scrub = (x) => x.split(value).join(`«secret:${name}»`);
		p.on('error', (e) => { clearTimeout(timer); resolve({ exit: 127, stdout: '', stderr: e.message, truncated: false, duration_ms: Date.now() - t0 }); });
		p.on('close', (code, sig) => { clearTimeout(timer); resolve({ exit: code ?? (sig ? 128 : 1), stdout: scrub(so), stderr: scrub(se), truncated: false, duration_ms: Date.now() - t0 }); });
		p.stdin.on('error', () => {}); p.stdin.end(inj.how === 'stdin' ? value : '');
	});
	async function handle(req) {
		seen.push(req);
		const ok = (o = {}) => ({ ok: true, ...o }), bad = (code, error) => ({ ok: false, code, error });
		const chat = req.for?.chat ? id8(req.for.chat) : null;
		if (state.stage2.admin && (ADMIN_OPS.has(req.op) || (req.op === 'put' && req.replace)) && !exempt(req)) { try { verify(req.assertion, 'admin', adminBinding(req)); } catch (e) { if (e instanceof Refused) return bad('needs_approval', e.message); throw e; } }
		// generated website passwords (vaultd "generate" / "report"; values here are fake: tests read state.typed to see what would be typed)
		if (req.op === 'check' && req.mode === 'generate') {
			const s = secrets.get(req.name);
			if (!chat) return bad('bad_request', 'for');
			if (s && s.pending && s.pending.chat !== chat) return ok({ decision: 'deny', reason: 'another chat has a new password pending' });
			if (s && s.has_current !== false && !req.replace) return ok({ decision: 'deny', reason: 'already has a password; pass replace: true' });
			return ok({ decision: 'ask', reason: 'every new password is approved by Ben', exists: Boolean(s), has_current: Boolean(s && s.has_current !== false), challenge: newChallenge('use', useBinding(chat, req.name, 'generate', req)), rp_id: state.rpId, stage2: state.stage2.use });
		}
		if (req.op === 'generate') {
			let okd = req.approved === true;
			if (state.stage2.use) { okd = false; if (req.assertion !== undefined) { try { verify(req.assertion, 'use', useBinding(chat, req.name, 'generate', req)); okd = true; } catch (e) { if (e instanceof Refused) return bad('needs_approval', e.message); throw e; } } }
			if (!okd) { log({ op: 'generate', name: req.name, chat, decision: 'ask' }); return bad('needs_approval', 'Ben has to approve every new password'); }
			let s = secrets.get(req.name);
			if (!s) { put(req.name, '', { kind: 'password', source: 'bitwarden', item: 'item-gen' }); s = secrets.get(req.name); s.has_current = false; }
			s.pendingValue = `gen-${randomBytes(9).toString('base64url')}`; s.site = req.site; s.username = req.username; s.modes = ['type'];
			s.pending = { chat, attempt: (s.pending?.attempt || 0) + 1, summary: '24 characters' };
			grants.push({ chat, title: req.for.title, name: s.name, until: Date.now() + 1800_000, by: 'generate', at: Date.now() });
			log({ op: 'generate', name: req.name, chat, decision: 'approved', detail: req.site, reason: req.reason });
			return ok({ name: req.name, state: 'pending', attempt: s.pending.attempt, site: req.site, username: req.username || null, summary: '24 characters from lower, upper, digits, symbols (~150 bits)', bits: 150, length: 24, item: 'item-gen' });
		}
		if (req.op === 'report') {
			const s = secrets.get(req.name); if (!s?.site) return bad('not_found', 'no generated password');
			if (chat && (s.pending?.chat || s.lastChat) !== chat) return bad('forbidden', 'only the chat that made it');
			if (!chat && state.stage2.admin) { try { verify(req.assertion, 'admin', adminBinding(req)); } catch (e) { if (e instanceof Refused) return bad('needs_approval', e.message); throw e; } } // Ben from the Vault page
			if (req.outcome === 'accepted' && chat && !s.pending?.typed) return bad('bad_request', 'the new password was never typed');
			if (req.outcome === 'accepted') { s.has_previous = Boolean(s.value); s.previous = s.value; s.value = s.pendingValue; s.has_current = true; s.lastChat = chat; delete s.pending; s.verified = 'not yet'; }
			else if (req.outcome === 'rejected') { s.lastChat = chat; delete s.pending; }
			else if (req.outcome.startsWith('login_')) s.verified = req.outcome === 'login_ok' ? 'ok' : 'login failed';
			log({ op: 'report', name: req.name, chat, detail: req.outcome });
			return ok({ name: req.name, outcome: req.outcome, state: s.pending ? 'pending' : 'current', verified: s.verified || null });
		}
		if (req.op === 'rollback') {
			if (state.stage2.admin) { try { verify(req.assertion, 'admin', adminBinding(req)); } catch (e) { if (e instanceof Refused) return bad('needs_approval', e.message); throw e; } }
			const s = secrets.get(req.name); if (!s?.has_previous) return bad('not_found', 'no previous password');
			[s.value, s.previous] = [s.previous, s.value]; s.verified = 'rolled back'; log({ op: 'rollback', name: req.name, identity: 'build' }); return ok({ name: req.name, rolled_back: true });
		}
		if ((req.op === 'use' || req.op === 'check') && secrets.get(req.name)?.modes && !secrets.get(req.name).modes.includes(req.mode)) return req.op === 'check' ? ok({ decision: 'deny', reason: 'type only' }) : bad('denied', 'type only');
		if ((req.op === 'use' || req.op === 'check') && req.which === 'pending' && secrets.get(req.name)?.pending?.chat !== chat) return req.op === 'check' ? ok({ decision: 'deny', reason: 'only the chat that made it' }) : bad('denied', 'only the chat that made it');
		switch (req.op) {
			case 'ping': return ok({ version: '1', identity: 'build' });
			case 'list': return ok({ secrets: [...secrets.values()].map(meta) });
			case 'put': {
				if (typeof req.value !== 'string' || !req.value) return bad('bad_request', 'value required');
				const had = secrets.has(req.name);
				if (had && !req.replace) return bad('exists', `${req.name} exists`);
				const via = req.store === 'local' || !state.bw.ready ? 'local' : 'bitwarden';
				put(req.name, req.value, { ...req, source: via, ...(via === 'bitwarden' ? { item: 'item-new', field: 'password' } : {}) }); if (had) secrets.get(req.name).replacedAt = Date.now(); log({ op: 'put', name: req.name, identity: 'build', detail: `store ${via}` });
				return ok({ name: req.name, replaced: had });
			}
			case 'delete': { const d = secrets.get(req.name); if (!d) return bad('not_found', 'no such secret'); secrets.delete(req.name); for (let i = grants.length - 1; i >= 0; i--) if (grants[i].name === req.name) grants.splice(i, 1); log({ op: 'delete', name: req.name, identity: 'build' }); return ok(d.source === 'bitwarden' ? { unlinked: true } : {}); }
			case 'meta': {
				const s = secrets.get(req.name); if (!s) return bad('not_found', 'no such secret');
				for (const k of ['label', 'kind', 'sensitivity', 'policy', 'file_ok', 'grant_hours']) if (req[k] !== undefined) s[k] = req[k];
				log({ op: 'meta', name: req.name, identity: 'build' }); return ok({ secret: meta(s) });
			}
			case 'bw_status': return ok(state.bw);
			case 'stage2_status': return ok({ stage2: { use: state.stage2.use === true, admin: state.stage2.admin === true, sudo: state.stage2.sudo === true }, passkeys_pinned: state.pinned.size > 0 });
			case 'sudo_protect': { if (typeof req.on !== 'boolean') return bad('bad_request', 'on: true or false'); if (req.on && !state.pinned.size) return bad('bad_request', 'pin a passkey first'); state.stage2.sudo = req.on; log({ op: 'stage2', detail: `sudo protection ${req.on ? 'on' : 'off'}` }); return ok({ sudo: req.on }); }
			case 'bw_search': { const q = String(req.query || '').toLowerCase(); return ok({ items: state.bwItems.filter((i) => i.name.toLowerCase().includes(q)) }); }
			case 'link': {
				const it = state.bwItems.find((i) => i.id === req.item); if (!it) return bad('not_found', 'no such item');
				const field = req.field || 'password'; if (!it.has.includes(field) && field !== 'username') return bad('bad_request', `the item has no ${field}`);
				if (secrets.has(req.name) && !req.replace && secrets.get(req.name).source === 'bitwarden') return bad('exists', `${req.name} exists`);
				put(req.name, '', { ...req, label: req.label || it.name, source: 'bitwarden', item: req.item, field }); log({ op: 'link', name: req.name, identity: 'build' }); return ok();
			}
			case 'migrate': { const s = secrets.get(req.name); if (!s) return bad('not_found', 'no such secret'); if (s.source !== 'local') return bad('bad_request', 'not a local secret'); s.source = 'bitwarden'; s.item = 'item-migrated'; s.field = 'password'; log({ op: 'migrate', name: req.name, identity: 'build' }); return ok(); }
			case 'check': {
				const s = secrets.get(req.name); if (!s) return bad('not_found', 'no such secret');
				const d = decide(s, req.mode, chat);
				return ok({ ...d, policy: s.policy, sensitivity: s.sensitivity, ...(d.decision === 'ask' && chat ? { challenge: newChallenge('use', useBinding(chat, s.name, req.mode, req)), rp_id: state.rpId, stage2: state.stage2.use } : {}) });
			}
			case 'challenge': { const a = req.action; if (!a || typeof a.op !== 'string') return bad('bad_request', 'action: the exact admin request to be signed'); return ok({ challenge: newChallenge('admin', adminBinding(a)), rp_id: state.rpId, stage2: state.stage2.admin }); }
			case 'sudo_pending': return ok({ requests: [...state.sudo.values()].filter((w) => !w.result && w.exp > Date.now()).map((w) => ({ id: w.req.id, chat: w.req.chat, command: w.req.command, cwd: w.req.cwd, user: w.req.user, challenge: w.challenge, rp_id: state.rpId, expires: w.exp })) });
			case 'sudo_answer': {
				const w = state.sudo.get(req.id); if (!w || w.result) return bad('not_found', 'that sudo request is no longer waiting');
				if (req.deny === true) { w.finish({ approved: false, reason: 'Ben denied it' }); return ok({ answered: 'denied' }); }
				try { verify(req.assertion, 'sudo', bindingOf(w.req)); } catch (e) { if (e instanceof Refused) { w.challenge = newChallenge('sudo', bindingOf(w.req)); return ok({ answered: 'failed', error: e.message, challenge: w.challenge, rp_id: state.rpId }); } throw e; }
				w.finish({ approved: true, reason: 'Face ID' }); return ok({ answered: 'approved' });
			}
			case 'use': {
				const s = secrets.get(req.name); if (!s) return bad('not_found', 'no such secret');
				if (!chat) return bad('bad_request', 'use needs for');
				const d = decide(s, req.mode, chat);
				const detail = req.mode === 'run' ? `${req.run.argv.join(' ')} (cwd ${req.run.cwd})` : req.mode === 'type' ? req.type.display : 'file';
				let how = d.decision;
				if (d.decision === 'deny') { log({ op: 'use', name: s.name, identity: `chat:${chat}`, chat, title: req.for.title, mode: req.mode, detail, decision: 'deny', reason: req.reason }); return bad('denied', d.reason); }
				if (d.decision === 'ask') {
					let okd = req.approved === true;
					if (state.stage2.use) { okd = false; if (req.assertion !== undefined) { try { verify(req.assertion, 'use', useBinding(chat, s.name, req.mode, req)); okd = true; } catch (e) { if (e instanceof Refused) return bad('needs_approval', e.message); throw e; } } }
					if (!okd) { log({ op: 'use', name: s.name, identity: `chat:${chat}`, chat, title: req.for.title, mode: req.mode, detail, decision: 'ask', reason: req.reason }); return bad('needs_approval', 'Ben has to approve this use'); }
					how = 'approved';
					if (s.policy === 'ask-once-per-chat') grants.push({ chat, title: req.for.title, name: s.name, until: Date.now() + s.grant_hours * 3600_000, by: 'approval', at: Date.now() });
				}
				s.uses++; s.last_used = Date.now();
				log({ op: 'use', name: s.name, identity: `chat:${chat}`, chat, title: req.for.title, mode: req.mode, detail, decision: how, exit: 0, reason: req.reason });
				if (req.mode === 'run' && state.exec) return ok(await execRun(req.run, state.execValue ? state.execValue(s.value) : s.value, s.name));
				if (req.mode === 'run') return ok({ exit: 0, stdout: `ran: ${req.run.argv.join(' ')} inject=${req.run.inject.how}${req.run.inject.var ? ':' + req.run.inject.var : ''}`, stderr: '', truncated: false, duration_ms: 3 });
				if (req.mode === 'type' && s.site && s.name.startsWith('sites/')) { // vaultd + vault-exec: click required, the page in front must be the site
					if (!Array.isArray(req.type.click)) return bad('bad_request', 'type.click: [x, y] of the field');
					const host = state.pageHost ?? s.site;
					if (host !== s.site && !host.endsWith(`.${s.site}`)) return bad('denied', `not typed: the page in front is ${host}, not ${s.site}`);
					(state.clicks ||= []).push(req.type.click);
				}
				if (req.mode === 'type') { (state.typed ||= []).push(req.which === 'pending' ? s.pendingValue : s.value); if (req.which === 'pending' && s.pending) s.pending.typed = (s.pending.typed || 0) + 1; return ok(); }
				return ok({ path: `/run/user/1000/build-vault-files/abc123/${s.name.split('/').pop()}`, expires_at: Date.now() + (req.file?.ttl_min || 10) * 60_000 });
			}
			case 'grants': return ok({ grants: grants.filter((g) => g.until > Date.now() && (!req.chat || g.chat === id8(req.chat))) });
			case 'grant': { if (!secrets.has(req.name)) return bad('not_found', 'no such secret'); const until = Date.now() + (req.hours || 8) * 3600_000; grants.push({ chat: id8(req.chat), title: '', name: req.name, until, by: 'build', at: Date.now() }); log({ op: 'grant', name: req.name, identity: 'build', chat: id8(req.chat) }); return ok({ until }); }
			case 'revoke': { let n = 0; for (let i = grants.length - 1; i >= 0; i--) if (grants[i].chat === id8(req.chat) && (!req.name || grants[i].name === req.name)) { grants.splice(i, 1); n++; } log({ op: 'revoke', name: req.name, identity: 'build', chat: id8(req.chat) }); return ok({ revoked: n }); }
			case 'audit': return ok({ rows: audit.filter((r) => (!req.chat || r.chat === id8(req.chat)) && (!req.name || r.name === req.name)).slice(0, req.limit || 200) });
		}
		return bad('bad_request', 'unknown op');
	}
	const srv = net.createServer((c) => {
		let buf = '';
		c.setEncoding('utf8');
		c.on('error', () => {});
		c.on('data', async (d) => {
			buf += d; const i = buf.indexOf('\n'); if (i < 0) return;
			let req; try { req = JSON.parse(buf.slice(0, i)); } catch { c.end(JSON.stringify({ ok: false, code: 'bad_request', error: 'not JSON' }) + '\n'); return; }
			if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
			let r; try { r = await handle(req); } catch (e) { r = { ok: false, code: 'failed', error: 'internal error' }; }
			c.end(JSON.stringify(r) + '\n');
		});
	});
	rmSync(sock, { force: true });
	await new Promise((r) => srv.listen(sock, r));
	return Object.assign(state, { put, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); rmSync(sock, { force: true }); }) });
}
if (import.meta.url === `file://${process.argv[1]}`) {
	const v = await startFakeVault(process.argv[2]);
	console.log(`fake vault on ${process.argv[2]}`);
	for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => v.close().then(() => end(0)));
}
