// node test/e2e-times.mjs <base url> <transcript dir> — message times (Ben, 2026-11-23) against a THROWAWAY instance (see
// CLAUDE.md "Testing"): writes a made-up transcript with times over several days into <transcript dir> (the instance's
// RESTRICT_CWD as ~/.claude/projects/<dir>), opens it, and checks hover / margin / bar on a desktop and tap / tap on a phone
// (and that a leftward drag still pulls the files pane in). With LIVE=1 it also sends one message (the instance's default model) and checks the live events are stamped.
// Screenshots in /tmp/ts-shots.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', CWD = process.argv[3];
if (!CWD) { console.log('usage: e2e-times.mjs <base url> <cwd of the instance>'); process.exit(2); }
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const SID = randomUUID();
{
	const DAY = 864e5, now = Date.now(); let parent = null; const lines = [];
	const line = (type, message, ts) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd: CWD, sessionId: SID, version: '2.1.0', type, message, uuid, timestamp: new Date(ts).toISOString() })); parent = uuid; };
	const asst = (content, ts) => line('assistant', { id: 'msg_' + randomUUID().slice(0, 8), type: 'message', role: 'assistant', model: 'claude-haiku-4-5-20251001', content, stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } }, ts);
	line('user', { role: 'user', content: 'Three days ago: start the thing' }, now - 3 * DAY);
	asst([{ type: 'tool_use', id: 'toolu_t1', name: 'Bash', input: { command: 'echo hi', description: 'say hi' } }], now - DAY - 3600e3);
	line('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_t1', content: 'hi' }] }, now - DAY - 3500e3);
	asst([{ type: 'text', text: 'Yesterday: done, here is a reply with some words in it so the line is long enough to read as prose.' }], now - DAY - 3400e3);
	line('user', { role: 'user', content: 'Today: and now?' }, now - 600e3);
	asst([{ type: 'tool_use', id: 'toolu_t2', name: 'Read', input: { file_path: '/tmp/x.txt' } }], now - 590e3);
	line('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_t2', content: 'x' }] }, now - 580e3);
	asst([{ type: 'text', text: 'Today: the answer.\n\n> a quote with its own left bar' }], now - 570e3);
	const dir = path.join(process.env.HOME, '.claude/projects', CWD.replace(/[^A-Za-z0-9]/g, '-')); mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, SID + '.jsonl'), lines.join('\n') + '\n');
}
const HS = SHELL_EXE; // the dev deps' own build is not downloaded on the maintainer's server
const SHOTS = '/tmp/ts-shots'; mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch(existsSync(HS) ? { executablePath: HS } : {});
const errors = [];
const before = (page, sel, i = 0) => page.evaluate(([s, n]) => { const el = document.querySelectorAll(s)[n]; if (!el) return null; const cs = getComputedStyle(el, '::before'); return { op: cs.opacity, content: cs.content, r: el.getBoundingClientRect().toJSON() }; }, [sel, i]);
async function open(viewport, mobile) {
	const page = await (await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile })).newPage();
	page.on('pageerror', (e) => errors.push('pageerror: ' + e.stack.split('\n').slice(0, 3).join(' / ')));
	page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
	await page.goto(`${BASE}/#/s/${SID}`);
	await page.waitForFunction(() => document.querySelectorAll('#log .user').length >= 2, null, { timeout: 20_000 })
		.catch(async (e) => { console.log('sub:', await page.locator('#sub').textContent().catch(() => '?'), errors); throw e; });
	return page;
}
try {
	/* desktop, wide: times in the margin */
	const d = await open({ width: 1600, height: 900 }, false);
	await sleep(800);
	const n = await d.locator('#log [data-at]').count();
	check('messages, replies, steps and chips are stamped', n === 8, `${n} stamped`);
	check('wide chat uses the margin', await d.evaluate(() => document.getElementById('log').classList.contains('ts-gutter')));
	const u1 = await d.locator('#log .user').first().getAttribute('data-ts'), u2 = await d.locator('#log .user').nth(1).getAttribute('data-ts');
	check('an old message says its day on a second line', /\n\w{3}$/.test(u1), JSON.stringify(u1));
	const y = await d.locator('#log .prose.reply').first().getAttribute('data-ts');
	check('yesterday says Yesterday', /\nYesterday$/.test(y), JSON.stringify(y));
	check('today is just the time', /^\d{1,2}:\d\d/.test(u2) && !u2.includes('\n'), JSON.stringify(u2));
	check('a step has its own time', Boolean(await d.locator('#log .step[data-at]').first().getAttribute('data-ts')));
	check('nothing shows before a hover', (await before(d, '#log [data-at]')).op === '0');
	const b2 = d.locator('#log .user .bubble').nth(1); await b2.hover(); await sleep(250);
	const s2 = await before(d, '#log .user', 1), s1 = await before(d, '#log .user', 0);
	check('hovering a message shows its time', s2.op === '1' && s1.op === '0', `${s2.op} / ${s1.op}`);
	await d.screenshot({ path: `${SHOTS}/desktop-hover-one.png` });
	const box = await d.locator('#log').boundingBox(), col = await d.locator('#log > .user').first().boundingBox();
	await d.mouse.move(col.x - 40, box.y + 200); await sleep(250);
	check('the left margin shows every time', await d.evaluate(() => document.getElementById('log').classList.contains('ts-all')) && (await before(d, '#log .user', 0)).op === '1');
	await d.screenshot({ path: `${SHOTS}/desktop-margin-all.png` });
	const rp = await d.locator('#log .prose.reply').last().boundingBox();
	await d.mouse.move(rp.x + rp.width / 2, rp.y + 6); await sleep(250);
	check('the middle of a reply is not a bar', !(await d.evaluate(() => document.getElementById('log').classList.contains('ts-all'))));
	const steps = d.locator('#log .steps').first(); await d.locator('#log .gchip').first().click(); await sleep(200); // open the first turn's steps
	const sb = await steps.boundingBox();
	if (sb) { await d.mouse.move(sb.x + 1, sb.y + sb.height / 2); await sleep(250); }
	check('a step rail (left bar) shows every time', Boolean(sb) && await d.evaluate(() => document.getElementById('log').classList.contains('ts-all')));
	await d.screenshot({ path: `${SHOTS}/desktop-bar-all.png` });
	const q = await d.locator('#log .prose blockquote').first().boundingBox();
	await d.mouse.move(rp.x + rp.width / 2, rp.y + 6); await sleep(150);
	await d.mouse.move(q.x + 1, q.y + q.height / 2); await sleep(250);
	check("a quote's left border is a bar too", await d.evaluate(() => document.getElementById('log').classList.contains('ts-all')));
	await d.mouse.move(box.x + box.width - 5, box.y + 5); await d.mouse.move(box.x + box.width + 50, box.y + 5); await sleep(200);

	/* desktop, narrow (sidebar + a squeezed window): bar hover slides the chat left */
	await d.setViewportSize({ width: 1000, height: 900 }); await sleep(300);
	check('a narrow desktop chat drops the margin', await d.evaluate(() => !document.getElementById('log').classList.contains('ts-gutter')));
	const q2 = await d.locator('#log .prose blockquote').first().boundingBox();
	await d.mouse.move(q2.x + 1, q2.y + q2.height / 2); await sleep(350);
	const tf = await d.evaluate(() => getComputedStyle(document.querySelector('#log > .user')).transform);
	check('narrow: the bar hover shows every time ...', await d.evaluate(() => document.getElementById('log').classList.contains('ts-all')) && (await before(d, '#log .user', 0)).op === '1' && (await before(d, '#log .prose.reply', 0)).op === '1');
	check('narrow: ... as pills in place, nothing slides (Ben, 2026-11-23)', tf === 'none' && /^"\w{3} \d/.test((await before(d, '#log .user', 0)).content), `${tf} ${(await before(d, '#log .user', 0)).content}`);
	await d.screenshot({ path: `${SHOTS}/desktop-narrow-all.png` });
	await d.mouse.move(q2.x + 300, q2.y + q2.height / 2); await sleep(250);
	check('narrow: and goes when it moves away', !(await d.evaluate(() => document.getElementById('log').classList.contains('ts-all'))));

	/* phone: a tap shows one, a drag left shows all, a drag right still opens the sidebar */
	const p = await open({ width: 390, height: 844 }, true);
	await sleep(600);
	const pn = await p.locator('#log [data-at]').count();
	check('phone: the same events are stamped', pn === n, `${pn}`);
	const pillOn = () => p.evaluate(() => { const b = document.querySelector('.ts-pill'); return b && !b.hidden ? b.textContent : null; });
	await p.locator('#log .prose.reply').first().tap(); await sleep(250);
	const pt = await pillOn();
	check("phone: a tap shows that reply's time as a pill", /^Yesterday \d/.test(pt || ''), String(pt));
	check('phone: ... and not every time', !(await p.evaluate(() => document.getElementById('log').classList.contains('ts-all'))));
	await p.screenshot({ path: `${SHOTS}/phone-tap-one.png` });
	await p.locator('#log .prose.reply').first().tap(); await sleep(250);
	check('phone: a second tap hides it', (await pillOn()) === null);
	await p.locator('#log .user .bubble').nth(1).tap(); await sleep(250);
	await p.locator('.ts-pill').tap(); await sleep(400);
	const ptf = await p.evaluate(() => getComputedStyle(document.querySelector('#log > .user')).transform);
	check('phone: tapping the pill shows every time (the chat slides left)', await p.evaluate(() => document.getElementById('log').classList.contains('ts-all')) && /-72/.test(ptf) && (await before(p, '#log .user', 0)).op === '1', ptf);
	check('phone: ... and the pill goes', (await pillOn()) === null);
	await p.screenshot({ path: `${SHOTS}/phone-all.png` });
	await p.evaluate(() => document.getElementById('log').scrollBy(0, 40)); await sleep(300);
	check('phone: scrolling keeps them', await p.evaluate(() => document.getElementById('log').classList.contains('ts-all')));
	await p.locator('#log .prose.reply').last().tap(); await sleep(400);
	check('phone: the next tap in the chat hides them', !(await p.evaluate(() => document.getElementById('log').classList.contains('ts-all'))) && (await pillOn()) === null);
	const cdp = await p.context().newCDPSession(p);
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	await touch('touchStart', 300, 400); for (let x = 290; x >= 120; x -= 10) { await touch('touchMove', x, 402); await sleep(16); } await touch('touchEnd'); await sleep(500);
	check('phone: a drag left still opens the files pane', await p.evaluate(() => document.getElementById('app').classList.contains('viewing')));
	check('phone: ... and does not slide the messages', !(await p.evaluate(() => document.getElementById('log').classList.contains('ts-all'))));

	/* live (LIVE=1): what is sent and said now is stamped with today's time */
	if (process.env.LIVE) {
		await d.setViewportSize({ width: 1600, height: 900 });
		await d.locator('#input').fill('Reply with just the word ok.'); await d.keyboard.press('Enter');
		await d.waitForFunction(() => document.querySelectorAll('#log .user').length >= 3 && document.querySelectorAll('#log .prose.reply').length >= 3 && !document.querySelector('#log .prose.live'), null, { timeout: 90_000 }).catch(() => {});
		const lu = await d.locator('#log .user').last().getAttribute('data-ts'), lr = await d.locator('#log .prose.reply').last().getAttribute('data-ts');
		check('live: the message sent now has today\'s time', /^\d{1,2}:\d\d/.test(lu || '') && !lu.includes('\n'), JSON.stringify(lu));
		check('live: and so does the reply', /^\d{1,2}:\d\d/.test(lr || '') && !lr.includes('\n'), JSON.stringify(lr));
		await d.reload(); await d.waitForFunction(() => document.querySelectorAll('#log .user').length >= 3, null, { timeout: 20_000 }); await sleep(500);
		check('live: after a reload the times are still there', (await d.locator('#log .user').last().getAttribute('data-ts')) === lu, String(await d.locator('#log .user').last().getAttribute('data-ts')));
	}
	check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) { failed++; console.log('FAIL threw', e); }
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
