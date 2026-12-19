// Scheduled job runs in their own sidebar section (2026-11-29): the server's `job` mark, hidden by default with a count on the Recent
// label, the label's button and the section's Hide (shared pref showJobs; the ⏱ Jobs chip went 2026-11-30), the folded section, a job's runs, search, desktop and phone.
// node app/test/e2e-job-runs.mjs <throwaway base> <its scratch dir>
// Writes three `claude -p`-like transcripts and one Remote Control-like chat in <scratch>/nightly-e2e (cleanup.mjs removes them).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [BASE, SCR] = process.argv.slice(2);
if (!BASE || !SCR) { console.error('usage: e2e-job-runs.mjs <base> <scratch dir>'); process.exit(2); }
const exe = SHELL_EXE;
let bad = 0; const check = (name, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + more}`); if (!ok) bad++; };

const cwd = path.join(fs.realpathSync(SCR), 'nightly-e2e'); fs.mkdirSync(cwd, { recursive: true });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(proj, { recursive: true });
const write = (word, k, human) => {
	const id = randomUUID(); let parent = null, t = Date.now() - 3600_000 * (k + 1); const lines = [];
	const add = (type, message, extra = {}) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', entrypoint: 'sdk-cli', cwd, sessionId: id, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString(), ...extra })); parent = uuid; };
	add('user', { role: 'user', content: [{ type: 'text', text: `jobrunstest ${word}` }] }, human ? { origin: { kind: 'human' } } : {});
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: `done ${word}` }] });
	fs.writeFileSync(path.join(proj, id + '.jsonl'), lines.join('\n') + '\n');
	return id;
};
const runs = ['alpha', 'beta', 'gamma'].map((w, k) => write(w, k, false)), chatId = write('delta', 0, true);
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
await new Promise((r) => setTimeout(r, 4500)); // the server's list cache
const list = (await api('GET', '/api/sessions?scope=main&limit=400&jobs=300')).sessions || [];
const byId = new Map(list.map((s) => [s.id, s]));
check('the three runs carry job "nightly-e2e"', runs.every((id) => byId.get(id)?.job === 'nightly-e2e'), JSON.stringify(runs.map((id) => byId.get(id)?.job)));
check('the human-origin chat in the same folder is not a job', byId.has(chatId) && !byId.get(chatId).job, JSON.stringify(byId.get(chatId)?.job));
check('showJobs starts unset (hidden)', (await api('GET', '/api/prefs')).showJobs !== true);

const b = await chromium.launch({ executablePath: exe });
const errs = [];
for (const [name, vp, phone] of [['desktop', { width: 1280, height: 860 }, false], ['phone', { width: 390, height: 844 }, true]]) {
	await api('PUT', '/api/prefs', { showJobs: false, tab: 'test' });
	const p = await b.newPage({ viewport: vp, isMobile: phone, hasTouch: phone });
	p.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
	await p.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); localStorage.removeItem('jobsOpen'); localStorage.removeItem('showJobs'); localStorage.removeItem('moreOpen'); } catch {} });
	await p.goto(BASE + '/'); await p.waitForSelector('.srow', { timeout: 20000 }); await p.waitForTimeout(600);
	if (phone && !(await p.evaluate(() => document.querySelector('.drawer-open')))) { await p.click('#menu', { timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); }
	const drawn = () => p.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id));
	const ids = await drawn();
	check(`${name}: runs hidden by default`, runs.every((id) => !ids.includes(id)));
	check(`${name}: the human chat is in the list`, ids.includes(chatId));
	const lbl = await p.textContent('.morelink').catch(() => '');
	check(`${name}: one "Hidden · Archived" link counts them, nothing else shows`, /Hidden · Archived\s*\d+/.test(lbl || '') && !(await p.$('.jobfold')) && !(await p.$('.jobstog')), lbl);
	check(`${name}: no Jobs chip (removed 2026-11-30)`, !(await p.$('.jobchip')));
	await p.click('.morelink'); await p.waitForTimeout(500);
	check(`${name}: the link opens it without touching the shared pref`, (await api('GET', '/api/prefs')).showJobs !== true);
	check(`${name}: the folded section shows`, await p.evaluate(() => Boolean(document.querySelector('.jobfold:not(.open)'))));
	check(`${name}: folded, no run is drawn`, (await drawn()).every((id) => !runs.includes(id)));
	await p.click('.jobfold'); await p.waitForTimeout(300);
	await p.click('.jobhead[data-job="nightly-e2e"]'); await p.waitForTimeout(500);
	const open = await drawn();
	check(`${name}: the job opens into its three runs, newest first`, runs.every((id, i) => open.indexOf(id) >= 0 && (i === 0 || open.indexOf(id) > open.indexOf(runs[i - 1]))), JSON.stringify(runs.map((id) => open.indexOf(id))));
	const t = await p.evaluate((id) => document.querySelector(`.jobrun .srow[data-id="${id}"] .name`)?.textContent, runs[0]);
	check(`${name}: a run is titled by when it ran`, /^(Today|Yesterday|\w{3} \d+) /.test(t || ''), t);
	const vis = await p.evaluate(() => { const ids = [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id); return ids.length; });
	check(`${name}: runs sit above Recent`, open.indexOf(runs[2]) < open.indexOf(chatId), `${open.indexOf(runs[2])} vs ${open.indexOf(chatId)} of ${vis}`);
	await p.click(`.jobrun .srow[data-id="${runs[1]}"]`); await p.waitForTimeout(800);
	check(`${name}: a run opens its chat`, (await p.evaluate(() => location.hash)).includes(runs[1]));
	if (phone && !(await p.evaluate(() => document.querySelector('.drawer-open')))) { await p.click('#menu', { timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); }
	await p.click('.morelink'); await p.waitForTimeout(500);
	const after = await drawn();
	check(`${name}: closing the link hides it again`, !(await p.$('.jobfold')));
	check(`${name}: the open run stays listed while hidden`, after.includes(runs[1]) && !after.includes(runs[0]));
	await p.close();
}
// another browser's change arrives on the feed
{
	const p = await b.newPage({ viewport: { width: 1280, height: 860 } });
	await p.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
	await p.goto(BASE + '/'); await p.waitForSelector('.srow', { timeout: 20000 }); await p.waitForTimeout(600);
	await api('PUT', '/api/prefs', { showJobs: true, tab: 'other' }); await p.waitForTimeout(1500);
	check('another browser turning it on shows the section here', Boolean(await p.$('.jobfold')));
	// the keyboard stays on the section's toggles when they are rebuilt; a run row keeps its real title for rename and toasts
	await p.focus('.jobfold'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
	const f1 = await p.evaluate(() => document.activeElement?.className || '');
	const wasOpen = f1.includes('open');
	if (!wasOpen) { await p.keyboard.press('Enter'); await p.waitForTimeout(300); }
	check('Enter on the folded row keeps the focus on it', (await p.evaluate(() => document.activeElement?.classList.contains('jobfold'))), f1);
	await p.focus('.jobhead[data-job="nightly-e2e"]'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
	check('Enter on a job head keeps the focus on it', await p.evaluate(() => document.activeElement?.matches('.jobhead[data-job="nightly-e2e"]')));
	const real = await p.evaluate((id) => document.querySelector(`.jobrun .srow[data-id="${id}"]`)?._s?.title, runs[0]);
	check('a run row keeps its real title underneath', /jobrunstest alpha/.test(real || ''), String(real));
	await api('PUT', '/api/prefs', { showJobs: false, tab: 'other' }); await p.waitForTimeout(1500);
	check('and off hides it', !(await p.$('.jobfold')));
	// search follows the same filter (2026-12-02): hidden runs stay out of it, one line counts them and its button shows them, tagged
	await p.fill('#sq', 'jobrunstest beta'); await p.waitForTimeout(2500);
	const gone = await p.evaluate((id) => !document.querySelector(`#sessions .srow[data-id="${id}"]`), runs[1]);
	const line = await p.evaluate(() => document.querySelector('#sessions .jobhits')?.textContent || '');
	check('search leaves a hidden run out and says so', gone && /matching job run.* hidden/.test(line), line);
	await p.click('#sessions .jobhits button'); await p.waitForTimeout(2500);
	const hit = await p.evaluate((id) => { const r = document.querySelector(`#sessions .srow[data-id="${id}"]`); return r ? r.querySelector('.jobtag')?.textContent || 'untagged' : null; }, runs[1]);
	check('its show button brings the run back, tagged as a job', /job/.test(hit || ''), String(hit));
	await p.close();
}
check('no page errors', !errs.length, errs.join(' | '));
await b.close();
console.log(bad ? `${bad} FAILED` : 'all ok');
process.exitCode = bad ? 1 : 0;
