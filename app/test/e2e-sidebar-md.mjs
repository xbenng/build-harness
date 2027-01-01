// Markdown in the chat list: a row's title draws **bold** / *italic* / _italic_ / __bold__ as <strong>/<em> with the markers gone; its
// preview line is plain text (no markers, a link as its label). Both leave snake_case, *.js globs and "2 * 3" alone. Desktop and phone.
// node app/test/e2e-sidebar-md.mjs <throwaway base> <its scratch dir> [screenshot dir]
// Writes four short transcripts in <scratch>/sidebar-md-e2e (cleanup.mjs removes them).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ? path.join(process.env.PLAYWRIGHT_DIR, 'playwright') : 'playwright');
const [BASE, SCR, SHOTS] = process.argv.slice(2);
if (!BASE || !SCR) { console.error('usage: e2e-sidebar-md.mjs <base> <scratch dir> [screenshot dir]'); process.exit(2); }
const exe = SHELL_EXE;
let bad = 0; const check = (name, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + more}`); if (!ok) bad++; };

const cwd = path.join(fs.realpathSync(SCR), 'sidebar-md-e2e'); fs.mkdirSync(cwd, { recursive: true });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(proj, { recursive: true });
const write = (title, replyText, k) => {
	const id = randomUUID(); let parent = null, t = Date.now() - 60_000 * (k + 1); const lines = [];
	const add = (type, message, extra = {}) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString(), ...extra })); parent = uuid; };
	add('user', { role: 'user', content: [{ type: 'text', text: 'sidebar md test' }] }, { origin: { kind: 'human' } });
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: replyText }] });
	lines.push(JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id }));
	fs.writeFileSync(path.join(proj, id + '.jsonl'), lines.join('\n') + '\n');
	return id;
};
const A = write('Fix **Sync Panel** upload _today_', 'Uploaded as **build 2601020304**. Apple processes it *next*.', 0);
const B = write('Rename snake_case_name in *.js', 'Checked 2 * 3 * 4 in /home/user/my_dir/__init__.py and https://x.com/a_b_c/_d_', 1);
const C = write('Outage row', 'Written.\n\n[Network outage report](</srv/files/network-outage-report/a long folder name/that goes on/index.html>) and `notes.md` are ready', 2);
const E = write('Fold row', 'Intro\n\n**Automatic or by hand?** <b>By hand</b> is free.\n\n<details><summary>Sources</summary>\n\n- [One](https://example.com/1)\n\n</details>', 3);
await new Promise((r) => setTimeout(r, 4500)); // the server's list cache

const b = await chromium.launch({ executablePath: exe });
const errs = [];
for (const [name, vp, phone] of [['desktop', { width: 1280, height: 860 }, false], ['phone', { width: 390, height: 844 }, true]]) {
	const p = await b.newPage({ viewport: vp, isMobile: phone, hasTouch: phone, deviceScaleFactor: 2 });
	p.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
	await p.goto(BASE + '/'); await p.waitForSelector(`.srow[data-id="${A}"]`, { timeout: 20000 });
	if (phone && !(await p.evaluate(() => document.querySelector('.drawer-open')))) { await p.click('#menu', { timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); }
	for (const id of [E, C, B, A]) { await p.evaluate((id) => document.querySelector(`.srow[data-id="${id}"]`)?.scrollIntoView({ block: 'center' }), id); await p.waitForTimeout(300); } // previews load when a row is in view
	await p.waitForFunction((ids) => ids.every((id) => { const l2 = document.querySelector(`.srow[data-id="${id}"] .l2`); return l2 && !l2.classList.contains('pending'); }), [A, B, C, E], { timeout: 10000 }).catch(() => {});
	const row = (id) => p.evaluate((id) => {
		const r = document.querySelector(`.srow[data-id="${id}"]`); const n = r?.querySelector('.name'), l2 = r?.querySelector('.l2');
		const tags = (el) => [...(el?.querySelectorAll('strong, em') || [])].map((e) => `${e.tagName.toLowerCase()}:${e.textContent}`).join('|');
		return { name: n?.textContent, nameTags: tags(n), nameW: n && getComputedStyle(n.querySelector('strong') || n).fontWeight, l2: l2?.textContent, l2Tags: tags(l2), nameH: n?.getBoundingClientRect().height };
	}, id);
	const a = await row(A), bb = await row(B), c = await row(C), f = await row(E);
	check(`${name}: title bold and italic drawn, markers gone`, a.name === 'Fix Sync Panel upload today' && a.nameTags === 'strong:Sync Panel|em:today', JSON.stringify(a));
	check(`${name}: bold in a title is heavier than the title`, Number(a.nameW) >= 700, JSON.stringify(a));
	check(`${name}: title stays one line`, a.nameH > 0 && a.nameH < 26, JSON.stringify(a));
	check(`${name}: preview line is plain text`, a.l2 === 'Uploaded as build 2601020304. Apple processes it next.' && !a.l2Tags, JSON.stringify(a));
	check(`${name}: a link in the preview line is its label`, c.l2 === 'Network outage report and notes.md are ready' && !c.l2Tags, JSON.stringify(c));
	check(`${name}: no HTML tags, and the line above a closing fold`, f.l2 === 'Automatic or by hand? By hand is free.' && !f.l2Tags, JSON.stringify(f));
	check(`${name}: snake_case, *.js, paths, URLs and 2 * 3 stay as written`, bb.name === 'Rename snake_case_name in *.js' && !bb.nameTags && bb.l2 === 'Checked 2 * 3 * 4 in /home/user/my_dir/__init__.py and https://x.com/a_b_c/_d_' && !bb.l2Tags, JSON.stringify(bb));
	if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `sidebar-md-${name}.png`) });
	await p.close();
}
check('no page errors', !errs.length, errs.join(' | '));
await b.close();
console.log(bad ? `${bad} FAILED` : 'all passed');
process.exitCode = bad ? 1 : 0;
