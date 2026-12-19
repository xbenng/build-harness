// Usage: node app/test/e2e-mics.mjs <throwaway base> <its scratch dir> [shot dir]
// Which microphones are connected (lib/mics.mjs; Ben, 2026-11-18: "for conversation mode and meeting mode, show which mics are
// connected. The mic may be the phone ... the web client should also be able to share its mic at the same time as the phone").
// A stand-in for the iPhone app's audio engine (a conversation stream with the app's URLSession User-Agent) and a stand-in phone
// meeting panel (POST /api/mics with an iPhone Safari User-Agent), against a real chat page in headless Chromium with a fake mic.
// Checks: the browser's conversation bar says the phone is listening and offers to join; joining keeps both streams (the phone's
// stream sees both, with the browser's mute); the meeting panel lists the phone's mic, its Mic button badges it, turning this
// window's Mic on lists both on the server; off and gone are taken back; the iPhone app's own bar (stand-in message handler) names
// the browser and reports the app's mute. No Claude turn, no voice-svc needed.
import { chromium } from 'playwright';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, scratch, shots = '/tmp/e2e-mics'] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const exe = SHELL_EXE;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const APP_UA = 'Build%20Voice/1 CFNetwork/1568.100.1 Darwin/24.0.0';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const api = (m, path, body, ua) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base, ...(ua && { 'user-agent': ua }) }, body: body && JSON.stringify(body) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a conversation stream as the app (or another browser) holds it; keeps the last status event's mics
function stream(id, ua, client = '') {
	const s = { mics: null, events: 0 };
	s.req = http.get(`${base}/api/voice/events?session=${id}${client ? '&client=' + client : ''}`, { headers: { 'user-agent': ua, origin: base } }, (res) => {
		let buf = '';
		res.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); const m = /^data: (.*)$/m.exec(line); if (!m) continue; const ev = JSON.parse(m[1]); s.events++; if (ev.t === 'status' && ev.mics) s.mics = ev.mics; } });
	});
	s.req.on('error', () => {});
	s.close = () => s.req.destroy();
	return s;
}
const until = async (fn, t = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < t) { if (await fn()) return true; await sleep(150); } return false; };

const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { convo: true, meeting: true });
const app = stream(id, APP_UA);
ok(await until(() => app.mics?.length === 1 && app.mics[0].device === 'iPhone app'), `the app's stream is listed as "iPhone app" (${JSON.stringify(app.mics)})`);

const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 1400, height: 900 }, userAgent: MAC_UA });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(`${base}/#/s/${id}`);
const bar = () => p.frameLocator('#convo iframe');
await p.waitForSelector('#convo iframe');
const barText = () => bar().locator('#status').textContent({ timeout: 5000 });
ok(await until(async () => /Tap the mic to join · iPhone app listening/.test(await barText())), `the browser's bar offers to join the phone ("${await barText()}")`);
ok(await p.evaluate(() => document.getElementById('tconvo')?.title || ''), 'the header mark exists');
ok(/listening: iPhone app/.test(await p.evaluate(() => document.getElementById('tconvo')?.title || '')), `the header mark's title lists the phone ("${await p.evaluate(() => document.getElementById('tconvo')?.title)}")`);
await p.locator('#convo').screenshot({ path: `${shots}/bar-join.png` });

// join: this browser's mic on as well
await bar().locator('#talk').click();
ok(await until(async () => (await bar().locator('body').getAttribute('data-state')) === 'listening', 20000), 'the browser starts listening');
ok(await until(() => app.mics?.length === 2), `the phone's stream sees both mics (${JSON.stringify(app.mics?.map((m) => m.device))})`);
ok(app.mics?.[1]?.device === 'Chrome on Mac', 'the browser is named from its User-Agent');
ok(await until(async () => (await bar().locator('#mics').isVisible()) && /\+ iPhone app/.test(await bar().locator('#mics').textContent())), `the bar shows "+ iPhone app" while listening ("${await bar().locator('#mics').textContent()}")`);
ok(/^Listening · tap to mute/.test(await barText()), `its own status is unchanged ("${await barText()}")`);
await p.locator('#convo').screenshot({ path: `${shots}/bar-both.png` });
// the browser's mute reaches the phone's list
await bar().locator('#talk').click();
ok(await until(() => app.mics?.find((m) => m.device === 'Chrome on Mac')?.muted === true), 'the browser\'s mute is listed');
await bar().locator('#talk').click();
ok(await until(() => app.mics?.find((m) => m.device === 'Chrome on Mac')?.muted === false), 'and its unmute');
// the phone stops: the browser keeps going alone
app.close();
ok(await until(async () => !(await bar().locator('#mics').isVisible())), 'the phone gone: the "+" chip goes');
ok(await until(async () => (await bar().locator('body').getAttribute('data-state')) === 'listening'), 'the browser still listens');

// ---- meeting mode: the phone's panel reports its mic ----
const panel = () => p.frameLocator('#meeting iframe');
await p.waitForSelector('#meeting iframe');
await sleep(1500);
const phone = await api('POST', '/api/mics', { session: id, kind: 'meeting', client: 'phone1', mic: true }, PHONE_UA);
ok(phone.mics?.some((m) => m.kind === 'meeting' && m.device === 'Safari on iPhone' && m.mic), 'the phone panel\'s mic is listed');
const pstate = () => panel().locator('#state').textContent();
ok(await until(async () => /Not listening here · mic on Safari on iPhone/.test(await pstate())), `the panel says the phone listens ("${await pstate()}")`);
ok(await panel().locator('#micn').textContent() === '1' && await panel().locator('#micn').isVisible(), 'the Mic button carries a badge for the other device');
ok(await panel().locator('#mics').isVisible() && /Safari on iPhone/.test(await panel().locator('#mics').textContent()), 'the mics row lists the phone (side pane)');
await p.locator('#meeting').screenshot({ path: `${shots}/meeting-phone.png` });
await panel().locator('#mic').click();
ok(await until(async () => /^Listening: mic · also mic on Safari on iPhone/.test(await pstate()), 20000), `this window joins ("${await pstate()}")`);
const both = await api('POST', '/api/mics', { session: id, kind: 'meeting', client: 'phone1', mic: true }, PHONE_UA);
ok(both.mics.filter((m) => m.kind === 'meeting').map((m) => m.device).join() === 'Safari on iPhone,Chrome on Mac', `the server lists both meeting mics (${both.mics.filter((m) => m.kind === 'meeting').map((m) => m.device)})`);
ok(/This window/.test(await panel().locator('#mics').textContent()), `the row shows this window too ("${await panel().locator('#mics').textContent()}")`);
await p.locator('#meeting').screenshot({ path: `${shots}/meeting-both.png` });
await panel().locator('#mic').click();
ok(await until(async () => { const r = await api('POST', '/api/mics', { session: id, kind: 'meeting', client: 'phone1', mic: true }, PHONE_UA); return r.mics.filter((m) => m.kind === 'meeting').length === 1; }), 'this window\'s Mic off is taken back on the server');
await api('POST', '/api/mics', { session: id, kind: 'meeting', client: 'phone1', mic: false }, PHONE_UA);
ok(await until(async () => !(await panel().locator('#mics').isVisible()) && /^Not listening$/.test(await pstate())), `the phone off: the row goes ("${await pstate()}")`);
ok(!(await panel().locator('#micn').isVisible()), 'and the badge');
await ctx.close();

// ---- the iPhone app's own bar (stand-in message handler): names the browser, reports the app's mute ----
const app2 = stream(id, APP_UA);
const mac = stream(id, MAC_UA, 'macweb1');
const nctx = await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: PHONE_UA.replace('Version/18.0 ', '') + ' BuildApp/1' });
await nctx.addInitScript(() => { window.__posts = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__posts.push(m) } } }; });
const n = await nctx.newPage(); n.on('pageerror', (e) => errs.push(e.message));
await n.goto(`${base}/#/s/${id}`); await n.waitForTimeout(1500);
const nlabel = () => n.evaluate(() => document.querySelector('#convo .nbar .nlabel')?.textContent || '');
ok(await until(async () => /Tap the mic to join · Chrome on Mac listening/.test(await nlabel())), `off: the app's bar offers to join the browser ("${await nlabel()}")`);
await n.evaluate((id) => window.buildNative.state({ phase: 'on', id, title: 'Test', look: 'listening', text: 'Listening…', muted: false }), id);
const nmics = () => n.evaluate(() => document.querySelector('#convo .nbar .nmics')?.textContent || '');
ok(await until(async () => (await nmics()) === '+ Mac'), `on: "+ Mac" beside the status, short on a phone ("${await nmics()}")`);
ok(/Also listening: Chrome on Mac/.test(await n.evaluate(() => document.querySelector('#convo .nbar .nmics')?.title || '')), 'its title has the full name');
await n.locator('#convo').screenshot({ path: `${shots}/native-both.png` });
await n.evaluate((id) => window.buildNative.state({ phase: 'on', id, muted: true }), id);
ok(await until(() => mac.mics?.find((m) => m.device === 'iPhone app')?.muted === true, 8000), 'the app\'s mute reaches the other devices');
mac.close();
ok(await until(async () => (await nmics()) === ''), 'the browser gone: the chip goes');
app2.close();
await nctx.close(); await b.close();
await api('PATCH', `/api/sessions/${id}`, { convo: false, meeting: false }); // leave no meeting mark in the list for the next test
ok(errs.length === 0, `no page errors (${errs.join(' | ')})`);
console.log(`shots in ${shots}`);
