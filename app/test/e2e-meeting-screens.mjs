// Meeting mode: shared screens become screenshots, and meetings keep running in other chats (Ben, 2026-11-18). Throwaway instance,
// no audio. A canvas stands in for a shared screen (meetingDebug.addScreen with canvas.captureStream()): a first shot, a new
// "slide" gives another, an unchanged picture none, the camera one now; two screens at once. Then switching to another chat
// keeps the panel (and its screen) running in the background, the pill offers to go back, and ending it elsewhere drops it.
// Usage: node app/test/e2e-meeting-screens.mjs <base>   (shots ${process.env.SHOTS || '/tmp'}/e2e-meeting-screens-*.png)
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-meeting-screens.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const api = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json();
const pj = await api('GET', '/api/projects');
const cwd = pj.projects.find((p) => p.name === 'Scratch')?.path;
const { id } = await api('POST', '/api/sessions', { cwd });
const { id: other } = await api('POST', '/api/sessions', { cwd });
await api('PATCH', `/api/sessions/${id}`, { meeting: true, title: 'Standup meeting' });
await api('PATCH', `/api/sessions/${other}`, { title: 'Other chat' });
const browser = await chromium.launch({ executablePath: SHELL_EXE,
	args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--auto-accept-this-tab-capture', '--auto-select-desktop-capture-source=Entire screen'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(`${base}/#/s/${id}`);
await page.waitForSelector('#meeting iframe');
await page.waitForTimeout(1500);
const fr = () => page.frames().find((f) => f.url().includes('/meeting/'));
const shots = async () => fr().evaluate(() => document.querySelectorAll('.ln.screen').length);
await fr().evaluate(() => window.meetingDebug.onEvent({ t: 'snap' }));
await page.waitForTimeout(800);
check('a snap with no screens shared does nothing (no error)', (await shots()) === 0 && (await fr().evaluate(() => document.querySelectorAll('.err').length)) === 0);
// a fake screen: a canvas whose stream we can repaint
await fr().evaluate(() => {
	const mk = (name) => { const c = document.createElement('canvas'); c.width = 960; c.height = 540; const g = c.getContext('2d'); const draw = (txt, bg) => { g.fillStyle = bg; g.fillRect(0, 0, 960, 540); g.fillStyle = '#fff'; g.font = 'bold 80px sans-serif'; g.fillText(txt, 60, 280); }; draw(name + ' slide 1', '#203060'); const st = c.captureStream(5); setInterval(() => { g.fillRect(0, 0, 1, 1); }, 200); return { st, draw }; };
	window.fake1 = mk('A'); window.fake2 = mk('B');
	window.meetingDebug.addScreen(window.fake1.st.getVideoTracks()[0], 'Screen 1');
});
await page.waitForTimeout(4500);
check('first screenshot of a new share', (await shots()) === 1, `${await shots()}`);
await page.waitForTimeout(4500);
check('no shot while the picture is unchanged', (await shots()) === 1, `${await shots()}`);
await fr().evaluate(() => window.fake1.draw('A slide 2', '#602030'));
await page.waitForTimeout(14000); // past the 12 s gap, and two still ticks
check('a new slide gives a new screenshot', (await shots()) === 2, `${await shots()}`);
await fr().evaluate(() => window.meetingDebug.addScreen(window.fake2.st.getVideoTracks()[0], 'Screen 2'));
await page.waitForTimeout(4000);
check('a second screen at the same time', (await shots()) === 3 && (await fr().evaluate(() => document.querySelectorAll('.schip').length)) === 2);
// the side pane at its narrowest (300 px) with two screens: the header still fits, title readable
await page.setViewportSize({ width: 1150, height: 900 }); await page.waitForTimeout(600);
const fit = await fr().evaluate(() => { const hd = document.querySelector('.hd'), off = document.getElementById('off').getBoundingClientRect(), t = document.querySelector('.ttl').getBoundingClientRect(); return { w: innerWidth, fits: hd.scrollWidth <= hd.clientWidth + 1 && off.right <= innerWidth + 0.5, ttl: Math.round(t.width) }; });
check('narrowest side pane with screens: header fits, title shows', fit.w <= 320 && fit.fits && fit.ttl >= 30, JSON.stringify(fit));
await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(600);
await fr().click('#snap');
await page.waitForTimeout(2500);
check('the camera takes one of every screen now', (await shots()) === 5, `${await shots()}`);
const beforeSnap = await shots();
await fr().evaluate(() => window.meetingDebug.onEvent({ t: 'snap' }));
await page.waitForTimeout(2500);
check('a snap event (Meeting.snap) shoots every screen', (await shots()) === beforeSnap + 2, `${await shots()} vs ${beforeSnap}`);
const img = await fr().evaluate(() => { const i = document.querySelector('.ln.screen img.shot'); return i && i.complete && i.naturalWidth; });
check('the screenshot shows in the transcript', img === 960, String(img));
// a video playing (every frame differs) never settles: no stream of shots
await fr().evaluate(() => { const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); setInterval(() => { for (let i = 0; i < 40; i++) { g.fillStyle = `hsl(${Math.random() * 360} 80% 50%)`; g.fillRect(Math.random() * 320, Math.random() * 180, 80, 60); } }, 100); window.vid = window.meetingDebug.addScreen(c.captureStream(10).getVideoTracks()[0], 'Video'); });
await page.waitForTimeout(16000);
const vshots = await fr().evaluate(() => window.vid.shots);
check('a playing video gives only its first shot', vshots === 1, String(vshots));
await fr().evaluate(() => window.vid.track.stop());
await page.waitForTimeout(500);
// the real Screen button (the browser's own picker, auto-accepted here)
await fr().click('#scr');
await page.waitForTimeout(4000);
const real = await fr().evaluate(() => window.meetingDebug.SCR.map((x) => x.label));
// the auto-accepted Entire screen share carries sound here, so with no call audio on it becomes the Call source (2026-12-02,
// e2e-meeting-call-share.mjs has the details); a picker that gives no sound leaves a plain "Screen 3"
const realCall = await fr().evaluate(() => window.meetingDebug.SRC.tab.on);
check('the Screen button shares a screen (browser picker): with sound it is the Call, else a free number', real.length === 3 && (realCall ? real.at(-1) === 'Call' : real.at(-1) === 'Screen 3'), JSON.stringify({ real, realCall }));
if (realCall) { await fr().click('#tab'); await page.waitForTimeout(800); check('Call off again stops that share', (await fr().evaluate(() => window.meetingDebug.SCR.length)) === 2 && !(await fr().evaluate(() => window.meetingDebug.SRC.tab.on))); }
else if (real.length === 3) await fr().evaluate(() => { const x = window.meetingDebug.SCR.at(-1); x.track.stop(); });
await page.waitForTimeout(500);
const after = await shots();
// the mic, on, keeps listening from another chat too
await fr().click('#mic');
await page.waitForTimeout(2500);
check('mic on', await fr().evaluate(() => window.meetingDebug.SRC.mic.on === true));
const tx = (await (await fetch(`${base}/api/meeting/${id}/events`, { signal: AbortSignal.timeout(1500) }).catch(() => null))?.text?.().catch(() => '')) || '';
const brief = await api('GET', `/api/sessions`); void brief; void tx;
await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/e2e-meeting-screens-side.png` });

// switching chats: the meeting keeps running in the background
await page.evaluate((o) => { location.hash = '#/s/' + o; }, other);
await page.waitForTimeout(2500);
const bg = await page.evaluate((m) => { const f = document.querySelector(`#meeting iframe[data-id="${m}"]`); return f && { bg: f.classList.contains('bg'), screens: f.contentWindow.meetingDebug.SCR.length }; }, id);
check('other chat open: the meeting panel stays, in the background', bg?.bg === true && bg.screens === 2, JSON.stringify(bg));
check('…and its mic is still listening', await page.evaluate((m) => { const w = document.querySelector(`#meeting iframe[data-id="${m}"]`).contentWindow; return w.meetingDebug.SRC.mic.on && w.meetingDebug.SRC.mic.stream.getAudioTracks()[0].readyState === 'live'; }, id));
check('pill shows it listening', await page.locator('#meetpill.away.rec').count() === 1);
check('pill offers to go back to the meeting', (await page.locator('#meetpill.away').isVisible()) && (await page.locator('#meetpill .ml').innerText()).includes('Standup'));
await fr().evaluate(() => window.fake1.draw('A slide 3', '#206030'));
await page.waitForTimeout(14000);
check('screens are still watched from another chat', (await shots()) === after + 1, `${await shots()} vs ${after}`);
await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/e2e-meeting-screens-away.png` });
await page.click('#meetpill.away');
await page.waitForTimeout(1500);
check('pill opens the meeting chat, same panel', page.url().includes(id) && (await page.evaluate((m) => !document.querySelector(`#meeting iframe[data-id="${m}"]`).classList.contains('bg') && document.querySelector(`#meeting iframe[data-id="${m}"]`).contentWindow.meetingDebug.SCR.length, id)) === 2);
// hidden + switching keeps it too
await fr().click('#hide');
await page.evaluate((o) => { location.hash = '#/s/' + o; }, other);
await page.waitForTimeout(1500);
await page.evaluate((m) => { location.hash = '#/s/' + m; }, id);
await page.waitForTimeout(1500);
check('hidden, switched away and back: still hidden, still watching', (await page.locator('#meetpill.off').count()) === 1 && (await page.evaluate((m) => document.querySelector(`#meeting iframe[data-id="${m}"]`)?.contentWindow.meetingDebug.SCR.length, id)) === 2);
// two windows on one meeting: starting the mic in the second stops the first (no double transcript)
const p2 = await ctx.newPage();
await p2.goto(`${base}/#/s/${id}`);
await p2.waitForSelector('#meeting iframe'); await p2.waitForTimeout(1500);
const f2 = p2.frames().find((f) => f.url().includes('/meeting/'));
await f2.click('#mic');
await f2.waitForFunction(() => window.meetingDebug.SRC.mic.on === true, null, { timeout: 10_000 }).catch(() => {});
await page.waitForTimeout(500);
const firstNow = await page.evaluate((m) => { const w = document.querySelector(`#meeting iframe[data-id="${m}"]`).contentWindow; return { mic: w.meetingDebug.SRC.mic.on, screens: w.meetingDebug.SCR.length, said: w.document.getElementById('log').innerText.includes('moved to another window') }; }, id);
// (headless Chromium only runs one tab's audio graph at a time, on master too, so the second tab's own detector is not checked here)
check('a second window taking over stops the first one, and says so', firstNow.mic === false && firstNow.screens === 0 && firstNow.said, JSON.stringify(firstNow));
check('…and the second window was the one starting', await f2.evaluate(() => Boolean(window.meetingDebug.SRC.mic.stream || window.meetingDebug.SRC.mic.on || document.getElementById('mic').classList.contains('busy'))));
await p2.close();
// the meeting ended from elsewhere while another chat is open: its panel goes
await page.evaluate((o) => { location.hash = '#/s/' + o; }, other);
await page.waitForTimeout(1000);
await api('PATCH', `/api/sessions/${id}`, { meeting: false });
await page.waitForTimeout(10_000);
check('ended elsewhere: the background panel is dropped', (await page.locator('#meeting iframe').count()) === 0 && !(await page.locator('#meetpill.away').count()));
await browser.close();
for (const x of [id, other]) await fetch(`${base}/api/sessions/${x}`, { method: 'DELETE' }).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
