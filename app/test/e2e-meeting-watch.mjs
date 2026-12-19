// Meeting watcher cards (lib/meeting-watch.mjs), end to end on a throwaway instance: lines are posted as text, the REAL watcher
// model call (Haiku) raises a card in the panel, ✎ puts its message in the message box, Ask sends it as a message (one cheap
// Claude turn on the instance's model), ✕ dismisses one, a hidden panel badges the Meeting pill, a phone's strip grows for a card,
// End & summarize carries an ignored card as a loose end; a shared (canvas) screen: a card from the slide naming its screenshot,
// and speech pointing at a new slide makes the watcher ask the panel for a fresh shot.
// Usage: node app/test/e2e-meeting-watch.mjs <base of an instance started with MEETING_SNAP_FRESH_MS=3000>   (screenshots in /tmp/e2e-meeting-watch-*.png)
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-meeting-watch.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json().catch(() => ({})); };
const line = (id, who, text) => api('POST', `/api/meeting/${id}/line`, { who, text });
const projects = await api('GET', '/api/projects').catch(() => null);
const cwd = process.env.TEST_CWD || projects?.projects?.find((p) => p.name === 'Scratch')?.path;
const newMeeting = async () => { const { id } = await api('POST', '/api/sessions', cwd ? { cwd } : {}); await api('PATCH', `/api/sessions/${id}`, { meeting: true }); return id; };

const browser = await chromium.launch({ executablePath: SHELL_EXE });

// --- desktop: side pane
const id = await newMeeting();
const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await desk.goto(`${base}/#/s/${id}`);
await desk.waitForSelector('#meeting iframe');
const frame = desk.frameLocator('#meeting iframe');
await frame.locator('#log').waitFor();
await desk.waitForTimeout(800);
for (const [who, text] of [['Jeff', 'Morning all, can everyone hear me?'], ['Me', 'Yep, loud and clear.'], ['Jeff', 'The insertion fixtures are being assembled now.'],
	['Jeff', 'Ben, when will the debug board firmware be ready? We need it before the twelfth.'], ['Ann', 'Also the supplier says lead time is six weeks now, not four.']]) await line(id, who, text);
// five lines = REACT_LINES: the watcher looks at once; the model takes ~2-3 s
await frame.locator('#cards .card').first().waitFor({ timeout: 30_000 }).catch(() => {});
await desk.waitForTimeout(500);
const n = await frame.locator('#cards .card').count();
check('watcher showed one card in the side pane (sparse: one at a time)', n === 1, `${n} shown`);
const texts = await frame.locator('#cards .card .ctext').allInnerTexts();
console.log('     shown:', JSON.stringify(texts), ' held:', JSON.stringify(await frame.locator('#held .card .ctext').allInnerTexts()));
check('the shown card is the question put to Ben (firmware)', texts.some((t) => /firmware/i.test(t)));
check('no check/ask card shows by itself', (await frame.locator('#cards .card.check, #cards .card.ask').count()) === 0);
await desk.screenshot({ path: '/tmp/e2e-meeting-watch-desk.png' });

// ✎: the card's message goes into the message box, the card goes away
const fw = frame.locator('#cards .card', { hasText: /firmware/i }).first();
const before = await frame.locator('.card').count();
await fw.locator('.cedit').click();
await desk.waitForTimeout(300);
const box = await desk.inputValue('#input');
check('✎ puts the card message in the message box', /^\[Meeting watcher card\]/.test(box) && /firmware/i.test(box), box.slice(0, 100));
check('… and the card leaves', (await frame.locator('.card').count()) === before - 1);
await desk.fill('#input', '');

// Ask: a message in the chat. Raise another by talking more.
for (const [who, text] of [['Ann', 'Ben, can you send me the updated BOM by Friday?'], ['Jeff', 'And who owns the test plan, is that you Ben?'], ['Ann', 'Okay.'], ['Jeff', 'Right.'], ['Ann', 'Moving on.']]) await line(id, who, text);
await frame.locator('#cards .card', { hasText: /BOM|test plan/i }).first().waitFor({ timeout: 40_000 }).catch(() => {});
const askCard = frame.locator('#cards .card', { hasText: /BOM|test plan/i }).first();
const askText = await askCard.locator('.ctext').innerText().catch(() => '');
check('a second batch raised a new card (BOM / test plan)', Boolean(askText), askText);
const users0 = await desk.locator('#log .user').count();
await askCard.locator('.cask').click().catch(() => {});
await desk.waitForFunction((n0) => document.querySelectorAll('#log .user').length > n0, users0, { timeout: 20_000 }).catch(() => {});
const lastUser = await desk.locator('#log .user').last().innerText().catch(() => '');
check('Ask sent it as a message in the chat', (await desk.locator('#log .user').count()) > users0, lastUser.slice(0, 100));
check('… in the fixed watcher wording', /^\[Meeting watcher card\]/.test(lastUser.trim()), lastUser.slice(0, 60));
check('… without the transcript reminder showing', !/system-reminder|Meeting mode is ON/.test(lastUser));

// the Ideas tray: held cards behind the bulb, and Suggest one pulls a fresh idea
{
	const heldN = await frame.locator('#held .card').count();
	const badge = await frame.locator('#ideasn').evaluate((b) => (b.hidden ? 0 : Number(b.textContent)));
	check('the Ideas badge counts the held cards', badge === heldN, `badge ${badge}, held ${heldN}`);
	check('the tray starts closed', await frame.locator('#tray').isHidden());
	await frame.locator('#ideas').click();
	check('the bulb opens the tray', await frame.locator('#tray').isVisible());
	await desk.screenshot({ path: '/tmp/e2e-meeting-watch-tray.png' });
	const shown0 = await frame.locator('#cards .card').count();
	await frame.locator('#suggest').click();
	await desk.waitForFunction(() => { const d = document.querySelector('#meeting iframe').contentDocument; return !d.getElementById('suggest').disabled; }, null, { timeout: 30_000 }).catch(() => {});
	const note = await frame.locator('#traynote').innerText();
	const pulled = await frame.locator('#cards .card').count();
	console.log('     suggest:', JSON.stringify(await frame.locator('#cards .card .ctext').first().innerText().catch(() => note)));
	const got = !/Nothing new|Could not/.test(note);
	check('Suggest one put up a fresh card (or said there was nothing new)', (got && pulled === 1) || /Nothing new/.test(note), `shown ${pulled}, note "${note}"`);
	if (got) check('… closed the tray', await frame.locator('#tray').isHidden());
	if (got && shown0) check('… and the card shown before moved into the tray', (await frame.locator('#held .card').count()) === heldN + 1, `held ${await frame.locator('#held .card').count()}`);
	await desk.screenshot({ path: '/tmp/e2e-meeting-watch-suggest.png' });
}

// ✕ dismisses for good (also on reload)
let left = await frame.locator('.card').count();
if (left) {
	const t = await frame.locator('.card .ctext').first().innerText();
	await frame.locator('.card .cx').first().click();
	await desk.waitForTimeout(400);
	await desk.reload(); await desk.waitForSelector('#meeting iframe'); await desk.frameLocator('#meeting iframe').locator('#log').waitFor({ state: 'attached' }); await desk.waitForTimeout(1500);
	const after = await desk.frameLocator('#meeting iframe').locator('.card .ctext').allInnerTexts();
	check('✕ dismissed card stays gone after a reload', !after.includes(t));
} else console.log('     (no card left to dismiss)');

// hidden panel: a card shows as a count on the Meeting pill
await desk.frameLocator('#meeting iframe').locator('#hide').click();
await desk.waitForTimeout(300);
await desk.evaluate(() => document.querySelector('#meeting iframe').contentWindow.meetingDebug.showCard({ id: 900, at: Date.now(), kind: 'asked', text: 'Jeff asked you about the lead time', line: null, quote: null, state: 'open' }));
await desk.waitForTimeout(200);
const pillN = await desk.evaluate(() => { const p = document.getElementById('meetpill'); return p.classList.contains('cards') && p.classList.contains('off') ? p.dataset.n : ''; });
check('hidden panel: the pill shows the card count', Number(pillN) >= 1, pillN);
await desk.screenshot({ path: '/tmp/e2e-meeting-watch-pill.png' });
await desk.close();

// --- phone: the strip grows for a card
const id2 = await newMeeting();
const ph = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ph.goto(`${base}/#/s/${id2}`);
await ph.waitForSelector('#meeting iframe');
await ph.frameLocator('#meeting iframe').locator('#log').waitFor({ state: 'attached' }); await ph.waitForTimeout(800);
const h0 = (await ph.locator('#meeting iframe').boundingBox()).height;
await ph.evaluate(() => document.querySelector('#meeting iframe').contentWindow.meetingDebug.showCard({ id: 901, at: Date.now(), kind: 'asked', text: 'Jeff asked when the fixtures will be ready', line: null, quote: null, state: 'open' }));
await ph.waitForTimeout(400);
const fr1 = await ph.locator('#meeting iframe').boundingBox(), h1 = fr1.height;
check('phone strip grows for a card', h0 < 60 && h1 > 95, `${h0} -> ${h1}`);
const cardBox = await ph.frameLocator('#meeting iframe').locator('.card').boundingBox();
check('… and the card fits inside it', cardBox && cardBox.y + cardBox.height <= fr1.y + h1 + 1, `${JSON.stringify(cardBox)} in ${JSON.stringify(fr1)}`);
await ph.screenshot({ path: '/tmp/e2e-meeting-watch-phone.png' });
// a held idea: the strip does not grow; the bulb's badge counts it; tapping the bulb makes the panel tall with the tray open
await ph.evaluate(() => document.querySelector('#meeting iframe').contentWindow.meetingDebug.showCard({ id: 902, at: Date.now(), kind: 'ask', text: 'Ask who owns the test plan', line: null, quote: null, state: 'open', held: true }));
await ph.waitForTimeout(400);
check('phone: a held idea does not grow the strip', Math.abs((await ph.locator('#meeting iframe').boundingBox()).height - h1) < 2);
check('phone: the bulb badge counts it', (await ph.frameLocator('#meeting iframe').locator('#ideasn').innerText()) === '1');
await ph.frameLocator('#meeting iframe').locator('#ideas').tap();
await ph.waitForTimeout(500);
const tall = (await ph.locator('#meeting iframe').boundingBox()).height;
check('phone: the bulb grows the panel and shows the tray', tall > 300 && await ph.frameLocator('#meeting iframe').locator('#held .card', { hasText: 'test plan' }).isVisible(), `${tall}px`);
await ph.screenshot({ path: '/tmp/e2e-meeting-watch-phone-tray.png' });
await ph.close();

// --- shared screens: the watcher sees the slide; pointing at a new slide makes it ask the panel for a fresh shot (meeting.snap).
// Start the instance with MEETING_SNAP_FRESH_MS=3000 for the second part.
const id3 = await newMeeting();
const sc = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await sc.goto(`${base}/#/s/${id3}`);
await sc.waitForSelector('#meeting iframe');
const scf = () => sc.frames().find((f) => f.url().includes('/meeting/'));
await sc.frameLocator('#meeting iframe').locator('#log').waitFor({ state: 'attached' }); await sc.waitForTimeout(800);
await scf().evaluate(() => {
	const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); window.slideCtx = g;
	window.slide = (lines, bg) => { g.fillStyle = bg; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.font = 'bold 64px sans-serif'; lines.forEach((t, i) => g.fillText(t, 70, 160 + i * 110)); };
	window.slide(['Q3 Fixture Plan', 'Debug board firmware: Dec 15', 'Supplier lead time: 6 weeks'], '#1d2a44');
	const st = c.captureStream(5); setInterval(() => { g.fillRect(0, 0, 1, 1); }, 200);
	window.meetingDebug.addScreen(st.getVideoTracks()[0], 'Screen 1');
});
const shots = () => sc.evaluate(() => document.querySelector('#meeting iframe').contentDocument.querySelectorAll('.ln.screen').length);
await sc.waitForFunction(() => document.querySelector('#meeting iframe').contentDocument.querySelectorAll('.ln.screen').length > 0, null, { timeout: 15_000 }).catch(() => {});
check('the shared screen gave a first screenshot line', (await shots()) >= 1);
for (const [who, text] of [['Jeff', 'Okay, everyone can see my screen?'], ['Ann', 'Yes.'], ['Jeff', 'So the debug board firmware lands on the twelfth, which works for everyone.'], ['Ann', 'Great, that unblocks testing.'], ['Jeff', 'Good, moving on then.']]) await line(id3, who, text);
const scard = sc.frameLocator('#meeting iframe').locator('.card', { hasText: /15|firmware/i }).first();
await sc.frameLocator('#meeting iframe').locator('#ideas').click(); // a check card from the slide is held: open the tray to see it
await scard.waitFor({ timeout: 40_000 }).catch(() => {});
console.log('     screen cards:', JSON.stringify(await sc.frameLocator('#meeting iframe').locator('.card .ctext').allInnerTexts()));
check('a card from the slide (it says Dec 15)', await scard.count() > 0);
if (await scard.count()) {
	await scard.locator('.cedit').click();
	await sc.waitForFunction(() => document.getElementById('input').value.length > 0, null, { timeout: 5000 }).catch(() => {});
	const msg = await sc.inputValue('#input');
	check('… its message names the screenshot to Read', /Screenshot it is about: \/.*\.shots\/.*\.jpg/.test(msg), msg.replace(/\n/g, ' | ').slice(0, 160));
	await sc.fill('#input', '');
}
await sc.screenshot({ path: '/tmp/e2e-meeting-watch-screen.png' });
// a new slide with a moving band, so it never holds still and the panel's automatic shot never fires: only the watcher's
// snap (meeting.snap -> {t:'snap'} -> the panel shoots every screen now) can bring it in; speech points at it
const n0 = await shots();
await sc.waitForTimeout(4000);
await scf().evaluate(() => { window.slide(['Yield by station', 'Insertion: 92%', 'Final test: 71%'], '#3a1d1d'); let k = 0; window.band = setInterval(() => { const c = window.slideCtx; c.fillStyle = `hsl(${(k += 47) % 360} 80% 50%)`; c.fillRect(0, 600, 1280, 120); }, 150); });
for (const [who, text] of [['Jeff', 'As you can see on this slide, final test yield dropped a lot.'], ['Ann', 'That is bad.'], ['Jeff', 'We need to look at it.'], ['Ann', 'Agreed.'], ['Jeff', 'Next.']]) await line(id3, who, text);
await sc.waitForFunction((n) => document.querySelector('#meeting iframe').contentDocument.querySelectorAll('.ln.screen').length > n, n0, { timeout: 20_000 }).catch(() => {});
check('pointing at the screen made the watcher take a fresh screenshot (snap)', (await shots()) > n0, `${n0} -> ${await shots()}`);
const yc = sc.frameLocator('#meeting iframe').locator('.card', { hasText: /71|yield/i }).first();
await yc.waitFor({ timeout: 20_000 }).catch(() => {});
// sparse: the watcher may judge the slide not worth a card by itself; then pulling one (Suggest one) must find it
if (!(await yc.count())) {
	const f = sc.frameLocator('#meeting iframe');
	if (await f.locator('#tray').isHidden()) await f.locator('#ideas').click();
	await f.locator('#suggest').click();
	await yc.waitFor({ timeout: 30_000 }).catch(() => {});
	console.log('     (no card by itself; pulled one with Suggest one)');
}
check('… and the watcher read the new slide', await yc.count() > 0, JSON.stringify(await sc.frameLocator('#meeting iframe').locator('.card .ctext').allInnerTexts()));
await sc.close();

// End & summarize on the first meeting: the summary request lists the ignored/dismissed cards
const end = await api('POST', `/api/meeting/${id}/end`);
check('end returns loose ends', Array.isArray(end.loose), JSON.stringify(end.loose?.map((c) => c.text)));

await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
