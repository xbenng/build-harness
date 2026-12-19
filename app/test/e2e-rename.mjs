// node test/e2e-rename.mjs <base> <scratch dir>: /rename in the message box. On a THROWAWAY instance: makes one chat, has one real
// (cheap, the instance's DEFAULT_MODEL) turn about a made-up topic, then types "/rename" (Haiku names it from the chat) and
// "/rename <words>" (that name), checking the header, the list and the transcript's custom-title line. Nothing reaches Claude as a
// "/rename" message.
import { chromium } from 'playwright';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', CWD = process.argv[3];
const EXE = SHELL_EXE;
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const api = async (method, url, body) => { const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const { j: { id } } = await api('POST', '/api/sessions', { cwd: CWD }); if (!id) { console.log('FAIL create session'); process.exit(1); }
const before = await api('POST', `/api/sessions/${id}/autoname`);
check('autoname before any message is refused (409)', before.status === 409, JSON.stringify(before));

const browser = await chromium.launch({ executablePath: EXE });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
const posted = []; page.on('request', (q) => { if (q.url().endsWith(`/api/sessions/${id}/messages`)) posted.push(q.postDataJSON()?.text); });
await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#input'); await page.waitForTimeout(800);
const say = async (t) => { await page.fill('#input', ''); await page.focus('#input'); await page.keyboard.type(t); await page.keyboard.press('Enter'); };
await say('Reply in one short sentence: what colour do you get mixing blue and yellow paint? Then, in a second sentence, name a vegetable of that colour.');
const idle = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { const s = (await api('GET', `/api/sessions/${id}`)).j.status; if (s && s.state === 'idle' && !s.queued?.length) return true; await page.waitForTimeout(1000); } return false; };
await page.waitForTimeout(1500);
check('the turn finished', await idle(120_000));

const title = () => page.evaluate(() => document.getElementById('title').textContent);
const row = () => page.evaluate((i) => [...document.querySelectorAll('#sessions .srow')].find((r) => r.dataset.id === i || r.closest('[data-id]')?.dataset.id === i)?.textContent || '', id);
const t0 = await title();
await page.focus('#input'); await page.keyboard.type('/ren');
const listed = await page.evaluate(() => [...document.querySelectorAll('#slash .slitem')].map((b) => b.textContent));
check('/ren lists /rename with its hint', listed.some((t) => t.startsWith('/rename') && /summary/.test(t)), JSON.stringify(listed));
await page.fill('#input', '');
const answer = page.waitForResponse((r) => r.url().endsWith(`/api/sessions/${id}/autoname`), { timeout: 90_000 });
await say('/rename');
const t1 = (await (await answer).json()).title;
await page.waitForFunction((t) => document.getElementById('title').textContent === t, t1, { timeout: 5000 }).catch(() => {});
check('/rename alone gives a new title from the chat', Boolean(t1) && /green|paint|colou?r|blue|yellow|mix/i.test(t1) && (await title()) === t1, `${t0} -> ${t1}, header ${await title()}`);
check('…the toast says so', (await page.evaluate(() => document.getElementById('toast').textContent)).includes(t1));
check('…the box is empty again', (await page.inputValue('#input')) === '');
const st = (await api('GET', `/api/sessions/${id}`)).j.status;
check('…and the server has it', st?.title === t1, st?.title);

await say('/rename   My   chosen name ');
await page.waitForFunction(() => document.getElementById('title').textContent === 'My chosen name', null, { timeout: 10_000 }).catch(() => {});
check('/rename <words> uses those words', (await title()) === 'My chosen name', await title());
await page.waitForTimeout(1500);
check('…and the sidebar row shows it', (await row()).includes('My chosen name') || (await page.evaluate(() => document.getElementById('sessions').textContent.includes('My chosen name'))));

// a name typed while the model is still thinking wins over the model's answer
const slow = api('POST', `/api/sessions/${id}/autoname`);
await page.waitForTimeout(150);
await api('PATCH', `/api/sessions/${id}`, { title: 'Typed meanwhile' });
const late = await slow;
check('a rename made while it was thinking stands', late.j.superseded === true && (await api('GET', `/api/sessions/${id}`)).j.status?.title === 'Typed meanwhile', JSON.stringify(late.j));
// the transcript's last custom-title line is the name (Claude Code's own /rename reads the same)
const projects = path.join(process.env.HOME, '.claude', 'projects');
const file = readdirSync(projects).map((d) => path.join(projects, d, `${id}.jsonl`)).find(existsSync);
const lines = file ? readFileSync(file, 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return {}; } }) : [];
const named = lines.filter((l) => l.type === 'custom-title').map((l) => l.customTitle);
check('transcript carries the names as custom-title lines, the hand-typed one last', named.includes(t1) && named.includes('My chosen name') && named.at(-1) === 'Typed meanwhile', JSON.stringify(named));
check('no "/rename" message went to Claude', posted.every((t) => !/^\/rename/.test(t || '')) && posted.length === 1, JSON.stringify(posted));
check('no page errors', !errors.length, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
