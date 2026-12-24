// The wake-up clock (js/wake-marks.js) in real Mobile Safari: the iPhone Simulator on the Mac, driven by safaridriver (setup as in
// ios-sim-sections.mjs / ios-sim-convo-start.mjs):
//   eval "$(app/test/instance.sh start ORIGINS=http://127.0.0.1:3996)"
//   ssh -N -R 3996:127.0.0.1:${BASE##*:} -L 4448:127.0.0.1:4444 $SIM_MAC &
//   node app/test/ios-sim-wake-marks.mjs http://127.0.0.1:3996 "$BASE" "$D" [webdriver, default http://127.0.0.1:4448]
// Checks: a chat's wake-up shows its clock and "2h" on its row; a shut section counts it; the open chat's header shows the clock;
// the row menu (contextmenu, as the hold's twin) has Wake-up, whose sheet shows the message; Cancel asks, cancels it on the server, and
// the feed takes the clock off the row live; a wake-up set through the API appears without a reload. Screenshots: /tmp/ios-sim-wake-*.png
// safaridriver's taps deliver only touchstart in the simulator, so clicks are el.click().
import { mkdirSync, writeFileSync } from 'node:fs';
const [simBase, base, D, WD = 'http://127.0.0.1:4448'] = process.argv.slice(2);
if (!simBase || !base || !D) { console.error('usage: ios-sim-wake-marks.mjs <sim base> <base> <instance dir> [webdriver]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0; const check = (n, ok, x = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${x ? ` (${x})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wd = async (m, p, b) => { const r = await fetch(WD + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); const j = await r.json(); if (j.value?.error) throw new Error(`${p}: ${j.value.error} ${j.value.message || ''}`); return 'value' in j ? j.value : j; };
const api = (m, p, b) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: simBase }, body: b && JSON.stringify(b) }).then((r) => r.json());
const A = `${D}/ios-wk`; mkdirSync(A, { recursive: true });
const mk = async () => (await api('POST', '/api/sessions', { cwd: A, account: 'personal' })).status.id;
const C = [await mk(), await mk(), await mk()];
await api('PATCH', `/api/sessions/${C[0]}`, { title: 'Waits for a deploy' }); await api('PATCH', `/api/sessions/${C[1]}`, { title: 'Filed and waiting' }); await api('PATCH', `/api/sessions/${C[2]}`, { title: 'Nothing waiting' });
const SEC = (await api('POST', '/api/sections', { name: `Later ${process.pid % 1000}`, hue: 3 })).section.id;
await api('PATCH', `/api/sessions/${C[1]}`, { section: SEC });
const W0 = await api('POST', `/api/sessions/${C[0]}/wakes`, { message: 'Check the deploy is live and say which commit.', when: { in_s: 7200 } });
await api('POST', `/api/sessions/${C[1]}/wakes`, { message: 'Look at the overnight job.', when: { unit: 'some-job.service', in_s: 3 * 3600 } });
const sess = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } } });
const sid = sess.sessionId;
const js = (script, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script, args });
const shot = async (n) => { const b64 = await wd('GET', `/session/${sid}/screenshot`); writeFileSync(`/tmp/ios-sim-wake-${n}.png`, Buffer.from(b64, 'base64')); };
const until = async (script, ms = 6000) => { const t = Date.now(); for (;;) { const v = await js(script); if (v || Date.now() - t > ms) return v; await sleep(150); } };
try {
	await wd('POST', `/session/${sid}/url`, { url: simBase + '/' });
	await js(`localStorage.setItem("sectFold", JSON.stringify({ "${SEC}": false })); localStorage.setItem("prefetch","0"); return 1;`);
	await wd('POST', `/session/${sid}/url`, { url: `${simBase}/#/s/${C[0]}` });
	check('Safari: the chat opens', await until(`return document.getElementById("title")?.textContent === "Waits for a deploy"`, 15000));
	const hd = await until('const t = document.getElementById("twake"); return t && !t.hidden ? t.getAttribute("aria-label") : null');
	check('the header shows the clock after the title', /wake-up waiting, next in 2 h/.test(hd || ''), hd);
	await shot('header');
	await js('document.getElementById("menu").click(); return 1;'); await sleep(700);
	const row = await until(`const b = document.querySelector('.srow[data-id="${C[0]}"] .wakebit'); return b ? { text: b.textContent, label: b.getAttribute('aria-label') } : null`);
	check('the row shows the clock and "2h"', row?.text === '2h', JSON.stringify(row));
	check('the plain chat has none', await js(`return !document.querySelector('.srow[data-id="${C[2]}"] .wakebit')`));
	await js(`const b = document.querySelector('.secthead[data-section="${SEC}"]'); if (b.getAttribute('aria-expanded') === 'true') b.click(); return 1;`); await sleep(500); // shut it (a tap)
	const head = await js(`const s = document.querySelector('.secthead[data-section="${SEC}"] .stn.wake'); return s ? { shown: !s.hidden, n: s.lastChild.textContent } : null`);
	check('the shut section counts its chat with a wake-up', head?.shown && head.n === '1', JSON.stringify(head));
	const h = await js(`return [...document.querySelectorAll('#sessions .srow')].map((r) => Math.round(r.getBoundingClientRect().height))`);
	check('every row the same height', new Set(h).size === 1, JSON.stringify(h));
	await shot('sidebar');
	// the row menu (the hold's twin, as safaridriver cannot hold) → Wake-up → the sheet
	await js(`document.querySelector('.srow[data-id="${C[0]}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return 1;`);
	const item = await until(`return [...document.querySelectorAll('#sheet .rowmenu .opt, #sheet [role=option]')].some((o) => /Wake-up/.test(o.textContent))`, 4000);
	check('the row menu has Wake-up', item, await js('return document.getElementById("sheet").innerText.slice(0, 200)'));
	await js(`[...document.querySelectorAll('#sheet .rowmenu .opt, #sheet [role=option]')].find((o) => /Wake-up/.test(o.textContent)).click(); return 1;`);
	const sh = await until('const c = document.querySelector("#sheet .wakecard"); return c ? c.innerText : null', 4000);
	check('its sheet: when, the kind and the message', /Wakes .*in 2 h/.test(sh || '') && /Time · in 2 h/.test(sh) && /Check the deploy is live/.test(sh), JSON.stringify(sh));
	await sleep(800); check('no stray null in the sheet', !/\bnull\b/.test(await js('return document.getElementById("sheet").innerText')));
	await shot('sheet');
	await js('document.querySelector("#sheet .wc-cancel").click(); return 1;');
	check('Cancel asks first', await until('return Boolean(document.getElementById("confirm"))', 3000));
	await shot('confirm');
	await js('document.getElementById("confirm-ok").click(); return 1;');
	await sleep(600);
	const gone = (await api('GET', `/api/sessions/${C[0]}/wakes`)).wakes.find((w) => w.id === W0.id);
	check('it is cancelled on the server', gone?.state === 'cancelled', gone?.state);
	check('the feed takes the clock off the row', await until(`return !document.querySelector('.srow[data-id="${C[0]}"] .wakebit')`, 6000));
	// live: one set through the API (as wake_me would) shows up without a reload
	await api('POST', `/api/sessions/${C[2]}/wakes`, { message: 'Back in ten.', when: { in_s: 600 } });
	const live = await until(`const b = document.querySelector('.srow[data-id="${C[2]}"] .wakebit'); return b ? b.textContent : null`, 6000);
	check('a new wake-up appears live', live === '10m', live);
	await shot('live');
} catch (e) { failed++; console.log('FAIL exception', e.message); }
finally { await wd('DELETE', `/session/${sid}`).catch(() => {}); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
