// What other chats are told (issue #148; lib/task-notes.mjs): Settings → System prompts shows a tab per note (task board, follow-up,
// scheduled jobs, meeting minutes, task routing), editable parts as editors and the fixed status lines read-only; saving one is what the
// API serves, Reset brings back the built-in text. Usage: node app/test/e2e-notes.mjs <throwaway base>   (shots /tmp/e2e-notes-*.png)
import { chromium } from 'playwright';
import { openAllSettings } from './lib/settings.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { end } from './lib/end.mjs';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-notes.mjs <base>'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const cwd = (await req('GET', '/api/projects')).body.projects.find((p) => p.name === 'Scratch')?.path;
const { id } = (await req('POST', '/api/sessions', { cwd })).body;
const seg = (v, sid) => v.notes.flatMap((n) => n.parts).find((x) => x.seg === sid);
const browser = await chromium.launch({ executablePath: SHELL_EXE });
for (const [vp, scheme] of [[{ width: 1300, height: 900 }, 'light'], [{ width: 1300, height: 900 }, 'dark'], [{ width: 390, height: 844 }, 'dark']]) {
	const tag = `${vp.width < 900 ? 'phone' : 'desk'}-${scheme}`;
	const page = await browser.newPage({ viewport: vp, colorScheme: scheme });
	await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
	await page.goto(`${base}/#/s/${id}`); await page.waitForTimeout(1500);
	await page.keyboard.press('Alt+Comma');
	await page.waitForSelector('#app-settings'); await openAllSettings(page); await page.click('#prompts-edit');
	await page.waitForSelector('#prompt-notes .pseg-tabs', { timeout: 8000 });
	const tabs = await page.$$eval('#prompt-notes .pseg-tab', (b) => b.map((x) => x.textContent));
	check(`${tag}: a tab per note`, tabs.join('|') === 'Task board|Follow-up|Scheduled jobs|Meeting minutes|Task routing', tabs.join('|'));
	const chatTabs = await page.$$eval('#prompt-segs .pseg-tab', (b) => b.map((x) => x.textContent));
	check(`${tag}: the chat prompts' tabs are unchanged`, chatTabs.join('|') === 'Normal|Conversation|Concierge', chatTabs.join('|'));
	const txt = await page.textContent('#prompt-notes');
	check(`${tag}: the status lines are shown as fixed`, /Fixed: Last line: "Answered: <the answer in one line>"/.test(txt) && /"Merged and deployed: <branch>/.test(txt));
	check(`${tag}: the risky-word check is shown`, /risky word/.test(txt));
	await page.locator('#prompt-notes').scrollIntoViewIfNeeded(); await page.screenshot({ path: `/tmp/e2e-notes-${tag}.png` });
	if (tag === 'desk-light') {
		const ta = page.locator('#prompt-notes textarea[aria-label="Task board: code, merge on"]');
		check('the merge-on part shows its built-in text', /merge your branch into the repository's main branch yourself/.test(await ta.inputValue()));
		await ta.fill('open a draft pull request with gt and do not merge it.');
		await page.click('#prompt-notes .pseg-ed:has(textarea[aria-label="Task board: code, merge on"]) button:has-text("Save")'); await page.waitForTimeout(600);
		let v = (await req('GET', '/api/prompts')).body;
		check('saved: the API serves the edit, marked edited', seg(v, 'board-merge').text === 'open a draft pull request with gt and do not merge it.' && seg(v, 'board-merge').edited === true);
		check('the chat prompts do not list note segments', !v.segments.some((s) => s.id.startsWith('board-')));
		await page.click('#prompt-notes .pseg-tab:has-text("Task routing")');
		const rt = page.locator('#prompt-notes textarea[aria-label="Task routing: extra instructions"]');
		check('routing extra starts empty', (await rt.inputValue()) === '');
		await rt.fill('Thoughts about the garden go to Home.');
		await page.click('#prompt-notes .pseg-ed button:has-text("Save")'); await page.waitForTimeout(600);
		await page.screenshot({ path: '/tmp/e2e-notes-routing.png' });
		v = (await req('GET', '/api/prompts')).body;
		check('routing extra saved', seg(v, 'router-extra').text === 'Thoughts about the garden go to Home.');
		await page.click('#prompt-notes .pseg-tab:has-text("Task board")');
		await page.click('#prompt-notes .pseg-ed:has(textarea[aria-label="Task board: code, merge on"]) button:has-text("Reset to built-in")');
		await page.waitForSelector('#confirm-ok'); await page.click('#confirm-ok');
		await page.waitForTimeout(600);
		v = (await req('GET', '/api/prompts')).body;
		check('reset: back to the built-in text', seg(v, 'board-merge').edited === false, JSON.stringify(seg(v, 'board-merge').edited));
		await req('PUT', '/api/prompts/segment', { id: 'router-extra', reset: true });
	}
	await page.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all ok');
end(failed ? 1 : 0);
