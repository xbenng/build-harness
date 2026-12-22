// Stubbed-page check of where a chat auto-compacts (task board 2026-12-13; js/compaction.js, js/activity.js ctxGauge, lib/compaction.mjs):
// the header's context ring (share of the auto-compact point, pace colours, tokens beside it from 60 %), the chat sheet's "Auto-compact at"
// row (chips, a size of his own with the floor, Default, "from the next turn"), Compact now / Compact and keep a summary note, /compact
// and /compact-note typed in the box (through build, after the turn), and App Settings' one default. Phone and desktop.
// node test/compaction-stub.mjs   (SHOT=/tmp/x saves pictures)
import { launch, check, summary, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const sid = 'a0000000-0000-4000-8000-0000000000c1', now = Date.now();
const row = { id: sid, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Compaction check', last: now, createdAt: now, state: 'idle', bg: 0, asks: 0, queued: 0, unread: false, pinned: false };
const MODELS = [{ value: 'default', resolvedModel: 'claude-opus-5-5', name: 'Default (recommended)', description: '', efforts: ['low', 'medium', 'high'] }];
const compact = { at: null, value: 400_000, source: 'default', dflt: 400_000, running: 400_000, pending: false, floor: 70_000, max: 967_000 };
const ctxAt = (used) => ({ used, max: 433_000, percent: Math.round((100 * used) / 433_000), threshold: 400_000, auto: true, for: '400000' });
// App Settings' other sections, as test/settings-stub.mjs stubs them

const seg = (id, name, text, extra = {}) => ({ id, name, text, builtin: true, edited: false, ...extra });
const PROMPTS = { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [seg('s1', 'Be brief', 'Keep answers short.'), seg('s2', 'Voice notes', 'Speak plainly.')],
	kinds: [{ id: 'chat', name: 'Normal chats', desc: 'Every normal chat.', segments: ['s1'], lead: 'Hi' }, { id: 'convo', name: 'Conversation chats', desc: 'Voice.', segments: ['s2'] }] };
const server = (id, name, on = true) => ({ kind: 'server', id, name, on, status: on ? 'connected' : 'off', type: 'stdio', tools: 2, what: 'echo' });
const TOOLS = { editable: true, running: { personal: 0, work: 0 }, accounts: [
	{ name: 'personal', settingsFile: '/home/x/.claude/settings.json', servers: [server('echo', 'echo-ok')], plugins: [], connectors: [] },
	{ name: 'work', settingsFile: '/home/x/.claude-work/settings.json', servers: [server('wk', 'work-srv')], plugins: [], connectors: [] }] };
const VOICE = { voice: 'af_heart', voices: ['af_heart', 'am_adam'], speed: 1, engines: true };
const browser = await launch();
try {
	for (const [w, h] of [[390, 844], [1280, 860]]) {
		const kind = w < 600 ? 'phone' : 'desktop';
		const page = await browser.newPage({ viewport: { width: w, height: h }, ...(kind === 'phone' ? { isMobile: true, hasTouch: true } : {}), serviceWorkers: 'block' });
		page.on('pageerror', (e) => console.log('   pageerror:', (e.stack || '').split('\n').slice(0, 3).join(' <- ')));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
		let ST = { id: sid, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: null, effort: 'high', chosen: null, mode: 'default', context: ctxAt(100_000), compact: { ...compact }, title: row.title, account: 'personal', follows: [], wakes: [] };
		let prefs = { compact: { concierge: 400_000, worker: 'auto' } }; // the by-kind form saved before 2026-12-13's change: its worker value is the default
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row], archived: 0 }, '/api/models': { models: MODELS },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
				'GET /api/usage': { rows: [] }, 'GET /api/push/state': { devices: [] }, 'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/tools': TOOLS, 'GET /api/voice/state': VOICE, 'GET /api/restart': { pending: false }, 'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true }] }, 'GET /api/shared-prompt': { text: '', max: 20000, editable: true, path: '/x', profiles: [], linked: true }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
				'GET /api/prefs': () => prefs, 'PUT /api/prefs': (r) => { const b = JSON.parse(r.body); if (b.compact === 'default') delete prefs.compact; else if (b.compact != null) prefs.compact = b.compact; return { ok: true }; },
				['GET /api/sessions/' + sid]: () => ({ status: ST }),
				['PATCH /api/sessions/' + sid]: (r) => { const b = JSON.parse(r.body); const v = b.compactAt === 'default' ? null : typeof b.compactAt === 'string' && /k$/.test(b.compactAt) ? Number(b.compactAt.slice(0, -1)) * 1000 : b.compactAt;
					ST = { ...ST, compact: { ...ST.compact, at: v, value: v ?? ST.compact.dflt, source: v == null ? 'default' : 'chat', pending: (v ?? ST.compact.dflt) !== ST.compact.running } }; return { status: ST }; },
				['POST /api/sessions/' + sid + '/compact']: () => ({ status: 202, body: { queued: false, note: false } }),
				['/api/sessions/' + sid + '/older']: { events: [], older: 0 }, ['/api/sessions/' + sid + '/seen']: {}, ['/api/sessions/' + sid + '/refs']: { files: [], links: [], media: [], older: 0 },
				'/api/file': { path: '/tmp/smoke', name: 'smoke', kind: 'dir', entries: [] }, 'GET /api/prompts': PROMPTS,
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], '/events': [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, partial: null, project: row.project, models: MODELS, status: ST }, { t: 'caughtup' }] },
		});
		await page.goto(stub.url('#/s/' + sid)); await page.waitForSelector('#sub .s2'); await sleep(400);
		const ring = () => page.evaluate(() => { const r = document.querySelector('#sub .ctx'), n = document.querySelector('#sub .ctxn'); return r && { cls: r.className, color: r.style.color, label: r.getAttribute('aria-label'), n: n?.textContent || null }; });
		let r = await ring();
		check(`${kind}: the ring shows the share of the auto-compact point, calm, no number`, r && /h-calm/.test(r.cls) && !r.color && r.label === '100k of 400k before auto-compact (25%)' && r.n === null, JSON.stringify(r));
		const status = (st) => stub.push('/events', { t: 'status', status: st });
		ST = { ...ST, context: ctxAt(270_000) }; await status(ST); await sleep(200); r = await ring();
		check(`${kind}: 68 % turns amber with the tokens beside it`, /h-amber/.test(r.cls) && /color-mix/.test(r.color) && r.n === '270k', JSON.stringify(r));
		ST = { ...ST, context: ctxAt(390_000) }; await status(ST); await sleep(200); r = await ring();
		check(`${kind}: 98 % is red`, /h-red/.test(r.cls) && r.n === '390k', JSON.stringify(r));
		ST = { ...ST, compact: { ...ST.compact, value: 'off', at: 'off', source: 'chat', running: 'off' }, context: { used: 300_000, max: 1_000_000, percent: 30, threshold: null, auto: false, for: 'off' } }; await status(ST); await sleep(200); r = await ring();
		check(`${kind}: auto-compact off: the window's share, said so`, /30%\), auto-compact off/.test(r.label), JSON.stringify(r));
		// asleep after its last turn on 600k, now set to Auto: the ring follows the setting, not the old measurement (Ben, 2026-12-14)
		ST = { ...ST, compact: { ...ST.compact, value: 'auto', at: 'auto', running: undefined }, context: { used: 541_000, max: 633_000, percent: 85, threshold: 600_000, auto: true, for: '600000' } }; await status(ST); await sleep(200); r = await ring();
		check(`${kind}: the ring follows the chat's setting (Auto: 967k), not the 600k its last process measured`, r.label === '541k of 967k before auto-compact (56%)' && /h-calm/.test(r.cls) && r.n === null, JSON.stringify(r));
		ST = { ...ST, compact: { ...compact } };
		if (process.env.SHOT) { ST = { ...ST, context: ctxAt(300_000) }; await status(ST); await sleep(200); await page.screenshot({ path: `${process.env.SHOT}-compact-header-${kind}.png`, clip: { x: 0, y: 0, width: w, height: 70 } }); }
		// the context card (js/ctx-card.js; Ben, 2026-12-14: "mousing over the ring and model should disclose a floating card overviewing context")
		const cats = [{ id: 'system_prompt', name: 'System prompt', tokens: 20_000 }, { id: 'messages', name: 'Messages', tokens: 240_000 }, { id: 'free', kind: 'free', name: 'Free space', tokens: 100_000 }];
		ST = { ...ST, context: { ...ctxAt(270_000), categories: cats }, compact: { ...compact, last: { at: now - 3_600_000, trigger: 'auto', pre: 410_000, post: 20_000, point: 400_000 } } }; await status(ST); await sleep(200);
		const cardNow = () => page.evaluate(() => { const c = document.getElementById('ctx-card'); if (!c || c.hidden) return null; const r = c.getBoundingClientRect(); return { text: c.innerText, rows: [...c.querySelectorAll('.ccn')].map((x) => x.textContent), top: r.top, bottom: r.bottom, left: r.left, right: r.right, role: c.getAttribute('role') }; });
		check(`${kind}: the ring and model carry no tooltip of their own (the card replaces it)`, await page.evaluate(() => !document.querySelector('#sub .ctx').hasAttribute('title') && document.querySelector('#sub .s2').getAttribute('title') === ''));
		if (kind === 'desktop') {
			await page.hover('#sub .s2'); await sleep(250);
			check(`${kind}: no card before 500 ms of hover`, !(await cardNow()));
			await sleep(600); let cd = await cardNow();
			check(`${kind}: hovering the model and ring shows the context card`, Boolean(cd) && cd.role === 'tooltip' && /270k of 400k before auto-compact \(68%\)/.test(cd.text) && /Window 433k · 130k to go/.test(cd.text) && /Auto-compact at 400k · the default/.test(cd.text) && /410k → 20k \(automatic\)/.test(cd.text), cd?.text);
			check(`${kind}: what fills it, largest first, without free space`, cd && cd.rows.join(',') === 'Messages,System prompt', cd?.rows.join(','));
			const hb = await page.evaluate(() => document.getElementById('titlebox').getBoundingClientRect().bottom);
			check(`${kind}: below the header, on screen`, cd && cd.top >= hb && cd.left >= 0 && cd.right <= w && cd.bottom <= h, JSON.stringify({ cd, hb }));
			ST = { ...ST, context: { ...ST.context, used: 390_000 } }; await status(ST); await sleep(250); cd = await cardNow();
			check(`${kind}: a status while it shows updates it`, cd && /390k of 400k/.test(cd.text), cd?.text);
			await page.mouse.move(5, h - 5); await sleep(400);
			check(`${kind}: leaving hides it`, !(await cardNow()));
			await page.hover('#sub .s2'); await sleep(800); await page.keyboard.press('Escape'); await sleep(100);
			check(`${kind}: Esc hides it`, !(await cardNow()));
			if (process.env.SHOT) { await page.mouse.move(5, h - 5); await sleep(200); await page.hover('#sub .s2'); await sleep(800); await page.screenshot({ path: `${process.env.SHOT}-ctx-card-${kind}.png` }); await page.mouse.move(5, h - 5); await sleep(300); }
		} else {
			// a long press on the phone's model chip (or the header's model): the card, and its click opens no sheet
			const at0 = (await page.isVisible('#mchip')) ? '#mchip' : '#sub .s2';
			await page.evaluate((sel) => { const el = document.querySelector(sel), r = el.getBoundingClientRect(), o = { bubbles: true, cancelable: true, pointerType: 'touch', isPrimary: true, clientX: r.left + 10, clientY: r.top + 5 }; el.dispatchEvent(new PointerEvent('pointerdown', o)); window.__lp = () => { el.dispatchEvent(new PointerEvent('pointerup', o)); el.click(); }; }, at0);
			await sleep(700); const cd = await cardNow(); await page.evaluate(() => window.__lp()); await sleep(400);
			check(`${kind}: a long press on ${at0} shows the context card`, Boolean(cd) && /270k of 400k before auto-compact/.test(cd.text) && /Tap the model for chat settings/.test(cd.text), cd?.text);
			check(`${kind}: on screen`, cd && cd.left >= 0 && cd.right <= w + 0.5 && cd.top >= 0 && cd.bottom <= h, JSON.stringify(cd));
			check(`${kind}: and its click opens no settings sheet`, !(await page.$('#compact-row')));
			if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-ctx-card-${kind}.png` });
			await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))); await sleep(200);
			check(`${kind}: the next touch anywhere hides it`, !(await cardNow()));
		}
		ST = { ...ST, context: ctxAt(100_000), compact: { ...compact } }; await status(ST); await sleep(200);

		// the chat sheet: Auto-compact at
		const tap = (sel) => (kind === 'phone' ? page.tap(sel) : page.click(sel));
		const openSheet = async () => { await tap('#titlebox'); await page.waitForSelector('#compact-row', { timeout: 8000 }); };
		await openSheet();
		check(`${kind}: the row says the kind's default`, (await page.textContent('#compact-row .mstate')) === '400k · default', await page.textContent('#compact-row .mstate'));
		await page.locator('#compact-row').scrollIntoViewIfNeeded(); await tap('#compact-row'); await page.waitForSelector('.cpick-chips');
		const chips = await page.$$eval('.cpick-chips .btn-chip', (b) => b.map((x) => `${x.textContent}${x.classList.contains('on') ? '*' : ''}`));
		check(`${kind}: Off 100k 200k 400k 600k 800k Auto, and Default (on, saying 400k)`, chips.join(',') === 'Off,100k,200k,400k,600k,800k,Auto (~967k),Default · 400k*', chips.join(','));
		const kb = await page.$$eval('.cpick-chips .btn-chip', (b) => b.map((x) => x.getBoundingClientRect().height));
		check(`${kind}: the chips are tap-sized (32 px+, 44 on touch)`, kb.every((x) => x >= (kind === 'phone' ? 43.5 : 31.5)), kb.join(','));
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-compact-sheet-${kind}.png` });
		await tap('.cpick-chips .btn-chip[data-v="200000"]'); await sleep(300);
		let patch = stub.calls.filter((c) => c.method === 'PATCH').at(-1);
		check(`${kind}: a chip saves it`, JSON.parse(patch.body).compactAt === 200000, patch.body);
		check(`${kind}: the row: 200k, from the next turn`, (await page.textContent('#compact-row .mstate')) === '200k · from the next turn' && /applies from the next turn/.test(await page.textContent('.cpick-pend')), await page.textContent('#compact-row .mstate'));
		// a size of his own: below the floor is refused on the page, 300k sets with Enter
		await page.fill('.cpick-in', '50k'); await sleep(100);
		check(`${kind}: 50k is refused (Set disabled, the reason shown)`, (await page.isDisabled('.cpick-own .btn')) && /70k to 967k/.test(await page.textContent('.cpick-err')));
		await page.fill('.cpick-in', '300k'); await page.press('.cpick-in', 'Enter'); await sleep(300);
		patch = stub.calls.filter((c) => c.method === 'PATCH').at(-1);
		check(`${kind}: 300k with Enter`, JSON.parse(patch.body).compactAt === 300000, patch.body);
		// keys: one tab stop, arrows move along the chips
		await page.focus('.cpick-chips .btn-chip[tabindex="0"]'); await page.keyboard.press('ArrowRight');
		check(`${kind}: arrow keys move along the chips`, await page.evaluate(() => document.activeElement?.classList.contains('btn-chip') && document.activeElement.tabIndex === 0));
		await tap('.cpick-chips .btn-chip[data-v="default"]'); await sleep(300);
		patch = stub.calls.filter((c) => c.method === 'PATCH').at(-1);
		check(`${kind}: Default goes back to the default`, JSON.parse(patch.body).compactAt === 'default' && (await page.textContent('#compact-row .mstate')) === '400k · default', patch.body);
		// Compact now and with a note
		await page.locator('#compact-note').scrollIntoViewIfNeeded(); await tap('#compact-note'); await sleep(300);
		let post = stub.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/compact')).at(-1);
		check(`${kind}: Compact and keep a summary note`, post && JSON.parse(post.body).note === true, post?.body);
		await openSheet(); await page.locator('#compact-now').scrollIntoViewIfNeeded(); await tap('#compact-now'); await sleep(300);
		post = stub.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/compact')).at(-1);
		check(`${kind}: Compact now`, JSON.parse(post.body).note === false);
		// typed: /compact-note and /compact with words go through build too, not as a message
		const sends = () => stub.calls.filter((c) => c.path.includes('/messages')).length, before = sends();
		const send = async () => { if (kind === 'phone') await page.tap('#send'); else await page.press('#input', 'Enter'); await sleep(300); }; // a phone's Enter is a new line
		await page.fill('#input', '/compact-note'); await send();
		post = stub.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/compact')).at(-1);
		check(`${kind}: /compact-note in the box`, JSON.parse(post.body).note === true && sends() === before);
		await page.fill('#input', '/compact keep the deploy plan'); await send();
		post = stub.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/compact')).at(-1);
		check(`${kind}: /compact with words`, JSON.parse(post.body).extra === 'keep the deploy plan' && JSON.parse(post.body).note === false && sends() === before, post.body);

		// App Settings → Context and compaction
		if (kind === 'phone' && !(await page.evaluate(() => document.querySelector('.drawer-open') !== null))) { await page.tap('#menu'); await sleep(400); }
		await page.evaluate(() => { location.hash = '#/settings/chats'; }); await page.waitForSelector('.cpick-one .btn-chip', { timeout: 8000 }); // one page at a time since #71/#72: open at Chats
		await page.evaluate(() => { const g = document.querySelector('.sgroup[data-g="chats"]'); if (g) g.open = true; });
		const one = () => page.$$eval('.cpick-one .btn-chip', (b) => b.map((x) => `${x.textContent}${x.classList.contains('on') ? '*' : ''}`).join(','));
		check(`${kind}: one picker, no kinds; the older by-kind prefs show their worker value (Auto)`, (await page.$$('.cpick-one .cpick')).length === 1 && !(await page.$('.cpick-kind')) && (await one()) === 'Off,100k,200k,400k,600k,800k,Auto (~967k)*', await one());
		check(`${kind}: the help says what it is and that it loses detail`, /unless a chat has its own pick/.test(await page.textContent('[data-s="compact"]')) && /loses detail/.test(await page.textContent('[data-s="compact"]')));
		await page.locator('.cpick-one').scrollIntoViewIfNeeded();
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-compact-settings-${kind}.png` });
		await tap('.cpick-one .btn-chip[data-v="200000"]'); await sleep(300);
		let put = stub.calls.filter((c) => c.method === 'PUT' && c.path === '/api/prefs').at(-1);
		check(`${kind}: a chip saves the one default`, JSON.parse(put.body).compact === 200000 && prefs.compact === 200000 && /200k\*/.test(await one()), put?.body);
		await page.fill('.cpick-one .cpick-in', '350k'); await page.press('.cpick-one .cpick-in', 'Enter'); await sleep(300);
		put = stub.calls.filter((c) => c.method === 'PUT' && c.path === '/api/prefs').at(-1);
		check(`${kind}: a size of his own`, JSON.parse(put.body).compact === 350000, put?.body);
		prefs = { compact: {} };
		check(`${kind}: no page errors`, !stub.errors.length, stub.errors.join(' | '));
		await page.close();
	}
} finally { await browser.close(); }
summary();
