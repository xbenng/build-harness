// The chat's "Secrets for this chat" sheet (js/vault-sheet.js, routes/vault.mjs), on a stubbed page, no server: node test/vault-sheet-stub.mjs
// opened from the chat's settings sheet: the vault's secrets, this chat's grants (Revoke, Revoke all), Allow for this chat, the audit, and the
// unavailable state when the vault is not running.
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
const SECRETS = [{ name: 'openai/api_key', label: 'OpenAI API key', kind: 'api-key', sensitivity: 'normal', policy: 'ask-once-per-chat', grant_hours: 8, last_used: now - 6e4 }, { name: 'bank/login', label: 'Bank login', kind: 'bank', sensitivity: 'high', policy: 'ask-each-use' }, { name: 'gh/token', label: 'GitHub token', kind: 'token', sensitivity: 'normal', policy: 'ask-once-per-chat', grant_hours: 8 }];
const mkVault = () => ({ available: true, grants: [{ chat: 'aaaaaaaa', title: 'x', name: 'openai/api_key', until: now + 5 * 36e5, by: 'approval', at: now }], secrets: SECRETS,
	audit: [{ at: now - 1e5, op: 'use', name: 'openai/api_key', mode: 'run', detail: 'curl -s https://x/ (cwd /tmp/smoke)', decision: 'approved', exit: 0, reason: 'check the key' }, { at: now - 2e5, op: 'use', name: 'bank/login', mode: 'type', detail: ':201', decision: 'deny' }] }); // a fresh copy per viewport: desktop and phone run in parallel and each mutates its own
const STAGE2 = { desktop: false, phone: false }; // the vault's stage 2 admin switch per page, as the grant-options route reports it
const browser = await launch();
try {
	await Promise.all(['desktop', 'phone'].map(async (kind) => {
		const context2 = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context2.newPage();
		await page.addInitScript(() => { // a passkey for the page: credentials.get answers with an assertion-shaped credential
			window.__gets = [];
			if (typeof window.PublicKeyCredential !== 'function') window.PublicKeyCredential = function PublicKeyCredential() {};
			if (!navigator.credentials) Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true });
			const buf = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0))).buffer;
			navigator.credentials.get = async (o) => { window.__gets.push({ challenge: new TextDecoder().decode(o.publicKey.challenge), rpId: o.publicKey.rpId }); return { id: 'cred1', rawId: buf('cred1'), type: 'public-key', response: { clientDataJSON: buf('cdj'), authenticatorData: buf('ad'), signature: buf('sig'), userHandle: null }, getClientExtensionResults: () => ({}), authenticatorAttachment: 'platform' }; };
		});
		page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => console.log('PAGEERROR ' + kind + ' ' + (e.stack || e.message).split('\n').slice(0, 6).join(' / ')));
		const vaultData = mkVault();
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': (r) => (/scope=archive/.test(r.url) ? { sessions: [] } : { sessions: [row(A, 'Smoke chat', now)] }),
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' }, 'GET /api/push/state': { devices: [] },
				'GET /api/projects': { projects: PROJECTS }, 'GET /api/models': { models: MODELS },
				'GET /api/share': { enabled: true, links: [{ id: A, shared: true, enabled: true, url: 'https://x.test/v/abc', suggest: false }] },
				'GET /api/prompts': PROMPTS, 'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }, { account: 'work', loggedIn: false }] }, 'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/usage': USAGE, 'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/home/x/shared.md', profiles: [{ name: 'personal', imports: true }], linked: true }, 'GET /api/tools': TOOLS, 'GET /api/voice/state': VOICE, 'GET /api/restart': { pending: false }, 'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null }, 'GET /api/prefs': {},
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				[`POST /api/sessions/${A}/subagent`]: { running: true, events: [] },
				[`POST /api/sessions/${A}/task-output`]: { text: 'bash output here' },
				[`POST /api/sessions/${A}/share`]: { id: A, shared: true, enabled: true, url: 'https://x.test/v/new', suggest: true },
				[`POST /api/sessions/${A}/move`]: { cwd: '/tmp/other', account: 'work', project: 'other' },
				'POST /api/concierge/thought': { to: 'board' },
				[`GET /api/sessions/${A}/vault`]: () => ({ ...vaultData }),
				[`POST /api/sessions/${A}/vault/grant-options`]: () => (STAGE2[kind] ? { stage2: true, options: { challenge: 'Y2hhbDE', rpId: 'build.example.test', allowCredentials: [{ id: 'Y3JlZDE', type: 'public-key' }], userVerification: 'required' } } : { stage2: false }),
				[`POST /api/sessions/${A}/vault/grant`]: { ok: true, until: now + 8 * 36e5 }, [`POST /api/sessions/${A}/vault/revoke`]: { ok: true, revoked: 1 },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u0', text: 'first message' }, { t: 'assistant', uuid: 'a0', blocks: [{ type: 'text', text: 'ok' }] }, { t: 'user', uuid: 'u1', text: '/compact', command: true }, { t: 'caughtup' }] },
		});
		const calls = (from, re) => stub.calls.slice(from).filter((c) => re.test(`${c.method} ${c.path}${c.query || ''}`));
		const isOpen = () => page.locator('#sheet:not([hidden])').count().then((n) => n === 1);
		const opened = async () => { const o = await waitFor(isOpen, { timeout: 3000 }); await sleep(250); return o; };
		const closed = () => waitFor(() => isOpen().then((o) => !o), { timeout: 2000 });
		const text = () => page.locator('#sheet').innerText().catch(() => '');
		const key = async (k) => { await page.keyboard.press(k); await sleep(150); };
		const settings = async () => { if (await isOpen()) { await key('Escape'); await closed(); } await page.keyboard.press('Control+m'); return opened(); };
		const home = async () => { await page.goto(stub.url(`#/s/${A}`)); await waitFor(() => page.locator('#log .user').count().then((c) => c >= 1)); await sleep(400); };
		await home();
		const open = async () => { await settings(); await page.locator('#sheet .chatbtns .btn', { hasText: /^Secrets$/ }).click(); await waitFor(() => page.locator('#vault-sheet h3').count().then((c) => c >= 1), { timeout: 3000 }); await sleep(200); };
		await open();
		const t = await text();
		check(`${kind}: the sheet lists this chat's grant with its expiry and a Revoke button`, /Secrets for this chat/.test(t) && /OpenAI API key/.test(t) && /left/.test(t) && (await page.locator('#vault-sheet .vrow .btn', { hasText: 'Revoke' }).count()) === 1, t.slice(0, 300));
		check(`${kind}: the vault's secrets show, with Allow for this chat only where a grant makes sense`, (await page.locator('#vault-sheet .btn', { hasText: /Allow for this chat \(8 h\)/ }).count()) === 1 && /asks every time/.test(t) && /allowed/.test(t));
		check(`${kind}: the audit shows time, secret, mode, command, decision and exit`, /openai\/api_key/.test(t) && /run/.test(t) && /curl -s https:\/\/x\//.test(t) && /approved/.test(t) && /exit 0/.test(t) && (await page.locator('#vault-sheet .vd.bad').count()) >= 1, t.slice(-400));
		let m = stub.calls.length;
		await page.locator('#vault-sheet .vrow .btn', { hasText: 'Revoke' }).click();
		await waitFor(() => calls(m, /vault\/revoke$/).length >= 1 && calls(m, /GET .*\/vault$/).length >= 1, { timeout: 8000 });
		check(`${kind}: Revoke posts the name and repaints`, calls(m, /vault\/revoke$/).length === 1 && JSON.parse(calls(m, /vault\/revoke$/)[0].body).name === 'openai/api_key' && calls(m, /GET .*\/vault$/).length >= 1);
		m = stub.calls.length;
		await page.locator('#vault-sheet .btn', { hasText: /Allow for this chat/ }).first().click();
		await waitFor(() => calls(m, /vault\/grant$/).length >= 1, { timeout: 8000 });
		const g = calls(m, /vault\/grant$/).map((c) => JSON.parse(c.body));
		check(`${kind}: Allow for this chat posts the secret and 8 hours`, g.length === 1 && g[0].hours === 8 && /^(openai\/api_key|gh\/token)$/.test(g[0].name), JSON.stringify(g));
		// stage 2 admin on: the grant is signed with Face ID over the vault's challenge and the same body goes with the assertion
		STAGE2[kind] = true; m = stub.calls.length;
		await page.locator('#vault-sheet .btn', { hasText: /Allow for this chat/ }).first().click();
		await waitFor(() => calls(m, /vault\/grant$/).length >= 1, { timeout: 8000 });
		const g2 = calls(m, /vault\/grant$/).map((c) => JSON.parse(c.body)), go = calls(m, /vault\/grant-options$/).map((c) => JSON.parse(c.body)), pk = await page.evaluate(() => window.__gets);
		check(`${kind}: stage 2: Allow for this chat asks for options, runs Face ID on the vault's challenge, and sends the assertion with the same body`, go.length === 1 && go[0].hours === 8 && pk.length === 1 && pk[0].challenge === 'chal1' && g2.length === 1 && g2[0].name === go[0].name && g2[0].hours === 8 && g2[0].assertion?.id === 'cred1', JSON.stringify({ go, g2, pk }));
		STAGE2[kind] = false;
		m = stub.calls.length;
		await page.locator('#vault-sheet .ctxcompact', { hasText: 'Revoke all' }).click(); await sleep(300);
		await page.locator('#confirm-ok').click();
		await waitFor(() => calls(m, /vault\/revoke$/).length >= 1, { timeout: 8000 });
		check(`${kind}: Revoke all asks first, then posts with no name`, calls(m, /vault\/revoke$/).length === 1 && JSON.parse(calls(m, /vault\/revoke$/)[0].body).name === undefined);
		// the vault is not running
		vaultData.available = false; vaultData.error = 'the vault is not running on this machine'; vaultData.grants = []; vaultData.audit = []; vaultData.secrets = [];
		await key('Escape'); await closed(); await open();
		check(`${kind}: with no vault the sheet says so and offers nothing`, /not running on this machine/.test(await text()) && (await page.locator('#vault-sheet .btn').count()) === 0, (await text()).slice(0, 200));
		vaultData.available = true;
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 4).join(' | '));
		await context2.close();
	}));
} finally { await browser.close(); }
summary();
