// A huge desktop on a small screen (desktop/big-view.js; Ben, 2026-12-24: "The VNC page keeps reloading as I'm controlling the desktop",
// "it hangs and jitters"), on a throwaway instance with a real desktop:
//   node app/test/e2e-desk-big-view.mjs <base> <instance dir> [--off]
// A desktop is grown to 4222x3176 (the size build gave his work Mac) with a program on it that changes all the time, and opened at an
// iPad's size. The visible canvas is only as big as the screen needs, is painted at most once a frame, and its pixels (and the zoomed
// view's) are what one fresh drawing of the whole desktop gives: no seams, nothing stale. Clicks land while fitted and zoomed; a dropped
// stream keeps its picture, frees the full-size canvas and comes back; a small desktop is drawn by noVNC as before.
// --off: measure only, with big-view.js replaced by nothing (noVNC's own drawing), to compare. Stops the desktop it made.
import { chromium } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2], DIR = process.argv[3], OFF = process.argv.includes('--off');
if (!BASE || !DIR) { console.error('usage: e2e-desk-big-view.mjs <base> <instance dir> [--off]'); process.exitCode = 2; throw new Error('usage'); }
const OUT = '/tmp/e2e-desk-big-view'; mkdirSync(OUT, { recursive: true });
let fails = 0;
const ok = (c, w) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${w}`); if (!c) fails++; };
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${j.error || ''}`); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = 4222, H = 3176;
// small text and one-pixel lines everywhere, and a box that moves 80 times a second until a click stops it (the next one starts it again)
const PROG = `
import tkinter as tk
r=tk.Tk(); r.overrideredirect(True); r.geometry('${W}x${H}+0+0')
c=tk.Canvas(r,width=${W},height=${H},bg='#f4f1ea',highlightthickness=0); c.pack()
for y in range(0,${H},48):
    c.create_text(6,y,anchor='nw',text=('The quick brown fox 0123456789 '*18),font=('monospace',11),fill='#222')
    c.create_line(0,y+40,${W},y+40,fill='#36c')
for x in range(0,${W},64): c.create_line(x,0,x,${H},fill='#c63')
b=c.create_rectangle(300,300,700,520,fill='#2a7',outline='#000'); s={'i':0,'on':True}
def t():
    if s['on']:
        s['i']+=1; x=300+(s['i']*13)%3000; y=300+(s['i']*7)%2300; c.coords(b,x,y,x+400,y+220)
    r.after(12,t)
def k(e): s['on']=not s['on']
c.bind('<Button-1>',k); t(); r.mainloop()
`;
const browser = await chromium.launch({ executablePath: SHELL_EXE });
let id = null, prog = null;
try {
	const sid = (await api('POST', '/api/sessions', { cwd: path.join(DIR, 'scratch') })).id;
	id = (await api('POST', '/api/desktop', { label: 'e2e big', width: 1280, height: 800, session: sid })).desktop.id;
	const env = { ...process.env, DISPLAY: `:${id}`, XAUTHORITY: `${process.env.XDG_RUNTIME_DIR}/build-desktops-${new URL(BASE).port}/${id}.xauth` };
	const xr = (...a) => String(execFileSync('xrandr', a, { env, stdio: ['ignore', 'pipe', 'ignore'] }));
	const out = /^(\S+) connected/m.exec(xr('--query'))[1];
	const size = (w, h) => { const m = `e2e-${w}x${h}`; xr('--newmode', m, '60', w, w + 8, w + 16, w + 24, h, h + 1, h + 2, h + 3); xr('--addmode', out, m); xr('--fb', `${w}x${h}`, '--output', out, '--mode', m); };
	size(W, H);
	prog = spawn('python3', ['-c', PROG], { env, stdio: 'ignore' });
	const pointer = () => { const m = /x:(\d+) y:(\d+)/.exec(String(execFileSync('xdotool', ['getmouselocation'], { env }))); return { x: Number(m[1]), y: Number(m[2]) }; };

	const ctx = await browser.newContext({ viewport: { width: 834, height: 1194 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
	if (OFF) await ctx.route('**/desktop/big-view.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: 'export const initBigView = () => ({ attach() {}, leave() {}, view() {} });' }));
	await ctx.addInitScript(() => {
		window.CV = []; window.WS = []; window.PX = { n: 0, px: 0 };
		const ce = document.createElement; document.createElement = function (t, ...a) { const e = ce.call(this, t, ...a); if (t === 'canvas') window.CV.push(e); return e; };
		const di = CanvasRenderingContext2D.prototype.drawImage;
		window.di = di;
		CanvasRenderingContext2D.prototype.drawImage = function (...a) { if (this.canvas.isConnected) { window.PX.n++; window.PX.px += this.canvas.width * this.canvas.height; } return di.apply(this, a); };
		const Ws = window.WebSocket; window.WebSocket = new Proxy(Ws, { construct(T, a) { const w = new T(...a); if (String(a[0]).includes('/ws?')) window.WS.push(w); return w; } }); // a real WebSocket: noVNC looks at its prototype
	});
	const p = await ctx.newPage();
	p.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await p.goto(`${BASE}/desktop/?id=${id}`);
	await p.waitForFunction((w) => window.CV.some((c) => c.width === w && !c.isConnected), W, { timeout: 15000 });
	await sleep(1500);
	const shown = () => p.evaluate(() => { const c = document.querySelector('#screen > div:not(.stale) canvas'), r = c.getBoundingClientRect(), d = document.querySelector('#screen > .bigdetail'); return { w: c.width, h: c.height, l: r.left, t: r.top, cw: r.width, ch: r.height, detail: d && { w: d.width, h: d.height } }; });
	const rate = async (ms) => { await p.evaluate(() => { window.PX = { n: 0, px: 0 }; window.FR = 0; const f = () => { window.FR++; window.RF = requestAnimationFrame(f); }; f(); }); const t = Date.now(); await sleep(ms); const s = (Date.now() - t) / 1000, r = await p.evaluate(() => { cancelAnimationFrame(window.RF); return { ...window.PX, fr: window.FR }; }); return { n: r.n / s, mb: (r.px * 4) / 1e6 / s, fps: r.fr / s, per: r.n / r.fr }; };
	const a = await rate(4000);
	let v = await shown();
	console.log(`     ${OFF ? 'noVNC alone' : 'big-view'}: visible canvas ${v.w}x${v.h} (${((v.w * v.h * 4) / 1e6).toFixed(0)} MB), painted ${a.n.toFixed(0)}/s, ${a.mb.toFixed(0)} MB/s of canvas presented, page at ${a.fps.toFixed(0)} fps`);
	if (!OFF) {
		ok(Math.abs(v.w - v.cw * 2) <= 1 && v.w < W / 2, `the visible canvas is what the screen shows (${v.w}x${v.h})`);
		ok(a.n > 5 && a.per <= 1.05, `painted at most once a frame while the desktop changes (${a.per.toFixed(2)} per frame)`);

		// the canvas against one fresh drawing of the whole hidden canvas the same way; dev = the worst channel difference anywhere
		const compare = (sel) => p.evaluate(([sel, W]) => {
			const from = window.CV.filter((c) => c.width === W && !c.isConnected).at(-1), t = document.querySelector(sel), s = t.getBoundingClientRect(), b = document.querySelector('#screen > div:not(.stale) canvas').getBoundingClientRect();
			const x = document.createElement('canvas'); x.width = t.width; x.height = t.height; const g = x.getContext('2d'), k = t.width / s.width;
			g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'medium';
			if (sel.includes('div')) window.di.call(g, from, 0, 0, t.width, t.height); else window.di.call(g, from, (b.left - s.left) * k, (b.top - s.top) * k, b.width * k, b.height * k);
			const A = g.getImageData(0, 0, x.width, x.height).data, B = t.getContext('2d').getImageData(0, 0, x.width, x.height).data; let dev = 0, bad = 0, ink = 0;
			for (let i = 0; i < A.length; i++) { const d = Math.abs(A[i] - B[i]); if (d > dev) dev = d; if (d > 24) bad++; if ((i & 3) === 0 && A[i] < 120) ink++; }
			return { dev, bad: bad / A.length, ink };
		}, [sel, W]);
		const tap = async (x, y) => { await p.touchscreen.tap(x, y); await sleep(700); };
		await p.evaluate(() => { const b = document.getElementById('ctl'); if (/view only/i.test(b.textContent)) b.click(); }); await sleep(300);
		await tap(v.l + v.cw * 0.5, v.t + v.ch * 0.5);
		let at = pointer(); ok(Math.abs(at.x - W / 2) < 10 && Math.abs(at.y - H / 2) < 10, `fitted: a tap lands where it is made (${at.x},${at.y})`);
		let still = await rate(1000); for (let i = 0; i < 8 && still.n >= 3; i++) still = await rate(1000); // a loaded box takes the click late
		ok(still.n < 3, `a desktop at rest paints nothing (${still.n.toFixed(1)}/s)`);
		let c = await compare('#screen > div:not(.stale) canvas');
		ok(c.ink > 1000 && c.bad < 0.0005, `fitted: the picture is right after thousands of partial updates (worst ${c.dev}, ${(c.bad * 100).toFixed(3)}% off)`);
		await p.screenshot({ path: `${OUT}/fitted.png` });

		// pinch in: two fingers through CDP
		const cdp = await ctx.newCDPSession(p), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
		const mx = v.l + v.cw * 0.4, my = v.t + v.ch * 0.4;
		const pinch = async (g0, g1) => { await touch('touchStart', [[mx - g0, my], [mx + g0, my]]); for (let i = 1; i <= 10; i++) { const g = g0 + ((g1 - g0) * i) / 10; await touch('touchMove', [[mx - g, my], [mx + g, my]]); await sleep(20); } await touch('touchEnd', []); await sleep(400); };
		await pinch(40, 160);
		v = await shown(); ok(v.detail && v.detail.w * v.detail.h <= 6_010_000, `zoomed: the part in view has its own canvas (${v.detail?.w}x${v.detail?.h})`);
		c = await compare('#screen > .bigdetail'); ok(c.ink > 1000 && c.bad < 0.0005, `zoomed: every pixel in view is the desktop's (worst ${c.dev}, ${(c.bad * 100).toFixed(3)}% off)`);
		const px = 500, py = 600, want = { x: ((px - v.l) * W) / v.cw, y: ((py - v.t) * H) / v.ch };
		await tap(px, py); at = pointer(); ok(Math.abs(at.x - want.x) < 6 && Math.abs(at.y - want.y) < 6, `zoomed: a tap lands on the pixel under it (${at.x},${at.y} vs ${want.x.toFixed()},${want.y.toFixed()})`);
		await sleep(2500); const z = await rate(1500); ok(z.per <= 2.05, `zoomed and changing: at most the two canvases a frame (${z.per.toFixed(2)})`);
		await tap(px, py); c = await compare('#screen > .bigdetail'); ok(c.bad < 0.0005, `zoomed: right after partial updates too (worst ${c.dev}, ${(c.bad * 100).toFixed(3)}% off)`);
		await p.screenshot({ path: `${OUT}/zoomed.png` });

		// the view changes height while zoomed (a keyboard opens): the fitted size under the zoom stays the screen's, not zoomed twice
		const base = () => p.evaluate(() => { const c = document.querySelector('#screen > div:not(.stale) canvas'); return parseFloat(c.style.width); });
		await p.setViewportSize({ width: 834, height: 900 }); await sleep(600);
		ok(Math.abs(await base() - 834) < 2, `resized while zoomed: the picture is not zoomed twice (${await base()} px wide unzoomed)`);
		c = await compare('#screen > .bigdetail'); ok(c.ink > 1000 && c.bad < 0.0005, `and the zoomed view is right at the new size (worst ${c.dev})`);
		await p.setViewportSize({ width: 834, height: 1194 }); await sleep(600);

		// the stream drops: its picture stays up, the full-size canvas goes at once, the new stream takes over at the same zoom
		const drop = await p.evaluate(async (W) => { const full = window.CV.filter((c) => c.width === W); const gone = new Promise((r) => { const o = new MutationObserver(() => { const s = document.querySelector('#screen > .stale canvas'); if (s) { o.disconnect(); r({ stale: s.width, full: full.filter((c) => c.width === W).length }); } }); o.observe(document.getElementById('screen'), { childList: true, subtree: true, attributes: true }); setTimeout(() => r(null), 5000); }); window.WS.at(-1).close(); return gone; }, W);
		ok(drop && drop.stale > 1000 && drop.full === 0, `a dropped stream keeps its picture and frees the full-size canvas (${JSON.stringify(drop)})`);
		await p.waitForFunction(() => !document.querySelector('#screen > .stale') && document.querySelector('#screen > .bigdetail'), null, { timeout: 15000 }); await sleep(800);
		c = await compare('#screen > .bigdetail'); ok(c.ink > 1000 && c.bad < 0.0005, `the new stream shows the same zoomed view (worst ${c.dev})`);
		await p.evaluate(() => document.getElementById('zoomchip').click()); await sleep(400);
		v = await shown(); ok(!v.detail && v.w < W / 2, `zoom off: the second canvas is gone (${JSON.stringify(v)})`);
		c = await compare('#screen > div:not(.stale) canvas'); ok(c.bad < 0.0005, `and the fitted picture is right (worst ${c.dev})`);

		size(1280, 800); await p.waitForFunction(() => document.querySelector('#screen > div:not(.stale) canvas')?.width === 1280, null, { timeout: 8000 }); await sleep(500);
		const same = await p.evaluate(() => { const t = document.querySelector('#screen > div:not(.stale) canvas'), f = window.CV.filter((c) => c.width === 1280 && !c.isConnected).at(-1); const A = t.getContext('2d').getImageData(0, 0, 1280, 800).data, B = f.getContext('2d').getImageData(0, 0, 1280, 800).data; return A.length === B.length && A.every((x, i) => x === B[i]); });
		ok(same, 'shrunk to 1280x800: noVNC draws it 1:1 as before');
	}
	await ctx.close();
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally { prog?.kill(); if (id) await api('DELETE', `/api/desktop/${id}`).catch(() => {}); await browser.close(); }
console.log(fails ? `${fails} failed` : 'all ok');
process.exitCode = fails ? 1 : 0;
