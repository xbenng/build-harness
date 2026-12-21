// node test/e2e-composer-width.mjs <base> <folder>: a draft in the message box is measured again when a file opens beside the chat (the box
// gets narrower, the window does not), so all of it stays in reach: taller, and scrolling once it passes its cap.
// base: a THROWAWAY instance; <folder>: a folder it may start a chat in. One chat is made, nothing is sent.
import { writeFile } from 'node:fs/promises';
import { launch, check, summary } from './lib/browser.mjs';
const [BASE, CWD] = process.argv.slice(2), F = `${CWD}/notes.md`; await writeFile(F, '# notes\n');
const { id } = await (await fetch(BASE + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ cwd: CWD }) })).json();
const browser = await launch(); let page = null;
const box = () => page.evaluate(() => { const i = document.getElementById('input'), s = getComputedStyle(i); return { w: i.offsetWidth, h: i.clientHeight, need: i.scrollHeight, scrolls: s.overflowY === 'auto' || s.overflowY === 'scroll' }; });
const all = (b) => b.need <= b.h + 2 || b.scrolls;
for (const [name, words, tall] of [['a few lines', 60, false], ['past the cap', 420, true]]) {
	page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(); // a new one each time: the page remembers the open file
	await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#input'); await page.waitForTimeout(800);
	await page.fill('#input', 'word '.repeat(words)); await page.waitForTimeout(150); const before = await box();
	await page.evaluate((f) => { const c = document.createElement('code'); c.className = 'fileref'; c.dataset.fp = f; c.id = 'probe'; c.textContent = f; document.getElementById('log').append(c); c.click(); }, F);
	await page.waitForFunction(() => /notes/.test(document.getElementById('viewer')?.innerText || ''), null, { timeout: 8000 }); await page.waitForTimeout(500);
	const after = await box();
	check(`${name}: the file narrows the box`, after.w < before.w, `${before.w} -> ${after.w}`);
	check(`${name}: the whole draft is in reach`, all(after) && (tall ? after.scrolls : after.h > before.h), JSON.stringify({ before, after }));
}
await browser.close(); summary();
