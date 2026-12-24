// A stubbed build page without a server: Playwright serves app/public (any path) and /vendor/* from disk, answers /api/* from a
// table ({} by default) and replaces EventSource with a fake the test pushes events into. Works whether app.js is a classic
// script or an ES module (it serves whatever the page asks for under public/).
//   const stub = await installStub(page, { api: { 'GET /api/sessions': { sessions: [...] }, '/api/x': (req) => ({...}) },
//                                           streams: { '/events': [helloEvent, ...] } });
//   await page.goto(stub.url('#/s/ID'));   stub.push('/events', { t: 'assistant', ... });   stub.errors / stub.calls
// api keys: 'METHOD /path' or '/path' (any method), a string, or a RegExp; values: a body, or (req) => body | { status, body }.
// streams: URL substring or RegExp -> events delivered, in order, right after the fake stream opens.
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const APP = path.join(import.meta.dirname, '..');
const PUBLIC = path.join(APP, 'public');
export const ORIGIN = 'http://build.test';
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream' };

// /vendor/<name> -> node_modules path, read from server.mjs so the two cannot drift
export function vendorMap() {
	const src = readFileSync(path.join(APP, 'server.mjs'), 'utf8');
	const body = /const VENDOR = \{([\s\S]*?)\};/.exec(src)?.[1] || '';
	const map = {};
	for (const m of body.matchAll(/'([^']+)':\s*'([^']+)'/g)) map[m[1]] = m[2];
	return map;
}
const VENDOR = vendorMap();
const MODULES = process.env.VENDOR_MODULES || path.join(APP, 'node_modules');

const DEFAULTS = {
	'/api/me': { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30, site: { origin: 'https://build.example.test', userName: 'Ben', hostLabel: 'srv100', hostmon: null, vscodeTunnel: 'srv100' } }, // live's settings (lib/site.mjs)
	'/api/auth/state': { hasPasskeys: false, unlocked: true, passkeys: [] },
	'/api/sessions': { sessions: [] },
	'/api/projects': { projects: [] },
	'/api/accounts': { accounts: [{ name: 'personal' }], default: 'personal' },
	'/api/prefs': {},
};

const matches = (key, method, pathname) => {
	if (key instanceof RegExp) return key.test(pathname);
	const m = /^([A-Z]+) (.*)$/.exec(key);
	return m ? m[1] === method && m[2] === pathname : key === pathname;
};

export async function installStub(page, { api = {}, streams = {}, origin = ORIGIN } = {}) {
	const stub = { errors: [], calls: [], origin, url: (hash = '') => `${origin}/${hash}` };
	page.on('pageerror', (e) => stub.errors.push('pageerror: ' + e.message));
	page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) stub.errors.push('console: ' + m.text()); });

	const streamList = Object.entries(streams).map(([k, evs]) => [k instanceof RegExp ? { re: k.source, flags: k.flags } : { sub: k }, evs]);
	await page.addInitScript((list) => {
		const all = (window.__stubES = []);
		class FakeES extends EventTarget {
			constructor(url) {
				super(); this.url = new URL(url, location.href).href; this.readyState = 0; this.withCredentials = false; all.push(this);
				const entry = list.find(([k]) => (k.re ? new RegExp(k.re, k.flags).test(this.url) : this.url.includes(k.sub)));
				setTimeout(() => {
					if (this.readyState === 2) return;
					this.readyState = 1; this.dispatchEvent(new Event('open')); this.onopen?.(new Event('open'));
					for (const ev of entry?.[1] || []) this._emit(ev);
				}, 0);
			}
			_emit(ev, id) { if (this.readyState === 2) return; const m = new MessageEvent('message', { data: typeof ev === 'string' ? ev : JSON.stringify(ev), lastEventId: id == null ? '' : String(id) }); this.dispatchEvent(m); this.onmessage?.(m); }
			close() { this.readyState = 2; }
		}
		FakeES.CONNECTING = 0; FakeES.OPEN = 1; FakeES.CLOSED = 2;
		window.EventSource = FakeES;
	}, streamList);

	// push(match, event): to every open fake stream whose URL contains `match` (string) or matches it (RegExp); push(event) = all of them
	stub.push = (match, ev) => {
		if (ev === undefined) { ev = match; match = ''; }
		const m = match instanceof RegExp ? { re: match.source, flags: match.flags } : { sub: match };
		return page.evaluate(([m, ev]) => { let n = 0; for (const es of window.__stubES) if (es.readyState !== 2 && (m.re ? new RegExp(m.re, m.flags).test(es.url) : es.url.includes(m.sub))) { es._emit(ev); n++; } return n; }, [m, ev]);
	};
	stub.streams = () => page.evaluate(() => window.__stubES.filter((e) => e.readyState !== 2).map((e) => e.url));

	await page.route('**/*', async (route) => {
		const req = route.request(); const u = new URL(req.url());
		if (u.origin !== origin) return route.abort();
		const p = decodeURIComponent(u.pathname); const method = req.method();
		if (p.startsWith('/api/')) {
			stub.calls.push({ method, path: p + u.search, body: req.postData() });
			const hit = Object.entries(api).find(([k]) => matches(k, method, p));
			let out = hit ? hit[1] : (DEFAULTS[p] ?? {});
			if (typeof out === 'function') out = await out({ method, url: u, path: p, body: req.postData() });
			const wrapped = out && typeof out === 'object' && 'status' in out && 'body' in out;
			const status = wrapped ? out.status : 200, body = wrapped ? out.body : out;
			return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body ?? {}) });
		}
		const vendor = /^\/vendor\/(.+)$/.exec(p);
		const file = vendor ? (VENDOR[vendor[1]] && path.join(MODULES, VENDOR[vendor[1]])) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
		if (!file || !(vendor || file.startsWith(PUBLIC + path.sep)) || !existsSync(file) || statSync(file).isDirectory()) return route.fulfill({ status: 404, body: '' });
		return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: readFileSync(file) });
	});
	return stub;
}
