// Known voices in a real page (throwaway instance + the real meeting-svc; lib/voices.mjs): meeting 1 names a speaker and ends;
// meeting 2 (same voices from the fake mic) shows that name by itself, styled as a voice match; tapping it and keeping the name
// confirms it; renaming her "Ana Lee" makes a duplicate the Voices list offers to merge (Keep Ana); Forget removes her.
// Usage: node app/test/e2e-meeting-voices.mjs <base> <fake-mic.wav>
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const [base, wav] = process.argv.slice(2);
if (!base || !wav) { console.error('usage: e2e-meeting-voices.mjs <base> <fake-mic.wav>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json(); };
const projects = await api('GET', '/api/projects').catch(() => null);
const cwd = process.env.TEST_CWD || projects?.projects?.find((p) => p.name === 'Scratch')?.path;

const browser = await chromium.launch({
	executablePath: SHELL_EXE,
	args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required']
});
let answer = (d) => d.accept();
async function meetingPage() {
	const { id } = await api('POST', '/api/sessions', cwd ? { cwd } : {});
	await api('PATCH', `/api/sessions/${id}`, { meeting: true });
	const ctx = await browser.newContext({ permissions: ['microphone'] });
	const page = await ctx.newPage();
	page.on('dialog', (d) => answer(d));
	await page.goto(`${base}/#/s/${id}`);
	const frame = page.frameLocator('#meeting iframe');
	await frame.locator('#mic').click();
	return { id, page, frame, ctx };
}
const rowsOf = (frame) => frame.locator('.ln b').evaluateAll((bs) => bs.map((b) => ({ who: b.textContent, spk: b.dataset.spk, cls: b.className })));
async function waitLines(frame, n, ms = 150_000) {
	const t0 = Date.now();
	while (Date.now() - t0 < ms) { if (await frame.locator('.ln').count() >= n) return true; await new Promise((r) => setTimeout(r, 1000)); }
	return false;
}

console.log('-- meeting 1: name the first speaker Ana, end');
const m1 = await meetingPage();
check('meeting 1 lines', await waitLines(m1.frame, 9));
const r1 = await rowsOf(m1.frame);
console.log(r1.map((r) => r.who).join(' | '));
const first = r1.find((r) => r.spk);
answer = (d) => (d.type() === 'prompt' ? d.accept('Ana') : d.accept());
await m1.frame.locator(`.ln b[data-spk="${first.spk}"]`).first().click();
await m1.page.waitForTimeout(1500);
answer = (d) => d.accept();
await m1.frame.locator('#end').click();
await m1.page.waitForSelector('#meeting iframe', { state: 'detached', timeout: 60_000 }).catch(() => {});
const known = await api('GET', '/api/voices');
check('Ana is a known voice', known.voices?.some((v) => v.name === 'Ana'), JSON.stringify(known.voices));
await m1.ctx.close();

console.log('-- meeting 2: the same voice comes back as Ana by itself');
const m2 = await meetingPage();
check('meeting 2 lines', await waitLines(m2.frame, 9));
await m2.page.waitForTimeout(1500);
const r2 = await rowsOf(m2.frame);
console.log(r2.map((r) => `${r.who}${r.cls.includes('guess') ? '*' : ''}`).join(' | '));
const ana = r2.filter((r) => r.who.replace(/\?$/, '') === 'Ana');
check('some lines named Ana by voice', ana.length >= 2, `${ana.length}`);
check('styled as a voice match', ana.every((r) => r.cls.includes('guess')));
check('only one speaker is Ana', new Set(ana.map((r) => r.spk)).size === 1);
check('others not named Ana', r2.filter((r) => r.spk && !ana.includes(r)).every((r) => r.who.startsWith('Speaker')));

console.log('-- confirm by keeping the name');
let asked = '';
answer = (d) => { asked = d.message(); return d.type() === 'prompt' ? d.accept(d.defaultValue()) : d.accept(); };
await m2.frame.locator(`.ln b[data-spk="${ana[0].spk}"]`).first().click();
await m2.page.waitForTimeout(1500);
check('the prompt said it was recognised', asked.includes('recognised by voice'), asked.slice(0, 80));
const r3 = await rowsOf(m2.frame);
check('now a plain name', r3.filter((r) => r.spk === ana[0].spk).every((r) => r.who === 'Ana' && !r.cls.includes('guess')));
check('learned from meeting 2 as well', (await api('GET', '/api/voices')).voices.find((v) => v.name === 'Ana')?.meetings === 2);

console.log('-- same voice under a second name: spotted, merged');
answer = (d) => (d.type() === 'prompt' ? d.accept('Ana Lee') : d.accept());
await m2.frame.locator(`.ln b[data-spk="${ana[0].spk}"]`).first().click();
await m2.page.waitForTimeout(2000);
const v2 = await api('GET', '/api/voices');
check('two names, one voice: offered as a pair', v2.dups?.length === 1 && [v2.dups[0].a.name, v2.dups[0].b.name].sort().join() === 'Ana,Ana Lee', JSON.stringify(v2.dups));
await m2.page.setViewportSize({ width: 1300, height: 900 }); // side pane: the footer shows
await m2.page.waitForTimeout(500);
check('Voices button badge', (await m2.frame.locator('#vdupn').textContent()) === '1' && await m2.frame.locator('#vdupn').isVisible());
await m2.frame.locator('#voices').click();
await m2.frame.locator('.vdup').first().waitFor({ timeout: 5000 }).catch(() => {});
check('pair shown in Known voices', (await m2.frame.locator('.vduptxt').first().textContent()).includes('may be the same person'));
await m2.frame.locator('.vdup button', { hasText: 'Keep Ana' }).first().click({ timeout: 5000 }).catch(() => {});
await m2.page.waitForTimeout(1000);
const v3 = await api('GET', '/api/voices');
check('merged: one Ana with both meetings', v3.voices.length === 1 && v3.voices[0].name === 'Ana' && v3.voices[0].meetings === 2, JSON.stringify(v3.voices));
check('badge gone', await m2.frame.locator('#vdupn').isHidden());
await m2.page.screenshot({ path: '/tmp/e2e-meeting-voices-merge.png' });

console.log('-- Voices list and Forget');
await m2.frame.locator('.vrow').first().waitFor({ timeout: 5000 }).catch(() => {});
check('Voices list shows Ana', (await m2.frame.locator('.vname').allTextContents()).includes('Ana'));
answer = (d) => d.accept();
await m2.frame.locator('.vforget').first().click();
await m2.page.waitForTimeout(1000);
check('forgotten', (await api('GET', '/api/voices')).voices.length === 0);
check('list says none', (await m2.frame.locator('#vnote').textContent()).startsWith('None yet'));
await m2.page.screenshot({ path: '/tmp/e2e-meeting-voices.png' });
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
