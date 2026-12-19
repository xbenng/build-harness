// node test/e2e-thought-files.mjs [base]: files pasted or dropped on the Quick thought sheet go up with the thought (to /api/concierge/thought, intercepted).
import { chromium } from 'playwright';
import { end } from './lib/end.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
import { SHELL_EXE as EXE } from './lib/chrome-path.mjs'; // the cache moved (2026-12-07): the shared helper finds the browser
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(); const errors = [], posts = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.route(/\/api\/concierge\/thought$/, (route) => { posts.push(route.request().postDataJSON()); return route.fulfill({ status: 201, json: { to: 'concierge', session: 'x' } }); });
await page.goto(BASE + '/#/'); await sleep(1200);
const open = async () => { await page.keyboard.press('Control+KeyK'); await page.waitForSelector('.thoughtsheet textarea'); };
const ev = (kind) => page.evaluate((kind) => {
	const ta = document.querySelector('.thoughtsheet textarea'), dt = new DataTransfer();
	dt.items.add(new File(['hello'], 'note.txt', { type: 'text/plain' }));
	const e = kind === 'paste' ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
	(kind === 'paste' ? ta : ta.closest('.thoughtsheet')).dispatchEvent(e); return e.defaultPrevented;
}, kind);
await open(); check('paste is taken', await ev('paste')); await sleep(300);
check('send enabled with files only', await page.$eval('.thoughtsheet .send', (b) => !b.disabled));
await page.click('.thoughtsheet .send'); await sleep(500);
check('paste: file posted', posts[0]?.files?.[0]?.name === 'note.txt' && posts[0].files[0].data === 'aGVsbG8=' && posts[0].text === '');
await open(); await page.fill('.thoughtsheet textarea', 'see this'); check('drop is taken', await ev('drop')); await sleep(300);
await page.keyboard.press('Enter'); await sleep(500);
check('drop: text and file posted', posts[1]?.text === 'see this' && posts[1].files?.length === 1);
await open(); const fc = page.waitForEvent('filechooser'); await page.click('.thoughtsheet .tattach'); const ch = await fc;
check('+ button opens the file picker for any type, multiple', ch.isMultiple() && (await page.$eval('.thoughtsheet input[type=file]', (i) => !i.accept)));
await ch.setFiles([{ name: 'a.zip', mimeType: 'application/zip', buffer: Buffer.from('zip') }, { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') }]); await sleep(500);
check('picked files are held with chips, send enabled', (await page.$$('.thoughtsheet .tthumbs .thumb')).length === 2 && await page.$eval('.thoughtsheet .send', (b) => !b.disabled));
check('+ is out of the Tab order', await page.$eval('.tattach', (b) => b.tabIndex === -1));
await page.keyboard.press('Enter'); await sleep(500);
check('picked: both files posted', posts[2]?.files?.map((f) => f.name).join() === 'a.zip,b.csv');
check('no page errors', errors.length === 0, errors.join(';'));
await browser.close(); end(failed ? 1 : 0);
