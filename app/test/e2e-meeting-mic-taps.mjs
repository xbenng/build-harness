// Meeting panel: tapping Mic several times while it is still starting must not start several capture pipelines (Ben, 2026-11-19:
// "every utterance appears 3-4 times with the same timestamp, labeled Me and Speaker 2"). Each extra start used to leave an
// orphaned speech detector running that posted every utterance again. Also: a tap that stops the mic while it is starting stops it.
// Usage: node app/test/e2e-meeting-mic-taps.mjs <throwaway base> <fake-mic.wav>
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const [base, wav] = process.argv.slice(2);
if (!base || !wav) { console.error('usage: e2e-meeting-mic-taps.mjs <base> <fake-mic.wav>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json(); };
const projects = await api('GET', '/api/projects').catch(() => null);
const cwd = process.env.TEST_CWD || projects?.projects?.find((p) => p.name === 'Scratch')?.path;

const browser = await chromium.launch({
	executablePath: SHELL_EXE,
	args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required']
});
async function meeting() {
	const { id } = await api('POST', '/api/sessions', cwd ? { cwd } : {});
	await api('PATCH', `/api/sessions/${id}`, { meeting: true });
	const ctx = await browser.newContext({ permissions: ['microphone'] });
	const page = await ctx.newPage();
	await page.goto(`${base}/#/s/${id}`);
	const frame = page.frameLocator('#meeting iframe');
	await frame.locator('#mic').waitFor();
	return { id, page, frame, ctx };
}
async function lines(id) { // the transcript as the stream's backlog event gives it
	const r = await fetch(`${base}/api/meeting/${id}/events`); const rd = r.body.getReader(); let buf = '';
	for (let i = 0; i < 50; i++) {
		const { value, done } = await rd.read(); if (done) break; buf += new TextDecoder().decode(value);
		const ev = buf.split('\n').filter((l) => l.startsWith('data: ')).map((l) => { try { return JSON.parse(l.slice(6)); } catch { return null; } }).find((e) => e?.t === 'backlog');
		if (ev) { rd.cancel(); return ev.lines || []; }
	}
	rd.cancel(); return [];
}

console.log('-- three quick taps while starting = one mic');
const a = await meeting();
await a.frame.locator('#mic').evaluate((b) => { b.click(); b.click(); b.click(); }); // on, then two taps while it loads
await a.page.waitForTimeout(40_000);
const la = (await lines(a.id)).filter((l) => l.src === 'mic');
const close = la.filter((l, i) => la.some((o, j) => j !== i && Math.abs(o.at - l.at) < 400));
console.log(la.map((l) => `${new Date(l.at).toISOString().slice(17, 23)} ${l.text.slice(0, 30)}`).join('\n'));
check('lines arrived', la.length >= 3, `${la.length}`);
check('no utterance captured twice', close.length === 0, `${close.length} of ${la.length} lines have a twin`);
check('panel says listening once', (await a.frame.locator('#mic').getAttribute('aria-pressed')) === 'true');
await a.ctx.close();

console.log('-- tap on, tap off while it starts: stays off');
const b = await meeting();
await b.frame.locator('#mic').evaluate((x) => { x.click(); x.click(); });
await b.page.waitForTimeout(20_000);
check('no lines (it was switched off)', (await lines(b.id)).filter((l) => l.src === 'mic').length === 0);
check('button off', (await b.frame.locator('#mic').getAttribute('aria-pressed')) === 'false');
await b.ctx.close();
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
