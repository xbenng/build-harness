// Usage: node app/test/ios-sim-compaction.mjs <base as the simulator sees it> <instance base from here>
// "Auto-compact at" in real Mobile Safari (task board 2026-12-13; js/compaction.js): the iPhone Simulator on the Mac, driven by safaridriver.
// Setup as in ios-sim-convo-start.mjs (safaridriver -p 4444 on the Mac; start the instance with ORIGINS=http://127.0.0.1:3999, then
//   ssh -N -R 3999:127.0.0.1:$PORT -L 4444:127.0.0.1:4444 $SIM_MAC &
// and: node app/test/ios-sim-compaction.mjs http://127.0.0.1:3999 "$BASE"). One real turn (the instance's model) so the header has a context
// figure; then the header ring, the chat sheet's row and picker (a chip, a size of his own), and App Settings' one default. Shots /tmp/ios-compact-*.png.
// safaridriver's taps deliver only touchstart in the simulator, so clicks are el.click() from a script (see the memory note).
import { writeFileSync } from 'node:fs';
const [simBase, base] = process.argv.slice(2);
const WD = 'http://127.0.0.1:4444';
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const wd = async (m, p, body) => { const r = await fetch(WD + p, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value?.error) throw new Error(`${p}: ${j.value.error} ${j.value.message}`); return j.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (m, p, body) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: simBase }, body: body && JSON.stringify(body) }).then((r) => r.json());

const cwd = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch')?.path;
const id = (await api('POST', '/api/sessions', { cwd })).id;
await api('POST', `/api/sessions/${id}/messages`, { text: 'Automated test. Reply with exactly: ok' });
for (let i = 0; i < 90; i++) { await sleep(2000); const st = (await api('GET', `/api/sessions/${id}`)).status; if (st?.context?.threshold && st.state !== 'running') break; }

const sess = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } } });
const S = `/session/${sess.sessionId}`;
const js = (script, args = []) => wd('POST', `${S}/execute/sync`, { script, args });
const shot = async (name) => { const b64 = await wd('GET', `${S}/screenshot`); writeFileSync(`/tmp/ios-compact-${name}.png`, Buffer.from(b64, 'base64')); };
const waitFor = async (sel, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js('return !!document.querySelector(arguments[0])', [sel])) return true; await sleep(300); } return false; };
try {
	await wd('POST', `${S}/url`, { url: `${simBase}/#/s/${id}` });
	check('the chat opens', await waitFor('#sub .s2'));
	await sleep(1500);
	const ring = await js(`const r = document.querySelector('#sub .ctx'); return r && { label: r.getAttribute('aria-label'), cls: r.className, w: r.getBoundingClientRect().width };`);
	check('the header ring shows the share of the auto-compact point (a worker chat: 400k, or the model\'s own window when smaller)', ring && /before auto-compact \(\d+%\)/.test(ring.label) && /h-calm/.test(ring.cls) && ring.w > 8, JSON.stringify(ring));
	await shot('header');
	await js(`document.getElementById('titlebox').click()`);
	check('the chat sheet has the row', await waitFor('#compact-row'));
	await js(`document.getElementById('compact-row').scrollIntoView({ block: 'center' }); document.getElementById('compact-row').click()`);
	check('it opens to the picker', await waitFor('.cpick-chips .btn-chip'));
	await sleep(400); await shot('picker');
	const chips = await js(`return [...document.querySelectorAll('.cpick-chips .btn-chip')].map((b) => ({ t: b.textContent, h: Math.round(b.getBoundingClientRect().height), on: b.classList.contains('on') }))`);
	check('chips: Off … Auto and Default (on), 44 px tall', chips.map((c) => c.t).join(',') === 'Off,100k,200k,400k,600k,800k,Auto (~967k),Default · 400k' && chips.at(-1).on && chips.every((c) => c.h >= 44), JSON.stringify(chips));
	await js(`document.querySelector('.cpick-chips .btn-chip[data-v="200000"]').click()`); await sleep(1200);
	let st = (await api('GET', `/api/sessions/${id}`)).status;
	check('a chip saves it for the chat', st.compact?.at === 200_000 && st.compact.value === 200_000, JSON.stringify(st.compact));
	const state = await js(`return document.querySelector('#compact-row .mstate').textContent`);
	check('the row says 200k (from the next turn while the process runs)', /^200k( · from the next turn)?$/.test(state), state);
	// a size of his own, typed with the iOS keyboard's decimal pad (set by script: safaridriver cannot type into the simulator reliably)
	await js(`const i = document.querySelector('.cpick-in'); i.focus(); i.value = '250k'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.cpick-own .btn').click();`); await sleep(1200);
	st = (await api('GET', `/api/sessions/${id}`)).status;
	check('250k of his own', st.compact?.at === 250_000, JSON.stringify(st.compact));
	await shot('picker-after');
	await js(`document.querySelector('.cpick-chips .btn-chip[data-v="default"]').click()`); await sleep(1200);
	st = (await api('GET', `/api/sessions/${id}`)).status;
	check('Default goes back to the kind\'s', st.compact?.at === null && st.compact.value === 400_000, JSON.stringify(st.compact));
	// App Settings
	await js(`document.querySelector('.sheet-close')?.click()`); await sleep(500);
	await js(`document.getElementById('menu')?.click()`); await sleep(600);
	await js(`document.getElementById('open-settings').click()`);
	check('App Settings has the one default', await waitFor('.cpick-one .btn-chip'));
	await js(`const g = document.querySelector('.sgroup[data-g="chats"]'); if (g) g.open = true; document.querySelector('[data-s="compact"]').scrollIntoView({ block: 'start' })`); await sleep(600);
	await shot('settings');
	const on = await js(`return [...document.querySelectorAll('.cpick-one .btn-chip.on')].map((b) => b.textContent).join(',') + '/' + document.querySelectorAll('.cpick-kind').length`);
	check('one default, 400k, no kinds', on === '400k/0', on);
	const overflow = await js(`return document.documentElement.scrollWidth > window.innerWidth + 1`);
	check('nothing wider than the screen', !overflow);
} finally { await wd('DELETE', S).catch(() => {}); }
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : 0;
