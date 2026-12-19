// Meeting panel layout (Ben, 2026-11-18: no button in the message box, a better panel than the boxed bar). Throwaway instance,
// no audio, no Claude turn: lines are posted as text. Checks: no meeting button in the composer; the settings sheet starts it;
// a wide chat gets the side pane, the grow button swaps it for the strip (kept over a reload) and back; a phone gets the
// one-line strip with the newest line, a tap on it grows it, ✕ switches meeting mode off.
// Usage: node app/test/e2e-meeting-ui.mjs <base>   (screenshots in /tmp/e2e-meeting-ui-*.png)
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-meeting-ui.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json(); };
const meta = async (id) => (await api('GET', '/api/sessions')).sessions.find((s) => s.id === id) || {};

const projects = await api('GET', '/api/projects').catch(() => null);
const cwd = process.env.TEST_CWD || projects?.projects?.find((p) => p.name === 'Scratch')?.path;
const { id } = await api('POST', '/api/sessions', cwd ? { cwd } : {});

const browser = await chromium.launch({ executablePath: SHELL_EXE });
const frameBox = async (page) => page.locator('#meeting iframe').boundingBox();
const layout = (page) => page.evaluate(() => document.querySelector('#meeting iframe')?.contentDocument?.documentElement.dataset.layout);

// --- desktop
const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await desk.goto(`${base}/#/s/${id}`);
await desk.waitForSelector('#input');
check('no meeting button in the message box', (await desk.locator('#composer .box button[aria-label="Meeting mode"], #meet-btn').count()) === 0);
await desk.waitForTimeout(1500); // status arrives
check('no meeting: no pill and no start icon in the top bar (Meeting is in the chat\'s sheet, 2026-12-04)', !(await desk.locator('#meetpill').isVisible()) && !(await desk.locator('#meetstart').isVisible()));
await desk.click('#titlebox');
await desk.locator('#sheet button', { hasText: 'Fork' }).waitFor({ timeout: 10_000 });
const startBtn = desk.locator('#sheet button', { hasText: /^Meeting$/ });
check('settings sheet has a Meeting button', (await startBtn.count()) === 1);
await startBtn.click();
await desk.waitForSelector('#meeting iframe');
await desk.waitForFunction(() => document.querySelector('#meeting iframe')?.contentDocument?.documentElement.dataset.layout === 'side', null, { timeout: 10_000 }).catch(() => {});
check('meeting flag on', Boolean((await meta(id)).meeting ?? true));
check('wide chat: side pane', await desk.evaluate(() => document.getElementById('chat').classList.contains('meet-side')) && (await layout(desk)) === 'side');
let fb = await frameBox(desk), logBox = await desk.locator('#log').boundingBox(), comp = await desk.locator('#composer').boundingBox();
// insight cards (lib/meeting-insights.mjs, Ben 2026-12-02): synthetic `card` events of kind insight: quiet (no pop), counted on the bulb, in their own group, with a source chip
{
	const F = desk.frameLocator('#meeting iframe'), show = (c) => desk.evaluate((c) => document.querySelector('#meeting iframe').contentWindow.meetingDebug.showCard(c), c);
	const now = Date.now();
	await show({ id: 801, at: now - 60 * 60_000, kind: 'insight', text: 'What pin size did we decide?', answer: 'The pins are 12 mm.\nFrom the notes.', source: { kind: 'web', ref: 'https://example.com/pins', label: 'example.com' }, confidence: 'high', state: 'open', held: true });
	await show({ id: 802, at: now, kind: 'insight', text: 'Who owns the quote?', answer: 'Ana, per the 11-24 meeting.', source: { kind: 'meeting', ref: '/x/meetings/p/2026-11-24-a/minutes.md', label: 'Fixture sync 11-24' }, confidence: 'medium', state: 'open', held: true });
	await show({ id: 803, at: now, kind: 'ask', text: 'Ask who owns the test plan', line: null, quote: null, state: 'open', held: true });
	check('insights: nothing pops (no shown card)', (await F.locator('#cards .card').count()) === 0);
	check('insights: the bulb counts them with the ideas', (await F.locator('#ideasn').innerText()) === '3');
	await F.locator('#ideas').click();
	check('insights: two groups, Insights then Ideas, newest insight first', (await F.locator('#heldins .card .ctext').allInnerTexts()).join('|') === 'Who owns the quote?|What pin size did we decide?' && (await F.locator('#heldidea .card').count()) === 1 && await F.locator('#heldhd1').isVisible() && await F.locator('#heldhd2').isVisible(), (await F.locator('#heldins .card .ctext').allInnerTexts()).join('|'));
	check('insights: an hour-old insight did not expire', await F.locator('#heldins .card[data-id="801"]').count() === 1);
	check('insights: answer and source chip shown', (await F.locator('.card[data-id="802"] .cans').innerText()).includes('Ana') && (await F.locator('.card[data-id="802"] .csrc').innerText()) === 'Fixture sync 11-24' && (await F.locator('.card[data-id="801"] .csrc').getAttribute('title')).includes('example.com'));
	check('insights: Ask Claude and dismiss are there', (await F.locator('.card[data-id="802"] .cask').count()) === 1 && (await F.locator('.card[data-id="802"] .cx').count()) === 1);
	await F.locator('#ideas').click();
	for (const n of [801, 802, 803]) await desk.evaluate((n) => document.querySelector('#meeting iframe').contentWindow.document.querySelector(`.card[data-id="${n}"] .cx`)?.click(), n);
	await desk.waitForTimeout(300);
}
check('side pane is right of the chat, full height', fb && fb.x >= logBox.x + logBox.width - 2 && fb.height > 800, JSON.stringify(fb));
check('composer stays left of the pane', comp.x + comp.width <= fb.x + 2);

for (const [who, text] of [['Ana', 'Shall we start with the budget?'], ['Bo', 'Yes, the numbers came in this morning.'], ['Ana', 'Good. Then the hiring plan after that.']]) {
	await fetch(`${base}/api/meeting/${id}/line`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ who, text }) });
}
const frame = desk.frameLocator('#meeting iframe');
await frame.locator('.ln').nth(2).waitFor({ timeout: 10_000 }).catch(() => {});
check('lines show in the pane', (await frame.locator('.ln').count()) === 3);
check('no camera button or screens row while nothing is shared', await frame.locator('body').evaluate(() => getComputedStyle(document.getElementById('snap')).display === 'none' && getComputedStyle(document.getElementById('screens')).display === 'none'));
const hdr = await frame.locator('body').evaluate(() => { const el = document.querySelector('.ttl'), t = el.getBoundingClientRect(), p = document.getElementById('peek').getBoundingClientRect(), m = document.getElementById('mic').getBoundingClientRect(); return { tRight: Math.round(t.right), pRight: Math.round(p.right), micLeft: Math.round(m.left), tWidth: Math.round(t.width), scroll: el.scrollWidth, ok: t.right <= m.left + 0.5 && p.right <= m.left + 0.5 && t.width > 30 && el.scrollWidth <= Math.ceil(t.width) }; }); // whole title (not clipped), left of the buttons; "Meeting" is 45 px wide since the type tokens of 2026-12-02 (the old floor was 50)
check('side pane header: title clear of the buttons', hdr.ok, JSON.stringify(hdr));
// the audio indicator in a narrow panel: say what the server would (an `audio` event), then look
const audioSay = (keep) => frame.locator('body').evaluate((_, keep) => { window.dispatchEvent(new CustomEvent('meeting-event', { detail: { t: 'audio', available: true, keep, own: false, problem: null } })); const k = document.getElementById('keep'); return { hidden: k.hidden, words: getComputedStyle(document.getElementById('keeptxt')).display, foot: getComputedStyle(document.getElementById('count'), '::after').content, label: k.getAttribute('aria-label'), short: k.dataset.short }; }, keep);
const aOn = await audioSay(true), aOff = await audioSay(false);
check('side pane: audio kept: only the dot in the header, the words in the footer, a spoken name on the button', !aOn.hidden && aOn.words === 'none' && /audio kept/.test(aOn.foot) && /^Audio kept\./.test(aOn.label) && aOn.short === 'Kept', JSON.stringify(aOn));
check('side pane: audio not kept says so in the footer too', /audio not kept/.test(aOff.foot) && /^Audio not kept\./.test(aOff.label) && aOff.short === 'Not kept', JSON.stringify(aOff));
await audioSay(true);
check('count line', /3 lines · 2 speakers/.test(await frame.locator('#count').innerText()), await frame.locator('#count').innerText());
check('theme copied from the app', await desk.evaluate(() => { const f = document.querySelector('#meeting iframe').contentDocument; return getComputedStyle(f.documentElement).getPropertyValue('--accent').trim() === getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); }));
await desk.screenshot({ path: '/tmp/e2e-meeting-ui-desk-side.png' });

// hide: the transcript goes out of view but keeps running (lines still arrive); the header pill brings it back
check('Meeting pill (with its icon) in the header while on, no start icon', await desk.locator('#meetpill').isVisible() && (await desk.locator('#meetpill .mico svg').count()) === 1 && !(await desk.locator('#meetstart').isVisible()));
await desk.waitForTimeout(800);
check('sidebar row shows the meeting mark', await desk.locator(`.srow[data-id="${id}"] .meetmark, .srow-wrap[data-id="${id}"] .meetmark`).count() === 1);
await frame.locator('#hide').click();
await desk.waitForTimeout(300);
fb = await desk.locator('#meeting').boundingBox(); // the frame keeps its size, clipped to nothing by #meeting
check('hide: panel out of view, chat full width', (!fb || fb.width < 1 || fb.height < 1) && !(await desk.evaluate(() => document.getElementById('chat').classList.contains('meet-side'))), JSON.stringify(fb));
check('hide: pill says it is hidden', await desk.locator('#meetpill.off').count() === 1);
await fetch(`${base}/api/meeting/${id}/line`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ who: 'Bo', text: 'Noted while hidden.' }) });
await desk.waitForTimeout(800);
check('hidden panel keeps receiving lines', (await frame.locator('.ln').count()) === 4);
await desk.screenshot({ path: '/tmp/e2e-meeting-ui-desk-hidden.png' });
await desk.click('#meetpill');
await desk.waitForTimeout(300);
check('pill shows it again (side pane)', (await layout(desk)) === 'side' && (await frameBox(desk)).width > 300 && await desk.locator('#meetpill.off').count() === 0);
await frame.locator('#big').click();
await desk.waitForTimeout(400);
fb = await frameBox(desk);
check('grow button: wide chat → strip', (await layout(desk)) === 'strip' && fb.height < 60 && !(await desk.evaluate(() => document.getElementById('chat').classList.contains('meet-side'))), JSON.stringify(fb));
check('strip shows the newest line', (await frame.locator('#last').innerText()).includes('while hidden'));
await desk.screenshot({ path: '/tmp/e2e-meeting-ui-desk-strip.png' });
await desk.reload(); await desk.waitForSelector('#meeting iframe');
await desk.waitForFunction(() => document.querySelector('#meeting iframe')?.contentDocument?.documentElement.dataset.layout, null, { timeout: 10_000 }).catch(() => {});
check('strip kept over a reload', (await layout(desk)) === 'strip');
await desk.frameLocator('#meeting iframe').locator('#big').click();
await desk.waitForTimeout(300);
check('grow button again: back to the side pane', (await layout(desk)) === 'side');
await desk.close();

// --- phone
const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
await phone.goto(`${base}/#/s/${id}`);
await phone.waitForSelector('#meeting iframe');
await phone.waitForFunction(() => document.querySelector('#meeting iframe')?.contentDocument?.documentElement.dataset.layout, null, { timeout: 10_000 }).catch(() => {});
const pf = phone.frameLocator('#meeting iframe');
await pf.locator('.ln').nth(3).waitFor({ timeout: 10_000 }).catch(() => {});
fb = await frameBox(phone); comp = await phone.locator('#composer').boundingBox();
check('phone: one-line strip above the composer', (await layout(phone)) === 'strip' && fb.height < 60 && fb.y + fb.height <= comp.y + 2, JSON.stringify(fb));
check('phone strip: newest line, sources visible', (await pf.locator('#last').isVisible()) && (await pf.locator('#mic').isVisible()) && (await pf.locator('#tab').isVisible()));
const stripSay = (keep) => pf.locator('body').evaluate((_, keep) => { window.dispatchEvent(new CustomEvent('meeting-event', { detail: { t: 'audio', available: true, keep, own: false, problem: null } })); const k = document.getElementById('keep'), r = k.getBoundingClientRect(), m = document.getElementById('mic').getBoundingClientRect(), l = document.getElementById('last').getBoundingClientRect(); return { short: getComputedStyle(k, '::after').content, dot: getComputedStyle(k.querySelector('.kdot')).backgroundColor, kRight: Math.round(r.right), micLeft: Math.round(m.left), lastW: Math.round(l.width) }; }, keep);
const sOff = await stripSay(false), sOn = await stripSay(true);
check('phone strip (no footer): not kept is said in words beside the dot', /Not kept/.test(sOff.short) && sOff.kRight <= sOff.micLeft + 1, JSON.stringify(sOff));
check('phone strip: kept is the red dot alone, so the newest line keeps its room', sOn.short === 'none' && sOn.dot !== 'rgba(0, 0, 0, 0)' && sOn.lastW > 80 && sOn.kRight <= sOn.micLeft + 1, JSON.stringify(sOn));
await phone.screenshot({ path: '/tmp/e2e-meeting-ui-phone-strip.png' });
await phone.evaluate(() => document.querySelector('#meeting iframe').contentWindow.meetingDebug.err('This browser cannot share call audio.'));
check('phone strip: an error shows in the strip', (await pf.locator('#perr').isVisible()) && (await pf.locator('#perr').innerText()).includes('cannot share'));
await phone.evaluate(() => { const w = document.querySelector('#meeting iframe').contentWindow; clearTimeout(w.meetingDebug.err.t); w.document.getElementById('peek').classList.remove('err'); });
await pf.locator('#peek').click();
await phone.waitForTimeout(400);
fb = await frameBox(phone);
check('tap on the strip grows it', (await layout(phone)) === 'tall' && fb.height > 300, JSON.stringify(fb));
check('tall phone: the title is whole', await pf.locator('body').evaluate(() => { const t = document.querySelector('.ttl'); return t.scrollWidth <= t.clientWidth + 1 && t.getBoundingClientRect().width > 40; }));
check('tall: transcript and End & summarize visible', (await pf.locator('.ln').nth(0).isVisible()) && (await pf.locator('#end').isVisible()));
await phone.screenshot({ path: '/tmp/e2e-meeting-ui-phone-tall.png' });
await pf.locator('#big').click();
await phone.waitForTimeout(300);
check('grow button shrinks it again', (await layout(phone)) === 'strip');
await pf.locator('#hide').click();
await phone.waitForTimeout(300);
fb = await phone.locator('#meeting').boundingBox();
check('phone: hide removes the strip', !fb || fb.height < 1, JSON.stringify(fb));
check('phone: hidden panel is inert', await phone.evaluate(() => document.getElementById('meeting').inert));
await phone.evaluate(() => document.querySelector('#meeting iframe').contentWindow.meetingDebug.err('Could not transcribe that: test'));
await phone.waitForTimeout(200);
check('phone: an error while hidden marks the pill', await phone.locator('#meetpill.err').count() === 1);
await phone.screenshot({ path: '/tmp/e2e-meeting-ui-phone-hidden.png' });
await phone.click('#meetpill');
await phone.waitForTimeout(300);
check('phone: pill brings the strip back', (await frameBox(phone)).height > 40);
await pf.locator('#off').click();
await phone.waitForSelector('#meeting iframe', { state: 'detached', timeout: 10_000 }).catch(() => {});
check('✕ closes the panel', (await phone.locator('#meeting iframe').count()) === 0);
await phone.waitForTimeout(500);
check('✕ switches meeting mode off', !(await meta(id)).meeting);
check('phone: no pill when off, and no start icon either (the top bar keeps the essentials; Meeting is in the chat\'s sheet)', !(await phone.locator('#meetpill').isVisible()) && !(await phone.locator('#meetstart').isVisible()));
await phone.waitForTimeout(800);
check('sidebar mark gone when off', await phone.locator('.meetmark').count() === 0);
await phone.click('#titlebox');
await phone.locator('#sheet button', { hasText: 'Fork' }).waitFor({ timeout: 10_000 }).catch(() => {});
check('settings sheet offers Meeting again', (await phone.locator('#sheet button', { hasText: /^Meeting$/ }).count()) === 1);

// desktop: the chat sheet's Meeting button starts one
const d2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await d2.goto(`${base}/#/s/${id}`); await d2.waitForTimeout(1500);
await d2.click('#titlebox'); await d2.locator('#sheet button', { hasText: /^Meeting$/ }).click(); // the header has no meeting icon (2026-12-04)
await d2.waitForSelector('#meeting iframe', { timeout: 10_000 }).catch(() => {});
await d2.waitForTimeout(500);
check('the sheet\'s Meeting button starts a meeting', Boolean((await meta(id)).meeting) && (await d2.locator('#meeting iframe').count()) === 1);
await d2.frameLocator('#meeting iframe').locator('#off').click();
await d2.waitForTimeout(500);
check('…and ✕ ends it: pill gone, no start icon', !(await meta(id)).meeting && !(await d2.locator('#meetstart').isVisible()) && !(await d2.locator('#meetpill').isVisible()));
await d2.close();
await browser.close();
await fetch(`${base}/api/sessions/${id}`, { method: 'DELETE' }).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
