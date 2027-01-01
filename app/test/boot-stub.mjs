// Stubbed-page check of the page's boot order, no server: node test/boot-stub.mjs [--record]
// The app.js split moves code into js/*.js behind initX(ctx) calls, and the order of those calls is the order in which the page
// registers its listeners, timers and observers. Git cannot see that order, and the other checks only notice a page that throws at
// load. This records the synchronous boot: from the first module's top level to the last line of app.js (the stub serves app.js
// with one marker line appended, which ends the record). It records every addEventListener (target, type, c = capture, p = passive,
// o = once), setTimeout and setInterval with its delay, requestAnimationFrame, construction and observe() of IntersectionObserver,
// MutationObserver and ResizeObserver, fetch and EventSource, in order. Each record is keyed by the source text of the innermost
// frame in app.js or js/*.js (and of the frame below it when that is a js/core.js helper such as h() or api()), so a line moved
// verbatim into a module compares equal. In the key, app.R, app.stuck, app.stale and app.ACCENT read as R, stuck, stale and ACCENT,
// and a trailing // comment is dropped. Runs on a phone and a desktop with a chat open, on a popped-out chat, and on the viewer in a
// tab of its own. The golden (boot-stub.golden.json) was recorded on master c41e521, the single-file app.js before wave 3 (re-recorded 2026-11-28 with the swipe-up-to-send listeners on #composer .box, and again that day for the convo bar's keyboard-first swipe: only the text of its message listener changed; once more for the desk view's #open-desk, frame message and #deskpill listeners; 2026-11-29 the #open-archive listener went with the archive button, and the split view added its dock listeners). Also re-recorded 2026-11-29 for js/notices.js (native notifications: presence listeners, the 45 s report, #bell,
// GET /api/push/state; additions only; 2026-11-30 that fetch's record moved with the native app's push bridge; 2026-11-30 the Views menu's toggle, close and label-observer records went with the menu itself; 2026-11-30 swipe-up-to-send listeners on #bd-capture; 2026-11-30 js/stash.js: its storage, ⌃S keydown, ↑ hold touch and #composer click listeners, additions only). 2026-12-01 tunnel machines in a chat: #deskpill's click listener text, and a capture click listener on document for the transcript's [data-desk] links, and a storage listener for the closed-dock cache (desk-shut). 2026-12-01 ⌃G search everything: #saopen click listener, additions only. 2026-12-02 ⌃O/⌥O pop-out key: one window keydown listener in initShell (desktop, not popped out), additions only. 2026-12-03 ⌘-click / ⌘Enter open links in a new window: a capture click and a capture keydown listener on window in initShell, additions only. 2026-12-03 the sidebar's calm order (js/calm-order.js): its pointer, touch, wheel, scroll and key listeners on #sessions and a visibilitychange on document, additions only. 2026-12-03 the chat header's centred title (js/session.js sides()): one ResizeObserver on #top, #menu and .hacts, additions only (the later ResizeObservers' numbers moved up by one). 2026-12-11 a sidebar row's menu from the keyboard (js/row-menu-key.js): #sessions keydown, a capture contextmenu on document, additions only. MOVES 2026-12-04 Taller rows: the trackpad's swipe to archive adds a wheel listener on #sessions (js/row-wheel.js), additions only. Re-recorded 2026-12-05 after diffing master's and the branch's records: 0109afba moved #sheet's touch listeners into js/swipe-away.js (el. for sh.) and added its wheel listener (not re-recorded then: smoke was red), and the composer swipe down (js/composer.js) replaced app.js's four #composer touch listeners in place, touchmove now not passive. 2026-12-06 reading up while a reply streams (app.js $log block): #log's wheel and touchstart listeners rewritten in place, its boot-time touchmove gone (touchmove and touchend now go on the touched element per touch), the $log ResizeObserver also checks held. 2026-12-06 New opens the Quick thought box first: the #new click listener's text (newChat), in place. 2026-12-07 the message box re-measures on a window resize (js/composer.js grow(), no stray scrollbar): one window resize listener (rAF-throttled), additions only. 2026-12-07 the floating desktop (js/desk-pip.js): its handle, grip and four button listeners and one ResizeObserver on #chat and #composer, additions only (the dock's own ResizeObserver is #8 now). Re-recorded 2026-12-07 (gesture conflicts): a capture touchstart on document (a second finger ends the sidebar stroke) and on #sheet (swipeClose, the same), the sidebar's touchend/touchcancel line's text in place; and master's #pipshare and #pippop click listeners (the floating desktop's share and pop-out buttons, not re-recorded when they came), additions only. 2026-12-10 the usage pace tick (js/settings.js paceLoad): capture pointerover, pointerdown and focusin listeners on document that load js/usage-pace.js on first use, additions only. 2026-12-11 those three went again: js/usage-pace.js now loads when the usage bars are drawn (their pace colours), removals only.
// (2026-12-08: one more window message listener, js/convo.js voice actions and chip, voice intents stage 2. 2026-12-09: five mouse listeners
// on #sheet, swipeClose's mouse drag, design guide batch 1; window auxclick and mousedown, middle click on an inline preview, js/shell.js.) MOVES 2026-12-10 links to one transcript item and public sharing (js/chat-sheets.js): a 'share-item' listener, a capture click (a reply's ⋯ button), a contextmenu, and capture pointerdown/move/up/cancel (a long press on a step's head) on document, additions only.
// (2026-12-10: two #sessions listeners, touchstart capture and contextmenu, for the custom sections' header menu, js/sections.js; re-recorded, additions only.)
// (2026-12-13: one window message listener for the conversation bar's playing sentence, js/spoken-view.js; re-recorded, additions only.)
// (2026-12-14: one capture keydown listener on window that stops keys an IME is composing, js/keys.js initImeGuard(), first thing after app.js's imports; and the ⌃E, ⌃B, viewer Esc and rewind-picker listeners' text in place (letter(), composing(), key repeat); re-recorded.)
// (2026-12-22, public sync: #24's window resize listener text in place plus a ResizeObserver on #input (the later ResizeObservers' numbers moved up by one), and #55's window build-shortcuts listener; re-recorded, additions only.)
// (2026-12-24, public sync: #139's text of the #bgbar one-second interval, in place; re-recorded, nothing else moved.)
// (2026-12-23: a touch whose element is redrawn mid-stroke, js/gesture.js followTouch: the text of #sheet's touchmove (swipeClose), app.js's document touchstart and initWideFilesSwipe's document touchmove/touchend/touchcancel, in place; re-recorded, 17 records changed, none added or removed.)
// (2026-12-14: keyboard everywhere: #sheet keydown (Tab wraps, js/sheets.js), #bd-tabs keydown (js/tabkeys.js), a window keydown and a capture #input keydown (js/shortcuts.js); re-recorded, additions only.)
// (2026-12-19: the floating desktop's More controls: #piptools click and #pipmove keydown listeners, js/desk-pip.js; re-recorded, additions only.)
// (2026-12-11: the /api/me fetch's key text gained paintNotFrom(), build rows' "not from Ben" name, js/sysmsg.js; re-recorded, same order and count.)
// (2026-12-16: one window storage listener, the open chat's draft written by another window, js/composer.js (Quick thought ⌘Enter on Continue here); re-recorded, additions only.)
// (2026-12-16: the ⌃1-9 hints' window keyup listener text changed (held(): ⌃ or ⌃⇧, js/keyhints.js); re-recorded, text only.)
// (2026-12-19: the usage bars' 10-minute setInterval went (js/settings.js now sets one timeout at a time, brought forward near a limit; lib/usage-live.mjs pushes), and the visibilitychange listener's text changed; re-recorded, removals and text only.)
// (2026-12-20: one ResizeObserver on div.vp-watch at the end of app.js's fit() wiring (the keyboard counted twice on iOS 26), #7; the later observers are #8 and #9 now; re-recorded, additions only.)
// (2026-12-23: the ↓ button's one click listener became js/gesture.js's touchstart/touchmove/touchcancel/touchend + click (a tap mid-coast on a phone); re-recorded, that spot only.)
// (2027-01-01: one pointerenter listener on #sessions, which loads js/row-double.js when the pointer first comes to the list; re-recorded, additions only.)
// lists the changes made to the order on purpose since then; they are applied to the golden before comparing. --record rewrites the
// golden from this tree (a deliberate new order: re-record, or add the change to MOVES).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const GOLDEN = path.join(import.meta.dirname, 'boot-stub.golden.json');
const RECORD = process.argv.includes('--record');
const golden = !RECORD && existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
const got = {};

// The changes made to the boot order on purpose since the golden was recorded. Each one takes the records whose line matches `what`
// out of the golden and puts them back, in their order, just before the first record that matches `before`.
const MOVES = [
	// wave 3 (2026-11-27): initScrollMemory runs before initHistory and initSession, because they take SP and spRestore by value. Its
	// keydown/pointerdown capture pair now registers just before the history's prefetch observer. In the single-file app.js it came
	// after the jump anchor's (JA) pair. The two pairs reset different state, so their order does not matter
	// (docs/features/architecture-and-roadmap.md, "app.js split, wave 3", Init order).
	{ what: /\| for \(const t of \['keydown', 'pointerdown'\]\) document\.addEventListener\(t, \(\) => \{ SP\.hold = null; SP\.quiet = 0; \}, true\);$/, before: /^new IntersectionObserver#\d+ \{"threshold":0\.5\} \| const pfObserver = / },
];

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const SCENES = [
	['phone', `#/s/${A}`, 'phone, a chat open'],
	['desktop', `#/s/${A}`, 'desktop, a chat open'],
	['desktop', `?pop=1#/s/${A}`, 'desktop, a popped-out chat'],
	['desktop', '#/view?p=%2Ftmp%2Fboot-stub.txt', 'desktop, the viewer in a tab of its own'],
];

// In the page, before any of its scripts: wrap what registers, and record each call with its stack until app.js's last line runs.
// The page's own scripts are modules (strict); this init script is not, so a bare addEventListener() call reaches the wrapper with
// `this` = window.
const RECORDER = () => {
	const B = { rec: [], done: false };
	Object.defineProperty(window, '__boot', { value: B });
	const origin = location.origin + '/';
	const frames = () => {
		const lim = Error.stackTraceLimit; Error.stackTraceLimit = 60;
		const stack = new Error().stack || ''; Error.stackTraceLimit = lim;
		const out = [];
		for (const l of stack.split('\n')) { const m = /(https?:\/\/[^\s()]+):(\d+):\d+\)?\s*$/.exec(l); if (m && m[1].startsWith(origin)) out.push(m[1].slice(origin.length - 1).replace(/[?#].*$/, '') + ':' + m[2]); }
		return out;
	};
	const add = (what) => { if (!B.done) B.rec.push({ what, at: frames() }); };
	const desc = (t) => {
		try {
			if (t === window) return 'window';
			if (t === document) return 'document';
			if (t instanceof Element) {
				if (t.id) return '#' + t.id;
				const cls = typeof t.className === 'string' && t.className.trim() ? '.' + t.className.trim().split(/\s+/).join('.') : '';
				const up = t.parentElement?.closest('[id]');
				return t.tagName.toLowerCase() + cls + (up ? ' in #' + up.id : t.isConnected ? '' : ' (detached)');
			}
			if (t instanceof MediaQueryList) return `matchMedia(${t.media})`;
			if (window.VisualViewport && t instanceof VisualViewport) return 'visualViewport';
			if (window.FontFaceSet && t instanceof FontFaceSet) return 'document.fonts';
			return t?.constructor?.name || String(t);
		} catch { return '?'; }
	};
	const json = (o) => (o === undefined ? '' : ' ' + JSON.stringify(o, (k, v) => (v instanceof Element ? desc(v) : v)));
	const flags = (o) => { const x = o && typeof o === 'object' ? o : { capture: Boolean(o) }; const f = (x.capture ? 'c' : '') + (x.passive ? 'p' : '') + (x.once ? 'o' : ''); return f ? ' ' + f : ''; };
	const ael = EventTarget.prototype.addEventListener;
	EventTarget.prototype.addEventListener = function (type, fn, o) { const self = this ?? window; add(`on ${desc(self)} ${type}${flags(o)}`); return ael.call(self, type, fn, o); };
	const st = window.setTimeout, si = window.setInterval, raf = window.requestAnimationFrame, f0 = window.fetch;
	window.setTimeout = function (fn, ms, ...a) { add(`timeout ${Number(ms) || 0}`); return st.call(window, fn, ms, ...a); };
	window.setInterval = function (fn, ms, ...a) { add(`interval ${Number(ms) || 0}`); return si.call(window, fn, ms, ...a); };
	window.requestAnimationFrame = function (fn) { add('raf'); return raf.call(window, fn); };
	const ids = (s) => s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID');
	window.fetch = function (input, init) { try { const u = new URL(typeof input === 'string' ? input : input.url, location.href); add(`fetch ${init?.method || 'GET'} ${ids(u.pathname + u.search)}`); } catch {} return f0.call(window, input, init); };
	const ES = window.EventSource;
	if (ES) window.EventSource = class extends ES { constructor(u, o) { super(u, o); try { const x = new URL(u, location.href); add(`es ${ids(x.pathname + x.search)}`); } catch {} } };
	for (const name of ['IntersectionObserver', 'MutationObserver', 'ResizeObserver']) {
		const O = window[name]; if (!O) continue;
		let n = 0;
		const W = class extends O {
			constructor(cb, o) { super(cb, o); this.__n = ++n; add(`new ${name}#${this.__n}${json(o)}`); }
			observe(t, o) { add(`observe ${name}#${this.__n} ${desc(t)}${json(o)}`); return super.observe(t, o); }
		};
		Object.defineProperty(W, 'name', { value: name });
		window[name] = W;
	}
	window.__bootDone = () => { B.done = true; };
};

// the key of a record: what it was, then the source line that made it (read from the files this tree serves)
const files = new Map();
const lineOf = (loc) => {
	const m = /^(\/[\w./-]+):(\d+)$/.exec(loc); if (!m) return '?';
	const f = path.join(PUBLIC, m[1]);
	if (!files.has(f)) files.set(f, existsSync(f) ? readFileSync(f, 'utf8').split('\n') : []);
	let s = (files.get(f)[Number(m[2]) - 1] || '').trim();
	s = s.replace(/\bapp\.(R|stuck|stale|ACCENT_OVER|ACCENT|ACOL|FONT)\b/g, '$1').replace(/([;)}])\s+\/\/ .*$/, '$1');
	return s.length > 160 ? s.slice(0, 160) + '…' : s;
};
const OWN = /^\/(app\.js|js\/[\w-]+\.js):\d+$/;
const keyOf = (r) => {
	const own = r.at.filter((l) => OWN.test(l));
	if (!own.length) return null; // a vendor script's or index.html's own
	let line = `${r.what} | ${lineOf(own[0])}`;
	if (own[0].startsWith('/js/core.js:') && own[1]) line += ` < ${lineOf(own[1])}`;
	return { line, where: own.slice(0, 3).join(' < ') };
};
const applyMoves = (lines) => {
	let out = lines.slice();
	for (const mv of MOVES) {
		const pick = out.filter((l) => mv.what.test(l)); if (!pick.length) continue;
		out = out.filter((l) => !mv.what.test(l));
		const at = out.findIndex((l) => mv.before.test(l));
		if (at < 0) return { out: lines, err: `MOVES: nothing matches ${mv.before}` };
		out.splice(at, 0, ...pick);
	}
	return { out };
};

const browser = await launch();
try {
	for (const [kind, hash, name] of SCENES) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, { api: { 'GET /api/sessions': { sessions: [{ id: A, cwd: '/tmp/boot', account: 'personal', project: 'boot', title: 'Boot chat', last: 1, createdAt: 1, state: 'asleep', asks: [], queued: 0 }] } } });
		await page.addInitScript(RECORDER);
		await page.route((u) => u.pathname === '/app.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(path.join(PUBLIC, 'app.js'), 'utf8') + '\nwindow.__bootDone?.();\n' }));
		await page.goto(stub.url(hash));
		const done = await waitFor(() => page.evaluate(() => window.__boot?.done), { timeout: 10000 });
		const recs = done ? await page.evaluate(() => window.__boot.rec) : [];
		await page.context().close();
		check(`${name}: the boot ran to the last line of app.js`, Boolean(done), stub.errors.slice(0, 3).join(' | '));
		if (!done) continue;
		const keys = recs.map(keyOf).filter(Boolean), lines = keys.map((k) => k.line);
		got[name] = lines;
		if (RECORD) { check(`recorded ${name}`, true, `${lines.length} records`); continue; }
		const want = golden[name];
		if (!want) { check(`${name}: in the golden`, false, 'run with --record'); continue; }
		const { out, err } = applyMoves(want);
		const i = lines.findIndex((l, n) => l !== out[n]), same = !err && i < 0 && lines.length === out.length;
		const at = i < 0 ? Math.min(lines.length, out.length) : i;
		check(`${name}: the boot registers ${lines.length} things in the recorded order`, same, same ? '' : err || `first difference at record ${at} of ${lines.length} (recorded ${out.length})\n   got:  ${lines[at] ?? '(nothing)'}${keys[at] ? `\n         at ${keys[at].where}` : ''}\n   want: ${out[at] ?? '(nothing)'}`);
	}
} finally { await browser.close(); }
if (RECORD) { writeFileSync(GOLDEN, JSON.stringify(got, null, 1) + '\n'); console.log(`wrote ${GOLDEN}`); }
summary();
