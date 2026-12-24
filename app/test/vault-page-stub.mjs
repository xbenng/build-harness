// The Vault page (js/vault-page.js, routes/vault-page.mjs), opened from App Settings, on a stubbed page, no server: node test/vault-page-stub.mjs
// phone and desktop: Bitwarden status, the secrets list (source, field, policy, file mode), the edit sheet (save, unlink with a confirm, a
// bootstrap secret editable by label only, Move to Bitwarden only for local ones), Link a Bitwarden item (search, field, suggested name),
// Add secret (masked value sent once, then gone from the page), grants with Revoke and a chat link, the log with filters, and the
// unavailable state. Screenshots go to /tmp/vault-page-<kind>-*.png.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '22222222-3333-4444-8555-bbbbbbbbbbbb';
const now = Date.now();
const MODELS = [{ value: 'default', name: 'Default', efforts: ['low', 'medium', 'high'] }, { value: 'opus', name: 'Opus', efforts: ['low', 'medium', 'high'] }, { value: 'haiku', name: 'Haiku', noEffort: true }];
const context = { percent: 40, used: 80000, max: 200000, categories: [{ id: 'system', name: 'System prompt', tokens: 3000, kind: 'system' }, { id: 'msgs', name: 'Messages', tokens: 77000, kind: 'messages' }, { id: 'free', name: 'Free space', tokens: 120000, kind: 'free' }], memory: [{ path: '/home/x/CLAUDE.md', tokens: 500 }], mcp: [] };
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [{ id: 't1', type: 'local_agent', description: 'agent task' }, { id: 't2', type: 'local_bash', description: 'bash task', hasOutput: true }], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context, title: 'Smoke chat', since: null, activity: null, account: 'personal', meeting: false };
const row = (id, title, last, account = 'personal') => ({ id, cwd: '/tmp/smoke', account, project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'build', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: MODELS };
const PROJECTS = [{ name: 'smoke', path: '/tmp/smoke', hint: 'the smoke folder' }, { name: 'other', path: '/tmp/other', hint: 'another folder' }];
const seg = (id, name, text, extra = {}) => ({ id, name, text, builtin: true, edited: false, ...extra });
const PROMPTS = { max: { name: 80, segment: 20000 }, onLead: "on", segments: [seg("s1", "Seg one", "text of seg one"), seg("s2", "Voice notes", "Speak plainly.")],
	kinds: [{ id: "chat", name: "Normal chats", desc: "Every normal chat.", segments: ["s1"], lead: "Hi" }, { id: "convo", name: "Conversation chats", desc: "Voice.", segments: ["s2"] }] };
const server = (id, name, on = true) => ({ kind: "server", id, name, on, status: on ? "connected" : "off", type: "stdio", tools: 2, what: "echo" });
const TOOLS = { editable: true, running: { personal: 0, work: 0 }, accounts: [{ name: "personal", settingsFile: "/home/x/.claude/settings.json", servers: [server("echo", "echo-ok")], plugins: [], connectors: [] }, { name: "work", settingsFile: "/home/x/.claude-work/settings.json", servers: [server("wk", "work-srv")], plugins: [], connectors: [] }] };
const VOICE = { voice: "af_heart", voices: ["af_heart", "am_adam"], speed: 1, engines: true };
const USAGE = { rows: [{ label: "Current week (all models)", percent: 42, resetsAt: now + 3 * 864e5 }] };
const SECRETS = [
	{ name: 'openai/api_key', label: 'OpenAI API key', kind: 'api-key', sensitivity: 'normal', policy: 'ask-once-per-chat', file_ok: true, grant_hours: 8, source: 'bitwarden', item: 'item-1', field: 'password', last_used: now - 6e4, uses: 12 },
	{ name: 'bank/login', label: 'Bank login', kind: 'bank', sensitivity: 'high', policy: 'ask-each-use', file_ok: false, grant_hours: 8, source: 'local', uses: 0 },
	{ name: 'gh/token', label: 'GitHub token', kind: 'token', sensitivity: 'normal', policy: 'allow', file_ok: false, grant_hours: 4, source: 'local', last_used: now - 36e5, uses: 1 },
	{ name: 'bitwarden/master-password', label: 'Bitwarden master password', kind: 'password', sensitivity: 'normal', policy: 'deny-agents', file_ok: false, grant_hours: 8, source: 'local', uses: 3 },
	{ name: 'sites/example.com/ben', label: 'example.com (ben)', kind: 'password', sensitivity: 'normal', policy: 'ask-once-per-chat', file_ok: false, grant_hours: 8, source: 'bitwarden', item: 'item-9', field: 'password', uses: 2, site: 'example.com', username: 'ben', modes: ['type'], has_current: true, has_previous: true, pending: { at: now - 12e4, chat: 'aaaaaaaa', title: 'Smoke chat', attempt: 2, summary: '16 characters (~95 bits)' } }];
const mkVault = () => ({ available: true, bw: { ready: true, status: 'unlocked', serverUrl: 'https://vault.example', userEmail: 'ben@example.com', synced: now - 18e4 }, secrets: SECRETS,
	chats: { aaaaaaaa: { id: A, title: 'Smoke chat' } },
	grants: [{ chat: 'aaaaaaaa', title: 'Smoke chat', name: 'openai/api_key', until: now + 5 * 36e5, by: 'approval', at: now }, { chat: 'cccccccc', title: '', name: 'gh/token', until: now + 36e5, by: 'build', at: now }],
	audit: [{ at: now - 1e5, op: 'use', name: 'openai/api_key', chat: 'aaaaaaaa', mode: 'run', detail: 'curl -s https://x/ (cwd /tmp/smoke)', decision: 'approved', exit: 0, reason: 'check the key' }, { at: now - 2e5, op: 'use', name: 'bank/login', chat: 'cccccccc', mode: 'type', detail: ':201', decision: 'deny' }, { at: now - 3e5, op: 'link', name: 'openai/api_key', identity: 'build' }] }); // a fresh copy per viewport: desktop and phone run in parallel and each mutates its own
const ITEMS = [{ id: 'item-1', name: 'GitHub', type: 'login', username: 'ben', uris: ['https://github.com'], has: ['password', 'totp', 'field:deploy key'] }];

const VALUE = 'sk-page-stub-VALUEnever'; // secret-scan:fake
const STAGE2 = { desktop: false, phone: false }; // the vault's stage 2 admin switch per page, as the options route reports it
// a passkey for the page: navigator.credentials.get answers with an assertion-shaped credential and records the options it was given
const FAKE_PASSKEY = () => {
	window.__gets = []; window.__cancel = false;
	if (typeof window.PublicKeyCredential !== 'function') window.PublicKeyCredential = function PublicKeyCredential() {}; // the stub page is not a secure context
	const buf = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0))).buffer;
	if (!navigator.credentials) Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true });
	navigator.credentials.get = async (o) => {
		window.__gets.push({ challenge: new TextDecoder().decode(o.publicKey.challenge), rpId: o.publicKey.rpId, uv: o.publicKey.userVerification, allow: (o.publicKey.allowCredentials || []).length });
		if (window.__cancel) throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });
		return { id: 'cred1', rawId: buf('cred1'), type: 'public-key', response: { clientDataJSON: buf('cdj'), authenticatorData: buf('ad'), signature: buf('sig'), userHandle: null }, getClientExtensionResults: () => ({}), authenticatorAttachment: 'platform' };
	};
};
const browser = await launch();
try {
	await Promise.all(['desktop', 'phone'].map(async (kind) => {
		const context2 = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context2.newPage();
		page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => console.log('PAGEERROR ' + kind + ' ' + (e.stack || e.message).split('\n').slice(0, 6).join(' / ')));
		const vaultData = mkVault();
		let prefs = {};
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] },
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' }, 'GET /api/push/state': { devices: [] }, 'GET /api/prefs': () => prefs,
				'GET /api/prompts': PROMPTS, 'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }] }, 'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/usage': USAGE,
				'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/home/x/shared.md', profiles: [{ name: 'personal', imports: true }], linked: true }, 'GET /api/tools': TOOLS, 'GET /api/voice/state': VOICE,
				'GET /api/share': { enabled: false, links: [] }, 'GET /api/restart': { pending: false }, 'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/vault': (r) => { const q = new URLSearchParams(r.query || ''); const name = q.get('name'); return { ...vaultData, audit: name ? vaultData.audit.filter((x) => x.name === name) : vaultData.audit }; },
				'POST /api/vault/bw-search': { items: ITEMS },
				// the page asks first; with stage 2 on the options carry the vault's challenge (a base64url of 'chal1')
				'POST /api/vault/options': () => (STAGE2[kind] ? { stage2: true, options: { challenge: 'Y2hhbDE', rpId: 'build.example.test', allowCredentials: [{ id: 'Y3JlZDE', type: 'public-key' }], userVerification: 'required', timeout: 120000 } } : { stage2: false }),
				'POST /api/vault/meta': { ok: true }, 'POST /api/vault/delete': (r) => ({ ok: true, unlinked: JSON.parse(r.body).name === 'openai/api_key' }), 'POST /api/vault/revoke': { ok: true, revoked: 1 },
				'POST /api/vault/link': { ok: true }, 'POST /api/vault/migrate': { ok: true }, 'POST /api/vault/put': { ok: true, name: 'x', replaced: false }, 'POST /api/vault/report': { ok: true, state: 'current' }, 'POST /api/vault/rollback': { ok: true },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] },
		});
		const calls = (from, re) => stub.calls.slice(from).filter((c) => re.test(`${c.method} ${c.path}${c.query || ''}`));
		const body = (c) => JSON.parse(c.body);
		const txt = () => page.locator('#vault-page').innerText().catch(() => '');
		// a call the page makes after a click: wait for it (a timeout leaves the count short and the check below fails)
		const until = (from, re, n = 1) => waitFor(() => calls(from, re).length >= n, { timeout: 8000 });
		// let the page repaint: two animation frames, then until no new request has appeared for 150 ms
		const settleP = async () => {
			await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
			let last = -1;
			await waitFor(async () => { const k = stub.calls.length; if (k === last) return true; last = k; await sleep(150); return false; }, { timeout: 5000, every: 10 });
		};
		const shot = (n) => page.screenshot({ path: `/tmp/vault-page-${kind}-${n}.png` }).catch(() => {});
		await page.addInitScript(FAKE_PASSKEY);
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 1));
		await page.evaluate(() => { location.hash = '#/settings/security'; }); // one page at a time since #71/#72: the Vault section is on Security & sharing
		await waitFor(() => page.locator('#app-settings .sset[data-s="vault"]').count().then((n) => n > 0));
		check(`${kind}: App Settings has a Vault section and loading it costs no vault request`, (await page.locator('#app-settings .sset[data-s="vault"] button', { hasText: 'Open Vault' }).count()) === 1 && calls(0, /\/api\/vault/).length === 0);
		await page.locator('#app-settings .sset[data-s="vault"] button', { hasText: 'Open Vault' }).click();
		await waitFor(() => page.locator('#vault-page .vp-row').count().then((n) => n >= 4)); await settleP();
		let t = await txt(); await shot('main');
		check(`${kind}: Bitwarden status line shows connected, server, user and last sync`, /Bitwarden: connected/.test(t) && /vault\.example/.test(t) && /ben@example\.com/.test(t) && /synced 3m ago/.test(t), t.slice(0, 300));
		check(`${kind}: secrets list shows source, field, kind, policy, file mode, last used and uses`, /OpenAI API key/.test(t) && /bitwarden · password/.test(t) && /Ask once per chat · file mode/.test(t) && /used 1m ago · 12 uses/.test(t) && /never used/.test(t) && /opens Bitwarden/.test(t) && /high/.test(t), t.slice(0, 900));
		check(`${kind}: grants name the chat (a link when known) with expiry and Revoke`, /Smoke chat/.test(t) && (await page.locator('#vault-page a', { hasText: 'Smoke chat' }).count()) >= 1 && /left/.test(t) && (await page.locator('#vault-page .btn', { hasText: 'Revoke' }).count()) === 2);
		check(`${kind}: the log shows rows with decision, exit, detail and reason`, /approved/.test(t) && /exit 0/.test(t) && /curl -s https:\/\/x\//.test(t) && /reason: check the key/.test(t) && /link/.test(t));
		check(`${kind}: no value anywhere on the page`, !t.includes(VALUE));
		let m = stub.calls.length;
		await page.locator('#vault-page .vp-row .btn', { hasText: 'Revoke' }).first().click(); await settleP();
		await until(m, /POST .*\/vault\/revoke/);
		const rv = calls(m, /POST .*\/vault\/revoke/).map(body);
		check(`${kind}: Revoke posts the chat and secret`, rv.length === 1 && rv[0].chat === A && rv[0].name === 'openai/api_key', JSON.stringify(rv));
		m = stub.calls.length;
		await page.locator('#vault-page .vp-filters select').first().selectOption('bank/login'); await settleP();
		await until(m, /GET .*\/api\/vault\?name=bank%2Flogin/);
		check(`${kind}: the log filter asks the server for that secret`, calls(m, /GET .*\/api\/vault\?name=bank%2Flogin/).length === 1);
		await page.locator('#vault-page .vp-filters select').first().selectOption('');
		await settleP();
		// edit a bitwarden-linked secret
		await page.locator('#vault-page button.vp-row', { hasText: 'OpenAI API key' }).click(); await settleP(); t = await txt(); await shot('edit');
		check(`${kind}: edit sheet: policy, sensitivity, file mode, hours; Unlink (not Remove) and no Move to Bitwarden for a linked secret`, (await page.locator('#vault-page select').count()) === 2 && (await page.locator('#vault-page .btn', { hasText: /^Unlink$/ }).count()) === 1 && (await page.locator('#vault-page .btn', { hasText: 'Move to Bitwarden' }).count()) === 0 && /Bitwarden item, field password/.test(t), t.slice(0, 300));
		m = stub.calls.length;
		await page.locator('#vault-page select').first().selectOption('allow'); await page.locator('#vault-page input[type=number]').fill('12');
		await page.locator('#vault-page .btn', { hasText: /^Save$/ }).click(); await settleP();
		await until(m, /POST .*\/vault\/meta/);
		const mt = calls(m, /POST .*\/vault\/meta/).map(body);
		check(`${kind}: Save posts the changed policy and hours and returns to the list`, mt.length === 1 && mt[0].policy === 'allow' && mt[0].grant_hours === 12 && mt[0].name === 'openai/api_key' && (await page.locator('#vault-page h3', { hasText: 'Secrets' }).count()) === 1, JSON.stringify(mt));
		await page.locator('#vault-page button.vp-row', { hasText: 'OpenAI API key' }).click(); await settleP();
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: /^Unlink$/ }).click(); await sleep(300);
		check(`${kind}: Unlink says the Bitwarden item stays, and asks first`, /stays in Bitwarden/.test(await page.locator('body').innerText()) && calls(m, /vault\/delete/).length === 0);
		await page.locator('#confirm-ok').click(); await settleP();
		await until(m, /POST .*\/vault\/delete/);
		check(`${kind}: confirming posts the delete`, calls(m, /POST .*\/vault\/delete/).length === 1);
		// a local secret: Move to Bitwarden and Remove
		await page.locator('#vault-page button.vp-row', { hasText: 'GitHub token' }).click(); await settleP();
		check(`${kind}: a local secret offers Move to Bitwarden and Remove`, (await page.locator('#vault-page .btn', { hasText: 'Move to Bitwarden' }).count()) === 1 && (await page.locator('#vault-page .btn', { hasText: /^Remove$/ }).count()) === 1);
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: 'Move to Bitwarden' }).click(); await sleep(300); await page.locator('#confirm-ok').click(); await settleP();
		await until(m, /POST .*\/vault\/migrate/);
		check(`${kind}: Move to Bitwarden posts migrate after a confirm`, calls(m, /POST .*\/vault\/migrate/).map(body)[0]?.name === 'gh/token');
		// a high-sensitivity secret cannot be given file mode
		await page.locator('#vault-page button.vp-row', { hasText: 'Bank login' }).click(); await settleP();
		check(`${kind}: file mode is disabled for a high-sensitivity secret`, await page.locator('#vault-page input[type=checkbox]').first().isDisabled());
		await page.locator('#vault-page .sheet-back').click(); await settleP();
		// a generated website password: its state in the list; settle it or go back to the previous one, each after a confirm
		t = await txt();
		check(`${kind}: a generated password shows its site and that a new one is pending`, /new password pending \(try 2\)/.test(t) && /example\.com · ben · type only/.test(t), t.slice(0, 1200));
		await page.locator('#vault-page button.vp-row', { hasText: 'example.com (ben)' }).click(); await settleP(); t = await txt(); await shot('generated');
		check(`${kind}: its edit view says where it stands and offers took it / refused it (no go back while one is pending)`, /Website password for example\.com \(ben\)/.test(t) && /Smoke chat/.test(t) && (await page.locator('#vault-page .btn', { hasText: 'The site took it' }).count()) === 1 && (await page.locator('#vault-page .btn', { hasText: 'The site refused it' }).count()) === 1 && (await page.locator('#vault-page .btn', { hasText: 'Go back to the previous password' }).count()) === 0, t.slice(0, 600));
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: 'The site refused it' }).click(); await sleep(300);
		check(`${kind}: refusing asks first and says nothing is deleted`, /never deleted/.test(await page.locator('body').innerText()) && calls(m, /vault\/report/).length === 0);
		await page.locator('#confirm-ok').click(); await settleP();
		await until(m, /POST .*\/vault\/report/);
		check(`${kind}: confirming posts report rejected`, calls(m, /POST .*\/vault\/report/).map(body)[0]?.outcome === 'rejected');
		check(`${kind}: after settling it stays on that password's view, repainted`, (await page.locator('#vault-page .btn', { hasText: 'The site took it' }).count()) === 1);
		// once nothing is pending, Go back appears (the stub's next GET answers the password settled)
		vaultData.secrets = vaultData.secrets.map((x) => (x.site ? { ...x, pending: undefined, verified: 'login failed', rotated: now - 6e4 } : x));
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: 'The site took it' }).click(); await sleep(300); await page.locator('#confirm-ok').click(); await settleP(); // reloads: now settled
		await until(m, /POST .*\/vault\/report/);
		check(`${kind}: The site took it posts report accepted`, calls(m, /POST .*\/vault\/report/).map(body)[0]?.outcome === 'accepted');
		check(`${kind}: a settled password whose login failed offers Go back`, /login FAILED/.test(await txt()) && (await page.locator('#vault-page .btn', { hasText: 'Go back to the previous password' }).count()) === 1);
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: 'Go back to the previous password' }).click(); await sleep(300); await page.locator('#confirm-ok').click(); await settleP();
		await until(m, /POST .*\/vault\/rollback/);
		check(`${kind}: Go back posts rollback after a confirm`, calls(m, /POST .*\/vault\/rollback/).map(body)[0]?.name === 'sites/example.com/ben');
		vaultData.secrets = SECRETS; // the next page kind starts from the pending one again
		await page.locator('#vault-page .sheet-back').click().catch(() => {}); await settleP();
		// bootstrap secret
		await page.locator('#vault-page button.vp-row', { hasText: 'Bitwarden master password' }).click(); await settleP(); t = await txt();
		check(`${kind}: a bootstrap secret says it opens Bitwarden and offers only the label`, /opens Bitwarden/.test(t) && (await page.locator('#vault-page select').count()) === 0 && (await page.locator('#vault-page .btn', { hasText: /Remove|Unlink|Move/ }).count()) === 0 && (await page.locator('#vault-page .btn', { hasText: 'Save label' }).count()) === 1);
		await page.locator('#vault-page .sheet-back').click(); await settleP();
		// link
		await page.locator('#vault-page .btn', { hasText: 'Link a Bitwarden item' }).click(); await settleP();
		await page.locator('#vault-page input[type=search]').fill('git'); await page.locator('#vault-page .btn', { hasText: 'Search' }).click(); await settleP(); t = await txt();
		check(`${kind}: search shows the item, its username, URL and fields`, /GitHub/.test(t) && /ben/.test(t) && /github\.com/.test(t) && /totp/.test(t) && /deploy key/.test(t), t.slice(0, 300));
		await page.locator('#vault-page button.vp-row', { hasText: 'GitHub' }).click(); await settleP(); await shot('link');
		check(`${kind}: the suggested vault name is a slug of the item and field`, (await page.locator('#vault-page input[type=text]').first().inputValue()) === 'github/password');
		await page.locator('#vault-page select').first().selectOption('totp');
		check(`${kind}: choosing another field updates the suggestion`, (await page.locator('#vault-page input[type=text]').first().inputValue()) === 'github/totp');
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: /^Link$/ }).click(); await settleP();
		await until(m, /POST .*\/vault\/link/);
		const lk = calls(m, /POST .*\/vault\/link/).map(body);
		check(`${kind}: Link posts name, item, field, label, kind and policy`, lk.length === 1 && lk[0].name === 'github/totp' && lk[0].item === 'item-1' && lk[0].field === 'totp' && lk[0].policy === 'ask-once-per-chat' && lk[0].label === 'GitHub', JSON.stringify(lk));
		check(`${kind}: with stage 2 off the options call says so and nothing is signed`, calls(0, /POST .*\/vault\/options/).length >= 1 && (await page.evaluate(() => window.__gets.length)) === 0 && calls(0, /POST .*\/vault\/(meta|link|migrate|delete)/).every((c) => !('assertion' in body(c))));
		// stage 2: Face ID over the vault's challenge, the same body sent with the assertion
		STAGE2[kind] = true;
		await waitFor(() => page.locator('#vault-page button.vp-row', { hasText: 'OpenAI API key' }).count().then((n) => n > 0));
		await page.locator('#vault-page button.vp-row', { hasText: 'OpenAI API key' }).click(); await settleP();
		await page.locator('#vault-page select').first().selectOption('deny-agents');
		m = stub.calls.length;
		await page.evaluate(() => { window.__cancel = true; });
		await page.locator('#vault-page .btn', { hasText: /^Save$/ }).click(); await settleP();
		await waitFor(() => page.evaluate(() => window.__gets.length >= 1), { timeout: 8000 });
		check(`${kind}: stage 2: a cancelled Face ID sends nothing to the vault`, calls(m, /POST .*\/vault\/meta/).length === 0 && (await page.evaluate(() => window.__gets.length)) === 1, JSON.stringify(await page.evaluate(() => window.__gets)) + ' toast: ' + (await page.locator('#toast').innerText()));
		await page.evaluate(() => { window.__cancel = false; window.__gets.length = 0; });
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: /^Save$/ }).click(); await settleP();
		await until(m, /POST .*\/vault\/meta/);
		const o2 = calls(m, /POST .*\/vault\/options/).map(body), mt2 = calls(m, /POST .*\/vault\/meta/).map(body), g2 = await page.evaluate(() => window.__gets);
		check(`${kind}: stage 2: options asked for this action, Face ID run on the vault's challenge, the same body goes with the assertion`, o2.length === 1 && o2[0].action === 'meta' && o2[0].policy === 'deny-agents' && g2.length === 1 && g2[0].challenge === 'chal1' && g2[0].rpId === 'build.example.test' && g2[0].uv === 'required' && g2[0].allow === 1 && mt2.length === 1 && mt2[0].policy === 'deny-agents' && mt2[0].name === 'openai/api_key' && mt2[0].assertion?.id === 'cred1' && mt2[0].assertion.response.signature === 'c2ln' && !('action' in mt2[0]), JSON.stringify({ o2, mt2, g2 }));
		await page.locator('#vault-page .btn', { hasText: 'Link a Bitwarden item' }).click(); await settleP();
		m = stub.calls.length;
		await page.locator('#vault-page input[type=search]').fill('git'); await page.locator('#vault-page .btn', { hasText: 'Search' }).click(); await settleP();
		await until(m, /POST .*\/vault\/bw-search/);
		const sq = calls(m, /POST .*\/vault\/bw-search/).map(body);
		check(`${kind}: stage 2: Bitwarden search needs no Face ID (the vault never gates it): no options call, no assertion`, sq.length === 1 && sq[0].q === 'git' && !('assertion' in sq[0]) && calls(m, /POST .*\/vault\/options/).length === 0);
		await page.locator('#vault-page .sheet-back').click(); await settleP();
		STAGE2[kind] = false;
		// add
		await page.locator('#vault-page .btn', { hasText: 'Add secret' }).click(); await settleP(); await shot('add');
		check(`${kind}: the value field is masked and not autofilled`, (await page.locator('#vault-page input[type=password]').getAttribute('autocomplete')) === 'new-password');
		await page.locator('#vault-page input[type=text]').first().fill('stripe/key'); await page.locator('#vault-page input[type=password]').fill(VALUE);
		m = stub.calls.length;
		await page.locator('#vault-page .btn', { hasText: /^Save$/ }).click(); await settleP();
		await until(m, /POST .*\/vault\/put/);
		const pt = calls(m, /POST .*\/vault\/put/).map(body);
		check(`${kind}: Save posts the value once with name, label, kind`, pt.length === 1 && pt[0].value === VALUE && pt[0].name === 'stripe/key' && pt[0].kind === 'api-key' && pt[0].label === 'stripe/key', JSON.stringify(pt).replace(VALUE, '[v]'));
		const keep = await page.evaluate((v) => ({ ls: JSON.stringify({ ...localStorage }).includes(v), ss: JSON.stringify({ ...sessionStorage }).includes(v), dom: document.documentElement.innerHTML.includes(v), url: location.href.includes(v) }), VALUE);
		check(`${kind}: the value is in no storage, URL or the page afterwards`, !keep.ls && !keep.ss && !keep.dom && !keep.url, JSON.stringify(keep));
		check(`${kind}: the value is not in any GET or any other call`, stub.calls.filter((c) => !/vault\/put$/.test(c.path)).every((c) => !`${c.path}${c.query || ''}${c.body || ''}`.includes(VALUE)));
		// unavailable
		vaultData.available = false; vaultData.error = 'the vault is not running on this machine';
		await page.locator('#vault-page .sheet-back').count(); await page.keyboard.press('Escape'); await sleep(200);
		await page.evaluate(() => { location.hash = '#/'; }); await sleep(100); await page.evaluate(() => { location.hash = '#/settings/security'; }); // Security & sharing again (#71/#72)
		await waitFor(() => page.locator('#app-settings .sset[data-s="vault"]').count().then((n) => n > 0));
		await page.locator('#app-settings .sset[data-s="vault"] button', { hasText: 'Open Vault' }).click(); await waitFor(() => page.locator('#vault-page .vp-warn').count().then((n) => n >= 1)); await shot('down');
		check(`${kind}: with no vault the page says so and offers no actions`, /not running on this machine/.test(await txt()) && (await page.locator('#vault-page .btn').count()) === 0);
		vaultData.available = true;
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 4).join(' | '));
		await context2.close();
	}));
} finally { await browser.close(); }
summary();
