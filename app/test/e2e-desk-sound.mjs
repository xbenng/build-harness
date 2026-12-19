// Sound from a desktop (lib/desktop.mjs sinks, server.mjs /audio socket, public/desktop audio client; Ben 2026-11-29) on a throwaway
// instance:   node app/test/e2e-desk-sound.mjs <base>
// The speaker button shows for build's own desktops, a tap opens the sound socket, a tone played on the desktop (ffmpeg with the
// desktop's PULSE_SINK) arrives and decodes to a loud signal, in both formats (Auto: mu-law 24 kHz; High: 16-bit 48 kHz stereo);
// the socket needs a ticket like the picture's; muting closes it. Stops the desktop it made.
import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2];
if (!BASE) { console.error('usage: e2e-desk-sound.mjs <base>'); process.exit(2); }
const SHELL = SHELL_EXE;
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = new URL(BASE).port;
const wsTry = (path) => new Promise((res) => { const req = http.request({ host: '127.0.0.1', port, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' } }); req.on('upgrade', (r, s) => { s.destroy(); res(101); }); req.on('response', (r) => { r.resume(); res(r.statusCode); }); req.on('error', () => res(0)); req.end(); });
let id = null;
const browser = await chromium.launch({ executablePath: SHELL, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
	const d = (await api('POST', '/api/desktop', { label: 'e2e sound', width: 640, height: 480 })).desktop; id = d.id;
	ok(d.audio === true, 'the desktop has sound');
	ok(await wsTry(`/api/desktop/${id}/audio`) === 403, 'the sound socket needs a ticket');
	const sink = `build-desktop-${port}-${id}`;
	const tone = (s) => new Promise((r) => spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${s}`, '-f', 'pulse', '-device', sink, 'x'], { stdio: 'ignore' }).on('exit', r));
	const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.addInitScript(() => localStorage.setItem('desk-quality', 'auto'));
	await page.goto(`${BASE}/desktop/?id=${id}`);
	await page.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 });
	ok(await page.locator('#sound').isVisible(), 'the speaker button shows');
	await page.locator('#sound').click(); await sleep(800);
	ok(await page.evaluate(() => Boolean(window.__deskSound.ws) && window.__deskSound.ctx?.state === 'running'), 'tapping it opens the sound socket and starts audio');
	await tone(1.5); await sleep(500);
	let st = await page.evaluate(() => ({ b: window.__deskSound.bytes, p: window.__deskSound.peak }));
	ok(st.b > 8000 && st.p > 0.1 && st.p < 0.16, `a tone played on the desktop arrives, decoded at the tone's level, 1/8 of full scale (Auto, mu-law: ${st.b} bytes, peak ${st.p.toFixed(2)})`);
	// High quality: 16-bit stereo
	await page.evaluate(() => { window.__deskSound.bytes = 0; window.__deskSound.peak = 0; localStorage.setItem('desk-quality', 'high'); });
	await page.locator('#sound').click(); await sleep(200); await page.locator('#sound').click(); await sleep(800);
	await tone(1.5); await sleep(500);
	st = await page.evaluate(() => ({ b: window.__deskSound.bytes, p: window.__deskSound.peak }));
	ok(st.b > 60000 && st.p > 0.1 && st.p < 0.16, `High: 16-bit 48 kHz stereo arrives (${st.b} bytes, peak ${st.p.toFixed(2)})`);
	await page.locator('#sound').click(); await sleep(400);
	ok(await page.evaluate(() => window.__deskSound.ws === null), 'muting closes the socket');
	// quick taps (on, off, on) never leave two streams; muting leaves none (review: a second parec ran on after mute)
	const parecs = () => { try { return String(execFileSync('pgrep', ['-fc', `parec -d ${sink}.monitor`])).trim() | 0; } catch { return 0; } };
	// the ticket held back 600 ms, so the three starts really overlap (without the generation check two streams ran)
	await page.route('**/ticket', async (r) => { await sleep(600); await r.continue(); });
	await page.locator('#sound').click(); await page.locator('#sound').click(); await page.locator('#sound').click(); await sleep(2500);
	await page.unroute('**/ticket');
	ok(parecs() === 1, `on/off/on: one sound stream on the server (${parecs()})`);
	await page.locator('#sound').click(); await sleep(800);
	ok(parecs() === 0, `muted: none (${parecs()})`);
	await page.screenshot({ path: '/tmp/e2e-desktop/desk-sound.png' });
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally { if (id) await api('DELETE', `/api/desktop/${id}`).catch(() => {}); await browser.close(); }
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
