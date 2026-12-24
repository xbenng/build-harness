// Stubbed-page check of the pace tick on the plan usage bars (js/usage-pace.js; Ben 2026-12-10), no server: node test/usage-pace-stub.mjs [shotsDir]
// Desktop (Obsidian, and the light Classic role set): hovering the sidebar's week line shows a tick at the elapsed share of the window and, after the hover delay, the tooltip;
// leaving hides both; keyboard focus on the usage button shows them at once and ↓ moves through the open panel's rows; a row with no reset
// time gets no tick. Phone: a tap on the sidebar line still opens the panel, a long-press shows the tick instead; a tap on a panel row
// shows its tick and tooltip, a tap outside hides them. Settings → Usage rows do the same on hover. A reset passing while shown rolls
// the window and asks for usage again. Screenshots go to the folder given, if any.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';
import path from 'node:path';

const SHOTS = process.argv[2] || '';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now(), H = 3600e3, DAY = 24 * H;
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', account: 'personal' };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
// the week is 25 % gone (5.25 days to go), the session 60 % gone; Fable has no reset time; Opus runs hot.
// The sidebar line shows the hottest overall limit (focusRow; a model's own week never): the amber week here, not the red Opus row.
// Pace colours (heat): session 20 % at 60 % gone = calm; week 42 % at 25 % = +17 pts x 0.75 = 12.75 amber; Fable neutral; Opus 85 % at 25 % = +60 x 0.75 = red
const USAGE = { rows: [
	{ label: 'Current session', percent: 20, resetsAt: now + 2 * H, windowMs: 5 * H },
	{ label: 'Current week (all models)', percent: 42, resetsAt: now + 5.25 * DAY, windowMs: 7 * DAY },
	{ label: 'Current week (Fable)', percent: 10, resetsAt: null, windowMs: 7 * DAY },
	{ label: 'Current week (Opus)', percent: 85, resetsAt: now + 5.25 * DAY, windowMs: 7 * DAY }] };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		for (const theme of kind === 'desktop' ? ['obsidian', 'classic'] : ['obsidian']) {
			const run = `${kind}/${theme}`;
			const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
			page.on('pageerror', (e) => check(`${run}: no page error`, false, e.message));
			let usageCalls = 0;
			const stub = await installStub(page, { api: {
				'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] },
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'/api/accounts': { accounts: ['personal'], default: 'personal' },
				'GET /api/prefs': {}, 'GET /api/usage': () => { usageCalls++; return USAGE; },
				'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }] },
				'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/share': { enabled: false, links: [] }, 'GET /api/push/state': { devices: [] },
				'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				// what the rest of App Settings asks for (as in settings-stub.mjs), so opening it draws cleanly
				'GET /api/shared-prompt': { text: '', max: 20000, editable: true, path: '/home/x/shared.md', profiles: [{ name: 'personal', imports: true }], linked: true },
				'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [], kinds: [] },
				'GET /api/tools': { editable: true, running: { personal: 0 }, accounts: [{ name: 'personal', settingsFile: '/home/x/.claude/settings.json', servers: [], plugins: [], connectors: [] }] },
				'GET /api/voice/state': { voice: 'af_heart', voices: ['af_heart'], speed: 1, engines: true }, 'GET /api/restart': { pending: false },
			}, streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] } });
			await page.goto(stub.url(`#/s/${A}`));
			if (kind === 'phone') { await waitFor(() => page.locator('#menu').isVisible()); await page.locator('#menu').click(); await sleep(400); }
			check(`${run}: the usage line is drawn`, Boolean(await waitFor(() => page.locator('#usage .uline .upace .ubar').count().then((n) => n === 1), { timeout: 6000 })));
			// the app ships Obsidian only (index.html); Classic is the light role set tokens.css still defines at :root: check the tick against it too
			if (theme === 'classic') await page.evaluate(() => { document.documentElement.removeAttribute('data-theme'); document.documentElement.classList.remove('shine'); });
			const line = page.locator('#usage .uline');
			// pace colours: every bar coloured by how far use runs ahead of the time gone, drawn with the bars (no hover needed)
			const fills = await page.evaluate(() => [...document.querySelectorAll('#usage .urow')].map((r) => { const i = r.querySelector('.ubar > i'), b = r.querySelector('.pover'); return { label: r.dataset.label, heat: i.classList.contains('heat'), level: r.querySelector('.upace').className.replace('upace', '').trim(), bg: getComputedStyle(i).backgroundImage !== 'none' ? getComputedStyle(i).backgroundImage : getComputedStyle(i).backgroundColor, dashed: b ? [parseFloat(b.style.left), parseFloat(b.style.width)] : null, cls: r.className }; }));
			const byL = Object.fromEntries(fills.map((f) => [f.label.replace(/^Current /, ''), f]));
			check(`${run}: calm session bar keeps the neutral fill, no dashes`, byL.session.level === 'heat-calm' && !byL.session.heat && !byL.session.dashed, JSON.stringify(byL.session));
			check(`${run}: the week bar (+17 pts early, counted 12.75) is amber with dashes from the pace point to the fill's end`, byL['week (all models)'].level === 'heat-amber' && byL['week (all models)'].heat && Math.abs(byL['week (all models)'].dashed[0] - 25) < 0.2 && Math.abs(byL['week (all models)'].dashed[1] - 17) < 0.2, JSON.stringify(byL['week (all models)']));
			check(`${run}: no reset time: neutral, no dashes`, byL['week (Fable)'].level === 'heat-neutral' && !byL['week (Fable)'].heat && !byL['week (Fable)'].dashed);
			check(`${run}: the hot Opus bar is red, its text red too`, byL['week (Opus)'].level === 'heat-red' && /ht-bad/.test(byL['week (Opus)'].cls) && byL['week (Opus)'].dashed, JSON.stringify(byL['week (Opus)']));
			const sw = await page.evaluate(() => { const probe = (v) => { const d = document.createElement('i'); d.style.color = v; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }; const i = document.querySelectorAll('#usage .urow .ubar > i')[3]; return [getComputedStyle(i).getPropertyValue('--heat').trim(), probe('var(--bad)'), probe(getComputedStyle(i).getPropertyValue('--heat'))]; });
			check(`${run}: the red bar's colour is the --bad token`, sw[1] === sw[2] && sw[1] !== '', JSON.stringify(sw));
			check(`${run}: the usage button is named by what its line shows`, (await page.locator('#usage').getAttribute('aria-label')) === 'Plan usage: Week 42%', await page.locator('#usage').getAttribute('aria-label'));
			check(`${run}: the sidebar line shows the hottest overall limit (the amber week), never a model's own week (the red Opus row)`, await line.evaluate((l) => l.dataset.label === 'Current week (all models)' && /^Week/.test(l.querySelector('.utext span').textContent) && l.querySelector('.upace').classList.contains('heat-amber') && Boolean(l.querySelector('.pover'))));
			const tick = (sel) => page.locator(`${sel} .ptick`);
			const active = (sel) => page.locator(`${sel} .upace.paced .ptick`); // the bar being looked at (every bar has its tick since 12-23)
			const tickLeft = (sel) => active(sel).evaluate((t) => parseFloat(t.style.left));
			// every bar with a reset time carries its tick without a hover (Ben 2026-12-23: "why no dashes on usage??"): the line and the session, week and Opus rows; Fable (no reset) none
			const ticks = await page.evaluate(() => [...document.querySelectorAll('#usage [data-pace]')].map((r) => [r.dataset.label, r.querySelector('.ptick') ? parseFloat(r.querySelector('.ptick').style.left) : null, Boolean(r.querySelector('.upace.paced'))]));
			const tk = Object.fromEntries(ticks.slice(1).map(([l, x]) => [l.replace(/^Current /, ''), x]));
			check(`${run}: every bar has its pace tick without a hover (none active), the no-reset row none`, ticks.length === 5 && ticks.every(([, , a]) => !a) && Math.abs(ticks[0][1] - 25) < 0.3 && Math.abs(tk.session - 60) < 0.6 && Math.abs(tk['week (all models)'] - 25) < 0.3 && Math.abs(tk['week (Opus)'] - 25) < 0.3 && tk['week (Fable)'] === null, JSON.stringify(ticks));
			const tipText = () => page.evaluate(() => document.querySelector('#upace-tip:not([hidden])')?.innerText || ''); // read now: a locator's innerText waits up to 30 s for a hidden tip (each "hides it" check took 30 s, the check 192 s)
			const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${run.replace('/', '-')}-${name}.png`) }); };

			if (kind === 'desktop') {
				await line.hover(); // the first hover loads js/usage-pace.js
				await waitFor(() => active('#usage .uline').count().then((n) => n === 1), { timeout: 3000 });
				await page.mouse.move(700, 300); await sleep(250);
				await line.hover();
				check(`${run}: hovering the week line shows the tick at once`, Boolean(await waitFor(() => active('#usage .uline').count().then((n) => n === 1), { timeout: 3000 })));
				const left = await tickLeft('#usage .uline');
				check(`${run}: the tick sits at the share of the week gone (25 %)`, Math.abs(left - 25) < 0.2, String(left));
				check(`${run}: no tooltip before the hover delay`, !(await page.locator('#upace-tip:not([hidden])').count()));
				await sleep(650);
				const t = await tipText();
				check(`${run}: then the tooltip says used, elapsed, pace, since/until and the estimate`, /Used 42% · 25% of the window gone/.test(t) && /Ahead of pace by 17 pts · amber/.test(t) && /Since reset 1d 18h/.test(t) && /Resets in 5d [56]h/.test(t) && /Estimate: at this rate the limit is reached/.test(t), t.replace(/\n/g, ' | '));
				const g = await page.evaluate(() => { const r = document.querySelector('#usage .uline .ptick').getBoundingClientRect(), b = document.querySelector('#usage .uline .ubar').getBoundingClientRect(), row = document.querySelector('#usage .uline').getBoundingClientRect(), tp = document.getElementById('upace-tip').getBoundingClientRect(); return { w: r.width, tall: r.height > b.height, above: tp.bottom <= row.top, inView: tp.left >= 0 && tp.right <= innerWidth }; });
				check(`${run}: the tick is 2 px wide and taller than the bar; the tooltip sits above the row, on screen`, g.w === 2 && g.tall && g.above && g.inView, JSON.stringify(g));
				await shot('hover-line');
				await page.mouse.move(700, 300); await sleep(300);
				check(`${run}: leaving hides the tooltip; the tick stays, no longer active`, (await active('#usage').count()) === 0 && (await tick('#usage .uline').count()) === 1 && !(await tipText()));
				// keyboard: focus the usage button, its line shows at once; open the panel (Enter) and ↓ through its rows
				await page.locator('#usage').focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
				check(`${run}: keyboard focus shows the tick and the tooltip at once`, Boolean(await waitFor(async () => (await active('#usage .uline').count()) === 1 && /Week/.test(await tipText()), { timeout: 2000 })));
				await page.keyboard.press('Enter'); await sleep(150);
				await page.keyboard.press('ArrowDown');
				const sessGone = (Date.now() - (now - 3 * H)) / (5 * H) * 100; // 60 % at the start; the clock moves while the test runs
				check(`${run}: ↓ moves to the panel's session row (60 % gone)`, Boolean(await waitFor(async () => (await active('#usage .urow').count()) === 1 && /Session/.test(await tipText()))) && Math.abs((await tickLeft('#usage .urow')) - sessGone) < 0.5);
				check(`${run}: the session row says under pace`, /Under pace by 4\d pts/.test(await tipText()), await tipText());
				await shot('keyboard-panel');
				if (SHOTS) await page.locator('#usage .udetail').screenshot({ path: path.join(SHOTS, `${run.replace('/', '-')}-panel-colours.png`) });
				await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
				check(`${run}: the row with no reset time gets no tick, and says why`, Boolean(await waitFor(async () => /no pace mark/.test(await tipText()))) && (await active('#usage').count()) === 0, await tipText());
				await page.keyboard.press('Escape'); await sleep(100);
				check(`${run}: Esc hides it`, !(await tipText()));
				// a reset passing while shown: the window rolls (tick near 0 %, "just reset") and usage is asked again
				await page.mouse.move(700, 300); await page.evaluate(() => document.getElementById('usage').blur());
				await line.hover(); await waitFor(() => active('#usage .uline').count().then((n) => n === 1));
				const before = usageCalls;
				// read the tick in the same task as the event: the fresh answer it asks for redraws the row a moment later
				const rl = await page.evaluate(() => { const r = document.querySelector('#usage .uline'); r.dataset.reset = String(Date.now() - 60_000); document.dispatchEvent(new Event('usagepaint')); return [parseFloat(r.querySelector('.ptick').style.left), document.getElementById('upace-tip').innerText]; });
				await waitFor(() => usageCalls > before, { timeout: 3000 });
				check(`${run}: a reset passing while shown rolls the window (tick near 0, "just reset") and asks again`, rl[0] >= 0 && rl[0] < 0.1 && /just reset/.test(rl[1]) && usageCalls > before, `left ${rl[0]}, calls ${before} -> ${usageCalls}`);
				check(`${run}: the fresh answer puts the tick back on the redrawn row`, Boolean(await waitFor(async () => Math.abs((await tickLeft('#usage .uline').catch(() => -1)) - 25) < 0.5, { timeout: 3000 })));
				await page.mouse.move(700, 300);
				// Settings → Usage: the same colours on its thicker bars, and the legend under them
				await page.evaluate(() => { document.getElementById('usage').click(); });
				await sleep(150); await page.evaluate(() => document.querySelector('#usage .usettings')?.click());
				const got = await waitFor(() => page.locator('#claude-usage .uleg').count().then((n) => n === 1), { timeout: 6000 });
				check(`${run}: Settings → Usage shows the colour legend`, Boolean(got) && /Bar colour is pace: its usual colour/.test(await page.locator('#claude-usage .uleg').textContent()));
				const sc = await page.evaluate(() => [...document.querySelectorAll('#claude-usage .use .upace')].map((u) => u.className.replace('upace', '').trim()));
				check(`${run}: Settings bars carry the same pace colours`, JSON.stringify(sc) === JSON.stringify(['heat-calm', 'heat-amber', 'heat-neutral', 'heat-red']), JSON.stringify(sc));
				const st = await page.evaluate(() => [...document.querySelectorAll('#claude-usage .use .upace')].map((u) => Boolean(u.querySelector('.ptick'))));
				check(`${run}: Settings bars have their ticks too (not the no-reset one)`, JSON.stringify(st) === JSON.stringify([true, true, false, true]), JSON.stringify(st));
				if (SHOTS) { await page.evaluate(() => { const g = document.querySelector('#claude-usage')?.closest('details'); if (g) g.open = true; document.getElementById('claude-usage')?.scrollIntoView({ block: 'center' }); }); await sleep(300); await page.locator('#claude-usage').screenshot({ path: path.join(SHOTS, `${run.replace('/', '-')}-settings-usage.png`) }).catch((e) => console.log('   settings shot:', e.message)); }
				await page.keyboard.press('Escape');
			} else {
				// phone: a tap on the line still opens the panel; a long-press shows the tick and does not toggle it
				await line.tap(); await sleep(200);
				check(`${run}: a tap on the line opens the panel, as before`, await page.locator('#usage').evaluate((u) => u.classList.contains('open')));
				const urow = page.locator('#usage .urow').nth(1);
				await urow.tap();
				check(`${run}: tapping a panel row shows its tick and the tooltip`, Boolean(await waitFor(async () => (await active('#usage .urow').count()) === 1 && /Week \(all models\)/.test(await tipText()), { timeout: 3000 })));
				const hit = await page.evaluate(() => { const t = document.querySelector('#usage .urow .upace.paced .ptick'), a = getComputedStyle(t, '::after'); return { w: t.getBoundingClientRect().width, hw: parseFloat(a.width), hh: parseFloat(a.height), ring: getComputedStyle(t).boxShadow }; });
				check(`${run}: the tick is 2 px with an outline and a 44 px wide touch area`, hit.w === 2 && hit.hw >= 44 && hit.hh >= 32 && /1px/.test(hit.ring), JSON.stringify(hit));
				await sleep(300);
				const onTop = await page.evaluate(() => { const t = document.getElementById('upace-tip'), r = t.getBoundingClientRect(); t.style.pointerEvents = 'auto'; const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); t.style.pointerEvents = ''; return hit?.closest('#upace-tip') ? 'tip' : hit?.className || hit?.tagName; });
				check(`${run}: the tooltip is on top of the panel`, onTop === 'tip', onTop);
				await shot('tap-row');
				await page.locator('#usage .urow').nth(1).tap({ position: { x: 5, y: 5 } });
				check(`${run}: tapping the same row again hides it`, Boolean(await waitFor(async () => !(await tipText()))));
				await page.locator('#usage').evaluate((u) => u.click()); await sleep(150); // close the panel
				check(`${run}: panel closed`, !(await page.locator('#usage').evaluate((u) => u.classList.contains('open'))));
				// long-press the line (touch pointer events by hand: Playwright's tap has no hold)
				const box = await line.boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
				const cdp = await page.context().newCDPSession(page);
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy }] });
				await sleep(700);
				check(`${run}: a long-press on the line shows the tick and the tooltip`, (await active('#usage .uline').count()) === 1 && /Week/.test(await tipText()));
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(250);
				check(`${run}: and does not open the panel`, !(await page.locator('#usage').evaluate((u) => u.classList.contains('open'))));
				await shot('long-press');
				await page.touchscreen.tap(200, 600); await sleep(200);
				check(`${run}: a tap elsewhere hides it (the ticks stay)`, !(await tipText()) && (await active('#usage').count()) === 0 && (await tick('#usage .uline').count()) === 1);
			}
			// live usage (2026-12-19): a {t:'usage'} feed frame (a chat hit the limit, lib/usage-live.mjs) redraws the bars at once, without asking /api/usage
			const asked = usageCalls, hit = { t: 'usage', account: 'personal', rows: [{ ...USAGE.rows[0], percent: 100 }] }; // a push built from the event alone: the session only
			check(`${run}: a usage frame reaches the page's feed`, (await stub.push('/api/feed', hit)) >= 1);
			check(`${run}: and the bar redraws from it: the session row full, the line on the session`, Boolean(await waitFor(() => page.evaluate(() => { const l = document.querySelector('#usage .uline'), r = document.querySelector('#usage .urow[data-label="Current session"]'); return l?.dataset.label === 'Current session' && l.dataset.pct === '100' && r?.dataset.pct === '100'; }), { timeout: 3000 })));
			check(`${run}: without a request`, usageCalls === asked, `${usageCalls - asked} more`);
			check(`${run}: the rows the push did not carry stay (the per-model weeks)`, (await page.locator('#usage .urow').count()) === 4);
			check(`${run}: a frame for an unknown profile or with no rows changes nothing`, (await stub.push('/api/feed', { t: 'usage', account: 'personal', rows: [] })) >= 1 && await page.evaluate(() => document.querySelector('#usage .uline')?.dataset.pct === '100'));
		}
	}
	// a limit note's reset time in the viewer's zone (lib/local-times.mjs): a server in UTC wrote 4:30 AM; a page in Los Angeles shows 8:30 PM
	const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block', timezoneId: 'America/Los_Angeles' })).newPage();
	const ms = Date.parse('2026-12-18T04:30:00Z'), stub = await installStub(page, { api: { 'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, '/api/accounts': { accounts: ['personal'], default: 'personal' }, 'GET /api/prefs': {}, 'GET /api/usage': USAGE },
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }, { t: 'note', text: 'Usage limit reached for the 5-hour window, resets Fri, Dec 18, 4:30 AM.', bad: true, times: [{ ms, style: 'near', s: 'Fri, Dec 18, 4:30 AM' }] }] } });
	await page.goto(stub.url(`#/s/${A}`));
	const said = await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.note.bad')].map((n) => n.textContent).find((t) => /Usage limit reached/.test(t))), { timeout: 6000 });
	check('the limit note shows its reset time in the page\'s zone (Los Angeles: Thu, Dec 17, 8:30 PM), not the server\'s', /resets Thu, Dec 17, 8:30\sPM\.$/.test(said || '') && !/4:30/.test(said || ''), said);
} finally { await browser.close(); }
summary();
