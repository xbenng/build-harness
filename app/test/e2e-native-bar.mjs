// Usage: node app/test/e2e-native-bar.mjs <throwaway base> <its scratch dir> [shot dir]
// The iPhone app's conversation bar (nativeBar() in js/convo.js, a stand-in for the app's message handler) drawn like the browser's
// framed bar (Ben, 2026-11-18: "the mobile should look more like the desktop"): mic button that mutes, the five-bar wave by state,
// the same status words, "Muted · …" in every state while muted. Shots of each state, plus the browser bar for comparison.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, scratch, shots = '/tmp/e2e-native-bar'] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ctx = await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
await ctx.addInitScript(() => { window.__posts = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__posts.push(m) } } }; });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(`${base}/#/s/${id}`); await p.waitForTimeout(1500);
const push = (o) => p.evaluate((o) => window.buildNative.state(o), o);
const look = () => p.evaluate(() => {
	const bar = document.querySelector('#convo .nbar'), t = bar?.querySelector('.ntalk');
	return bar && { cls: bar.className, label: bar.querySelector('.nlabel')?.textContent, wave: bar.querySelectorAll('.nwave i').length, pressed: t?.getAttribute('aria-pressed'),
		aria: t?.getAttribute('aria-label'), micoff: Boolean(t?.querySelector('path[d^="M15.5"]')), h: Math.round(bar.getBoundingClientRect().height), stop: Boolean(bar.querySelector('.nstop')) };
});
const shot = (name) => p.locator('#convo').screenshot({ path: `${shots}/${name}.png` });
const base0 = { route: '', phase: 'on', id, title: 'Test chat', muted: false, canStop: false };

// conversation mode on here, the app not talking yet
await api('PATCH', `/api/sessions/${id}`, { convo: true }); await p.reload(); await p.waitForTimeout(1500);
let s = await look(); ok(s && /\boff\b/.test(s.cls) && s.label === 'Tap the mic to talk' && s.wave === 0, `off: "${s?.label}", no wave`);
await shot('off');
await p.locator('#convo .ntalk').tap(); await p.waitForTimeout(150);
ok((await p.evaluate(() => window.__posts.at(-1))).t === 'convo', 'off: tapping the mic starts the conversation');

const cases = [
	['loading', { look: 'loading', text: 'Getting ready…' }, 'Getting ready…', 0],
	['listening', { look: 'listening', text: 'Listening…' }, 'Listening · tap to mute', 5],
	['listening-jobs', { look: 'listening', text: 'Listening… · 2 background jobs running' }, 'Listening · tap to mute · 2 background jobs running', 5],
	['hearing', { look: 'hearing', text: 'Listening…' }, 'Listening…', 5],
	['thinking', { look: 'thinking', text: 'Thinking…', canStop: true }, 'Thinking…', 5],
	['working', { look: 'thinking', text: 'Working… (Bash)', canStop: true }, 'Working… (Bash)', 5],
	['speaking', { look: 'speaking', text: 'Speaking… you can talk over me', canStop: true }, 'Speaking… you can talk over me', 5],
	['muted', { look: 'muted', text: 'Microphone paused', muted: true }, 'Muted · tap to unmute', 5],
	['muted-thinking', { look: 'thinking', text: 'Thinking…', muted: true, canStop: true }, 'Muted · Thinking…', 5],
	['muted-working', { look: 'thinking', text: 'Working… (Read)', muted: true, canStop: true }, 'Muted · Working… (Read)', 5],
	['muted-speaking', { look: 'speaking', text: 'Speaking… you can talk over me', muted: true, canStop: true }, 'Muted · Speaking…', 5],
	// the app's output route after the first part (2026-12-05: AirPods in their case made the app silent and deaf, unseen)
	['route-listening', { look: 'listening', text: 'Listening…', route: 'AirPods' }, 'Listening · AirPods · tap to mute', 5],
	['route-thinking', { look: 'thinking', text: 'Thinking…', canStop: true, route: 'Speaker' }, 'Thinking… · Speaker', 5],
	['route-muted', { look: 'muted', text: 'Microphone paused', muted: true, route: 'AirPods' }, 'Muted · AirPods · tap to unmute', 5],
];
for (const [name, st, label, wave] of cases) {
	await push({ ...base0, ...st }); await p.waitForTimeout(350);
	s = await look();
	const mute = Boolean(st.muted);
	ok(s.label === label && s.wave === wave && s.pressed === String(mute) && s.micoff === mute && s.h >= 54 && s.stop === Boolean(st.canStop),
		`${name}: "${s.label}", wave ${s.wave}, ${mute ? 'struck-out mic' : 'mic'}, ${s.h}px${s.stop ? ', Stop' : ''}`);
	await shot(name);
}
// a tap on the mic mutes, a tap on the words too
await push({ ...base0, look: 'listening', text: 'Listening…' });
await p.locator('#convo .ntalk').tap(); await p.waitForTimeout(150);
let last = await p.evaluate(() => window.__posts.at(-1)); ok(last.t === 'mute' && last.on === true, 'listening: tapping the mic asks the app to mute');
await push({ ...base0, look: 'muted', text: 'Microphone paused', muted: true });
await p.locator('#convo .ntext').tap(); await p.waitForTimeout(150);
last = await p.evaluate(() => window.__posts.at(-1)); ok(last.t === 'mute' && last.on === false, 'muted: tapping the words asks to unmute');
ok((await look()).aria === 'Unmute the microphone', 'muted: the button says Unmute');

// wave moves (CSS animation) while listening; still when muted and listening
await push({ ...base0, look: 'listening', text: 'Listening…' }); await p.waitForTimeout(200);
const tf = () => p.evaluate(() => getComputedStyle(document.querySelector('#convo .nwave i')).transform);
const a1 = await tf(); await p.waitForTimeout(700); const a2 = await tf();
ok(a1 !== a2, 'listening: the bars sway');
await push({ ...base0, look: 'muted', text: 'Microphone paused', muted: true }); await p.waitForTimeout(200);
const m1 = await tf(); await p.waitForTimeout(700); ok(m1 === await tf(), 'muted while listening: the bars keep still');

// a redraw that changes nothing keeps the same bar, so the wave's animation runs on (review: status arrives ~1/s while Claude works)
await push({ ...base0, look: 'thinking', text: 'Thinking…', canStop: true }); await p.waitForTimeout(200);
await p.evaluate(() => { window.__w = document.querySelector('#convo .nwave i'); });
await push({ ...base0, look: 'thinking', text: 'Thinking…', canStop: true });
await p.waitForTimeout(200); // buildNative.state() redraws through syncConvo(S.status), the same path a status uses
ok(await p.evaluate(() => document.querySelector('#convo .nwave i') === window.__w), 'an unchanged redraw keeps the same wave');
await push({ ...base0, look: 'speaking', text: 'Speaking…', canStop: true }); await p.waitForTimeout(200);
ok(await p.evaluate(() => document.querySelector('#convo .nwave i') !== window.__w), 'a new state redraws');

// in another chat: "· in <title>" and Open
const { id: other } = await api('POST', '/api/sessions', { cwd: scratch });
await p.goto(`${base}/#/s/${other}`); await p.waitForTimeout(1500);
await push({ ...base0, look: 'thinking', text: 'Thinking…', muted: true }); await p.waitForTimeout(300);
const where = await p.evaluate(() => document.querySelector('#convo .ntext')?.textContent);
ok(/^Muted · Thinking… · in Test chat/.test(where || '') && await p.locator('#convo .pill-btn', { hasText: 'Open' }).count() === 1, `elsewhere: "${where}" with Open`);
await push({ ...base0, look: 'listening', text: 'Listening… · 1 background job running', canStop: true }); await p.waitForTimeout(300);
const w2 = await p.evaluate(() => { const t = document.querySelector('#convo .ntext'); return { text: t.textContent, full: t.scrollWidth <= t.clientWidth + 1, wave: document.querySelectorAll('#convo .nwave').length }; });
ok(w2.text === 'Listening · in Test chat' && w2.full && w2.wave === 0, `elsewhere at phone width, with Open, Stop and ✕: "${w2.text}" fits, no wave`);
await shot('elsewhere-stop');
await shot('elsewhere');
ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await b.close();
await api('PATCH', `/api/sessions/${id}`, { convo: false }).catch(() => {});
console.log('shots in', shots);
