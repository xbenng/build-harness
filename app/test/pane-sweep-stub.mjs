// Sweep the files pane away from anywhere on it, at a real finger's pace (Ben, 2026-12-23: "sweeping the file viewer away isn't responsive on
// enough of the explorer pane area"), no server: node test/pane-sweep-stub.mjs
// iOS reports every pixel a finger moves; desktop Chromium holds back the first 15 px of a touch and then jumps, so CDP touches never pass
// through 10-14 px. A stroke that did was handed to the browser as "sideways" and never closed the pane. Here the strokes are synthetic
// TouchEvents in 2 px steps on the viewer, from a grid over the pane (phone full screen, iPad upright 970 with the sidebar hidden, landscape
// 1194): a right sweep closes it from everywhere (the resize strip on the wide pane's left edge aside), and a vertical scroll, a steep
// diagonal or a leftward stroke never does; a sweep whose row is redrawn under the finger still finishes.
import { launch, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const ID = 'aaaaaaaa-1d1d-4333-8444-00000000000e', CWD = '/tmp/fsweep';
const NAMES = Array.from({ length: 30 }, (_, i) => `file-${i}.md`);
const REPLY = 'Notes: ' + NAMES.map((n) => `[${n}](${n})`).join(', ') + '.\n\n' + Array.from({ length: 10 }, (_, i) => `Paragraph ${i + 1}, long enough to fill the line and give the finger something to land on.`).join('\n\n');
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Sweep', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'fsweep', title: 'Sweep', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'fsweep', kind: 'dir', entries: NAMES.map((name) => ({ name, dir: false, size: 9 })) };
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'fsweep', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] };


const shown = (page) => page.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && !v.hidden); });
// one stroke on the element under (x, y), dx/dy px in 2 px steps along the longer axis, a frame apart, then lifted
const stroke = (page, x, y, dx, dy) => page.evaluate(async ([x, y, dx, dy]) => {
	const t = document.elementFromPoint(x, y); if (!t) return 'nothing';
	const n = Math.max(1, Math.round(Math.max(Math.abs(dx), Math.abs(dy)) / 2));
	const fire = (type, px, py) => { const tt = new Touch({ identifier: 5, target: t, clientX: px, clientY: py }); t.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [tt], targetTouches: type === 'touchend' ? [] : [tt], changedTouches: [tt] })); };
	fire('touchstart', x, y);
	for (let i = 1; i <= n; i++) { fire('touchmove', x + (dx * i) / n, y + (dy * i) / n); await new Promise((r) => setTimeout(r, 8)); }
	fire('touchend', x + dx, y + dy); return t.className || t.tagName;
}, [x, y, dx, dy]);
const browser = await launch();
try {
	for (const [name, vp, mobile, hide] of [['phone', { width: 390, height: 844 }, true, false], ['iPad upright 970, sidebar hidden', { width: 970, height: 1408 }, true, true], ['iPad landscape', { width: 1194, height: 834 }, false, false]]) {
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: vp, screen: vp, deviceScaleFactor: 2, hasTouch: true, isMobile: mobile });
		await c.addInitScript(() => { try { localStorage.setItem('viewer-split', '0'); localStorage.setItem('viewer-width', '560'); } catch {} });
		const page = await c.newPage();
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((k) => k > 2));
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(400);
		if (hide) { await page.keyboard.press('Control+BracketLeft'); await sleep(300); }
		const open = async () => { await waitFor(async () => !(await page.evaluate(() => document.getElementById('viewer')?.style.translate)), { timeout: 1500 }).catch(() => {}); if (!(await shown(page))) { await page.keyboard.press('Control+e'); await waitFor(() => shown(page), { timeout: 2000 }).catch(() => {}); await sleep(350); } };
		await open();
		const vb = await page.locator('#viewer').boundingBox();
		check(`${name}: the files pane is open`, Boolean(vb && vb.width > 200), JSON.stringify(vb));
		const missed = [];
		for (const fy of [0.15, 0.4, 0.65, 0.9]) for (const fx of [0.1, 0.35, 0.6, 0.85]) {
			await open();
			const x = vb.x + vb.width * fx, y = vb.y + vb.height * fy, at = await stroke(page, x, y, Math.min(200, vb.width * 0.55), -24);
			await waitFor(async () => !(await shown(page)), { timeout: 1200 }).catch(() => {}); if (await shown(page)) missed.push(`${Math.round(fx * 100)}%,${Math.round(fy * 100)}% (${at})`);
		}
		check(`${name}: a slow right sweep (2 px steps, a slight rise) closes the pane from all over it`, missed.length === 0, missed.join('; '));
		// at the top of the list, a sweep whose first steps drift down a pixel (a finger rarely moves dead level): the phone's full screen
		// takes a pull down from the top, and that used to grab the stroke as a pull down that then sprang back
		const down = [];
		for (const fx of [0.2, 0.5, 0.8]) {
			await open(); await page.evaluate(() => document.querySelectorAll('#viewer *').forEach((n) => { if (n.scrollTop) n.scrollTop = 0; }));
			await stroke(page, vb.x + vb.width * fx, vb.y + vb.height * 0.5, Math.min(200, vb.width * 0.55), 14);
			await waitFor(async () => !(await shown(page)), { timeout: 1200 }).catch(() => {}); if (await shown(page)) down.push(`${Math.round(fx * 100)}%`);
		}
		check(`${name}: a slow right sweep drifting down, with the list at the top, closes it too`, down.length === 0, down.join('; '));
		// the files list redrawn mid-sweep (a tool step lands): the touched row leaves the page and its touch events stop bubbling to the
		// viewer (Ben, 12-23: "still sometimes gets stuck on swipe"). Past 90 px it closes; a short one springs back, nothing left on it
		for (const [what, dx, closes] of [['past the close line', 200, true], ['a short way', 50, false]]) {
			await open();
			const r = await page.evaluate(async ([x, y, dx]) => {
				const t = document.elementFromPoint(x, y); if (!t) return 'nothing';
				const fire = (type, px) => { const tt = new Touch({ identifier: 6, target: t, clientX: px, clientY: y }); t.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [tt], targetTouches: type === 'touchend' ? [] : [tt], changedTouches: [tt] })); };
				fire('touchstart', x); const n = Math.round(dx / 2);
				for (let i = 1; i <= n; i++) { fire('touchmove', x + i * 2); if (i === 10) t.replaceWith(t.cloneNode(true)); await new Promise((r) => setTimeout(r, 8)); }
				fire('touchend', x + dx); return t.isConnected ? 'still on the page' : 'ok';
			}, [vb.x + vb.width * 0.5, vb.y + vb.height * 0.4, dx]);
			await sleep(600);
			const v = await page.evaluate(() => { const e = document.getElementById('viewer'); return { open: Boolean(e && !e.hidden), tr: e?.style.translate || '' }; });
			check(`${name}: the touched row redrawn mid-sweep, ${what}: ${closes ? 'it closes' : 'it springs back, nothing left'}`, r === 'ok' && v.open === !closes && !v.tr, `${r} ${JSON.stringify(v)}`);
		}
		// a lift never heard (iOS kept the touch for a system gesture), then a touch somewhere else: it springs back, nothing left
		await open();
		const held = await page.evaluate(async ([x, y]) => {
			const t = document.elementFromPoint(x, y), other = document.getElementById('top') || document.body;
			const T = (tg, px, py, id) => new Touch({ identifier: id, target: tg, clientX: px, clientY: py });
			const fire = (tg, type, touches, changed) => tg.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches, targetTouches: touches.filter((k) => k.target === tg), changedTouches: changed }));
			fire(t, 'touchstart', [T(t, x, y, 7)], [T(t, x, y, 7)]); for (let i = 1; i <= 30; i++) { fire(t, 'touchmove', [T(t, x + i * 2, y, 7)], [T(t, x + i * 2, y, 7)]); await new Promise((r) => setTimeout(r, 8)); }
			const mid = document.getElementById('viewer').style.translate;
			// a palm on the chat while the swiping finger is still down: the swipe carries on
			fire(other, 'touchstart', [T(t, x + 60, y, 7), T(other, 4, 4, 8)], [T(other, 4, 4, 8)]); await new Promise((r) => setTimeout(r, 300));
			const palm = document.getElementById('viewer').style.translate;
			fire(other, 'touchend', [T(t, x + 60, y, 7)], [T(other, 4, 4, 8)]);
			// then the swiping finger's lift is lost, and a new touch lands elsewhere with no other finger down
			fire(other, 'touchstart', [T(other, 4, 4, 9)], [T(other, 4, 4, 9)]);
			return { mid, palm };
		}, [vb.x + vb.width * 0.5, vb.y + vb.height * 0.4]);
		await sleep(500);
		const lost = await page.evaluate(() => { const e = document.getElementById('viewer'); return { open: Boolean(e && !e.hidden), tr: e?.style.translate || '' }; });
		check(`${name}: mid-sweep, a palm elsewhere while the finger is still down leaves the sweep going`, Boolean(held.mid) && held.palm === held.mid, JSON.stringify(held));
		check(`${name}: a sweep whose lift was lost, then a touch elsewhere: it springs back, nothing left`, lost.open && !lost.tr, JSON.stringify({ held, lost }));
		const x = vb.x + vb.width * 0.5, y = vb.y + vb.height * 0.5;
		for (const [what, dx, dy] of [['a vertical scroll', 6, -200], ['a steep diagonal', 120, -120], ['a shallow diagonal past the sweep angle', 40, -32], ['a leftward stroke', -160, 0]]) {
			await open(); await stroke(page, x, y, dx, dy); await sleep(500);
			check(`${name}: ${what} leaves the pane open`, await shown(page));
		}
		await c.close();
	}
} finally { await browser.close(); }
summary();
