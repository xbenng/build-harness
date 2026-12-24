// Stubbed-page check of theming and the Markdown pipeline, no server: node test/theme-md-stub.mjs [--record]
// A chat whose reply holds a fenced code block, a table, inline and display maths, a local file link, a code-span path, a picture,
// an external link and a #/board app link. Records the rendered HTML, the accent / font tokens on <html> (from localStorage at boot,
// from the open chat's colour, from a pick in App Settings, from a shared prefs event), the profile colour on the profile tags,
// and every request the accent and font controls send. Written against the single-file app.js and kept as the characterisation test
// while setFont/accent code (js/theme.js) and md()/prettify (js/markdown.js) move out of it. --record rewrites theme-md-stub.golden.json.
// Re-recorded 2026-12-10 (public sharing): a reply ends with its ⋯ button (button.mmore, js/viewer.js replyPin), nothing else changed.
// Re-recorded 2026-12-10 (icons, one set, wave 3): only the svg markup in the reply HTML changed (optical stroke: 36 / size on the table tools; read-aloud and pin now come from js/icons.js).
// Re-recorded 2026-12-11 (right-sized pictures): only a local picture's src gained its box, &w=780 on the phone and &w=760 on desktop (lib/picsize.mjs).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const GOLDEN = new URL('./theme-md-stub.golden.json', import.meta.url).pathname;
const RECORD = process.argv.includes('--record');
const golden = !RECORD && existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
const got = {};
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const CWD = '/tmp/tmd';
const now = Date.now();
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Theme chat', account: 'personal', pins: [] };
const row = (id, title, last) => ({ id, cwd: CWD, account: 'personal', project: 'tmd', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'tmd', models: [] };
// shell text with two $ signs and quotes (Ben, 2026-12-23: it was taken for one inline formula, wider than the chat, which then scrolled sideways)
const SHELL = 'Pass NAME="$tree"; the same for "$D_TREE"; then "$(dirname SELF)" once more.';
const REPLY = [
	'Heading **bold** and `code` with [thing](app/thing.mjs), `src/b.js`, [ext](https://example.com/x), [board](#/board), [home](https://build.example.test/) and [other](/elsewhere).', '',
	'```js', 'const a = 1 < 2 && "x";', '```', '',
	'| a | b |', '|---|---|', '| 1 | 2 |', '',
	'Inline $x^2 + 1$ and money $5 and $10 here.', '', '$$', '\\frac{a}{b}', '$$', '',
	'![pic](shots/a.png) and ![remote](https://example.com/r.png)', '', '<script>alert(1)</script><b onclick="x()">raw</b>',
].join('\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const norm = (s) => String(s).replace(/&session=[\w-]*/g, '').replace(/"tab":"[a-z0-9]+"/, '"tab":"TAB"');
const same = (name, value) => {
	got[name] = value;
	if (RECORD) return check(`recorded ${name}`, true);
	check(`${name} matches the recorded run`, JSON.stringify(value) === JSON.stringify(golden[name]), `${JSON.stringify(value)}\n   != ${JSON.stringify(golden[name])}`);
};
const rootTokens = (page) => page.evaluate(() => { const s = document.documentElement.style, o = {}; for (const k of ['--accent', '--accent-fg', '--accent-soft', '--accent-base', '--accent-base-fg', '--accent-base-soft', '--chat-accent', '--chat-accent-fg', '--ui-font']) o[k] = s.getPropertyValue(k); o.userfont = document.documentElement.classList.contains('userfont'); o.link = document.getElementById('userfont')?.getAttribute('href') || null; o.ls = { accent: localStorage.getItem('accent'), font: localStorage.getItem('font'), accentAt: localStorage.getItem('accentAt'), acctColors: localStorage.getItem('acctColors') }; return o; });

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const run = async (label, { pre = null, prefs = {} } = {}) => {
			const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
			if (pre) await page.addInitScript((p) => { for (const [k, v] of Object.entries(p)) localStorage.setItem(k, v); }, pre);
			page.on('dialog', (d) => d.accept());
			const stub = await installStub(page, {
				api: {
					'GET /api/sessions': { sessions: [row(A, 'Theme chat', now)] },
					[`/api/sessions/${A}`]: { status },
					[`/api/sessions/${A}/older`]: { events: [], older: 0 },
					[`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
					'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
					'GET /api/prefs': prefs, 'PUT /api/prefs': (r) => ({ ...JSON.parse(r.body), at: 777 }),
					'POST /api/font': { family: 'Outfit', css: '/userfonts/outfit/font.css' },
					'/api/file': { status: 404, body: { error: 'not found' } },
					'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
					'GET /api/usage': { rows: [] }, 'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }, { account: 'work', loggedIn: false }] },
					'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/home/x/shared.md', profiles: [], linked: true },
					'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [{ id: 's1', name: 'Be brief', text: 'Short.', builtin: true, edited: false }], kinds: [{ id: 'chat', name: 'Normal chats', desc: 'Every chat.', segments: ['s1'], lead: 'Hi' }] }, 'GET /api/tools': { editable: true, running: {}, accounts: [] },
					'GET /api/voice/state': { voice: 'af_heart', voices: ['af_heart'], speed: 1, engines: true }, 'GET /api/share': { enabled: false, links: [] }, 'GET /api/push/state': { devices: [] }, 'GET /api/restart': { pending: false },
					'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
					'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
				},
				streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', text: 'show me' }, { t: 'assistant', uuid: 'a0', blocks: [{ type: 'text', text: SHELL }] }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] },
			});
			await page.route((u) => u.pathname === '/api/file' && u.searchParams.get('raw') === '1', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
			await page.route('**/userfonts/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
			return { page, stub };
		};

		// 1. the Markdown pipeline, and the accent the open chat paints
		{
			const { page, stub } = await run('md');
			await page.goto(stub.url(`#/s/${A}`));
			await waitFor(() => page.locator('#log .prose pre').count().then((n) => n >= 1));
			await waitFor(() => page.locator('#log .prose [data-tex].mathi, #log .prose .mathd').count().then((n) => n >= 1), { timeout: 6000 });
			await sleep(400);
			const html = await page.locator('#log .prose').last().evaluate((el) => el.innerHTML);
			same(`${kind}: reply HTML`, norm(html.replace(/&session=[\w-]*/g, '').replace(/ style="--tbl-l:[^"]*"/g, '')));
			check(`${kind}: code block carries data-lang and is highlighted`, (await page.locator('#log .prose pre[data-lang="js"] code.hl').count()) === 1);
			check(`${kind}: code block is wrapped with a Copy button`, (await page.locator('#log .prose .codewrap > button.copy').count()) === 1);
			check(`${kind}: the table is wrapped`, (await page.locator('#log .prose .tablewrap table').count()) === 1);
			check(`${kind}: shell text with quoted $ variables is not maths`, (await page.locator('#log .prose').first().locator('[data-tex], .mathi').count()) === 0 && /"\$D_TREE"; then "\$\(dirname/.test(await page.locator('#log .prose').first().innerText()));
			check(`${kind}: the chat does not scroll sideways`, await page.evaluate(() => { const L = document.getElementById('log'); return L.scrollWidth <= L.clientWidth + 1 && getComputedStyle(L).overflowX === 'hidden'; }));
			check(`${kind}: maths: inline and display rendered, money left alone`, (await page.locator('#log .prose .mathi').count()) === 1 && (await page.locator('#log .prose .mathd').count()) === 1 && /\$5 and \$10/.test(await page.locator('#log .prose').last().innerText()));
			check(`${kind}: local file link and code span path are clickable`, (await page.locator('#log .prose a[data-fp]').count()) === 1 && (await page.locator('#log .prose code[data-fp]').count()) === 1);
			check(`${kind}: scripts and handlers are stripped`, (await page.locator('#log .prose script, #log .prose [onclick]').count()) === 0);
			check(`${kind}: the external link opens a new tab`, (await page.locator('#log .prose a[href="https://example.com/x"][target=_blank][rel="noopener noreferrer"]').count()) === 1);
			same(`${kind}: app links`, await page.$$eval('#log .prose a[data-route]', (as) => as.map((a) => [a.getAttribute('href'), a.dataset.route, a.hasAttribute('target')])));
			same(`${kind}: images`, await page.$$eval('#log .prose img, #log .prose a[href$="r.png"]', (xs) => xs.map((x) => [x.tagName, (x.getAttribute('src') || x.getAttribute('href') || '').replace(/&session=[\w-]*/, '')])));
			same(`${kind}: tokens with the chat open`, await rootTokens(page));
			same(`${kind}: sidebar profile tag style`, await page.$$eval('#sessions .acctag', (xs) => xs.map((x) => x.getAttribute('style') || '')));
			await page.locator('#log .prose a[data-route="#/board"]').click(); await sleep(400);
			same(`${kind}: app link click goes to`, await page.evaluate(() => location.hash));
			same(`${kind}: tokens on the board (browser accent only)`, await rootTokens(page));
			check(`${kind}: no console or page errors (markdown)`, stub.errors.length === 0, stub.errors.join(' | '));
			await page.context().close();
		}
		// 2. boot with a saved accent and font, a shared accent and profile colours arriving from the server
		{
			const { page, stub } = await run('boot', { pre: { accent: '#ff8a5c', font: JSON.stringify({ family: 'Outfit', css: '/userfonts/outfit/font.css' }), acctColors: JSON.stringify({ work: '#b78cff' }) }, prefs: { accent: { v: '#5b9dff', at: 999 }, acctColors: { personal: '#2fc6b3' } } });
			await page.goto(stub.url('#/board'));
			await waitFor(() => page.locator('#app').count());
			await sleep(800);
			same(`${kind}: boot tokens (saved, then the shared accent)`, await rootTokens(page));
			await page.goto(stub.url(`#/s/${A}`));
			await waitFor(() => page.locator('#sessions .acctag').count().then((n) => n >= 1));
			await sleep(300);
			same(`${kind}: boot sidebar profile tag style`, await page.$$eval('#sessions .acctag', (xs) => xs.map((x) => x.getAttribute('style') || '')));
			same(`${kind}: boot header profile tag`, await page.$$eval('#sub .acctag', (xs) => xs.map((x) => [x.textContent, x.getAttribute('style') || ''])));
			const from = stub.calls.length;
			same(`${kind}: boot sends`, stub.calls.slice(0, from).filter((c) => c.method !== 'GET' && !/\/api\/(previews|sessions\/[\w-]+\/seen|push\/presence)/.test(c.path)).map((c) => norm(`${c.method} ${c.path} ${c.body || ''}`)));
			check(`${kind}: no console or page errors (boot)`, stub.errors.length === 0, stub.errors.join(' | '));
			await page.context().close();
		}
		// 3. App Settings: pick an accent, a profile colour, a font; record tokens and requests
		{
			const { page, stub } = await run('settings');
			await page.goto(stub.url(`#/s/${A}`)); await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 1)); await sleep(500);
			const open = async () => { await page.evaluate(() => { location.hash = '#/settings/look'; }); await waitFor(() => page.locator('#sheet:not([hidden]) #app-settings').count().then((n) => n > 0)); }; // one page at a time since #71/#72: accent, profile colours and font are on Look
			await open(); await waitFor(() => page.locator('#app-settings .accbox:not(.sm) .accsw').count().then((n) => n > 5), { timeout: 6000 }); await sleep(300);
			const m = stub.calls.length;
			await page.locator('#app-settings .accbox:not(.sm) .accsw').nth(5).click(); await sleep(1000);
			same(`${kind}: tokens after picking Coral`, await rootTokens(page));
			await page.locator('#app-settings .acolrow').nth(1).locator('.accsw').nth(4).click(); await sleep(300);
			same(`${kind}: profile colour tags after a pick`, await page.$$eval('#app-settings .acctag, #sessions .acctag', (xs) => xs.map((x) => x.getAttribute('style') || '')));
			await page.locator('#app-settings .fontbox input').fill('Outfit'); await page.locator('#app-settings .fontbox .btn', { hasText: 'Use' }).click(); await sleep(400);
			same(`${kind}: tokens after the font`, await rootTokens(page));
			await page.locator('#app-settings .fontbox .btn', { hasText: /Default|Reset|Clear/ }).first().click().catch(() => {}); await sleep(300);
			same(`${kind}: tokens after resetting the font`, await rootTokens(page));
			same(`${kind}: settings sends`, stub.calls.slice(m).filter((c) => c.method !== 'GET' && !/\/api\/(me|auth|push)|\/seen$/.test(c.path)).map((c) => norm(`${c.method} ${c.path} ${c.body || ''}`)));
			check(`${kind}: no console or page errors (settings)`, stub.errors.length === 0, stub.errors.join(' | '));
			await page.context().close();
		}
	}
} finally { await browser.close(); }
if (RECORD) { writeFileSync(GOLDEN, JSON.stringify(got, null, 1) + '\n'); console.log('wrote', GOLDEN); }
summary();
