// Dismissed in one place, gone everywhere (Ben, 2026-12-21: "Dismissing a notification should dismiss it everywhere else"), end to end on
// a throwaway instance: two pages (two "devices") get the same toast for a chat (POST /api/push/notify with no push device signed up:
// the toast fallback reaches every open page); the ✕ on one sends POST /api/push/dismiss, and build's notice-gone takes it off the
// other. Then a swipe on one does the same; a third (one he asked for) stays when the chat is opened on the other page, until its ✕.
// Usage: node app/test/e2e-notice-dismiss.mjs (starts and stops its own instance; a smoke check), or against one you started:
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-notice-dismiss.mjs "$BASE"
import { execFileSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base] = process.argv.slice(2), D = null;
if (!base) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base) { console.error('usage: e2e-notice-dismiss.mjs [<base>]'); process.exitCode = 2; } else {
	const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
	const cwd = (await req('GET', '/api/projects')).body.projects.find((p) => p.name === 'Scratch')?.path;
	const sid = (await req('POST', '/api/sessions', { cwd })).body.id, other = (await req('POST', '/api/sessions', { cwd })).body.id; // the pages show `other` (a page never toasts the chat it shows)
	check('a chat to notify about', Boolean(sid));
	const browser = await launch();
	try {
		const open = async (kind) => { const c = await ctx(browser, kind, { serviceWorkers: 'block' }); const p = await c.newPage(); await p.goto(base + `/#/s/${other}`); await p.waitForSelector('#notices', { state: 'attached', timeout: 15000 }); await sleep(2500); /* the feed connects after boot */ return p; };
		const [mac, phone] = [await open('desktop'), await open('phone')];
		const card = (p) => p.locator(`#notices .notice[data-sid="${sid}"]`);
		const both = () => Promise.all([card(mac).count(), card(phone).count()]);
		const toast = async (n) => { const r = await req('POST', '/api/push/notify', { message: `Test toast ${n}`, chat: sid }); return r.status === 200 && waitFor(async () => (await both()).every((x) => x === 1), { timeout: 5000 }); };
		check('a toast for the chat shows on both pages', await toast(1), JSON.stringify(await both()));
		await card(mac).locator('.nclose').click();
		check('the ✕ on the Mac page takes it off the phone page too', await waitFor(async () => (await both()).every((x) => x === 0), { timeout: 3000 }), JSON.stringify(await both()));
		await sleep(5200); // past the server's echo gap (GONE_GAP_MS)
		check('a second toast shows on both', await toast(2), JSON.stringify(await both()));
		const b = await card(phone).boundingBox(), cdp = await phone.context().newCDPSession(phone);
		const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
		await touch('touchStart', b.x + 30, b.y + b.height / 2); for (let i = 1; i <= 10; i++) { await touch('touchMove', b.x + 30 + i * 30, b.y + b.height / 2); await sleep(12); } await touch('touchEnd');
		check('swiped away on the phone, it goes from the Mac page too', await waitFor(async () => (await both()).every((x) => x === 0), { timeout: 3000 }), JSON.stringify(await both()));
		await sleep(5200);
		check('a third toast shows on both', await toast(3), JSON.stringify(await both()));
		// these toasts come from /api/push/notify, a notification he asked for: opening the chat elsewhere leaves it (only by hand), the ✕ clears it.
		// (Opening the chat clearing a router notification is in notify.test.mjs: no real chat turn here.)
		await phone.goto(base + `/#/s/${sid}`); await phone.mouse.click(5, 300); await sleep(1500); // opened and used there (input makes the presence report "active")
		check('a toast he asked for stays on the Mac page when the chat is opened on the phone', (await card(mac).count()) === 1, String(await card(mac).count()));
		await card(mac).locator('.nclose').click();
		check('...until its ✕', await waitFor(async () => (await card(mac).count()) === 0, { timeout: 3000 }));
		const st = (await req('GET', '/api/push/state')).body;
		check('the decision log says why', st.log.filter((e) => e.sid === sid && e.why === 'cleared (dismissed)').length === 3 && !st.log.some((e) => e.sid === sid && e.why === 'cleared (seen)'), JSON.stringify(st.log.filter((e) => e.sid === sid).map((e) => e.why)));
		check('a dismiss with no chat id is refused', (await req('POST', '/api/push/dismiss', { sid: 'nope' })).status === 400);
	} finally { await browser.close(); if (D) execFileSync('bash', [INST, 'stop', D], { stdio: 'ignore' }); }
	summary();
}
