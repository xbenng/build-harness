// Usage: node app/test/ios-sim-popout.mjs <base as the simulator sees it> <folder of test files: doc.md, long.pdf, pic.png>
// A file popped out of the viewer opens where it was, in real Mobile Safari (Ben, 2026-12-09, task board: "Pop out file view should
// keep scroll pos"; e2e-popout-place.mjs is the Chromium version). Setup as in ios-sim-convo-start.mjs (simulator on the Mac,
// safaridriver -p 4444, `ssh -N -R 3999:127.0.0.1:$PORT -L 4444:127.0.0.1:4444 $SIM_MAC`, instance started with
// ORIGINS=http://127.0.0.1:3999 RESTRICT_CWD=<folder>). The New tab button gets a real WebDriver tap (in the simulator that delivers
// touchstart/pointerdown only, as the start of a finger's tap or long press does); the new tab is a WebDriver window on the button's
// href (a script click on a target=_blank link is not a user gesture, and Safari would block it).
const [simBase, dir] = process.argv.slice(2);
const WD = 'http://127.0.0.1:4444';
const wd = async (m, path, body) => { const r = await fetch(WD + path, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value?.error) throw new Error(`${path}: ${j.value.error} ${j.value.message}`); return j.value ?? j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sid = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } } })).sessionId;
const S = `/session/${sid}`;
const js = (script, args = []) => wd('POST', `${S}/execute/sync`, { script, args });
const until = async (expr, ms = 15000) => { for (let t = 0; t < ms; t += 200) { if (await js(`return Boolean(${expr})`)) return true; await sleep(200); } return false; };
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const OPEN = "const b = document.createElement('button'); b.dataset.fp = arguments[0]; document.body.append(b); b.click(); b.remove();";
const MD_AT = "const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top; const el = [...b.querySelectorAll('.vmd p, .vmd h2')].find((e) => e.getBoundingClientRect().bottom > t + 1); return { top: Math.round(b.scrollTop), text: el && el.textContent.trim().slice(0, 24), off: el ? Math.round(el.getBoundingClientRect().top - t) : null };";
const PDF_AT = "const q = document.querySelector('#viewer .zdocwrap')._place(); return { s: Math.round(q.s * 100), page: q.page, f: Math.round(q.f * 100) };";
const PIC_AT = "const st = document.querySelector('#viewer .zpic')._state(); return { s: +st.s.toFixed(2), u: +((st.bw / 2 - st.tx) / (st.iw * st.s)).toFixed(3), v: +((st.bh / 2 - st.ty) / (st.ih * st.s)).toFixed(3) };";
const main = (await wd('GET', `${S}/window`));
// tap New tab for real, then open its href in a new window; returns to the main window afterwards via back()
async function popOut(ready) {
	const el = await wd('POST', `${S}/element`, { using: 'css selector', value: '#viewer .vtab' });
	const href = await js("return document.querySelector('#viewer .vtab').href");
	await wd('POST', `${S}/element/${Object.values(el)[0]}/click`, {});
	await sleep(300);
	const hand = await js("return localStorage.getItem('file-handoff')");
	const w = await wd('POST', `${S}/window/new`, { type: 'tab' });
	await wd('POST', `${S}/window`, { handle: w.handle });
	await wd('POST', `${S}/url`, { url: href });
	const ok = await until(ready); await sleep(1200);
	return { ok, hand: Boolean(hand), back: async () => { await wd('DELETE', `${S}/window`); await wd('POST', `${S}/window`, { handle: main }); } };
}
try {
	await wd('POST', `${S}/url`, { url: `${simBase}/#/` }); await until("document.getElementById('app')"); await sleep(1500);
	const ua = await js('return navigator.userAgent'); console.log('#', ua);
	// Markdown
	await js(OPEN, [`${dir}/doc.md`]); await until("document.querySelector('#viewer .vmd')"); await sleep(600);
	await js("const b = document.querySelector('#viewer .view-body'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); b.scrollTop = 2600;"); await sleep(400);
	let before = await js(MD_AT), p = await popOut("document.querySelector('#viewer .vmd')"), after = await js(MD_AT);
	check('Mobile Safari: Markdown popped out: the same paragraph at the top', p.ok && p.hand && before.text && after.text === before.text && Math.abs(after.off - before.off) <= 4, JSON.stringify([before, after, p.hand]));
	await p.back();
	// PDF
	await js(OPEN, [`${dir}/long.pdf`]); await until("document.querySelector('#viewer .zdocwrap') && document.querySelector('#viewer .zdocwrap')._state && document.querySelector('#viewer .zdocwrap')._state().fitW > 0", 20000); await sleep(500);
	await js("const b = document.querySelector('#viewer .zdoc'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); document.querySelector('#viewer .zdocwrap')._key({ key: '+', preventDefault() {} });"); await sleep(500);
	await js("const box = document.querySelector('#viewer .zdoc'), im = box.querySelectorAll('.zpg')[2]; box.scrollTop += im.getBoundingClientRect().top - box.getBoundingClientRect().top + im.offsetHeight * 0.4;"); await sleep(400);
	before = await js(PDF_AT); p = await popOut("document.querySelector('#viewer .zdocwrap') && document.querySelector('#viewer .zdocwrap')._state && document.querySelector('#viewer .zdocwrap')._state().fitW > 0"); after = await js(PDF_AT);
	check('Mobile Safari: PDF popped out: the same zoom, page and place in the page', p.ok && before.page === 2 && after.s === before.s && after.page === before.page && Math.abs(after.f - before.f) <= 3, JSON.stringify([before, after]));
	await p.back();
	// picture
	await js(OPEN, [`${dir}/pic.png`]); await until("document.querySelector('#viewer .zpic.ready')"); await sleep(400);
	await js("const z = document.querySelector('#viewer .zpic'); z._key({ key: '+', preventDefault() {} }); z._key({ key: '+', preventDefault() {} }); z.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, deltaY: 80, bubbles: true, cancelable: true }));"); await sleep(500);
	before = await js(PIC_AT); p = await popOut("document.querySelector('#viewer .zpic.ready')"); await sleep(300); after = await js(PIC_AT);
	check('Mobile Safari: picture popped out: the same zoom and centre', p.ok && before.s > 2 && after.s === before.s && Math.abs(after.u - before.u) < 0.02 && Math.abs(after.v - before.v) < 0.02, JSON.stringify([before, after]));
	await p.back();
} catch (e) { check('threw', false, String(e.stack || e)); }
await wd('DELETE', S).catch(() => {});
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
