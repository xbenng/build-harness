// Markdown: escHtml, the maths and code-language extensions for marked, prettify (highlight.js / KaTeX), appRoute and md(), moved
// verbatim out of app.js (page modules, stage 5 s5w1 lane). md() calls three viewer helpers (localRef, fileUrl, linkFiles); the viewer is
// built after md is needed, so they arrive through `mdHooks`, which app.js fills right after initViewer (like hooks.locked in core.js).
// Nothing runs at load: initMarkdown() sets up marked once, adds the right-click selection of a link or path in rendered text,
// and returns md and the helpers app.js uses.
import { h, SITE } from '/js/core.js';
import { identicon } from '/js/marks.js';
import { wrapTable } from '/js/md-tables.js';
// Paths with spaces (2026-12-09): pure patterns, nothing runs at load. viewer.js's localRef() imports ABS_CODE_SP; lib/refs.mjs keeps a copy
// of both (test/refs.test.mjs checks they match).
/* A path with spaces (or other letters) in code (Ben, 2026-12-09: "handle file links with spaces"): `/mnt/…/QS 48V Report - Rev A0.pdf`.
   It must end in a file extension (or a "/" for a folder), and nothing in it may look like a command line: no " -x" flag, no
   second path after a space, no "script.sh arg", no shell characters. Kept apart from ABS_CODE so plain paths behave as before. */
export const ABS_CODE_SP = /^(?:~|\/(?:home|mnt|tmp))\/(?!.* -[\w-])(?!.* [/~])(?!.*\.(?:sh|bash|zsh|py|mjs|cjs|js|ts|rb|pl|exe) )[\p{L}\p{N}\p{M}_@+.\-/ ()&,'!\[\]{}#%]*?(?:\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)(?::\d+(?:-\d+)?)?|\/)$/u;

/* A link or picture to a local path with raw spaces (Ben, 2026-12-09): CommonMark ends a link destination at a space, so
   "[report](/mnt/a b/QS Report.pdf)" is not a link at all, only text (it needs "%20" or "<…>", which already work). Claude writes
   it that way anyway, so for a destination that starts like a local path (/home, /mnt, /tmp, ~/), holds a space and ends in a file
   extension (one level of brackets allowed: "Report (1).pdf"), it becomes the link or picture marked would have made. Anything
   else, web links included, is left to marked. */
export const SP_LINK = /^(!?)\[((?:\\.|[^[\]\\\n])*)\]\(((?:~|\/(?:home|mnt|tmp))\/(?:[^()<>\n]|\([^()<>\n]{0,200}\)){0,600}?\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)?)\)/;
export const spacedLink = { name: 'spacedLocalLink', level: 'inline', // no start(): marked's text rule already stops before every "[" and "!"
	tokenizer(src) { const m = SP_LINK.exec(src); if (!m || !m[3].includes(' ')) return undefined; return { type: m[1] ? 'image' : 'link', raw: m[0], href: m[3], title: null, text: m[2], tokens: this.lexer.inlineTokens(m[2]) }; } };
// chatTitle(id): a chat's title, or null when the page does not know that chat (app.js fills it from S.sessions)
export const mdHooks = { localRef: () => null, fileUrl: (p) => p, linkFiles: () => {}, chatTitle: () => null };
export function initMarkdown() {
marked.setOptions({ gfm: true, breaks: true });
/* Code colours and maths (Ben, 2026-11-16). highlight.js and KaTeX are served from /vendor/ (nothing leaves this box).
   DOMPurify strips classes, so a fenced block carries its language as data-lang and maths as data-tex; both are filled in
   after sanitizing, from text only. Maths: $…$ (opening $ at a word start, no space inside the dollars, closing $ not before
   a digit, so "$5 and $10" stays money; no " or ` between them, so shell such as "$D_TREE/x"; … "$(dirname …)" stays text: Ben,
   2026-12-23, it was one formula wider than the chat), $$…$$, \(…\) and \[…\]. */
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TEX_INLINE = /^(?:\$\$(?!\$)((?:\\[\s\S]|[^\\$])+?)\$\$|\$(?![\s$])((?:\\.|[^\\\n$"`])+?)(?<![\s\\])\$(?![\w$])|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\])/;
const TEX_BLOCK = /^(?:\$\$\n?((?:\\[\s\S]|[^\\$])+?)\n?\$\$|\\\[\n?([\s\S]+?)\n?\\\])[ \t]*(?:\n+|$)/;
const texHtml = (t) => `<span data-tex="${escHtml(t.text)}"${t.display ? ' data-disp="1"' : ''}>${escHtml(t.raw.trim())}</span>`;
marked.use({
	renderer: { code({ text, lang }) { const l = /^[\w+#.-]{1,30}/.exec(String(lang || '').trim())?.[0] || ''; return `<pre><code${l ? ` data-lang="${escHtml(l)}"` : ''}>${escHtml(text)}</code></pre>\n`; } },
	extensions: [
		spacedLink,
		{ name: 'texBlock', level: 'block', start(src) { const m = /(?:^|\n)(?:\$\$|\\\[)/.exec(src); return m ? m.index + (m[0][0] === '\n' ? 1 : 0) : undefined; },
			tokenizer(src) { const m = TEX_BLOCK.exec(src); if (m) return { type: 'texBlock', raw: m[0], text: (m[1] ?? m[2]).trim(), display: true }; },
			renderer(t) { return `<p>${texHtml(t)}</p>\n`; } },
		{ name: 'tex', level: 'inline',
			start(src) { for (let i = src.search(/[$\\]/); i >= 0 && i < src.length;) { if ((src[i] === '\\' ? /^\\[(\[]/.test(src.slice(i, i + 2)) : (i === 0 || /[\s([{>*_~|"'—–,;:=-]/.test(src[i - 1]))) && TEX_INLINE.test(src.slice(i))) return i; const n = src.slice(i + 1).search(/[$\\]/); if (n < 0) return undefined; i += n + 1; } return undefined; },
			tokenizer(src) { const m = TEX_INLINE.exec(src); if (m) return { type: 'tex', raw: m[0], text: (m[1] ?? m[2] ?? m[3] ?? m[4]).trim(), display: m[1] != null || m[4] != null }; },
			renderer: texHtml },
	],
});
function prettify(box, live) {
	if (window.hljs) for (const c of box.querySelectorAll('pre > code[data-lang]')) {
		const lang = c.dataset.lang.toLowerCase(), text = c.textContent;
		if (text.length > (live ? 20_000 : 200_000) || !hljs.getLanguage(lang)) continue;
		try { c.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; c.classList.add('hl'); } catch {}
	}
	for (const pre of box.querySelectorAll('pre')) { const l = pre.firstElementChild?.dataset?.lang; if (l) pre.dataset.lang = l; }
	if (window.katex) for (const el of box.querySelectorAll('[data-tex]')) {
		const disp = el.dataset.disp === '1';
		try { katex.render(el.dataset.tex, el, { displayMode: disp, throwOnError: false, strict: 'ignore', trust: false, maxExpand: 500 }); el.classList.add(disp ? 'mathd' : 'mathi'); } catch {}
	}
}
/* links to build itself (Ben, 2026-11-17: "build links clicked from within build just link direct without opening a new tab or
   reloading the page"): this page's origin or the configured one, path "/" (or none), and a hash route (#/s/<id>, #/board,
   #/jobs, #/view?p=…, or nothing = home). appRoute() answers the hash ('' for home), or null for any other link. Such a
   link keeps a real href (middle-click / ⌘-click still opens a tab); a plain click switches in place through go(), or for
   #/view opens the viewer over the chat without changing the address. Only absolute URLs, "/…" or "#/…" hrefs count. */
function appRoute(href) {
	const raw = String(href || '').trim(), abs = /^https?:\/\//i.test(raw);
	if (!abs && raw[0] !== '/' && !raw.startsWith('#/')) return null; // "index.html", "./x", "#heading", "#" stay what they were
	let u; try { u = new URL(raw, location.origin + '/'); } catch { return null; } // not location.href: a "#/…" link must not pick up this window's ?win=1 / ?pop=1
	if (u.origin !== location.origin && u.origin !== SITE.origin || u.pathname !== '/' || u.search) return null;
	const hsh = u.hash;
	if (!hsh || hsh === '#' || hsh === '#/') return abs || raw === '/' ? '' : null;
	return /^#\/(s\/[0-9a-f-]{36}|board|jobs|view\?p=.+)$/.test(hsh) ? hsh : null;
}
/* Chat links look like chats (Ben, 2026-11-30: "make sure the links are nice and pretty. should have identicon and be formatted
   nicely"): a link to a chat (#/s/<id>, as the buildctl tools hand out) becomes a chip, the chat's mark then its title; link text
   that is only the address or the id is replaced by the title (or "chat 1a2b3c4d" for a chat this page does not know), own text
   stays. A bare id of a chat the page knows, in plain text (not code, not inside a link), becomes the same chip. */
const UUID_G = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
function chatChip(a, id) {
	const text = a.textContent.trim(), title = mdHooks.chatTitle(id);
	const plain = !text || text === id || /^(https?:\/\/[^\s]*)?\/?#\/s\/[0-9a-f-]{36}\/?$/.test(text) || text === a.getAttribute('href');
	a.classList.add('chatref'); a.dataset.chat = id;
	if (plain) a.replaceChildren(h('span', { class: 'crt' }, title || `chat ${id.slice(0, 8)}`));
	a.prepend(identicon(id));
	if (title && !plain) a.title = title;
}
function chatIds(box) {
	if (!UUID_G.test(box.textContent)) return; UUID_G.lastIndex = 0;
	const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest('a, code, pre, kbd, [data-tex]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
	const nodes = []; for (let n; (n = walk.nextNode());) if (UUID_G.test(n.data)) { UUID_G.lastIndex = 0; nodes.push(n); }
	for (const n of nodes) {
		const parts = []; let at = 0, hit = false;
		for (const m of n.data.matchAll(UUID_G)) {
			if (!mdHooks.chatTitle(m[0])) continue;
			parts.push(n.data.slice(at, m.index));
			const a = h('a', { href: '/#/s/' + m[0], 'data-route': '#/s/' + m[0] }, m[0]); chatChip(a, m[0]); parts.push(a);
			at = m.index + m[0].length; hit = true;
		}
		if (hit) { parts.push(n.data.slice(at)); n.replaceWith(...parts.filter((x) => x !== '')); }
	}
}
// DOMPurify's default list of link targets plus a Windows drive path ("C:\x" is "C:%5Cx" once marked has encoded it, "C:/x"): without it the sanitizer
// drops the href of [x](C:\Users\me\a.html) as an unknown "c:" scheme and the link is dead; linkFiles() (js/viewer.js localRef) then points it at the viewer.
const URI_OK = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix):|[A-Za-z]:(?:[\\/]|%5C)|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;
/* Task lists (Ben, 2026-12-23: "md checkmarks not rendered properly in non edit mode"): marked draws "- [ ]" / "- [x]" as a disabled
   <input>, which the sanitizer below drops (no form controls), so the boxes vanished. Each becomes a drawn box (span[data-task],
   app.css) first; code is escaped by then, so only marked's own checkbox (or the same tag typed as HTML) matches. */
const taskBoxes = (html) => html.replace(/<input (checked="" )?disabled="" type="checkbox"> ?/g, (_, c) => `<span data-task="${c ? 1 : 0}" role="img" aria-label="${c ? 'Done' : 'Not done'}"></span>`);
function md(text, opts = {}) {
	const box = h('div', { class: 'prose', html: DOMPurify.sanitize(taskBoxes(marked.parse(String(text || ''))), { ALLOWED_URI_REGEXP: URI_OK, FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'video', 'audio', 'source', 'picture', 'link', 'meta', 'base', 'svg', 'math'], FORBID_ATTR: ['style', 'id', 'name', 'class', 'srcset', 'ping', 'background', 'poster'] }) });
	for (const img of box.querySelectorAll('img')) { const lp = mdHooks.localRef(img.getAttribute('src'), { dir: opts.dir }); if (lp) img.setAttribute('src', mdHooks.fileUrl(lp, { raw: true, box: [Math.min(innerWidth, opts.dir ? 1600 : 760)] })); } // the width it is shown at (.prose img), shrunk by the server (lib/picsize.mjs)
	for (const img of box.querySelectorAll('img')) { const src = img.getAttribute('src') || ''; if (!/^(\/(?!\/)|data:image\/)/.test(src)) img.replaceWith(h('a', { href: src }, img.getAttribute('alt') || src || 'image')); }
	for (const a of box.querySelectorAll('a')) { const r = appRoute(a.getAttribute('href')); if (r != null) { a.setAttribute('href', '/' + r); a.dataset.route = r; a.removeAttribute('target'); if (r.startsWith('#/s/')) chatChip(a, r.slice(4)); continue; } a.target = '_blank'; a.rel = 'noopener noreferrer'; }
	chatIds(box);
	mdHooks.linkFiles(box, opts.dir, opts.live);
	prettify(box, opts.live);
	for (const t of box.querySelectorAll('table')) wrapTable(t, { live: opts.live }); // its scrolling wrap, the Wider button, the table tools when not still streaming (js/md-tables.js)
	for (const pre of box.querySelectorAll('pre')) { const wrap = h('div', { class: 'codewrap' }); pre.replaceWith(wrap); wrap.append(pre); wrap.append(h('button', { class: 'copy', type: 'button', onclick: (e) => { navigator.clipboard?.writeText(pre.querySelector('code')?.textContent || ''); e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy'), 1200); } }, 'Copy')); }
	return box;
}
/* Right-click on a link or a file path in a reply or the viewer (Ben, 2026-11-30: "selects only the word under the pointer, not the
   whole link, so it can't be copied. The selection highlight also clears"). Two causes: a path in code is a <code>, not a link,
   so the Mac's right-click picks the word under the pointer; and the message box keeps the focus while he reads the chat (the
   2026-11-16 rule), so Safari hands the selection back to it and the page's highlight goes. Now a mouse right-click there lets
   go of the box's focus and selects the whole link or path; the browser's own menu stays (Copy copies all of it). A selection
   he made that touches the link (part of it, or more) stays as it is. Not on touch (Android's long press), not on the Files list (pinMenu). */
{
	// held: his own selection as it was at the press, before the Mac swaps in the word under the pointer
	let ptr = 'mouse', held = null, heldAt = 0;
	document.addEventListener('pointerdown', (e) => { ptr = e.pointerType || 'mouse'; const s = getSelection(); held = s && s.rangeCount && !s.isCollapsed ? s.getRangeAt(0).cloneRange() : null; heldAt = e.timeStamp; }, { capture: true, passive: true });
	document.addEventListener('contextmenu', (e) => {
		const mine = held && !held.collapsed && e.timeStamp - heldAt < 1500 ? held : null; held = null; // the menu key sends no press: an older range is not his choice now
		if (ptr !== 'mouse' || e.shiftKey) return;
		const el = e.target.closest?.('a[href], code.fileref');
		if (!el || !el.closest('#log, #viewer .view-body') || el.closest('.vfiles') || !el.textContent.trim()) return;
		const s = getSelection(); if (!s) return;
		const a = document.activeElement;
		if (a && a !== el && a.matches?.('input, textarea, [contenteditable=""], [contenteditable="true"]')) a.blur();
		if (mine && mine.intersectsNode(el)) { s.removeAllRanges(); s.addRange(mine); return; } // part of the path, or a sentence holding the link: his choice stays
		s.selectAllChildren(el);
	}, true);
}
return { escHtml, prettify, appRoute, md };
}
