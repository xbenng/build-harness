// Stubbed-page check, no server: node test/composer-scroll-stub.mjs
// The message box (and the Quick thought box) shows no scrollbar until its text passes the height cap, then scrolls (Ben, 2026-12-07:
// "why is the text bar sometimes scrollable?", with a desktop Safari shot of an EMPTY busy box drawing both a horizontal and a vertical
// scrollbar). #input was overflow:auto (the textarea default) while grow() set its height to a rounded scrollHeight, so a fraction of a
// pixel, or the nowrap busy placeholder, gave Safari something to scroll. Now overflow is hidden and grow() turns overflow-y on only past
// the cap. Chromium does not draw Safari's stray bars, so this checks the state that decides them: computed overflow, and scroll size
// against client size, for empty (busy placeholder), short, a few lines, past the cap, emptied, stashed drafts and a resize.
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-cccccccccccc';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'running', bgTasks: [], pending: [], queued: [{ id: 'q1', text: 'a queued message', at: now }], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Scroll chat', account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Scroll chat', firstPrompt: 'x', last: now, createdAt: now, state: 'running', bg: 0, asks: [], queued: 1, unread: false, pinned: false };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const FEW = 'line one\nline two\nline three';
const LONG = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a draft long enough to pass the cap`).join('\n');

const state = (page, sel = '#input') => page.evaluate((s) => {
	const t = document.querySelector(s); if (!t) return null; const cs = getComputedStyle(t);
	return { ox: cs.overflowX, oy: cs.overflowY, h: Math.round(t.getBoundingClientRect().height), sh: t.scrollHeight, ch: t.clientHeight, sw: t.scrollWidth, cw: t.clientWidth, cap: Math.min(innerHeight * 0.38, parseFloat(cs.maxHeight) || Infinity), ph: t.placeholder, v: t.value.length };
}, sel);
// no scrollbar possible: both axes hidden and nothing to scroll
const still = (m) => m && m.ox === 'hidden' && m.oy === 'hidden' && m.sh <= m.ch + 2 && m.sw <= m.cw + 1;
// past the cap: capped height, vertical scrolling on, horizontal still off
const scrolls = (m) => m && m.ox === 'hidden' && m.oy === 'auto' && m.sh > m.ch + 2 && Math.abs(m.h - Math.floor(m.cap)) <= 2;
// wait until the box has stopped changing size (fonts loaded, theme restyle done, a rAF later the same): a fixed sleep raced the restyle under load
const stable = async (page, sel = '#input') => {
	await page.evaluate(() => document.fonts.ready);
	let last = null, same = 0;
	await waitFor(async () => { const h = await page.evaluate((s) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => { const t = document.querySelector(s); r(t && t.getBoundingClientRect().height + ':' + t.scrollHeight); }))), sel); same = h === last ? same + 1 : 0; last = h; return same >= 3; }, { timeout: 8000, every: 30 });
};
const put = async (page, text, sel = '#input') => { await page.fill(sel, text); await page.dispatchEvent(sel, 'input'); await stable(page, sel); };
// state after a resize or key: wait until it passes `ok`, then hand it back for the same assertion (a timeout leaves the last state, so the check fails)
const until = async (page, ok, sel = '#input') => { let m = null; await waitFor(async () => ((m = await state(page, sel)), ok(m)), { timeout: 8000, every: 50 }); return m; };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		for (const theme of ['obsidian', 'classic']) {
			const tag = `${kind}/${theme}`;
			const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
			page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
			const stub = await installStub(page, {
				api: {
					'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
					'/api/accounts': { accounts: ['personal'], default: 'personal' }, 'GET /api/prefs': {}, 'PUT /api/prefs': { at: now },
					'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
				},
				streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', seq: 1, text: 'hi' }, { t: 'caughtup' }] },
			});
			await page.goto(stub.url(`#/s/${A}`));
			await waitFor(() => page.locator('#input').isVisible());
			await page.evaluate((t) => { document.documentElement.dataset.theme = t; if (t !== 'obsidian') document.documentElement.classList.remove('shine'); }, theme);
			await stable(page);
			// the theme restyles the box (36 px before grow() has run under it, 38 after): run grow() once on the empty box so the one-line baseline is the grown size, whenever the page's own restyle landed
			await page.dispatchEvent('#input', 'input'); await stable(page);

			let m = await state(page);
			check(`${tag}: empty while busy (placeholder showing): no scrollbar`, still(m) && m.ph === 'Add a message', JSON.stringify(m));
			const oneH = m.h;
			await put(page, 'one short line'); m = await state(page);
			check(`${tag}: short draft: no scrollbar, one line tall`, still(m) && Math.abs(m.h - oneH) <= 1, JSON.stringify(m));
			await put(page, FEW); m = await state(page);
			check(`${tag}: three lines: grows, still no scrollbar`, still(m) && m.h > oneH + 30, JSON.stringify(m));
			await put(page, LONG); m = await state(page);
			check(`${tag}: past the cap: capped height, scrolls vertically only`, scrolls(m), JSON.stringify(m));
			const scrolled = await page.evaluate(() => { const t = document.querySelector('#input'); t.scrollTop = 200; return t.scrollTop; });
			check(`${tag}: past the cap: it really scrolls`, scrolled > 0, String(scrolled));
			await put(page, ''); m = await state(page);
			check(`${tag}: emptied again: no scrollbar, back to one line`, still(m) && Math.abs(m.h - oneH) <= 1, JSON.stringify(m));

			// stashed drafts: ⌃S stashes the box, ⌃⇧S puts it back (stash.js boxChanged -> grow)
			if (kind === 'desktop') {
				await put(page, LONG); await page.focus('#input'); await page.keyboard.press('Control+s');
				await until(page, (x) => x && x.v === 0); await stable(page); m = await state(page);
				check(`${tag}: long draft stashed: box empty, no scrollbar`, still(m) && Math.abs(m.h - oneH) <= 1, JSON.stringify(m));
				await page.keyboard.press('Control+Shift+S'); await until(page, scrolls); await stable(page); m = await state(page);
				check(`${tag}: long stashed draft put back: scrolls`, scrolls(m), JSON.stringify(m));
				await put(page, 'short stash'); await page.keyboard.press('Control+s'); await until(page, (x) => x && x.v === 0);
				await page.keyboard.press('Control+Shift+S'); await until(page, (x) => x && x.v === 'short stash'.length); await stable(page); m = await state(page);
				check(`${tag}: short stashed draft put back: no scrollbar`, still(m) && Math.abs(m.h - oneH) <= 1, JSON.stringify(m));
				// a shorter window lowers the cap under a draft that fitted: it scrolls without a keystroke
				await put(page, Array.from({ length: 12 }, (_, i) => `row ${i}`).join('\n')); m = await state(page);
				check(`${tag}: twelve lines in a tall window: no scrollbar`, still(m), JSON.stringify(m));
				await page.setViewportSize({ width: 900, height: 500 }); m = await until(page, scrolls);
				check(`${tag}: window made shorter: the same draft now scrolls`, scrolls(m), JSON.stringify(m));
				await page.setViewportSize({ width: 1280, height: 860 }); m = await until(page, still);
				check(`${tag}: window tall again: no scrollbar`, still(m), JSON.stringify(m));
				await put(page, '');
			}

			// Quick thought box: same rule
			await page.evaluate(() => document.activeElement?.blur());
			await page.keyboard.press('Control+KeyK');
			if (await waitFor(() => page.locator('.thoughtsheet .tbox').isVisible(), { timeout: 3000 })) {
				const T = '.thoughtsheet textarea';
				m = await state(page, T); check(`${tag}: Quick thought empty: no scrollbar`, still(m), JSON.stringify(m));
				await put(page, FEW, T); m = await state(page, T); check(`${tag}: Quick thought three lines: no scrollbar`, still(m), JSON.stringify(m));
				await put(page, LONG, T); m = await state(page, T);
				check(`${tag}: Quick thought past the cap: scrolls vertically only`, m && m.ox === 'hidden' && m.oy === 'auto' && m.sh > m.ch + 2, JSON.stringify(m));
				if (kind === 'desktop') { // a draft under the cap, then a shorter window: it scrolls without a keystroke (ResizeObserver in thoughtSheet)
					await put(page, Array.from({ length: 12 }, (_, i) => `row ${i}`).join('\n'), T); m = await state(page, T);
					check(`${tag}: Quick thought twelve lines in a tall window: no scrollbar`, still(m), JSON.stringify(m));
					await page.setViewportSize({ width: 1280, height: 500 }); m = await until(page, (x) => x && x.oy === 'auto', T);
					check(`${tag}: Quick thought, window made shorter: scrolls`, m && m.ox === 'hidden' && m.oy === 'auto' && m.sh > m.ch + 2, JSON.stringify(m));
					await page.setViewportSize({ width: 1280, height: 860 }); m = await until(page, still, T);
					check(`${tag}: Quick thought, window tall again: no scrollbar`, still(m), JSON.stringify(m));
				}
			} else check(`${tag}: ⌃K opens the Quick thought sheet`, false);
			if (kind === 'phone' && theme === 'obsidian') await page.locator('#composer').screenshot({ path: '/tmp/composer-scroll.png' }).catch(() => {});
			check(`${tag}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
			await page.context().close();
		}
	}
} finally { await browser.close(); }
summary();
