// System prompt segments (Ben, 2026-11-19; lib/prompts.mjs): Settings → System prompts shows a tab per kind of chat with its
// segments; editing one saves it (and the API sees it), a new segment is added to a kind, and a chat's own prompt is saved from
// This chat. Usage: node app/test/e2e-prompts.mjs <throwaway base>   (shots /tmp/e2e-prompts-*.png)
import { chromium } from 'playwright';
import os from 'node:os';
import { openAllSettings } from './lib/settings.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-prompts.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const cwd = (await req('GET', '/api/projects')).body.projects.find((p) => p.name === 'Scratch')?.path;
const { id } = (await req('POST', '/api/sessions', { cwd })).body;
check('too long a chat prompt is refused', (await req('PATCH', `/api/sessions/${id}`, { systemPrompt: 'x'.repeat(20001) })).status === 400);
const browser = await chromium.launch({ executablePath: SHELL_EXE });
for (const vp of [{ width: 1300, height: 900 }, { width: 390, height: 844 }]) {
	const tag = vp.width < 900 ? 'phone' : 'desk';
	const page = await browser.newPage({ viewport: vp });
	await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
	await page.goto(`${base}/#/s/${id}`); await page.waitForTimeout(1500);
	await page.keyboard.press('Alt+Comma');
	await page.waitForSelector('#app-settings'); await openAllSettings(page); await page.click('#prompts-edit');
	await page.waitForSelector('#prompt-segs .pseg-tabs', { timeout: 8000 });
	const tabs = await page.$$eval('#prompt-segs .pseg-tab', (b) => b.map((x) => x.textContent));
	check(`${tag}: a tab per kind`, tabs.join('|') === 'Normal|Conversation|Concierge', tabs.join('|')); // no Voice on / Voice off tabs since 2026-11-19
	await page.click('#prompt-segs .pseg-tab:has-text("Conversation")');
	const cnames = await page.$$eval('#prompt-segs .pseg-name b', (b) => b.map((x) => x.textContent));
	check(`${tag}: the Conversation tab holds its text and the switched-off note`, cnames.join('|') === 'Conversation|Conversation switched off' && /Switched on: the chat is told/.test(await page.textContent('#prompt-segs')), cnames.join('|'));
	if (tag === 'desk') await page.screenshot({ path: '/tmp/e2e-prompts-convo-tab.png' });
	await page.click('#prompt-segs .pseg-tab:has-text("Concierge")');
	const names = await page.$$eval('#prompt-segs .pseg-name b', (b) => b.map((x) => x.textContent));
	check(`${tag}: the Concierge tab holds only its own segment (it comes after Normal or Conversation)`, names.join('|') === 'Concierge', names.join('|'));
	if (tag === 'desk') {
		await page.click('#prompt-segs .pseg-name:has-text("Concierge")');
		const ta = page.locator('#prompt-segs .pseg-ed textarea');
		check('editor shows the built-in text', /concierge inside build/.test(await ta.inputValue()));
		await ta.fill('You are the test concierge.');
		await page.click('#prompt-segs .pseg-ed button:has-text("Save")'); await page.waitForTimeout(500);
		const v = (await req('GET', '/api/prompts')).body;
		check('saved: the API has it, marked edited', v.segments.find((s) => s.id === 'concierge')?.text === 'You are the test concierge.' && v.segments.find((s) => s.id === 'concierge').edited);
		await page.screenshot({ path: `/tmp/e2e-prompts-${tag}.png`, fullPage: false });
		await page.click('#prompt-segs .pseg-ed button:has-text("Reset to built-in")');
		check('reset asks in-app (not a native dialog), danger styled, focus on Cancel', await page.evaluate(() => document.querySelector('#confirm #confirm-ok')?.classList.contains('warn') && document.activeElement?.id === 'confirm-cancel'));
		await page.click('#confirm-ok'); await page.waitForTimeout(500);
		check('reset: back to built-in', !(await req('GET', '/api/prompts')).body.segments.find((s) => s.id === 'concierge').edited);
		// a new segment, added to the Normal tab
		await page.click('#prompt-segs .pseg-tab:has-text("Normal")');
		page.once('dialog', (d) => d.accept('House rules'));
		await page.selectOption('#prompt-segs select', '+'); await page.waitForTimeout(800);
		const k = (await req('GET', '/api/prompts')).body; const made = k.segments.find((s) => s.name === 'House rules');
		check('new segment made and added to Normal', made && k.kinds.find((x) => x.id === 'chat').segments.join() === `phone,${made.id}`);
		await page.locator('#prompt-segs .pseg.open textarea').fill('Say hi.');
		await page.click('#prompt-segs .pseg.open button:has-text("Save")'); await page.waitForTimeout(500);
		check('its text saved', (await req('GET', '/api/prompts')).body.segments.find((s) => s.id === made.id)?.text === 'Say hi.');
		await page.click('#prompt-segs .pseg:has-text("House rules") button[aria-label^="Move"][aria-label$="earlier"]'); await page.waitForTimeout(500);
		check('moved earlier', (await req('GET', '/api/prompts')).body.kinds.find((x) => x.id === 'chat').segments[0] === made.id);
	} else await page.screenshot({ path: `/tmp/e2e-prompts-${tag}.png`, fullPage: false });
	// this chat's own prompt, from This chat
	await page.keyboard.press('Escape'); await page.waitForTimeout(400);
	await page.keyboard.press('Alt+KeyM'); await page.waitForSelector('#chat-prompt', { timeout: 8000 });
	await page.fill('#chat-prompt', `Answer in French (${tag}).`);
	await page.click('#chat-prompt ~ .row button:has-text("Save")'); await page.waitForTimeout(500);
	const st = (await req('GET', `/api/sessions/${id}`)).body.status;
	check(`${tag}: chat prompt saved`, st.systemPrompt === `Answer in French (${tag}).` && st.promptKind === 'chat', JSON.stringify([st.systemPrompt, st.promptKind]));
	await page.locator('#chat-prompt').scrollIntoViewIfNeeded(); await page.screenshot({ path: `/tmp/e2e-prompts-${tag}-chat.png` });
	await page.close();
}
// a conversation chat shows its shared Conversation prompt in This chat, readable, and Edit lands on it in Settings
{
	const c = (await req('POST', '/api/sessions', { cwd })).body.id;
	await req('PATCH', `/api/sessions/${c}`, { convo: true });
	const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
	await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
	await page.goto(`${base}/#/s/${c}`); await page.waitForTimeout(1500);
	await page.keyboard.press('Alt+KeyM'); await page.waitForSelector('.pseg-shared .pseg', { timeout: 8000 });
	const names = await page.$$eval('.pseg-shared .pseg-name b', (b) => b.map((x) => x.textContent));
	check('conversation chat: shows its shared Conversation segment', names.join('|') === 'Conversation', names.join('|'));
	await page.click('.pseg-shared .pseg-name'); await page.waitForSelector('.pseg-shared .pseg-read');
	check('it reads in place', /speech recognition/.test(await page.textContent('.pseg-shared .pseg-read')));
	await page.locator('.pseg-shared').scrollIntoViewIfNeeded(); await page.screenshot({ path: '/tmp/e2e-prompts-convo.png' });
	await page.click('.pseg-shared button:has-text("Edit")');
	await page.waitForSelector('#prompt-segs .pseg.open textarea', { timeout: 8000 });
	const tab = await page.textContent('#prompt-segs .pseg-tab.on'), ed = await page.inputValue('#prompt-segs .pseg.open textarea');
	check('Edit opens Settings on the Conversation tab with Conversation open', tab === 'Conversation' && /speech recognition/.test(ed), tab);
	await page.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
