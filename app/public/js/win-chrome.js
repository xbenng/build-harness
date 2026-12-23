// The Windows app's window chrome (apps/windows, docs/features/windows-app.md "Window chrome"): no native title bar, the page's own top
// bars are the title bar. The app adds html.win-app before the page runs (its document-start script) and html.win-fullscreen in full
// screen; the CSS (app.css "Windows app window chrome") marks the top bars `app-region: drag`, which WebView2 turns into real title-bar
// behaviour (drag, double-click to maximise, right-click for the window menu). This module does what CSS cannot:
// - tells the app the page's background colour and top bar height (`{t:'chrome', bg, cap}`): its minimise / maximise / close buttons are
//   drawn natively over the top right of the page in that colour, that tall;
// - finds the bar that is under those buttons right now (the chat's top bar, the files pane's, a board's) and gives it .win-capt, which
//   leaves room for them.
// Does nothing outside the Windows app, nor in its Quick thought panel (no buttons there).
import { initFrameOpen } from './frame-open.js';
const BAR = 38; // px: the buttons' height when the page has no top bar to match
const CAPT = 140; // window px: the three 46 px buttons (CaptionButtons in apps/windows/src/Chrome.cs); page px = that / the app's zoom

export function initWinChrome() {
	const root = document.documentElement;
	if (window.buildNative?.platform !== 'windows' || /(^|[?&])panel=thought(&|$)/.test(location.search.slice(1))) return;
	initFrameOpen(); // the Desktop, terminal, meeting and Agents frames' windows (js/frame-open.js)
	const post = (o) => { try { window.webkit.messageHandlers.build.postMessage(o); } catch {} };
	root.classList.add('win-app');
	let marked = null, last = '', raf = 0;
	const capt = () => CAPT / (window.buildNative?.zoom || 1);
	// the bar under the buttons: the element at the top right, up to the first ancestor that spans the top edge to the right edge
	const barAt = () => {
		if (root.classList.contains('win-fullscreen')) return null;
		let el = document.elementFromPoint(innerWidth - capt() / 2, 8);
		for (; el && el !== document.body && el !== root; el = el.parentElement) {
			const r = el.getBoundingClientRect();
			if (r.top <= 1 && r.right >= innerWidth - 1 && r.height <= 120 && r.width >= capt()) return el;
		}
		return null;
	};
	const report = () => {
		raf = 0;
		const bar = barAt();
		if (bar !== marked) { marked?.classList.remove('win-capt'); bar?.classList.add('win-capt'); marked = bar; }
		const c = getComputedStyle(root).backgroundColor;
		const top = document.getElementById('top'), th = top?.getBoundingClientRect().height || 0;
		const cap = Math.round(bar ? bar.getBoundingClientRect().height : th > 0 ? th : BAR);
		const room = Math.round(capt()) + 8;
		const key = `${c}|${cap}|${room}`;
		if (c && key !== last) { last = key; root.style.setProperty('--win-capt', `${room}px`); post({ t: 'chrome', bg: c, cap }); }
	};
	const soon = () => { if (!raf) raf = requestAnimationFrame(report); };
	report();
	new MutationObserver(soon).observe(root, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
	const app = document.getElementById('app'); if (app) new MutationObserver(soon).observe(app, { attributes: true, attributeFilter: ['class'] });
	new MutationObserver(soon).observe(document.body, { childList: true });
	addEventListener('resize', soon);
	addEventListener('hashchange', soon);
	addEventListener('build-native-zoom', soon);
	document.addEventListener('transitionend', soon, true);
	// a pane opening or a view changing without any of the above: a cheap check while the window is in use
	setInterval(() => { if (document.visibilityState === 'visible') soon(); }, 1500);
}
