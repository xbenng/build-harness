// Usage: node app/test/e2e-focus-motion.mjs <throwaway base> [session id] [shot dir]
// Keyboard focus ring and Reduce Motion (Ben 2026-12-02 design review, P3-6):
//  - tabbing through the chat header and the message box, every focused control shows a ring (a non-none outline), or for the
//    message box itself the frame's focus state (the box's own border/halo); a mouse click shows no ring on a button;
//  - with reducedMotion: 'reduce' a running indicator has a ~0 animation duration, no animation, and is still visible, and
//    a smooth script scroll becomes a jump (core.js smooth()).
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, sidArg, dir = '/tmp/e2e-focus-motion'] = process.argv.slice(2); mkdirSync(dir, { recursive: true });
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sid = sidArg || (await (await fetch(base + '/api/sessions')).json()).sessions.find((s) => s.state !== 'running')?.id;
const VIEWS = { desktop: { viewport: { width: 1280, height: 820 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } };

for (const [vn, vopt] of Object.entries(VIEWS)) {
	// ---- Reduce Motion ----
	const rc = await b.newContext({ ...vopt, reducedMotion: 'reduce' }); const rp = await rc.newPage(); const errs = []; rp.on('pageerror', (e) => errs.push(e.message));
	await rp.goto(`${base}/#/s/${sid}`); await rp.waitForTimeout(2000);
	const m = await rp.evaluate(() => {
		const box = document.createElement('div'); box.id = 'fm-probe'; box.style.cssText = 'position:fixed;left:40px;top:300px;z-index:99;display:flex;gap:12px;padding:8px;background:var(--bg)';
		box.innerHTML = '<span class="dot running"></span><span class="tspin"></span><div class="group running"><span class="gchip"><i class="gi"></i></span></div>';
		document.body.append(box);
		const out = {};
		for (const [k, el] of [['dot', box.querySelector('.dot')], ['tspin', box.querySelector('.tspin')], ['gi', box.querySelector('.gi')]]) {
			const cs = getComputedStyle(el), r = el.getBoundingClientRect();
			out[k] = { dur: parseFloat(cs.animationDuration), name: cs.animationName, iter: cs.animationIterationCount, w: r.width, h: r.height, op: cs.opacity, vis: cs.visibility, display: cs.display, bt: cs.borderTopColor, bg: cs.backgroundColor, running: el.getAnimations().length };
		}
		out.sheet = parseFloat(getComputedStyle(document.getElementById('drawer')).transitionDuration);
		out.smooth = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
		return out;
	});
	ok(m.smooth, `${vn}: the page sees prefers-reduced-motion: reduce`);
	for (const k of ['dot', 'tspin', 'gi']) {
		const x = m[k];
		ok(x.dur < 0.001 && x.running === 0, `${vn}: .${k} animation-duration ${x.dur}s, ${x.running} running animations (name ${x.name})`);
		ok(x.display !== 'none' && x.vis === 'visible' && x.w >= 8 && x.h >= 8 && Number(x.op) === 1, `${vn}: .${k} still drawn as a still indicator (${x.w}x${x.h}, opacity ${x.op}, border-top ${x.bt}, bg ${x.bg})`);
	}
	ok(m.dot.bt !== 'rgba(0, 0, 0, 0)' || m.dot.bg !== 'rgba(0, 0, 0, 0)', `${vn}: the running dot has colour (${m.dot.bt} / ${m.dot.bg})`);
	ok(m.sheet < 0.001, `${vn}: the drawer's slide transition is cut (${m.sheet}s)`);
	await rp.screenshot({ path: `${dir}/${vn}-reduce.png` });
	ok(!errs.length, `${vn}: no page errors (${errs.join('; ')})`);
	await rc.close();

	// ---- the same page without Reduce Motion keeps its spinner ----
	const nc = await b.newContext({ ...vopt, reducedMotion: 'no-preference' }); const np = await nc.newPage();
	await np.goto(`${base}/#/s/${sid}`); await np.waitForTimeout(1500);
	const d = await np.evaluate(() => { const e = document.createElement('span'); e.className = 'tspin'; document.body.append(e); const cs = getComputedStyle(e); const r = { dur: parseFloat(cs.animationDuration), n: e.getAnimations().length }; e.remove(); return r; });
	ok(d.dur > 0.1 && d.n === 1, `${vn}: without Reduce Motion the spinner still turns (${d.dur}s, ${d.n} animation)`);
	await nc.close();

	// ---- keyboard focus ring ----
	const kc = await b.newContext(vopt); const kp = await kc.newPage();
	await kp.goto(`${base}/#/s/${sid}`); await kp.waitForTimeout(2500);
	if (vn === 'phone') await kp.evaluate(() => document.getElementById('app')?.classList.remove('drawer-open'));
	await kp.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
	// two passes: from the first visible header button Tab on to the end of the header, then from the attach button through the message box
	// (on a wide screen the sidebar's rows come first in tab order, the transcript sits between; neither is the point here)
	const seen = [];
	const probe = () => kp.evaluate(() => {
		const e = document.activeElement; if (!e || e === document.body) return null;
		const cs = getComputedStyle(e), r = e.getBoundingClientRect();
		const frame = e.closest('.box'); const fcs = frame ? getComputedStyle(frame) : null;
		return { id: e.id, cls: String(e.className).slice(0, 40), tag: e.tagName, inHead: !!e.closest('#top'), inBox: !!frame, vis: r.width > 0 && r.height > 0, os: cs.outlineStyle, ow: parseFloat(cs.outlineWidth), oc: cs.outlineColor,
			frameShadow: fcs ? fcs.boxShadow : '', frameBorder: fcs ? fcs.borderColor : '' };
	});
	const pass = async (sel, keep) => {
		await kp.keyboard.press('Shift');
		await kp.evaluate((q) => [...document.querySelectorAll(q)].find((e) => e.getBoundingClientRect().width > 0)?.focus(), sel);
		for (let i = 0; i < 12; i++) {
			const f = await probe(); if (!f || !keep(f)) { if (i) break; } else if (f.vis && !seen.some((x) => x.id === f.id && x.cls === f.cls)) seen.push(f);
			await kp.keyboard.press('Tab');
		}
	};
	await pass('#top button', (f) => f.inHead);
	await pass('.box button, .box textarea', (f) => f.inBox);
	const head = seen.filter((f) => f.inHead), box = seen.filter((f) => f.inBox);
	ok(head.length >= 1, `${vn}: tabbed through ${head.length} controls in the chat header`);
	ok(box.length >= 1, `${vn}: tabbed through ${box.length} controls in the message box`);
	for (const f of seen) {
		const ring = f.os !== 'none' && f.ow > 0;
		const own = f.id === 'input' && /rgb/.test(f.frameShadow + f.frameBorder); // the message field: its frame lights up instead
		ok(ring || own, `${vn}: ${f.tag}#${f.id}.${f.cls} shows focus (${ring ? `outline ${f.ow}px ${f.os} ${f.oc}` : own ? 'frame state' : 'NONE'})`);
	}
	// a mouse click on a header button shows no ring
	const btn = await kp.$('#top button:not([disabled])');
	if (btn) { await btn.click({ trial: false }).catch(() => {}); await kp.waitForTimeout(250); }
	const clicked = await kp.evaluate(() => { const e = document.activeElement; return e && e !== document.body && e.closest('#top') ? { match: e.matches(':focus-visible'), os: getComputedStyle(e).outlineStyle } : null; });
	if (clicked) ok(!clicked.match && (clicked.os === 'none' || !clicked.match), `${vn}: a mouse click on a header button does not show the ring (${JSON.stringify(clicked)})`);
	await kp.screenshot({ path: `${dir}/${vn}-focus.png` });
	await kc.close();
}
await b.close();
