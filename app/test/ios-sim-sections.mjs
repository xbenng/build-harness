// Custom sidebar sections in real Mobile Safari: the iPhone Simulator on the Mac, driven by safaridriver (setup as in
// ios-sim-convo-start.mjs: RemoteAutomationEnabled, safaridriver -p 4444 on the Mac; from the maintainer's server a tunnel that makes the throwaway
// instance the simulator's 127.0.0.1:<port>, the instance started with ORIGINS=http://127.0.0.1:<port>):
//   eval "$(app/test/instance.sh start ORIGINS=http://127.0.0.1:3997)"
//   ssh -N -R 3997:127.0.0.1:${BASE##*:} -L 4447:127.0.0.1:4444 $SIM_MAC &
//   node app/test/ios-sim-sections.mjs http://127.0.0.1:3997 "$BASE" "$D" [webdriver, default http://127.0.0.1:4447]
// Checks: the headers render in Safari, a tap folds and unfolds one (and the fold survives a reload), the Move to section sheet lists the
// sections and files the open chat. safaridriver's taps deliver only touchstart in the simulator, so clicks are el.click() (see the
// convo script). Screenshots: /tmp/ios-sim-sections-*.png
import { mkdirSync, writeFileSync } from 'node:fs';
const [simBase, base, D, WD = 'http://127.0.0.1:4447'] = process.argv.slice(2);
if (!simBase || !base || !D) { console.error('usage: ios-sim-sections.mjs <sim base> <base> <instance dir> [webdriver]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0; const check = (n, ok, x = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${x ? ` (${x})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wd = async (m, p, b) => { const r = await fetch(WD + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); const j = await r.json(); if (j.value?.error) throw new Error(`${p}: ${j.value.error} ${j.value.message}`); return j.value; };
const api = (m, p, b) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: simBase }, body: b && JSON.stringify(b) }).then((r) => r.json());
const A = `${D}/ios-sx`; mkdirSync(A, { recursive: true });
const mk = async () => (await api('POST', '/api/sessions', { cwd: A, account: 'personal' })).status.id;
const C = [await mk(), await mk(), await mk()];
const IDEAS = (await api('POST', '/api/sections', { name: 'Ideas', hue: 8, icon: 'bubble' })).section.id, ERR = (await api('POST', '/api/sections', { name: 'Errands', hue: 1 })).section.id;
await api('PATCH', `/api/sessions/${C[0]}`, { section: IDEAS }); await api('PATCH', `/api/sessions/${C[1]}`, { section: IDEAS });
const sess = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } } });
const sid = sess.sessionId;
const js = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args });
const shot = async (n) => { const b64 = await wd('GET', `/session/${sid}/screenshot`); writeFileSync(`/tmp/ios-sim-sections-${n}.png`, Buffer.from(b64, 'base64')); };
const until = async (script, ms = 6000) => { const t = Date.now(); for (;;) { const v = await js(script); if (v || Date.now() - t > ms) return v; await sleep(150); } };
try {
	await js('localStorage.removeItem("sectFold"); localStorage.setItem("prefetch","0"); return 1;').catch(() => {});
	await wd('POST', `/session/${sid}/url`, { url: simBase + '/' });
	check('Safari: the section headers render', await until('return document.querySelectorAll("#sessions .secthead").length >= 2', 15000));
	await js('if (!document.querySelector(".drawer-open")) document.getElementById("menu").click(); return 1;'); await sleep(700);
	const st = await js(`const h = [...document.querySelectorAll('#sessions .secthead')].map((x) => x.dataset.section); const r = (id) => document.querySelector('#sessions .sectrun[data-id="' + id + '"]')?.dataset.section || null; return { h, a: r(arguments[0]), b: r(arguments[1]), hh: document.querySelector('.secthead').getBoundingClientRect().height };`, [C[0], C[1]]);
	check('Safari: in order, the filed chats under Ideas', st.h[0] === IDEAS && st.h[1] === ERR && st.a === IDEAS && st.b === IDEAS, JSON.stringify(st));
	check('Safari: headers are 34 px on touch (A Bar)', Math.round(st.hh) === 34, String(st.hh));
	await shot('1-open');
	await js(`document.querySelector('.secthead[data-section="${IDEAS}"]').click(); return 1;`); await sleep(700);
	check('Safari: a tap folds it (count shown)', await js(`const h = document.querySelector('.secthead[data-section="${IDEAS}"]'); return h.getAttribute('aria-expanded') === 'false' && h.querySelector('.sc-n').textContent === '2' && !document.querySelector('.sectrun[data-section="${IDEAS}"]:not(.fold-leaving)');`));
	await shot('2-folded');
	await wd('POST', `/session/${sid}/refresh`, {}); await until('return document.querySelectorAll("#sessions .secthead").length >= 2', 15000);
	check('Safari: still folded after a reload', await js(`return document.querySelector('.secthead[data-section="${IDEAS}"]').getAttribute('aria-expanded') === 'false';`));
	await js(`document.querySelector('.secthead[data-section="${IDEAS}"]').click(); return 1;`); await sleep(500);
	// open a chat, then its settings sheet's Move to section
	await wd('POST', `/session/${sid}/url`, { url: simBase + `/#/s/${C[2]}` }); await sleep(1500);
	await js('document.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyM", key: "m", ctrlKey: true, bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyM", key: "m", ctrlKey: true, bubbles: true })); return 1;');
	const hasBtn = await until('return [...document.querySelectorAll("#sheet button")].some((b) => /^File it in one of your sidebar sections/.test(b.title));', 5000);
	check('Safari: the chat settings sheet has Move to section', hasBtn);
	await shot('3-settings');
	if (hasBtn) {
		await js('[...document.querySelectorAll("#sheet button")].find((b) => /^File it in one of your sidebar sections/.test(b.title)).click(); return 1;');
		await until('return document.querySelectorAll("#sheet .optc").length > 0', 4000); await sleep(400); await shot('4-move-list');
		await js('[...document.querySelectorAll("#sheet .optc")].find((o) => o.querySelector("b")?.textContent === "Errands").click(); return 1;');
		let ok = false; for (let i = 0; i < 30 && !ok; i++) { await sleep(200); ok = (await api('GET', '/api/sessions?scope=main&limit=400')).sessions.find((s) => s.id === C[2])?.section === ERR; }
		check('Safari: picking Errands files the open chat', ok);
		await sleep(600); await js('if (!document.querySelector(".drawer-open")) document.getElementById("menu").click(); return 1;'); await sleep(700); await shot('5-filed');
	}
	check('Safari: no script errors on the page', await js('return !document.querySelector(".fatal, #fatal:not([hidden])");'));
} catch (e) { failed++; console.log('FAIL threw', e.message); }
finally { await wd('DELETE', `/session/${sid}`).catch(() => {}); }
console.log(failed ? `${failed} failed` : 'all ok'); process.exitCode = failed ? 1 : 0;
