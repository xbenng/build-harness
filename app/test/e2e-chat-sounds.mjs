// Activity sounds for the open chat outside conversation mode (2026-12-08, js/chat-sounds.js): with the switch on, the page loads the
// module at start, the first tap unlocks audio, and the open chat's status and live events drive the conversation-mode engine. The
// status and events are fed straight to window.buildTaps (what js/session.js setStatus and js/transcript.js render call); an analyser
// on the AudioContext's destination tells sound from silence. Also: Settings' switch loads it on the spot; off = nothing loads.
// node app/test/e2e-chat-sounds.mjs <throwaway base>
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openAllSettings } from './lib/settings.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.argv[2] || 'http://localhost:3999';
let bad = 0; const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) bad++; };
const exe = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell');
const browser = await chromium.launch({ ...(existsSync(exe) ? { executablePath: exe } : {}), args: ['--autoplay-policy=no-user-gesture-required'] });
// every AudioContext the page makes gets an analyser on its destination: window.__level() = the loudest sample of the last 43 ms
const tap = () => { const AC = window.AudioContext; const all = []; window.AudioContext = class extends AC { constructor(...a) { super(...a); const an = this.createAnalyser(); an.fftSize = 2048; const mon = this.createGain(); mon.connect(super.destination); mon.connect(an); Object.defineProperty(this, 'destination', { get: () => mon }); all.push(an); } }; const buf = new Float32Array(2048); window.__level = () => { let m = 0; for (const an of all) { an.getFloatTimeDomainData(buf); for (const v of buf) m = Math.max(m, Math.abs(v)); } return m; }; };
const SOUND = 1e-3, QUIET = 2e-4;
try {
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
	await ctx.addInitScript(tap); await ctx.addInitScript(() => { localStorage.chatSounds = '1'; localStorage.voiceCuePerc = '0'; });
	const page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
	await page.goto(BASE + '/#/'); await page.waitForSelector('#open-settings', { state: 'attached' });
	await page.waitForFunction(() => window.buildTaps, null, { timeout: 5000 }).catch(() => {});
	check('switch on: the module is loaded at start', await page.evaluate(() => Boolean(window.buildTaps)));
	await page.mouse.click(5, 400); await page.waitForFunction(() => window.ActivityCues && window.buildTaps.debug().audio === 'running', null, { timeout: 5000 }).catch(() => {});
	check('the first tap unlocks audio and loads the sounds', await page.evaluate(() => window.buildTaps.debug().audio === 'running'));
	const st = (o) => page.evaluate((o) => window.buildTaps.status({ id: 'chat-a', asks: 0, secrets: 0, bgTasks: [], ...o }), o);
	const live = (ev) => page.evaluate((ev) => window.buildTaps.live(ev), ev);
	const dbg = () => page.evaluate(() => window.buildTaps.debug().state);
	const loudest = async (ms) => { let m = 0; for (let t = 0; t < ms; t += 50) { m = Math.max(m, await page.evaluate(() => window.__level())); await page.waitForTimeout(50); } return m; };
	await st({ state: 'idle' }); await page.waitForTimeout(200);
	await st({ state: 'running' });
	check('a turn starts: thinking, with the start cue', (await dbg()) === 'thinking' && await loudest(700) > SOUND);
	{ const g0 = await page.evaluate(() => window.buildTaps.debug().grains); for (let i = 1; i <= 40; i++) { await live({ t: 'thinking_tokens', tokens: i * 30 }); await page.waitForTimeout(200); }
	  const g = await page.evaluate(() => window.buildTaps.debug().grains) - g0; check(`the thinking stream (thinking_tokens) plays sparkles (${g} in 8 s)`, g >= 8); }
	await page.waitForTimeout(1800);
	{ const g0 = await page.evaluate(() => window.buildTaps.debug().grains); for (let i = 0; i < 20; i++) { await live({ t: 'delta', kind: 'thinking', text: 'checking the next few words ' }); await page.waitForTimeout(150); }
	  const g = await page.evaluate(() => window.buildTaps.debug().grains) - g0; check(`streamed thinking text plays word sparkles (${g} in 3 s)`, g >= 5); }
	{ const d0 = await page.evaluate(() => window.buildTaps.debug().subs); await page.waitForTimeout(1800); for (let i = 0; i < 12; i++) { await live({ t: 'sub_think', chars: 40, parent: 'x' }); await page.waitForTimeout(250); }
	  const d = await page.evaluate(() => window.buildTaps.debug().subs) - d0; check(`a subagent thinking (sub_think) sparkles while the main agent is quiet (${d})`, d >= 2); }
	await live({ t: 'assistant', blocks: [{ type: 'tool_use', id: 't1', name: 'Grep' }] });
	check('a Grep call: reading', (await dbg()) === 'reading');
	await live({ t: 'assistant', parent: 'x', blocks: [{ type: 'tool_use', id: 't9', name: 'Bash' }] });
	check('a subagent’s inner call changes nothing', (await dbg()) === 'reading');
	await live({ t: 'tool_result', id: 't1' }); await live({ t: 'assistant', blocks: [{ type: 'tool_use', id: 't2', name: 'Bash' }] });
	check('then a Bash call: tool', (await dbg()) === 'tool');
	await page.waitForTimeout(3300);
	check('a long turn: the tool loop plays', await loudest(2000) > SOUND);
	await live({ t: 'tool_result', id: 't2' }); await st({ state: 'idle' });
	check('the turn ends: finished, with its chord', (await dbg()) === 'finished' && await loudest(600) > SOUND);
	await page.waitForTimeout(1500);
	await st({ state: 'running' }); await page.waitForTimeout(300); await live({ t: 'result', isError: true }); await st({ state: 'idle' });
	check('a turn that ends in an error: error', (await dbg()) === 'error');
	await page.waitForTimeout(1200);
	await st({ state: 'running' }); await page.waitForTimeout(200); await st({ state: 'requires_action' });
	check('waiting on him (requires_action): question', (await dbg()) === 'question');
	await st({ id: 'chat-b', state: 'idle' });
	await page.waitForTimeout(300); // the cut fades in ~50 ms; the analyser holds the last 43 ms
	{ const d = await dbg(), q = await loudest(500); check(`switching to another chat cuts everything (${d}, ${q.toExponential(1)})`, d === null && q < QUIET); }
	await st({ id: 'chat-b', state: 'running', convo: true });
	check('conversation mode on that chat: silent here (its bar plays)', await loudest(900) < QUIET);
	await st({ id: 'chat-b', state: 'idle', convo: false });
	await page.evaluate(() => { localStorage.chatSounds = '0'; }); await st({ id: 'chat-b', state: 'running' });
	check('switch off: silent', await loudest(900) < QUIET);
	check(`no page errors${errs.length ? ': ' + errs.join('; ') : ''}`, errs.length === 0);
	await ctx.close();
	// off at start: nothing loads; Settings' switch loads it on the spot
	const c2 = await browser.newContext();
	const p2 = await c2.newPage(); await p2.goto(BASE + '/#/'); await p2.waitForSelector('#open-settings', { state: 'attached' }); await p2.waitForTimeout(800);
	check('switch off at start: the module is not loaded', await p2.evaluate(() => !window.buildTaps && !performance.getEntriesByType('resource').some((r) => /chat-sounds/.test(r.name))));
	await p2.evaluate(() => document.getElementById('open-settings').click()); await p2.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(p2);
	await p2.waitForSelector('#app-settings .sset[data-s="cues"] input.cue-chat');
	check('Settings: the switch is there, off', !(await p2.$eval('#app-settings input.cue-chat', (e) => e.checked)));
	await p2.click('#app-settings input.cue-chat'); await p2.waitForFunction(() => window.buildTaps, null, { timeout: 5000 }).catch(() => {});
	check('turning it on stores it and loads the sounds at once', (await p2.evaluate(() => localStorage.chatSounds)) === '1' && await p2.evaluate(() => Boolean(window.buildTaps)));
	await c2.close();
} finally { await browser.close(); }
console.log(bad ? `${bad} failed` : 'all passed'); process.exitCode = bad ? 1 : 0;
