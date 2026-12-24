// Stubbed-page check of the chat header's colour and title (Ben, 2026-12-21: "can you make the chat title more responsive? why does it
// sometimes show up as wrong color sometimes?"), no server: node test/marks-title-stub.mjs
// - a chat opened before its stream answers shows its sidebar name at once, not a blank
// - a new name in the chat's status shows in the header and its sidebar row at once, with no list reload
// - a chat the list does not know (archived, just started) gets its real mark from GET /api/marks: the header's identicon and the
//   chat's accent are its server-drawn colour, not the one hashed from the id
// - a chat chip in a reply (a link to another chat) is repainted when that chat's mark comes in
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const E = '33333333-4444-4555-8666-eeeeeeeeeeee', A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '05b7e3fc-c66f-4dad-a9a6-66304758dd8a', C = '5214df38-4919-4cb7-9fa3-147c1d060621';
// B and C hash to hues 334 and 28; their real (server-drawn) hues are 168 and 46, as on the live server when Ben saw it
const now = Date.now();
const status = (id, title, mark) => ({ id, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context: null, title, since: null, activity: null, account: 'personal', mark });
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Old name', firstPrompt: 'x', last: now, createdAt: now, state: 'idle', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'build', preview: '', mark: { hue: 140 } };
const hello = (st) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: st, partial: null, project: 'smoke', models: [] });
// the identicon's pattern colour, as js/marks.js identColor draws it
const hex = (hue, s = 0.72, l = 0.66) => { const a = s * Math.min(l, 1 - l); const f = (n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }; return `#${f(0)}${f(8)}${f(4)}`; };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const context = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context.newPage();
		let marksAsked = []; const LIST = [row, { ...row, id: E, title: 'New chat', mark: { hue: 238 } }];
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': () => ({ sessions: LIST.map((r) => ({ ...r })) }), [`/api/sessions/${A}`]: { status: status(A, 'Old name', { hue: 140 }) }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				[`/api/sessions/${B}`]: { status: status(B, 'Archived chat', { hue: 168, auto: true }) }, [`/api/sessions/${B}/older`]: { events: [], older: 0 },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/marks': (r) => { const ids = (r.url.searchParams.get('ids') || '').split(','); marksAsked.push(...ids); return { marks: Object.fromEntries(ids.map((id) => [id, id === B ? { hue: 168, auto: true } : id === C ? { hue: 46, auto: true } : null])) }; },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [], [`/api/sessions/${B}/events`]: [] }, // the hellos are pushed by hand below
		});
		const title = () => page.locator('#title').innerText();
		const lists = () => stub.calls.filter((c) => c.method === 'GET' && /^\/api\/sessions\?/.test(c.path)).length;
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 1), { timeout: 5000 }); await sleep(300);
		check(`${kind}: before the stream answers, the header already names the chat from its row`, (await title()) === 'Old name', await title());
		await stub.push(`/api/sessions/${A}/events`, hello(status(A, null, { hue: 140 }))); await stub.push(`/api/sessions/${A}/events`, { t: 'caughtup' }); await sleep(300); // not named yet: the row shows its first prompt
		const before = lists();
		await stub.push(`/api/sessions/${A}/events`, { t: 'status', status: status(A, 'New name', { hue: 140 }) }); await sleep(250);
		check(`${kind}: a new name in the status shows in the header at once`, (await title()) === 'New name', await title());
		check(`${kind}: …and in the sidebar row, with no list reload (a chat's first name)`, /New name/.test(await page.locator(`#sessions .srow[data-id="${A}"]`).innerText().catch(() => '')) && lists() === before, `${await page.locator('#sessions').innerText()} / lists ${before} -> ${lists()}`);
		await stub.push(`/api/sessions/${A}/events`, { t: 'status', status: status(A, 'Newer name', { hue: 140 }) }); await sleep(250);
		check(`${kind}: a second rename too, header and row`, (await title()) === 'Newer name' && /Newer name/.test(await page.locator(`#sessions .srow[data-id="${A}"]`).innerText().catch(() => '')) && lists() === before, await title());
		// a chat this one started (Ben, 2026-12-23: "Why does this new chat say new chat for so long"): its chip said "New chat" until a
		// reload; it now takes the name the list has after the next list reload (a rename pings the feed)
		await stub.push(`/api/sessions/${A}/events`, { t: 'assistant', uuid: 'tn', blocks: [{ type: 'tool_use', id: 'tn1', name: 'mcp__buildctl__send', input: { text: 'go' } }] });
		await stub.push(`/api/sessions/${A}/events`, { t: 'tool_result', id: 'tn1', text: JSON.stringify({ started: { id: E, title: null }, follow: null }) }); await sleep(300);
		const pill = page.locator(`#log a.startedchat[data-chat="${E}"] .fpt`);
		const pill0 = await pill.innerText().catch(() => '');
		LIST[1] = { ...LIST[1], title: 'Release Audit And Review' }; await stub.push('/api/feed', { t: 'changed' }); await sleep(900);
		const pill1 = await pill.innerText().catch(() => '');
		check(`${kind}: a started chat's chip takes its real name at the next list reload ("New chat" -> the name)`, pill0 === 'New chat' && pill1 === 'Release Audit And Review', `${pill0} -> ${pill1}`);
		// a chip to a chat the page does not know: drawn, then repainted in that chat's real colour
		await stub.push(`/api/sessions/${A}/events`, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: `I started [the new chat](/#/s/${C}).` }] }); await sleep(600);
		const chip = page.locator(`#log a.chatref[data-chat="${C}"] .ident`).first();
		const chipBg = await chip.evaluate((el) => el.style.backgroundImage).catch(() => '');
		check(`${kind}: a chip for a chat the list does not know is repainted in its real colour (hue 46, not the hashed 28)`, /hsl\(46 72%/.test(decodeURIComponent(chipBg)) && marksAsked.includes(C), decodeURIComponent(chipBg).slice(0, 200));
		// a chat the list does not know: its header mark and accent come from /api/marks before its stream says anything
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, B); await sleep(500);
		const tid = await page.locator('#tident').evaluate((el) => decodeURIComponent(el.style.backgroundImage)).catch(() => '');
		const accent = await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent').trim());
		check(`${kind}: an archived chat's header mark is its real colour before its stream answers (hue 168, not the hashed 334)`, /hsl\(168 72%/.test(tid), tid.slice(0, 200));
		check(`${kind}: …and so is the chat's accent`, accent.toLowerCase() === hex(168), `${accent} vs ${hex(168)} (hashed would be ${hex(334)})`);
		check(`${kind}: each unknown chat's mark is asked once`, marksAsked.filter((x) => x === B).length === 1 && marksAsked.filter((x) => x === C).length === 1, JSON.stringify(marksAsked));
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await context.close();
		// a mark drawn before it was known is repainted when a list row or status names it later, not only by the ask (reviewer, 2026-12-21:
		// a chip drawn before the first list kept the hashed colour), through the page's own js/marks.js
		const context2 = await ctx(browser, kind, { serviceWorkers: 'block' }), page2 = await context2.newPage();
		const stub2 = await installStub(page2, { api: { 'GET /api/sessions': { sessions: [row] }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/marks': { marks: {} } }, streams: { '/api/feed': [{ t: 'version', version: 'test' }] } });
		await page2.goto(stub2.url('#/')); await sleep(800);
		const r2 = await page2.evaluate(async (id) => {
			const m = await import('/js/marks.js'); const el = m.identicon(id); const chip = document.createElement('a'); chip.dataset.markC = id; chip.style.setProperty('--pc', m.identColor(id)); document.body.append(el, chip);
			const before = decodeURIComponent(el.style.backgroundImage); m.noteMark(id, { hue: 46, auto: true });
			return { before, after: decodeURIComponent(el.style.backgroundImage), pc: chip.style.getPropertyValue('--pc') };
		}, '99999999-0000-4000-8000-000000000001');
		check(`${kind}: a mark drawn before it was known is repainted when a row or status names it`, !/hsl\(46 72%/.test(r2.before) && /hsl\(46 72%/.test(r2.after) && r2.pc === hex(46), JSON.stringify({ b: r2.before.slice(100, 130), a: r2.after.slice(100, 130), pc: r2.pc }));
		check(`${kind}: no page errors (2)`, stub2.errors.length === 0, stub2.errors.join(' | '));
		await context2.close();
	}
} finally { await browser.close(); }
summary();
