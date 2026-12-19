// node test/e2e-feed.mjs [server base]: the sidebar's live feed recovers from a dead connection (Ben, 2026-11-19: "sometimes
// doesn't show new chats"). A THROWAWAY instance (see CLAUDE.md, "Testing"); the page talks to it through a TCP proxy in this
// script that can freeze the /api/feed connection (no data, no close: a Mac waking from sleep, a phone switching networks) or
// cut it. Each case creates a chat straight on the server while the feed is down, so its "changed" ping is lost, and checks
// that the new chat's row still appears. The proxy's port is the page's Origin, which the instance must allow: start it with
// ORIGINS=http://127.0.0.1:<PROXY_PORT> (plus its own) and run this with the same PROXY_PORT (default 3996). Creates empty chats only (shown for 2 min, never spoken to, dropped by the server).
import net from 'node:net';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3997';
const CWD = process.env.TEST_CWD; if (!CWD) { console.error('TEST_CWD = a project folder the test instance knows, e.g. its SCRATCH_DIR'); process.exit(2); }
const EXE = SHELL_EXE;
const up = new URL(BASE);
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the proxy: every client connection piped to the server; one whose first request is GET /api/feed is remembered
const feeds = new Set();
const proxy = net.createServer((c) => {
	const s = net.connect(Number(up.port), up.hostname); const pair = { c, s, frozen: false };
	// a keep-alive socket can carry other requests first: any request on it for the feed makes it the feed's (an SSE response never ends)
	c.on('data', (d) => { if (!feeds.has(pair) && /^GET \/api\/feed[ ?]/.test(d.toString('latin1', 0, 40))) { feeds.add(pair); c.on('close', () => feeds.delete(pair)); } });
	c.on('data', (d) => { if (!pair.frozen) s.write(d); }); s.on('data', (d) => { if (!pair.frozen) c.write(d); });
	c.on('error', () => s.destroy()); s.on('error', () => c.destroy()); c.on('close', () => s.destroy()); s.on('close', () => c.destroy());
});
await new Promise((r) => proxy.listen(Number(process.env.PROXY_PORT || 3996), '127.0.0.1', r));
const PAGE = `http://127.0.0.1:${proxy.address().port}`;
const freeze = () => { for (const p of feeds) p.frozen = true; return feeds.size; };
const cut = () => { for (const p of [...feeds]) if (p.frozen) { p.c.destroy(); p.s.destroy(); } };
const newChat = async () => { const r = await fetch(BASE + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: CWD, account: 'personal' }) }); const j = await r.json(); if (!r.ok) throw new Error(`create: ${r.status} ${JSON.stringify(j)}`); return j.id; };
const shown = (page, id) => page.evaluate((id) => Boolean(document.querySelector(`.srow[data-id="${id}"]`)), id);
async function waitShown(page, id, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await shown(page, id)) return Date.now() - t0; await sleep(500); } return -1; }

const browser = await chromium.launch({ executablePath: EXE });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.goto(PAGE + '/#/'); await page.waitForSelector('#sessions'); await sleep(2000);
check('feed connection seen by the proxy', feeds.size === 1, `${feeds.size}`);

// 0. control: a live feed shows a new chat at once
{ const id = await newChat(); const ms = await waitShown(page, id, 5000); check('live feed: a new chat appears', ms >= 0, `${ms} ms`); }

// 1. the feed dies WITH an error (server restart, network drop the browser notices): on reconnecting the list is reloaded
{
	freeze(); const id = await newChat(); await sleep(1500);
	check('cut feed: the chat is not there before the reconnect', !(await shown(page, id)));
	cut(); const ms = await waitShown(page, id, 10000);
	check('cut feed: the chat appears after the feed reconnects', ms >= 0, `${ms} ms`);
}

// 2. the feed dies SILENTLY (no error, no close): the beat watchdog reopens it and the list catches up
{
	await sleep(1000); const n = freeze(); const id = await newChat();
	const ms = await waitShown(page, id, 65000);
	check('frozen feed: the chat appears without any user action', ms >= 0, `${ms} ms, ${n} feed frozen`);
	check('frozen feed: a fresh feed connection was opened', [...feeds].some((p) => !p.frozen));
	cut();
}

check('no page errors', !errors.length, errors.join(' | '));
await browser.close(); proxy.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
