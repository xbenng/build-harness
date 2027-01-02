// The file viewer, the files pane, pins and inline previews of local files (Ben, 2026-11-16 onward: local file links, the viewer's
// right pane, the chat's files pane 2026-11-17, pins 2026-11-24, live previews 2026-11-24). Moved verbatim out of app.js (Stage 5 of the
// architecture roadmap, 2026-11-26) like settings.js: pure helpers come from core.js, the app-level pieces it needs are handed in by
// app.js (ctx), and it hands back what app.js calls. `R` and `stuck` are `let`s that app.js reassigns, so they are read and written
// through `st` (accessors defined in app.js), never copied. STANDALONE (a file in a tab of its own) stays in app.js; pop-outs: js/shell.js.
import { emptyState, h, $, api, ago, trunc, toast, fail, base, SITE, CHAT_W, pxOf, boxQ, tileSrc, appWindows } from '/js/core.js'; import { kl, composing } from '/js/keys.js';
import { initInlFold } from '/js/inl-fold.js'; import { picTargets } from '/js/live-pics.js';
import { initFilesFollowing, initFilesSides } from '/js/chat-sheets.js'; import { swipeClose, atTop } from '/js/swipe-away.js'; import { initViewZoom } from '/js/md-zoom.js'; import { mdOutline, outlineBtn } from '/js/outline.js'; import { initViewerSplit, initWideFilesSwipe, initFilesPull, lazyPictureSteps, initOverlayHook, initMdInline, initCanvasHook, rowNav, dirView, dirSort, navRows, rowKey, findRow, rowFocus, moreFocus, keepPlace, pageKeys, calmSwap } from '/js/viewer-split.js'; import { initFilesMeetings } from '/js/meetings.js'; import { initFilePlaces } from '/js/file-places.js'; import { icon, iconSvg } from '/js/icons.js'; import { OFFICE_KINDS, officeBody, officeInline, pageUnit } from '/js/office-view.js'; import { ABS_CODE_SP } from '/js/markdown.js'; import { initFileGuess } from '/js/file-guess.js'; import { dragEdge } from '/js/gesture.js';
export function initViewer(ctx) {
const { st, S, $app, $log, $input, md, STANDALONE, showLock, fine, wide, paintJump, loadAllOlder, closeSheet, keyList, go, btwOpen, btwShade, popTarget } = ctx;
/* ---------- local file links and the file viewer (Ben, 2026-11-16) ----------
   Claude's replies point at files on this box. Links whose target is a local path, and inline code spans that are
   one, open a read-only viewer (GET /api/file, rules in lib/files.mjs) instead of a dead /home/... URL. */
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
const ABS_LOCAL = /^(?:\/(?:home|mnt|tmp)\/|~\/)/;
const SUFFIX = '(?::\\d+(?:-\\d+)?(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?';
const REL_HREF = new RegExp(`^(?:\\.{1,2}/)?(?:[\\w@+.\\- ]+/)*[\\w@+.\\- ]*\\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)${SUFFIX}$`);
const REL_CODE = /^(?:\.{1,2}\/)?(?:[\w@+.\-]+\/)+[\w@+.\-]*\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)(?::\d+(?:-\d+)?)?$/;
const ABS_CODE = /^(?:~|\/(?:home|mnt|tmp))\/[\w@+.\-/]*(?::\d+(?:-\d+)?)?$/;
/* Other machines (Ben, 2026-11-16): "host:/abs", "host:~/x", "host:C:\x" (host = ssh alias or user@host), a bare Mac path
   "/Users/…" (the server picks the Mac of the conversation's account) and a bare "C:\x" (the server asks for a host).
   A remote path stays one string "host:path" everywhere on this page: back stack, links, New tab. */
const REMOTE_HEAD = /^([A-Za-z0-9._@-]{2,}):(?=\/(?!\/)|~\/|[A-Za-z]:[\\/])/; // a one-letter "host" would be a drive letter
const WIN_PATH = /^[A-Za-z]:[\\/]/;
const REMOTE_HREF = /^(?:[A-Za-z0-9._@-]{2,}:(?:\/(?!\/)|~\/|[A-Za-z]:[\\/])|\/Users\/|[A-Za-z]:[\\/])/;
const REMOTE_CODE = /^(?:(?:[A-Za-z0-9._@-]{2,}:(?:\/(?!\/)|~\/|[A-Za-z]:[\\/])|[A-Za-z]:[\\/])[\w@+.\-/\\() ]*[\w@+.\-/\\)]|\/Users\/[\w@+.\-/]+)(?::\d+(?:-\d+)?)?$/;
const splitRemote = (p) => { const m = REMOTE_HEAD.exec(p); return m ? { host: m[1], p: p.slice(m[0].length) } : null; };
function joinPath(dir, rel) {
	if (WIN_PATH.test(dir)) return joinPath('pc:' + dir, rel).slice(3); const r = splitRemote(dir); // a Windows chat's own folder: C:\x, no host
	if (r) { // same host; a Windows path keeps its drive and backslashes
		if (WIN_PATH.test(r.p)) {
			const abs = WIN_PATH.test(rel), segs = [];
			for (const s of (abs ? rel.slice(3) : r.p.slice(3) + '\\' + rel).split(/[\\/]/).filter(Boolean)) { if (s === '..') segs.pop(); else if (s !== '.') segs.push(s); }
			return `${r.host}:${abs ? rel.slice(0, 2) : r.p.slice(0, 2)}\\${segs.join('\\')}`;
		}
		return `${r.host}:${joinPath(r.p, rel)}`;
	}
	const out = (rel.startsWith('/') ? [] : dir.split('/')).filter(Boolean);
	for (const s of rel.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
	return '/' + out.join('/');
}
function dirOf(p) {
	if (WIN_PATH.test(p)) return dirOf('pc:' + p).slice(3); const r = splitRemote(p);
	if (r) {
		if (WIN_PATH.test(r.p)) { const t = r.p.replace(/[\\/]+$/, ''); const i = Math.max(t.lastIndexOf('\\'), t.lastIndexOf('/')); return `${r.host}:${i <= 2 ? t.slice(0, 2) + '\\' : t.slice(0, i)}`; }
		return `${r.host}:${dirOf(r.p)}`;
	}
	return p.replace(/\/[^/]*$/, '') || '/';
}
const isRootPath = (p) => { const r = splitRemote(p); return r ? (WIN_PATH.test(r.p) ? /^[A-Za-z]:[\\/]?$/.test(r.p) : r.p === '/') : p === '/'; };
function fileUrl(p, { raw = false, download = false, v = null, box = null, list = false } = {}) { return `/api/file?path=${encodeURIComponent(p)}&session=${S.current || ''}${raw ? '&raw=1' : ''}${download ? '&download=1' : ''}${v != null ? '&v=' + Math.floor(v) : ''}${box ? boxQ(...box) : ''}${list && dirSort() !== 'name' ? '&sort=' + dirSort() : ''}`; } // v: the file's mtime, so a changed picture/PDF is not the browser's cached copy; box: [w, h, cover] the CSS box a picture is shown in (core.js boxQ)
const FG = initFileGuess({ api, sid: () => S.current, joinPath }); // bare and relative names after a folder line (js/file-guess.js)
// the local path a link/image target or code span means, or null. `dir` (the folder of the file being viewed) makes
// relative targets absolute; without it they stay relative and the server resolves them against the session's folder.
// Inside a file on another machine, absolute targets and relative ones are on THAT machine.
function localRef(raw, { code = false, dir = null } = {}) {
	let s = String(raw ?? '').trim(); if (!s || s.length > 1000) return null;
	if (!code) { try { s = decodeURIComponent(s); } catch {} }
	if (!code) s = s.replace(/#(?!L\d)[^#]*$/, ''); s = s.replace(/^\/(?=[A-Za-z]:[\\/])/, ''); // a heading anchor; "/C:/x", the file-URI way of writing C:/x
	const dh = dir && splitRemote(dir);
	const onHost = (p) => (dh && p ? `${dh.host}:${p}` : p);
	if (code ? REMOTE_CODE.test(s) : REMOTE_HREF.test(s)) return s.startsWith('/Users/') ? onHost(s) : s; // before SCHEME: "router:/etc/x" and "C:\x" look like schemes
	if (SCHEME.test(s) || s[0] === '#' || s.startsWith('//') || /^\/(?:uploads|cache|vendor|api)\//.test(s)) return null;
	if (code ? ABS_CODE.test(s) || ABS_CODE_SP.test(s) : ABS_LOCAL.test(s)) return onHost(s);
	if (s[0] === '/' || s[0] === '~') return null;
	if (!(code ? REL_CODE : REL_HREF).test(s)) return null;
	if (code && !/^\.{1,2}\//.test(s) && /^[\w-]+(\.[\w-]+)+\//.test(s)) return null; // example.com/page.html
	return dir ? joinPath(dir, s) : s;
}
function linkFiles(box, dir, live) {
	let near = null; const asks = []; // near: the last folder named in this reply, for names written without it (js/file-guess.js; not in a Markdown file, which has its own dir)
	for (const el of box.querySelectorAll('a, code')) {
		const a = el.tagName === 'A'; if (!a && el.closest('pre, a')) continue;
		let p = a ? localRef(el.getAttribute('href') ?? el.textContent, { dir }) : localRef(el.textContent, { code: true, dir }); // DOMPurify drops hrefs like "x.mjs:12"; the link text usually says the same
		if (!dir) { near = FG.folder(p) || near; const g = !a && FG.guess(el.textContent.trim(), p, near); if (g) { p = g.p; asks.push([el, g.cands]); } }
		if (!p) continue;
		if (a) { el.dataset.fp = p; el.href = fileUrl(p, { raw: true }); } // the real URL serves "open in a new tab"; a plain click opens the viewer
		else { el.classList.add('fileref'); el.dataset.fp = p; el.tabIndex = 0; el.setAttribute('role', 'link'); }
	}
	if (asks.length) FG.check(asks, live);
}
/* Files shown in the transcript itself (Ben, 2026-11-16: "render png and pdf and other docs in the transcript"). A finished
   reply that points at a local file gets a preview under the paragraph that mentions it: pictures, PDFs (first pages, framed
   like the viewer does), audio and video players for any mention; Markdown, text and CSV only when it is a real link, and
   folded until opened. Nothing is fetched until the preview scrolls near the screen. At most INL_MAX a reply. Word, Excel and
   PowerPoint files are not rendered (that needs a converter this box does not have): they stay links to the viewer. */
// Source and other text files (Ben, 2026-11-17): a reference that names a line ("app/x.mjs:12", as a link or as a path in
// code) or a real link to a code file gets a folded row; opening it fetches the file and shows the lines around the one
// named, numbered and coloured, with that line marked. A bare path in code with no line stays a link to the viewer only.
const INL_CODE = new Set('js mjs cjs ts tsx jsx py sh bash zsh fish json jsonc yaml yml toml ini conf cfg css scss less html htm xml sql go rs c h cc cpp hpp java kt swift rb php lua pl r cs service timer log diff patch tex gradle plist'.split(' '));
function codeSnip(d) {
	const all = d.text.split('\n'); if (all.length > 1 && all[all.length - 1] === '') all.pop();
	const line = d.line && d.line <= all.length ? d.line : 0, end = line ? Math.min(Math.max(d.end || line, line), all.length, line + 60) : 0;
	const from = line ? Math.max(1, line - 5) : 1, to = Math.min(all.length, line ? end + 8 : 40);
	const text = all.slice(from - 1, to).map((l) => (l.length > 600 ? l.slice(0, 600) + ' …' : l)).join('\n');
	const hl = line ? h('div', { class: 'vhl', style: `top:${(line - from) * LH}px;height:${(end - line + 1) * LH}px` }) : null;
	return [h('div', { class: 'inlscroll' }, h('div', { class: 'vcode' }, hl, h('pre', { class: 'vgut', 'aria-hidden': 'true' }, Array.from({ length: to - from + 1 }, (_, i) => from + i).join('\n')), vsrc({ text, lang: d.lang }))),
		h('span', { class: 'inlnote' }, from === 1 && to === all.length ? `all ${all.length} line${all.length === 1 ? '' : 's'}` : `lines ${from}-${to} of ${all.length}`)];
}
const INL_MAX = 6, INL_KIND = { png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', bmp: 'image', svg: 'image', pdf: 'pdf', mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', flac: 'audio', mp4: 'video', mov: 'video', webm: 'video', m4v: 'video', md: 'doc', markdown: 'doc', txt: 'doc', csv: 'doc', tsv: 'doc', dbc: 'doc', kcd: 'doc', arxml: 'doc', ...OFFICE_KINDS }; // dbc/kcd/arxml: a CAN database's first messages (js/dbc-view.js) // office: converted by the server (js/office-view.js)
const inlObserver = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { inlObserver.unobserve(e.target); e.target._load?.(); } }, { rootMargin: '500px 0px' }) : null;
const fold = initInlFold({ $log });
function inlineFiles(box, o = {}) { const F = o.fold || fold, MAX = o.max || INL_MAX, sc = o.scroller || $log; // o: the viewer's own Markdown (initMdInline, js/viewer-split.js): its cap, fold, scroller, PDF pages, and every mention (o.all)
	const seen = new Set([...box.querySelectorAll('img')].map((i) => { try { return new URL(i.src, location.href).searchParams.get('path') || ''; } catch { return ''; } }));
	let n = 0, nc = 0; // code rows have their own allowance, so six file:line mentions do not use up the pictures'
	for (const el of box.querySelectorAll('[data-fp]')) {
		if (n >= MAX && nc >= MAX) break;
		const fp = el.dataset.fp, bare = fp.replace(/(?::\d+(?:-\d+)?|#L\d+)$/, ''), ext = (/\.([A-Za-z0-9]+)$/.exec(bare)?.[1] || '').toLowerCase();
		let kind = INL_KIND[ext]; const lined = fp !== bare;
		if (lined ? !kind || kind === 'doc' : !kind && (el.tagName === 'A' || o.all) && INL_CODE.has(ext)) kind = 'code';
		const key = kind === 'code' ? fp : bare;
		if (!kind || seen.has(key) || (kind === 'doc' && el.tagName !== 'A' && !o.all) || (kind === 'code' ? nc : n) >= MAX) continue;
		seen.add(key); if (kind === 'code') nc++; else n++;
		const name = bare.split(/[\\/]/).pop(), raw = fileUrl(bare, { raw: true }), own = o.scroller && o.scroller !== $log, picW = own ? Math.min(innerWidth, 1600) : Math.min(innerWidth, CHAT_W); // own: the viewer's Markdown, wider, pictures up to 75vh (.vmd .inl img)
		const openIt = (e) => { e.preventDefault(); e.stopPropagation(); openViewer(fp, { src: holder }); }; // src: the media overlay's prev/next and focus return (js/media-overlay.js)
		const cap = h('span', { class: 'inlcaps' }, h('button', { class: 'inlcap', type: 'button', title: 'Open in the file viewer', onclick: openIt }, name), h('button', { class: 'inlfold', type: 'button', title: 'Fold this preview', 'aria-label': 'Fold this preview', onclick: (e) => { e.preventDefault(); e.stopPropagation(); F.collapse(holder); } })); // caption (opens the viewer) + Fold in every footer (Ben, 2026-12-07)
		let holder;
		if (kind === 'code') {
			const body = h('div', { class: 'inlbody' }, 'Loading…');
			const at = /(?::|#L)(\d+)(?:-(\d+))?$/.exec(lined ? fp : '');
			holder = h('details', { class: 'inl inldoc inlcode' }, h('summary', null, h('span', { class: 'fi' }, ext.toUpperCase().slice(0, 5)), h('span', { class: 'fn' }, name), h('span', { class: 'sub' }, at ? (at[2] ? `lines ${at[1]}-${at[2]}` : `line ${at[1]}`) : 'preview')), body);
			let done = false;
			const load = inlLive(holder, fp, fp.slice(bare.length), (d) => {
				if (d.tooBig || d.text == null) body.replaceChildren(h('div', { class: 'inlfoot' }, h('span', { class: 'inlnote' }, d.tooBig ? 'Too large to preview here.' : 'No text preview for this.'), cap));
				else { const [code, note] = codeSnip(d); body.replaceChildren(code, h('div', { class: 'inlfoot' }, note, cap)); }
			});
			holder.addEventListener('toggle', async () => {
				if (!holder.open || done) return; done = true;
				try { await load(); } catch (e) { body.replaceChildren(h('div', { class: 'inlfoot' }, h('span', { class: 'inlnote' }, e.message || 'Could not load this file.'))); }
			});
			F.details(holder, fp);
		} else if (kind === 'doc') {
			const body = h('div', { class: 'inlbody' }, 'Loading…');
			holder = h('details', { class: 'inl inldoc' }, h('summary', null, h('span', { class: 'fi' }, ext.toUpperCase()), h('span', { class: 'fn' }, name), h('span', { class: 'sub' }, 'preview')), body);
			let done = false;
			const load = inlLive(holder, bare, '', (d) => {
				if (/^(dbc|kcd|arxml)$/.test(ext)) return import('/js/dbc-view.js').then((m) => m.dbcInline(d, { fileUrl })).then((t) => body.replaceChildren(t, cap), (e) => body.replaceChildren(h('div', { class: 'sub' }, `Could not preview this file${e?.message ? ': ' + e.message : ''}. `), cap)); if (ext === 'csv' || ext === 'tsv') return import('/js/csv-view.js').then((m) => m.csvInline(d, { fileUrl })).then((t) => body.replaceChildren(t, cap), () => body.replaceChildren(h('div', { class: 'sub' }, 'Could not preview this file. '), cap)); // a table of the first rows (js/csv-view.js)
				if (d.tooBig || d.text == null) body.replaceChildren(h('div', { class: 'sub' }, 'Too large to preview here. '), cap);
				else if (d.kind === 'markdown') body.replaceChildren(md(d.text.slice(0, 60_000), { dir: dirOf(d.path || bare) }), cap);
				else body.replaceChildren(h('pre', { class: 'outpre' }, d.text.split('\n').slice(0, 200).join('\n').slice(0, 40_000)), cap);
			});
			holder.addEventListener('toggle', async () => {
				if (!holder.open || done) return; done = true;
				try { await load(); } catch (e) { body.textContent = e.message || 'Could not load this file.'; }
			});
			F.details(holder, bare);
		} else {
			holder = h('div', { class: 'inl inl-' + kind });
			if (kind === 'image' || kind === 'audio' || kind === 'video') F.bar(holder, { key: bare, name, kind, open: openIt });
			holder._load = () => {
				const gone = () => holder.remove(); // not there, or not allowed: no broken box in the chat
				if (kind === 'image') { const img = h('img', { alt: name, loading: 'lazy' }); img.addEventListener('error', gone); img.addEventListener('click', openIt); img.src = fileUrl(bare, { raw: true, box: [picW, own ? Math.round(innerHeight * 0.75) : innerWidth < 900 ? 320 : 420] }); holder.append(img, cap); } // shrunk to .inl img's box
				else if (kind === 'audio') { const a = h('audio', { controls: '', preload: 'none', src: raw }); a.addEventListener('error', gone); holder.append(cap, a); }
				else if (kind === 'video') { const v = h('video', { controls: '', preload: 'metadata', playsinline: '', src: raw }); v.addEventListener('error', gone); holder.append(v, cap); }
				else api('GET', fileUrl(bare)).then((d) => {
					if (d.kind === 'office' && !d.pages) return officeInline(holder, d, { name, ext, cap, bare, fileUrl, fold: F }); if (d.kind !== 'pdf' && d.kind !== 'office') return gone(); // a spreadsheet or a failed conversion (js/office-view.js); Word/PowerPoint go on as PDF pages
					// pages as pictures, so the PDF fits the width on every browser (Ben, 2026-11-16); a PDF the server cannot render
					// (or one on another machine) falls back to the browser's own frame
					if (!d.pages) { cap.querySelector('.inlfold').remove(); holder.append(h('iframe', { class: 'inlpdf', src: raw + '#view=FitH&zoom=page-width', title: name, loading: 'lazy' }), cap); return; } // a bare frame has no fold
					const page = (i) => { const im = h('img', { class: 'inlpage', alt: `${name}, page ${i}`, loading: 'lazy', src: `${fileUrl(bare, { v: d.mtime })}&page=${i}&w=${Math.min(1600, pxOf(picW))}` }); im.addEventListener('click', openIt); im.addEventListener('error', () => im.remove()); return im; };
					const first = Math.min(d.pages, o.pages || 2), unit = pageUnit(d, ext), pages = h('div', { class: 'inlpages' }, Array.from({ length: first }, (_, i) => page(i + 1)));
					const more = d.pages > first ? h('button', { class: 'inlcap', type: 'button', onclick: (e) => { e.preventDefault(); e.stopPropagation(); const upto = Math.min(d.pages, 40); for (let i = first + 1; i <= upto; i++) pages.append(page(i)); more.replaceWith(h('span', { class: 'inlnote' }, upto < d.pages ? `showing ${upto} of ${d.pages} ${unit}s` : `all ${d.pages} ${unit}s`)); } }, `Show all ${d.pages} ${unit}s`) : null;
					// collapsible (Ben, 2026-11-16): a header row folds the pages away; folded or open is remembered per file in this browser
					const key = 'pdf-folded:' + bare; let folded = false; try { folded = localStorage.getItem(key) === '1'; } catch {}
					const det = h('details', { class: 'inlpdfbox', open: folded ? null : '' }, h('summary', null, h('span', { class: 'fi pdf' }, d.kind === 'office' ? ext.toUpperCase() : 'PDF'), h('span', { class: 'fn' }, name), h('span', { class: 'sub' }, `${d.pages} ${unit}${d.pages === 1 ? '' : 's'}`)), pages, h('div', { class: 'inlfoot' }, cap, more));
					det.addEventListener('toggle', () => { if (det._quiet) return; try { localStorage.setItem(key, det.open ? '0' : '1'); } catch {} });
					let kept = null; try { kept = localStorage.getItem(key); } catch {} F.details(det, null, kept == null); // after the handler above: clears its quiet flag
					holder.append(det);
				}, gone);
			};
			// Pictures, audio and video start at once: the browser's own lazy loading does the waiting (loading="lazy", preload).
			// Only a PDF waits to be near the screen, because it costs a request to check it first. Its placeholder has a size:
			// Safari on iOS never reports an EMPTY (zero-height) element as on screen, which left every preview blank on a phone.
			if (kind !== 'pdf' && kind !== 'office') holder._load();
			else {
				let started = false; const go = holder._load; holder._load = () => { if (started) return; started = true; holder.replaceChildren(); go(); };
				holder.append(h('div', { class: 'inlwait' }, h('span', { class: 'fi pdf' }, kind === 'office' ? ext.toUpperCase() : 'PDF'), name));
				if (inlObserver) requestAnimationFrame(() => holder.isConnected && inlObserver.observe(holder));
				// and a plain check as well, in case the observer never fires
				const near = () => { if (started || !holder.isConnected) { sc.removeEventListener('scroll', near); return; } const r = holder.getBoundingClientRect(); if (r.bottom > -600 && r.top < innerHeight + 600) holder._load(); };
				for (const ms of [600, 2000]) setTimeout(near, ms);
				sc.addEventListener('scroll', near, { passive: true });
			}
		}
		// under the paragraph, list item or table that mentions it, not in the middle of a sentence
		const block = el.closest('.tblbox, .tablewrap, table') || el.closest('li, p, h1, h2, h3, h4, blockquote') || el;
		holder._fp = fp; if (o.all) holder.dataset.inl = bare; if (block.tagName === 'LI') block.append(holder); else { (block._inlLast || block).after(holder); block._inlLast = holder; } // in the order they are mentioned
	}
	return box;
}
document.addEventListener('click', (e) => {
	const a = e.target.closest?.('a[data-route]');
	if (!a || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
	e.preventDefault(); const r = a.dataset.route;
	if (STANDALONE) { history.replaceState(null, '', '/' + r); location.reload(); return; } // the viewer's own tab has no chat behind it: load the full app there
	closeSheet();
	// a preview link opens the viewer over this chat without putting #/view in the address (a reload there would leave only the viewer)
	if (r.startsWith('#/view?p=')) { let fp; try { fp = decodeURIComponent(r.slice(9)); } catch { return; } return openViewer(fp, { keep: Boolean(a.closest('#viewer')) }); }
	closeViewer(); go(r || '#/');
});
document.addEventListener('click', (e) => {
	const el = e.target.closest?.('[data-fp]');
	if (!el || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
	e.preventDefault(); openViewer(el.dataset.fp, { keep: Boolean(el.closest('#viewer')), src: el });
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset?.fp && e.target.tagName === 'CODE') { e.preventDefault(); openViewer(e.target.dataset.fp, { keep: Boolean(e.target.closest('#viewer')), src: e.target }); } });

const V = { el: null, body: null, head: null, stack: [], cur: null, gen: 0, mode: 'rendered', from: null }, SP = initViewerSplit({ $app, wide, STANDALONE, V, closeViewer: () => closeViewer(), back: () => viewerBack(), openViewer: (...a) => openViewer(...a), FILES: '@files' }), FPL = initFilesPull({ V, $app, wide, open: () => { V.fq = ''; openViewer(FILES, { shell: true }); filesFor = S.current + '|' + sessionCwd(); V.head.replaceChildren(...filesHead().filter(Boolean)); if (!(V.body.classList.contains('vfiles') && V.fallFor === S.current && V.folder?.cwd === sessionCwd() && !V.body.querySelector('.ffilter')?.value && !V.scrolledFiles)) { V.body.className = 'view-body vfiles'; V.body.replaceChildren(h('div', { class: 'vmsg' }, 'Loading…')); } }, fill: () => paintFiles(), warm: () => viewerEl(), close: () => closeViewer(), split: () => SP.on() }), WFS = STANDALONE ? null : initWideFilesSwipe({ wide, pull: FPL, can: (el) => Boolean(S.current && el.closest('#chat') && !document.querySelector('.viewer:not([hidden])')) }), zoom = initViewZoom({ V, SP, STANDALONE, wide }), CV = initCanvasHook({ V, repaint: () => paintViewer({ data: V.data }), md: (...a) => md(...a), dirOf: (p) => dirOf(p) }), FP = initFilePlaces({ V }), OV = initOverlayHook({ V, $app, wide, fine, STANDALONE, closeViewer: () => closeViewer(), openViewer: (...a) => openViewer(...a) }), MI = initMdInline({ V, inlineFiles, repaint: (o) => paintViewer({ data: V.data, ...o }), session: () => S.current || '' }), PS = lazyPictureSteps({ V, openViewer: (...a) => openViewer(...a) }); // PS: from one picture of the chat to the next (js/picture-steps.js, loaded with the first file opened: js/viewer-split.js lazyPictureSteps); MI: linked files previewed under their links in rendered Markdown, a header switch (js/viewer-split.js); FP: each file's place, put back when it is opened again (js/file-places.js); CV: the edit mode, the Markdown canvas (js/viewer-split.js, js/canvas.js); the phone's split screen; the viewer per chat (SP.follow); a preview's own font size (js/md-zoom.js)
const LH = 20; // px per line in the source view
const vSize = (n) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
function viewerEl() {
	if (V.el) return V.el;
	const grip = h('div', { class: 'view-resize', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the file viewer', title: 'Drag to resize · double-click or double-tap to reset', tabindex: 0 });
	V.head = h('div', { class: 'view-head' });
	V.body = h('div', { class: 'view-body', tabindex: -1 });
	V.body.addEventListener('keydown', (e) => { if (!e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) V.body.querySelector('.zpic, .zdocwrap, .m3d')?._key?.(e); });
	V.el = h('aside', { id: 'viewer', class: 'viewer', role: 'complementary', 'aria-label': 'File viewer', hidden: true }, grip, V.head, V.body, SP.grip()); // SP.grip(): the phone split's foot (js/viewer-split.js)
	// Swipe the preview away (Ben, 2026-11-16; js/swipe-away.js swipeClose, shared with the sheets, since 2026-12-05): to the right from anywhere on it
	// (a phone's full screen or the desktop's pane; touch or a trackpad's two fingers), and on a phone's full screen (not the split shade, whose grip
	// closes it) down from its header or from anywhere once the content is at the top (Ben, 12-05: "a swipe down when the sheet is fully expanded").
	// Not from something scrolled sideways (a wide code line), a zoomed picture or page, the grips, a table's column edge, or the editor while text is
	// selected (there only a quick swipe: a held press is iOS selecting text). A framed PDF swallows touches, so there the header is the place to swipe.
	const el = V.el; V.unswipe = swipeClose(el, { on: (e) => !STANDALONE && !OV.on && !(window.visualViewport?.scale > 1.02) && !e.target.closest?.('.zpic.zoomed, .zdoc.zoomed, .m3d-cv, .vshade-grip, .view-resize, .tblrz, .otgrip') && !(e.target.closest?.('.cv-ed, .cv-md') && getSelection()?.isCollapsed === false), right: () => !PS.on(), quick: (t) => t.closest?.('.cv-ed, .cv-md'), down: (t) => (!wide.matches || SP.covers()) && !SP.on() && Boolean(t.closest?.('.view-head') || atTop(t, el)), close: () => closeViewer(), gen: () => V.gen });
	$app.append(V.el); PS.wire();
	const MIN = 300, KEY = 'viewer-width', DEF = 560;
	const side = () => ($app.classList.contains('side-hidden') ? 0 : parseInt(document.documentElement.style.getPropertyValue('--side-w')) || 320);
	const max = () => Math.max(MIN, innerWidth - side() - 340);
	const set = (w, save) => { w = Math.round(Math.min(max(), Math.max(MIN, w))); document.documentElement.style.setProperty('--view-w', w + 'px'); if (save) try { localStorage.setItem(KEY, String(w)); } catch {} return w; };
	let saved = DEF; try { saved = Number(localStorage.getItem(KEY)) || DEF; } catch {}
	set(saved, false);
	addEventListener('resize', () => set(saved, false));
	let sideGone = $app.classList.contains('side-hidden'); new MutationObserver(() => { const g = $app.classList.contains('side-hidden'); if (g !== sideGone) { sideGone = g; set(saved, false); } }).observe($app, { attributes: true, attributeFilter: ['class'] });
	dragEdge(grip, { dir: -1, width: () => V.el.getBoundingClientRect().width, set: (w, keep) => { if (w > max() + 48 && wide.matches && !$app.classList.contains('side-hidden') && matchMedia('(pointer: coarse)').matches) ctx.hideSide?.(); return (saved = set(w, keep)); }, snaps: () => [Math.round((innerWidth - side()) / 2), max()], reset: () => { saved = set(DEF, true); } });
	grip.addEventListener('keydown', (e) => { const d = e.key === 'ArrowLeft' ? 16 : e.key === 'ArrowRight' ? -16 : 0; if (d) { e.preventDefault(); saved = set(saved + d, true); } });
	V.el.addEventListener('keydown', (e) => {
		if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'ArrowLeft') { e.preventDefault(); viewerBack(); return; }
	});
	rowNav(V); pageKeys(V, FILES); // ↑↓ Home End over the rows, ← → page up and down (js/viewer-split.js)
	return V.el;
}
/* the viewer in a tab of its own (Ben, 2026-11-16: "open in new tab"): /#/view?p=<path>, full page, no chat */
const viewTabUrl = (p) => `/#/view?p=${encodeURIComponent(p)}`;
// desktop (lib/vscode.mjs has the whole story): a window on this machine that THIS browser opened gets the file over IPC
// (no browser prompt); otherwise a deep link, so the file lands on the computer that clicked, never in a window on
// another machine. No window connected anywhere: the folder opens first and the server puts the file in that window.
const VSCODE_WIN = 'vscode-win';
// window.__deepLink: a test records the link instead of handing it to the OS (app/test/e2e-vscode.mjs)
const deepLink = (u) => (window.__deepLink || ((x) => { location.href = x; }))(u);
async function editInVscode(d) {
	const real = d.realpath || d.path;
	if (d.kind === 'dir') { deepLink(vscodeUrl(d)); return; }
	const ask = (o) => api('POST', '/api/vscode', { path: real, line: d.line || 0, win: localStorage.getItem(VSCODE_WIN) || '', ...o });
	const keep = (r) => { if (r?.ok && r.win) localStorage.setItem(VSCODE_WIN, r.win); };
	const tun = (r) => r.tunnel && r.tunnel !== 'Connected' && r.tunnel !== 'unknown' ? ` (the VS Code tunnel is ${r.tunnel}${r.why ? ': ' + r.why : ''})` : '';
	try {
		const t0 = Date.now(), r = await ask({}), tr = Date.now();
		if (r.ok) { keep(r); return toast('Opened in VS Code.'); }
		if (r.lost) localStorage.removeItem(VSCODE_WIN);
		if (/no VS Code server/.test(r.why || '')) { deepLink(vscodeUrl(d)); return; }
		if (r.windows === 0) {
			// nothing connected anywhere: a new window on the folder (with its explorer), then the file in it
			const go = async () => {
				// the server's clock now, from its answer plus the time since (no request before the link: it must follow the click)
				const since = r.since + (Date.now() - tr);
				deepLink(`vscode://vscode-remote/tunnel+${SITE.vscodeTunnel}${encPath(real.replace(/\/[^/]*$/, '') || '/')}`);
				toast(`Opening VS Code on the folder; the file follows once it connects…${tun(r)}`);
				const w = await ask({ wait: true, since });
				keep(w);
				toast(w.ok ? 'Opened in VS Code.' : `VS Code did not connect in time${tun(r) || ` (${w.why || 'no window'})`}. Click VS Code again once it is open.`);
			};
			// the tunnel took a while to start: the click no longer counts as one for the browser, so ask for a fresh one
			if (Date.now() - t0 > 3000) return toast(`${r.started ? 'Started the VS Code tunnel.' : 'The VS Code tunnel took a while.'}${tun(r)}`, { label: 'Open VS Code', ms: 15000, run: () => go().catch(fail) });
			return await go();
		}
		// a window is connected, maybe on another computer: this computer's VS Code opens the file (in its window on that folder, or a new one)
		deepLink(vscodeUrl(d));
		toast('Opening in VS Code…');
		ask({ watch: true, since: r.since }).then(keep, () => {}); // a new window that connects now is this browser's: next time no prompt
	} catch (e) { fail(e); }
}
// a path for a vscode:// link: each segment escaped (# and ? would end the path), slashes kept
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
// a file on another machine: VS Code's own ssh-remote deep link (desktop only; Windows hosts and touch devices get no button).
// VS Code takes a vscode-remote link as a FILE only when it ends in :N (else it tries to open it as a folder), so :1 at least.
const remoteVscodeUrl = (d) => `vscode://vscode-remote/ssh-remote+${d.host}${encPath(d.rpath)}${d.kind === 'dir' ? '' : ':' + (d.line || 1)}`;
const vscodeUrl = (d) => {
	if (d.host) return remoteVscodeUrl(d);
	const real = d.realpath || d.path;
	if (fine) return `vscode://vscode-remote/tunnel+${SITE.vscodeTunnel}${encPath(real)}${d.kind === 'dir' ? '' : ':' + (d.line || 1)}`;
	const folder = d.kind === 'dir' ? real : real.replace(/\/[^/]*$/, '');
	return `https://vscode.dev/tunnel/${SITE.vscodeTunnel}${encodeURI(folder)}`;
};
if (STANDALONE) document.documentElement.classList.add('standalone');
const RECENT_SHOW = 3, RECENT_MAX = 10; let FRm = null, FRp = null; // Recent files (js/files-recent.js) load on first use, not with the page: the pane draws without them once, then again
const recentMod = () => (FRp ||= import('/js/files-recent.js').then((m) => (FRm = m), () => { FRp = null; return null; }));
async function openViewer(p, { keep = false, back = false, src = null, shell = false } = {}) { if (!PS.loaded()) PS.ready(); // src: the element in the chat that opened it (the media overlay, OV). js/picture-steps.js starts loading on the first open; the part up to the first await stays synchronous (callers read V.el at once), and the paint waits for it
	if (!$('sheet').hidden) closeSheet();
	viewerEl(); PS.opened(p, src); FP.save(); CV.leave(); // the place of what is shown kept (js/file-places.js); the editor saves at once before another file opens
	if (!back) V.backRow = null; // only Back lights a remembered row
	if (!keep) V.stack = []; else if (V.cur && !back) { V.stack.push(V.cur); (V.marks ||= [])[V.stack.length - 1] = rowKey(V.body, document.activeElement?.closest?.('#viewer .vrow')); } // the row it was opened from, lit again on Back
	if (V.el.hidden) { V.from = document.activeElement; const a = OV.arm(p, src); if (a) await a; } else OV.keep(p); // on a desktop, media clicked in the chat opens in the overlay (js/media-overlay.js); text opened inside it moves it to the pane
	V.cur = p; V.missing = null; V.data = null; V.liveNext = 0; V.liveN = 0; const gen = ++V.gen; V.unswipe?.(); // a swipe's slide-out from the last close does not carry over (js/swipe-away.js)
	V.el.hidden = false; if (!OV.on) $app.classList.add('viewing');
	if (p === FILES) return shell ? undefined : paintFiles();
	if (isPicUrl(p)) { if (!PS.loaded()) { await PS.ready(); if (gen !== V.gen) return; } return paintViewer({ data: picData(p) }); }
	paintViewer({ loading: true });
	let res, data;
	try { res = await fetch(fileUrl(p, { list: true })); data = await res.json().catch(() => ({})); } catch { if (gen === V.gen) paintViewer({ error: 'Cannot reach the server right now.' }); return; }
	if (!PS.loaded()) await PS.ready(); if (gen !== V.gen) return;
	if (res.status === 401 && data.error === 'locked') { showLock(); return; }
	if (!res.ok) { paintViewer({ error: res.status === 404 ? 'Not found' : res.status === 403 ? `Not allowed (${data.error || 'forbidden'})` : data.error || `HTTP ${res.status}` }); if (res.status === 404 && (/^(?:\/|~\/)/.test(p) || liveRemote(p))) V.missing = p; return; } // only a full path: a relative one would be guessed again on every poll // a file not written yet opens once it is (livePoll)
	viewerShow(data); if (data.path && !isPicUrl(data.path) && data.kind !== 'dir') { const chat = S.current; recentMod().then((m) => { if (!m) return; m.recentAdd(data.path, chat); if (filesShown()) chatSecRefresh(); }); } if (data.path && !isPicUrl(data.path)) api('POST', '/api/recent-files', { path: data.path, name: data.name, kind: data.kind, session: S.current || null }).catch(() => {}); // ⌃G lists the files opened (lib/recent-files.mjs); a live refresh is not an open
}
function viewerShow(data, quiet = false) {
	V.cur = data.path; // the resolved path: ".." and relative links start from it
	if (STANDALONE) { history.replaceState(null, '', viewTabUrl(data.path + (data.line ? `:${data.line}${data.end ? '-' + data.end : ''}` : ''))); document.title = (data.name || data.path.split(/[/\\]/).pop() || data.path) + ' · Build'; }
	if (data.kind === 'markdown' || isHtmlFile(data) || isCsv(data) || isDbc(data)) V.mode = data.line || FP.wantsSource(data.path) ? 'source' : CV.wants(data) ? 'edit' : 'rendered'; // edit: this chat had Edit on for it (js/viewer-split.js)
	paintViewer({ data, quiet });
}
/* a picture attached to a message (/uploads/…, /cache/…) opens in the viewer by its URL, so it zooms like any picture there */
const isPicUrl = (p) => typeof p === 'string' && /^\/(?:uploads|cache)\/[^?#]+$/.test(p);
function picData(p) { let name = p.split('/').pop() || 'picture'; try { name = decodeURIComponent(name); } catch {} return { kind: 'image', path: p, name, url: p }; }
document.addEventListener('click', (e) => {
	const a = e.target.closest?.('a[data-pic]');
	if (!a || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !isPicUrl(a.getAttribute('href'))) return;
	e.preventDefault(); openViewer(a.getAttribute('href'), { keep: Boolean(a.closest('#viewer')), src: a });
});
const isHtmlFile = (d) => d?.kind === 'text' && d.lang === 'html' && !d.tooBig;
const isCsv = (d) => d?.kind === 'text' && /\.(csv|tsv)$/i.test(d.path || ''), isDbc = (d) => d?.kind === 'text' && /\.(dbc|kcd|sym|arxml)$/i.test(d.path || ''); // isDbc: a CAN database, drawn by js/dbc-view.js (Source the text); // drawn as a table (js/csv-view.js), Source the text; rainbowBtn: Source coloured by column or plain (one setting for this browser, csv-rainbow)
const rainbowBtn = (data) => { let on = true; try { on = localStorage.getItem('csv-rainbow') !== '0'; } catch {} return vIcon('button', 'vrainbow' + (on ? ' on' : ''), 'rainbow', on ? 'Plain source' : 'Colour the columns', { 'aria-pressed': String(on), onclick: () => { try { localStorage.setItem('csv-rainbow', on ? '0' : '1'); } catch {} paintViewer({ data }); } }); };
function viewerBack() { const prev = V.stack.pop(); if (prev) { V.backRow = V.marks?.[V.stack.length] || null; openViewer(prev, { keep: true, back: true }); } }
const backFocus = (last) => { const r = findRow(V.body, V.backRow); if (r || last) V.backRow = null; return Boolean(r) && rowFocus(V.body, r); }; // `last`: no later paint will bring more rows
function closeViewer() {
	if (!V.el || V.el.hidden || STANDALONE) return false; // a viewer tab has nothing behind it
	FP.save(); CV.leave(); PS.closed(); V.gen++; V.el.hidden = true; $app.classList.remove('viewing'); V.stack = []; V.backRow = null;
	const back = V.from; V.from = null;
	if (OV.leave(back)) {} else if (fine) $input.focus({ preventScroll: true }); else back?.focus?.({ preventScroll: true }); // the overlay: focus back to what opened it
	return true;
}
/* Previews follow the file on disk (2026-11-24, task board: "make sure file previews update when the file changes on disk, so
   that when an agent edits a Markdown file, Ben can see the new content in the preview without reloading"). A preview was
   fetched once (openViewer, an inline row's first open) and never asked again. Now, while the page is visible, livePoll()
   asks POST /api/files/check (a stat per path, nothing read) every LIVE_MS for: the viewer's file or folder (or the file it
   could not find yet), and each OPEN inline text/code row near the screen; a size or mtime other than the one drawn means
   the file changed, so it is fetched again and redrawn in place: same scroll position (the end stays the end), same
   Source/Rendered mode and line, focus left alone, a short "Updated" in the viewer's header. Pictures, PDFs and HTML frames
   carry the mtime in their URL (fileUrl v), so the browser loads the new file. Files on other machines are asked at most
   every LIVE_REMOTE_MS (one ssh stat). A selection inside the preview holds the redraw until it is cleared. */
const LIVE = { busy: { local: false, remote: false }, at: new Map(), inl: new Set() };
const LIVE_MS = 1500, LIVE_REMOTE_MS = 6000;
const liveRemote = (p) => Boolean(splitRemote(p)) || p.startsWith('/Users/') || WIN_PATH.test(p);
const liveSig = (d) => (d && d.mtime != null ? `${d.size}:${Math.floor(d.mtime)}` : null);
const selectingIn = (el) => { const s = getSelection(); return Boolean(s && !s.isCollapsed && s.rangeCount && el.contains(s.anchorNode)); };
// a background fetch: no lock screen, a timeout, null on any failure
async function quietGet(url, ms = 8000) {
	const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms);
	try { const r = await fetch(url, { signal: ac.signal }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(tm); }
}
// a file that keeps changing (a growing log) is redrawn at most every 5 s once it is big; small ones every poll
const liveNext = (d) => Date.now() + ((d?.size || 0) > 256 << 10 ? 5000 : 0);
// an inline row's loader: the first call fetches `first`; later redraws ask for the resolved path (+ its :line), so a relative
// name is not guessed again on every change
function inlLive(holder, first, suffix, paint) {
	const t = { el: holder, path: null, sig: null, next: 0, run: async () => {
		if (selectingIn(holder)) return;
		const d = await quietGet(fileUrl(t.path + suffix, { list: true })); if (!d) return; // gone for a moment (mid-write): keep what is shown
		t.sig = liveSig(d); t.next = liveNext(d); const put = keepPlace(holder, (r) => r.querySelector('.inlscroll') || r.querySelector('.inlbody')); paint(d, true); put();
	} };
	return async () => { const d = await api('GET', fileUrl(first)); t.path = d.path || first.slice(0, first.length - suffix.length); t.sig = liveSig(d); paint(d, false); if (t.sig) LIVE.inl.add(t); };
}
const lineSuffix = (d) => (d?.line ? `:${d.line}${d.end ? '-' + d.end : ''}` : '');
async function viewerRefresh(t) {
	if (t.gen !== V.gen || !V.el || V.el.hidden || selectingIn(V.body)) return;
	const gen = V.gen, missing = t.sig === 'missing', p = missing ? V.missing : V.data.path + lineSuffix(V.data);
	const data = await quietGet(fileUrl(p, { list: true }));
	if (gen !== V.gen || !data?.path || (V.mode === 'edit' && !missing && CV.live(data))) return; // the editor takes the new text in place (js/canvas.js)
	if (missing) { V.missing = null; viewerShow(data, true); return; } // quiet: no focus taken from the message box
	// what has focus keeps it: a folder row by its path, a header control by its place
	const ctl = () => [...V.head.children].filter((e) => !e.classList.contains('vlive')); // header controls, "Updated"/"Deleted" left out
	const a = document.activeElement, fp = a?.closest?.('#viewer .view-body [data-fp]')?.dataset.fp, hi = a && a.parentElement === V.head ? ctl().indexOf(a) : -1;
	V.cur = data.path; V.liveNext = liveNext(data);
	paintViewer({ data, refresh: true });
	if (fp) [...V.body.querySelectorAll('[data-fp]')].find((e) => e.dataset.fp === fp)?.focus({ preventScroll: true });
	else if (hi >= 0) ctl()[hi]?.focus?.({ preventScroll: true });
}
// the viewer's file is gone from disk: say so (until it is back, when the next change redraws it)
function viewerGone(on) {
	const tag = V.head?.querySelector('.vgone');
	if (!on) { tag?.remove(); return; }
	if (!tag) V.head.lastElementChild?.before(h('span', { class: 'vlive vgone', role: 'status', title: 'The file is no longer on disk; this is the last version seen' }, 'Deleted'));
}
function liveTargets() {
	const out = [];
	if (V.el && !V.el.hidden && V.cur !== FILES) {
		if (V.data && liveSig(V.data) && Date.now() >= (V.liveNext || 0)) out.push({ path: V.data.path, sig: liveSig(V.data), gen: V.gen, run: viewerRefresh, viewer: true });
		else if (V.missing && !V.data) out.push({ path: V.missing, sig: 'missing', gen: V.gen, run: viewerRefresh });
	}
	for (const t of LIVE.inl) {
		if (!t.el.isConnected) { LIVE.inl.delete(t); continue; }
		if (!t.el.open || Date.now() < t.next) continue;
		const r = t.el.getBoundingClientRect();
		if (r.height && r.bottom > -200 && r.top < innerHeight + 200) out.push(t);
	}
	return out.concat(picTargets([V.el && !V.el.hidden && V.cur !== FILES ? V.body : null, ...out.filter((t) => t.el).map((t) => t.el)], liveSig)); // the pictures they show (js/live-pics.js)
}
// local paths and paths on other machines are asked apart, each with a timeout, so a slow or unreachable host never holds
// up the local previews (and a hung request never stops the polling for good)
async function livePoll() {
	if (document.visibilityState !== 'visible') return;
	const now = Date.now(), all = liveTargets();
	for (const remote of [false, true]) {
		const kind = remote ? 'remote' : 'local';
		if (LIVE.busy[kind]) continue;
		const ts = all.filter((t) => liveRemote(t.path) === remote && (!remote || now - (LIVE.at.get(t.path) || 0) >= LIVE_REMOTE_MS));
		if (!ts.length) continue;
		if (remote) { if (LIVE.at.size > 50) LIVE.at.clear(); for (const t of ts) LIVE.at.set(t.path, now); }
		LIVE.busy[kind] = true;
		liveCheck(ts).finally(() => { LIVE.busy[kind] = false; });
	}
}
async function liveCheck(ts) {
	const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 8000);
	try {
		// plain fetch, not api(): a locked page must not be sent to the lock screen by a background poll
		const r = await fetch('/api/files/check', { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: S.current || '', paths: [...new Set(ts.map((t) => t.path))] }) });
		if (!r.ok) return;
		const { states } = await r.json(); // still under the timeout: a stalled body aborts too
		clearTimeout(tm);
		for (const t of ts) {
			const st = states?.[t.path];
			if (t.viewer && t.gen === V.gen) viewerGone(st && !st.ok && st.status === 404);
			const sig = st?.ok ? liveSig(st) : null;
			if (sig && sig !== t.sig) await t.run(t, st);
		}
	} catch {} finally { clearTimeout(tm); }
}
setInterval(livePoll, LIVE_MS);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') livePoll(); });
/* Files pane (Ben, 2026-11-17: "a swipe right pane from chat that shows linked files and a file browser for that folder").
   It lives in the file viewer (same right pane on desktop, same full-screen layer on a phone, same back stack and swipe
   away), as a page of its own: "In this chat" = every file the open chat links or names in code (the [data-fp] marks
   linkFiles() leaves in the log) plus every file a tool step read, edited or wrote (noteToolFile(), from the steps as they
   render), newest first; below it the session's folder, browsable like any folder in the viewer. Opened by a leftward swipe
   on the chat (phone; a rightward one is the sidebar), the Files button in the chat header, or ⌃E (Ben chose it over ⌃⇧E, giving up ⌃E as end-of-line in the message box on a Mac). */
const FILES = '@files';
let filesFor = '';
const filesShown = () => V.el && !V.el.hidden && V.cur === FILES;
const TOOL_HOW = { Read: 'read', Edit: 'edited', MultiEdit: 'edited', NotebookEdit: 'edited', Write: 'wrote' };
function noteToolFile(name, input, el) {
	const how = TOOL_HOW[name], p = input.file_path || input.notebook_path;
	if (!how || typeof p !== 'string' || !p) return;
	const f = st.R.files.get(p) || { path: p, how: new Set() };
	f.how.add(how); f.seq = ++st.R.fileSeq; f.el = el || null; st.R.files.set(p, f); FST.delete(S.current + '|' + p);
	if (filesShown()) filesSoon();
}
let filesTimer = 0;
function filesSoon() { clearTimeout(filesTimer); filesTimer = setTimeout(chatSecRefresh, 400); }
const sessionCwd = () => S.status?.cwd || S.sessions.find((s) => s.id === S.current)?.cwd || '';
const bareRef = (p) => p.replace(/(?::\d+(?:-\d+)?|#L\d+)$/, '');
/* What the open chat points at (2026-11-17, refined the same day: "latest few referenced files with a show more ... check if
   the file is accessible ... a links and media section as well"). One walk over the log, so files, web links and pictures
   share one order: files = tool steps (st.R.files) + [data-fp] marks + local pictures drawn through /api/file; links = http(s)
   anchors (a remote picture is one of these: the page never loads it); media = the files that are pictures, PDFs, audio or
   video, plus pictures attached to a message. Newest first. */
const F_SHOW = 6;
const mediaKind = (p) => { const k = INL_KIND[(/\.([A-Za-z0-9]+)$/.exec(p)?.[1] || '').toLowerCase()]; return k && k !== 'doc' && k !== 'office' ? k : null; };
/* The part of a long chat not drawn (before S.older): the server's list of what it points at (lib/refs.mjs, the same rules as the
   walk below), asked once per chat, epoch and stretch boundary, so the pane no longer needs the whole chat on the page (2026-11-19).
   An answer for a later boundary still holds after more is drawn: it is a superset, and what is drawn wins. */
const RF = { key: '', data: null, busy: '' };
function olderRefs() {
	const id = S.current, before = S.older, epoch = S.epoch;
	if (!id || !before || !epoch || st.R?.catching) return null;
	const key = `${id}|${epoch}|${before}`, have = RF.data && RF.key.startsWith(`${id}|${epoch}|`) ? RF.data : null;
	if (RF.key !== key && RF.busy !== key && !(have && Number(RF.key.split('|')[2]) >= before) && !(RF.failed === key && Date.now() - RF.failAt < 30_000)) {
		RF.busy = key;
		api('GET', `/api/sessions/${id}/refs?before=${before}&epoch=${epoch}`)
			.then((d) => { if (RF.busy !== key) return; RF.key = key; RF.data = d; if (filesShown() && S.current === id) filesSoon(); })
			.catch(() => { RF.failed = key; RF.failAt = Date.now(); }).finally(() => { if (RF.busy === key) RF.busy = ''; }); // refused (a rebuilt log) or failed: not asked again on every repaint
	}
	return have;
}
function chatRefs() {
	const cwd = sessionCwd(), out = new Map(), links = new Map(), pics = new Map();
	const steps = new Map(); // the step that last touched each file: its place in the log is the file's place
	for (const f of st.R?.files?.values() || []) { out.set(f.path, { path: f.path, how: new Set(f.how), seq: f.seq }); if (f.el) steps.set(f.el, f.path); }
	const file = (p, seq) => {
		p = bareRef(p);
		if (!p || p === FILES) return;
		if (!/^[/~]/.test(p) && !WIN_PATH.test(p) && !splitRemote(p) && cwd) p = joinPath(cwd, p);
		const f = out.get(p) || { path: p, how: new Set(), seq: 0 };
		f.how.add('linked'); f.lseq = seq; out.set(p, f);
	};
	// in the order they appear (later in the chat = newer)
	let seq = 0;
	for (const el of $log.querySelectorAll('.step, [data-fp], a[href], img[src]')) {
		seq++;
		if (el.classList.contains('step')) { const f = out.get(steps.get(el)); if (f) f.lseq = Math.max(f.lseq || 0, seq); continue; }
		if (el.dataset.fp) { if (el.dataset.tool == null) file(el.dataset.fp, seq); continue; } // a tool step's own name or thumbnail: already counted as read/edited
		if (el.closest('[data-fp], .inl')) continue; // an inline preview repeats the reference above it
		if (el.tagName === 'IMG') {
			const src = el.getAttribute('src') || '';
			if (src.startsWith('/api/file?')) { try { const p = new URL(src, location.href).searchParams.get('path'); if (p) file(p, seq); } catch {} }
			else if (/^\/(?:uploads|cache)\//.test(src)) { // a remote picture is never drawn here (md() leaves it a link): it is under Links
				let name = src.split(/[?#]/)[0].split('/').pop() || 'picture'; try { name = decodeURIComponent(name); } catch {}
				pics.set(src, { src, lseq: seq, name, attached: true });
			}
			continue;
		}
		const href = el.getAttribute('href') || '';
		if (!/^https?:\/\//i.test(href) || el.querySelector('img')) continue;
		const text = el.textContent.replace(/\s+/g, ' ').trim(), old = links.get(href);
		links.set(href, { href, lseq: seq, text: text && text !== href ? text : old?.text || '' });
	}
	// the part not drawn, from the server: older than anything drawn, so it sorts after it (oat < 0), newest first among itself
	const older = olderRefs();
	if (older) {
		const oat = (seq) => (seq || 0) / 1e15 - 1;
		for (const f of older.files || []) {
			let p = bareRef(String(f.path || '')); if (!p || p === FILES) continue;
			if (!/^[/~]/.test(p) && !WIN_PATH.test(p) && !splitRemote(p) && cwd) p = joinPath(cwd, p);
			const g = out.get(p); if (g) { for (const w of f.how || []) g.how.add(w); continue; }
			out.set(p, { path: p, how: new Set(f.how || []), oat: oat(f.seq) });
		}
		for (const l of older.links || []) { const x = links.get(l.href); if (x) { if (!x.text && l.text) x.text = l.text; } else links.set(l.href, { href: l.href, text: l.text || '', oat: oat(l.seq) }); }
		for (const m of older.pics || []) if (!pics.has(m.src)) pics.set(m.src, { src: m.src, name: m.name, attached: true, oat: oat(m.seq) });
	}
	// one clock for all of it: the place in the log (a tool file whose step is no longer drawn sorts last, by step count)
	const at = (x) => ({ ...x, at: x.oat ?? (x.lseq || (x.seq || 0) / 1e9) }), newest = (a, b) => b.at - a.at;
	const files = [...out.values()].map(at).sort(newest);
	return { files, links: [...links.values()].map(at).sort(newest), media: [...files.filter((f) => mediaKind(f.path)), ...[...pics.values()].map(at)].sort(newest) };
}
const chatFiles = () => chatRefs().files;
function relTo(cwd, p) { return cwd && (p.startsWith(cwd + '/') || p.startsWith(cwd + '\\')) ? p.slice(cwd.length + 1) : p.replace(/^\/home\/[^/]+(?=\/)/, '~'); }
function fileRow(f, cwd, hide = 'hide') {
	const name = f.path.split(/[\\/]/).pop() || f.path, rel = relTo(cwd, f.path), where = rel.slice(0, Math.max(0, rel.length - name.length)).replace(/[\\/]$/, '');
	const tags = ['edited', 'wrote', 'read', 'linked'].filter((t) => f.how.has(t));
	return h('button', { class: 'vrow frow', type: 'button', 'data-fp': f.path, title: f.path },
		h('span', { class: 'fnm' }, h('span', { class: 'vn' }, name), where ? h('span', { class: 'fwhere' }, where) : null),
		h('span', { class: 'ftags' }, tags.map((t) => h('span', { class: 'ftag t-' + t }, t)), pinCtl('file', f.path), hideCtl(hide, 'file', f.path)));
}
function linkRow(l, hide = 'hide') {
	let host = '', rest = l.href; try { const u = new URL(l.href); host = u.host.replace(/^www\./, ''); rest = host + (u.pathname === '/' ? '' : u.pathname) + u.search; } catch {}
	return h('a', { class: 'vrow frow flink', href: l.href, target: '_blank', rel: 'noopener noreferrer', 'data-q': l.href + ' ' + l.text, title: l.href, 'data-pinkind': 'link', 'data-pinref': l.href, 'data-pinlabel': l.text || '' },
		h('span', { class: 'fnm' }, h('span', { class: 'vn' }, l.text || rest), l.text ? h('span', { class: 'fwhere' }, rest) : null),
		h('span', { class: 'ftags' }, copyCtl(l.href), pinCtl('link', l.href, l.text ? { label: trunc(l.text, 160) } : {}), hideCtl(hide, 'link', l.href, l.text ? { label: trunc(l.text, 160) } : {})));
}
// a link row's copy button (Ben, 2026-11-25: "links should show a copy-link button"; the row itself opens the link). A span, as
// the row is a link itself: the click is kept from also opening it.
const COPY_SVG = iconSvg('copy', 13);
const COPIED_SVG = iconSvg('check', 13);
function copyCtl(href) {
	const b = h('span', { class: 'fcopy', role: 'button', tabindex: -1, title: 'Copy link (C)', 'aria-label': 'Copy link' });
	b.innerHTML = COPY_SVG;
	b.addEventListener('click', (e) => {
		e.preventDefault(); e.stopPropagation();
		const done = () => { toast('Link copied'); b.classList.add('done'); b.innerHTML = COPIED_SVG; clearTimeout(b._t); b._t = setTimeout(() => { b.classList.remove('done'); b.innerHTML = COPY_SVG; }, 1500); };
		if (navigator.clipboard?.writeText) navigator.clipboard.writeText(href).then(done, () => toast(href)); else toast(href);
	});
	return b;
}
function mediaTile(m, hide = 'hide') {
	const cap = (name) => h('span', { class: 'fcap' }, name), badge = (t) => h('span', { class: 'fbadge' }, t);
	if (m.src) { // a picture attached to a message
		const img = h('img', { alt: m.name, loading: 'lazy', src: tileSrc(m.src, 160) }); // shrunk to the tile (.fgrid: 92 px and up)
		const a = h('a', { class: 'ftile', href: m.src, target: '_blank', rel: 'noopener noreferrer', 'data-pic': '', 'data-q': m.src + ' ' + m.name + (m.attached ? ' attached' : ''), title: m.attached ? m.name + ' (attached)' : m.src, 'data-pinkind': 'media', 'data-pinref': m.src, 'data-pinlabel': m.name || '' }, img, cap(m.attached ? 'attached' : m.name), pinCtl('media', m.src, m.name ? { label: m.name } : {}), hideCtl(hide, 'media', m.src, m.name ? { label: m.name } : {}));
		img.addEventListener('error', () => { img.remove(); a.prepend(badge('?')); a.classList.add('gone'); });
		return a;
	}
	const kind = mediaKind(m.path), name = m.path.split(/[\\/]/).pop(), ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] || '').toUpperCase();
	const tile = h('button', { class: 'ftile k-' + kind, type: 'button', 'data-fp': m.path, title: m.path });
	const src = kind === 'image' ? fileUrl(m.path, { raw: true, box: [160, 160, true] }) : kind === 'pdf' ? fileUrl(m.path) + '&page=1&w=400' : '';
	if (src) { const img = h('img', { alt: name, loading: 'lazy', src }); img.addEventListener('error', () => img.replaceWith(badge(ext))); tile.append(img); if (kind === 'pdf') tile.append(h('span', { class: 'fkind' }, 'PDF')); }
	else tile.append(badge(kind === 'audio' ? '♪ ' + ext : kind === 'video' ? '▶ ' + ext : ext));
	tile.append(cap(name), pinCtl('file', m.path), hideCtl(hide, 'file', m.path));
	return tile;
}
/* Hiding items from the files pane (Ben, 2026-11-25: "a hide button on the items in the file explorer (in this chat, links,
   media), and a hidden items section at the very bottom that allows for unhiding"). Per chat, kept with the chat
   (`status.hides`, lib/pins.mjs, PATCH {hide}), so every browser follows. A file that is a picture is one item: hidden from
   In this chat and Media alike. The Pinned box still shows a hidden pin (pinning is the stronger say). */
const HIDE_SVG = iconSvg('eyeOff', 14);
const SHOW_SVG = iconSvg('eyeSmall', 14);
const chatHides = () => (S.status && S.status.id === S.current && Array.isArray(S.status.hides) ? S.status.hides : []);
const hideSet = () => new Set(chatHides().map((p) => p.kind + '|' + p.ref));
const isHidden = (kind, ref) => chatHides().some((p) => p.kind === kind && p.ref === ref);
function hideCtl(mode, kind, ref, extra) {
	if (mode !== 'hide' && mode !== 'unhide') return null;
	const on = mode === 'hide', b = h('span', { class: 'fhide' + (on ? '' : ' un'), role: 'button', tabindex: -1, title: on ? 'Hide from this list (H)' : 'Unhide (H)', 'aria-label': on ? 'Hide' : 'Unhide' });
	b.innerHTML = on ? HIDE_SVG : SHOW_SVG;
	b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); setHidden(kind, ref, on, extra); });
	return b;
}
async function setHidden(kind, ref, on, extra = {}, { quiet = false, chat = S.current } = {}) {
	const id = chat; if (!id || id !== S.current || !S.status || S.status.id !== id) return toast(id && id !== S.current ? 'That was in another chat: open it to change what it hides.' : 'Open a chat first.');
	const same = (p) => p.kind === kind && p.ref === ref, was = chatHides().find(same);
	S.status.hides = on ? [{ kind, ref, at: Date.now(), ...extra }, ...chatHides().filter((p) => !same(p))] : chatHides().filter((p) => !same(p)); pinsChanged();
	try {
		const r = await api('PATCH', `/api/sessions/${id}`, { hide: { kind, ref, on, ...extra } });
		if (S.status?.id === id && Array.isArray(r.status?.hides)) { S.status.hides = r.status.hides; pinsChanged(); }
	} catch (e) {
		if (S.status?.id === id) { const rest = chatHides().filter((p) => !same(p)); S.status.hides = was ? [was, ...rest] : rest; pinsChanged(); }
		return fail(e);
	}
	if (!quiet) toast(on ? 'Moved to Hidden, at the bottom' : 'Unhidden', { label: 'Undo', run: () => setHidden(kind, ref, !on, extra, { quiet: true, chat: id }) });
}
// the Hidden section at the very bottom of the pane (below the folder); none while nothing is hidden
function hiddenSection(cwd, refs = chatRefs()) {
	const list = chatHides(); if (!list.length) return h('div', { class: 'fhidwrap', hidden: true });
	const how = new Map(refs.files.map((f) => [f.path, f.how]));
	const make = (p) => {
		if (p.kind === 'link') return linkRow({ href: p.ref, text: p.label || '' }, 'unhide');
		if (p.kind === 'file') return fileRow({ path: p.ref, how: how.get(p.ref) || new Set() }, cwd, 'unhide');
		const name = p.label || p.ref.split('/').pop();
		return h('a', { class: 'vrow frow', href: p.ref, target: '_blank', rel: 'noopener noreferrer', 'data-pic': '', 'data-q': p.ref + ' ' + name, title: p.ref, 'data-pinkind': 'media', 'data-pinref': p.ref, 'data-pinlabel': p.label || '' },
			h('span', { class: 'fnm' }, h('span', { class: 'vn' }, name), h('span', { class: 'fwhere' }, 'attached picture')),
			h('span', { class: 'ftags' }, pinCtl('media', p.ref, p.label ? { label: p.label } : {}), hideCtl('unhide', 'media', p.ref, p.label ? { label: p.label } : {})));
	};
	const sec = fSection('hidden', 'Hidden', list, make, '', 'vdir');
	sec.classList.add('fhidden');
	return h('div', { class: 'fhidwrap' }, sec);
}
// the pane's chat parts again (pins, hides or the chat changed): the sections at the top and the Hidden one at the bottom
function chatSecRefresh() {
	if (!filesShown() || !V.chatSec?.isConnected) return; if (V.el.classList.contains('vpulling')) return filesSoon();
	const refs = chatRefs(), a = document.activeElement, k = V.body.contains(a) && rowKey(V.body, a.closest('.vrow, .fmore')), rh = V.body.contains(a) && a.closest('.frfold') ? '.frfold' : null; // rh: the Recent heading's fold button keeps focus too // the selected row stays selected (it was redrawn away, so the arrow keys started over at the top)
	V.chatSec.replaceWith(V.chatSec = chatSection(refs));
	if (V.hidSec?.isConnected) V.hidSec.replaceWith(V.hidSec = hiddenSection(sessionCwd(), refs));
	markKnown(); filesFilter(); if (k && !a.isConnected) findRow(V.body, k, true)?.focus({ preventScroll: true });
	else if (rh && !a.isConnected) V.body.querySelector(rh)?.focus({ preventScroll: true });
}
// rows drawn again take the state already known for them at once (else a missing one shows for a moment until the check)
function markKnown() {
	const sid = S.current, now = Date.now();
	for (const el of V.chatSec?.querySelectorAll('[data-fp]') || []) { const c = FST.get(sid + '|' + el.dataset.fp); if (c && now - c.at < FST_TTL) markState(el, c.st); }
}
function filesHead() {
	return [vIcon('button', 'vback', 'back', 'Back', { key: 'Alt+←', disabled: !V.stack.length, onclick: viewerBack }),
		h('div', { class: 'vpath ftitle' }, h('b', null, 'Files')),
		vIcon('button', 'vrefresh', 'refresh', 'Refresh', { onclick: () => { FST.clear(); paintFiles(); } }),
		STANDALONE ? null : SP.btn(), STANDALONE ? null : h('button', { class: 'vbtn vclose vicon', type: 'button', 'aria-label': 'Close', title: 'Close (Esc)', onclick: closeViewer }, icon('close'))];
}
// One section: the latest F_SHOW items, the rest behind "Show N more" (kept open per section until the chat changes; a filter
// looks through all of them).
function fSection(key, title, items, make, empty, cls) {
	const kids = items.map((it, i) => { const el = make(it); if (i >= F_SHOW) el.classList.add('fover'); return el; });
	const sec = h('div', { class: 'fsec', 'data-sec': key }, h('div', { class: 'fsech' }, title, h('span', { class: 'sub' }, items.length ? String(items.length) : '')),
		items.length ? h('div', { class: cls }, kids) : emptyState(empty, '', 'vmsg fnone'));
	moreBtn(sec, key, F_SHOW, items.length - F_SHOW);
	return sec;
}
// "Show N more" under a section that keeps `shown` in view (kept open per section until the chat changes)
function moreBtn(sec, key, shown, over) {
	if (over <= 0) return;
	const all = () => Boolean(V.fall?.has(key)), b = h('button', { class: 'fmore', type: 'button' }), label = () => { b.textContent = all() ? 'Show fewer' : 'Show ' + b._over + ' more'; b.setAttribute('aria-expanded', String(all())); b.hidden = b._over <= 0; };
	b._over = over; b._label = label; sec.classList.toggle('fall', all());
	b.addEventListener('click', (e) => { (V.fall ||= new Set())[all() ? 'delete' : 'add'](key); sec.classList.toggle('fall', all()); label(); filesFilter(); if (all() && !e.detail) moreFocus(V.body, sec, shown); }); // Enter or Space (detail 0, a mouse click is 1+): on into the rows it revealed
	label(); sec.append(b);
}
function recentPart(cwd) { if (FRm) return FRm.recentSection(S.current, (p) => fileRow({ path: p, how: new Set() }, cwd, null), chatSecRefresh, (sec, over) => moreBtn(sec, 'recent', RECENT_SHOW, over)); recentMod().then((m) => { if (m?.recentFiles(S.current).length && filesShown()) chatSecRefresh(); }); return null; }
function chatSection(refs = chatRefs()) {
	const cwd = sessionCwd(), hid = hideSet(), shown = (kind, ref) => !hid.has(kind + '|' + ref);
	const files = refs.files.filter((f) => shown('file', f.path)), links = refs.links.filter((l) => shown('link', l.href));
	const media = refs.media.filter((m) => m.src ? shown('media', m.src) : shown('file', m.path));
	return h('div', { class: 'fchat' }, pinSection(cwd), recentPart(cwd), followSection(), FM.section(), FSD.section(),
		fSection('files', 'In this chat', files, (f) => fileRow(f, cwd), S.current ? 'No files linked, read or edited in this chat yet.' : 'Open a chat first.', 'vdir'),
		fSection('links', 'Links', links, linkRow, 'No web links in this chat yet.', 'vdir'),
		fSection('media', 'Media', media, mediaTile, 'No pictures, PDFs, audio or video in this chat yet.', 'fgrid'));
}
/* Files that are not found (Ben, 2026-11-25: "make display 'not found' toggleable, and default off"): once the check says a
   file is gone (`.missing`), its row or tile is left out unless "Show not found" is on (per browser, localStorage
   `files-missing`), and each section's latest F_SHOW and "Show N more" count only what is left. Other states (not allowed,
   unreachable, timed out) still show with their tag. */
const showMissing = () => localStorage.getItem('files-missing') === '1';
function filesRefold() {
	const vis = showMissing();
	V.body.classList.toggle('showmissing', vis);
	for (const sec of V.body.querySelectorAll('.fsec[data-sec]')) {
		const pins = sec.dataset.sec === 'pins', items = [...sec.querySelectorAll(pins ? ':scope > .vdir > .vrow' : ':scope > .vdir > .vrow, :scope > .fgrid > .ftile')];
		const recent = sec.dataset.sec === 'recent', keep = items.filter((r) => (vis && !recent) || !r.classList.contains('missing')); // Recent never shows a file that is gone
		items.forEach((r) => r.classList.remove('fover')); keep.forEach((r, i) => { if (i >= (recent ? RECENT_SHOW : F_SHOW)) r.classList.add('fover'); if (recent) r.classList.toggle('fpast', i >= RECENT_MAX); });
		const n = sec.querySelector('.fsech .sub'); sec.hidden = !pins && items.length > 0 && !keep.length; /* all missing: no bare heading (design review 2026-12-02) */ if (n && !pins) n.textContent = keep.length ? String(recent ? Math.min(keep.length, RECENT_MAX) : keep.length) : '';
		const b = sec.querySelector(':scope > .fmore'); if (b?._label) { b._over = recent ? Math.min(keep.length, RECENT_MAX) - RECENT_SHOW : keep.length - F_SHOW; b._label(); }
	}
	const miss = V.chatSec?.isConnected ? new Set([...V.chatSec.querySelectorAll('.missing[data-fp]:not(.frecent *)')].map((e) => e.dataset.fp)).size : 0;
	const t = V.body.querySelector('.fmisstog');
	if (t) { t.hidden = !miss; t.textContent = vis ? `Hide ${miss} missing file${miss === 1 ? '' : 's'}` : `Show ${miss} missing file${miss === 1 ? '' : 's'}`; t.setAttribute('aria-pressed', String(vis)); }
}
function filesFilter() {
	const t = (V.fq || '').trim().toLowerCase();
	filesRefold();
	V.body.classList.toggle('fq', Boolean(t));
	const vis = showMissing();
	for (const r of V.body.querySelectorAll('.vrow[data-fp], .ftile[data-fp], [data-q]')) {
		if (r.classList.contains('up')) continue;
		r.hidden = ((!vis || r.closest('.frecent')) && r.classList.contains('missing')) || (t ? !(r.dataset.q || r.dataset.fp).toLowerCase().includes(t) : r.classList.contains('fover') && !r.closest('.fsec')?.classList.contains('fall'));
	}
	filesCheckSoon();
}
/* Can each file still be opened? (POST /api/files/check: the viewer's own rules, nothing read.) Asked for the rows on show
   only, so "Show more" and the filter ask as they reveal rows; an answer is kept 20 s (FST), ↻ asks again. A file that is
   gone, outside the folders the viewer may open, or on a machine that does not answer is dimmed and says why. */
const FST = new Map(), FST_TTL = 20_000;
let fchkTimer = 0;
function filesCheckSoon() { clearTimeout(fchkTimer); fchkTimer = setTimeout(filesCheck, 120); }
function markState(el, st) {
	if (!st) return;
	el.classList.toggle('gone', !st.ok);
	el.classList.toggle('missing', !st.ok && st.why === 'not found');
	el.querySelector('.t-bad')?.remove();
	el.title = st.ok ? el.dataset.fp : el.dataset.fp + ' · ' + (st.detail || st.why);
	if (!st.ok) (el.querySelector('.ftags') || el).append(h('span', { class: 'ftag t-bad' }, st.why));
}
async function filesCheck() {
	if (!filesShown() || !V.chatSec?.isConnected) return;
	const sid = S.current, now = Date.now(), need = new Set(), nMiss = () => V.chatSec.querySelectorAll('.missing').length, before = nMiss();
	if (FST.size > 3000) FST.clear();
	for (const el of V.chatSec.querySelectorAll('[data-fp]:not([hidden]), .missing[data-fp]')) { // a left-out missing file is still asked again, so it comes back once it exists
		const c = FST.get(sid + '|' + el.dataset.fp);
		if (c && now - c.at < FST_TTL) markState(el, c.st); else need.add(el.dataset.fp);
	}
	if (!need.size) { if (nMiss() !== before) filesFilter(); return; } // rows left out: the next ones move up (and are checked)
	const paths = [...need].slice(0, 200);
	for (const p of paths) FST.set(sid + '|' + p, { at: now, st: null }); // asked: do not ask again meanwhile
	let r; try { r = await api('POST', '/api/files/check', { session: sid, paths }); } catch { for (const p of paths) FST.delete(sid + '|' + p); return; }
	for (const p of paths) FST.set(sid + '|' + p, { at: Date.now(), st: r.states?.[p] || null });
	if (sid !== S.current || !filesShown() || !V.chatSec?.isConnected) return;
	for (const el of V.chatSec.querySelectorAll('[data-fp]')) markState(el, FST.get(sid + '|' + el.dataset.fp)?.st);
	if (nMiss() !== before) filesFilter();
}
function paintFiles() {
	const cwd = sessionCwd();
	if (V.fallFor !== S.current) { V.fallFor = S.current; V.fall = new Set(); }
	filesFor = S.current + '|' + cwd;
	V.head.replaceChildren(...filesHead().filter(Boolean));
	V.body.className = 'view-body vfiles';
	const folder = V.folder = { cwd, el: h('div', { class: 'vdir fdir' }, h('div', { class: 'vmsg' }, cwd ? 'Loading…' : 'No folder for this chat.')) };
	const filter = h('input', { class: 'ffilter', type: 'search', placeholder: 'Filter files', value: V.fq || '', 'aria-label': 'Filter files', autocomplete: 'off', spellcheck: 'false' });
	filter.addEventListener('input', () => { V.fq = filter.value; filesFilter(); });
	filter.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); V.el.classList.add('kbnav'); rowFocus(V.body, navRows(V.body)[0]); } /* not also the pane's own ↓, which moved on to the second row */ else if (e.key === 'Escape' && filter.value) { e.preventDefault(); e.stopPropagation(); filter.value = V.fq = ''; filesFilter(); } });
	const refs = chatRefs();
	V.chatSec = chatSection(refs); V.hidSec = hiddenSection(cwd, refs);
	const miss = h('button', { class: 'fmisstog', type: 'button', hidden: true, title: 'Files this chat names that no longer exist' });
	miss.addEventListener('click', () => { localStorage.setItem('files-missing', showMissing() ? '0' : '1'); filesFilter(); });
	V.body.replaceChildren(h('div', { class: 'ffwrap' }, filter, miss), V.chatSec,
		h('div', { class: 'fsec' }, h('div', { class: 'fsech' }, 'Folder', cwd ? h('button', { class: 'fopen', type: 'button', 'data-fp': cwd, title: cwd + ' (open in the viewer)' }, '…/' + cwd.split('/').filter(Boolean).slice(-2).join('/')) : null), folder.el), V.hidSec);
	markKnown(); filesFilter();
	V.body.scrollTop = 0;
	if (!backFocus(!cwd)) (fine ? filter : V.body).focus({ preventScroll: true });
	FM.load(); FSD.load(); if (cwd) loadFolder(folder);
}
async function loadFolder(folder) {
	try {
		const d = await api('GET', fileUrl(folder.cwd, { list: true }));
		if (V.folder !== folder) return;
		if (d.kind !== 'dir') { folder.el.replaceChildren(h('div', { class: 'vmsg' }, 'Not a folder.')); return; }
		folder.el.replaceChildren(...renderFile(d).childNodes);
		folder.el.querySelector('.vrow')?.textContent.startsWith('▸ ..') && folder.el.querySelector('.vrow').classList.add('up');
		filesFilter();
		const a = document.activeElement; // Back to a folder row: it arrives after the pane's first paint; not if focus moved on meanwhile or a filter is being typed
		if (V.backRow && (a === V.body || (a?.matches('.ffilter') && !a.value))) backFocus(true); else V.backRow = null;
	} catch (e) { if (V.folder === folder) { V.backRow = null; folder.el.replaceChildren(h('div', { class: 'vmsg err' }, h('b', null, e.message || 'Could not list the folder.'))); } }
}
function toggleFiles() {
	if (filesShown()) return closeViewer();
	if (!S.current) return toast('Open a chat first.');
	V.fq = ''; openViewer(FILES); // the part of a long chat not drawn yet: the server lists it (olderRefs)
}
// a chat switch with the pane open shows the new chat's files once its status (and folder) is known
function filesFollow() { if (!filesShown()) { filesFor = ''; return; } const k = S.current + '|' + sessionCwd(); if (k !== filesFor) { filesFor = k; paintFiles(); } }
/* Pins inside a chat (Ben, 2026-11-24: "pin a file or media link ... reachable from the file view, next to the recents list", then
   "specific messages"; he picked layout A of workspace/pages/build-file-pins and "this chat only"). The open chat's pins come with
   its status (`status.pins`, lib/pins.mjs: {kind: file|link|media|msg, ref, label?, who?, at}, newest first); a change is one
   PATCH {pin}. Shown at the top of the files pane (pinSection()); pinned from a pane row (hover button, P on a focused row, long
   press or right-click for a menu), the viewer's header (or ⌃⇧P), a reply's pin button, or the sheet of one of his messages. */
const pinSvg = (on, size) => iconSvg(on ? 'pin' : 'pinOff', size);

const chatPins = () => (S.status && S.status.id === S.current && Array.isArray(S.status.pins) ? S.status.pins : []);
const isPinned = (kind, ref) => chatPins().some((p) => p.kind === kind && p.ref === ref);
async function setPin(kind, ref, on, extra = {}, { quiet = false, chat = S.current } = {}) {
	const id = chat; if (!id || id !== S.current || !S.status || S.status.id !== id) return toast(id && id !== S.current ? 'That was in another chat: open it to change its pins.' : 'Open a chat first.');
	const same = (p) => p.kind === kind && p.ref === ref, was = chatPins().find(same);
	S.status.pins = on ? [{ kind, ref, at: Date.now(), ...extra }, ...chatPins().filter((p) => !same(p))] : chatPins().filter((p) => !same(p)); pinsChanged(); // at once; the server's answer follows
	try {
		const r = await api('PATCH', `/api/sessions/${id}`, { pin: { kind, ref, on, ...extra } });
		if (S.status?.id === id && Array.isArray(r.status?.pins)) { S.status.pins = r.status.pins; pinsChanged(); }
	} catch (e) {
		// put back only this one (another pin changed meanwhile stays as it is)
		if (S.status?.id === id) { const rest = chatPins().filter((p) => !same(p)); S.status.pins = was ? [was, ...rest] : rest; pinsChanged(); }
		return fail(e);
	}
	if (!quiet) toast(on ? (kind === 'msg' ? 'Message pinned' : 'Pinned') : (kind === 'msg' ? 'Message unpinned' : 'Unpinned'), { label: 'Undo', run: () => setPin(kind, ref, !on, extra, { quiet: true, chat: id }) });
}
const togglePinned = (kind, ref, extra) => setPin(kind, ref, !isPinned(kind, ref), extra);
// a fresh status: repaint what shows pins (and the Following section under them, initFilesFollowing() in js/chat-sheets.js) only when they really changed
let pinSig = ''; const FM = initFilesMeetings({ S, go, fSection: (...a) => fSection(...a), closeViewer: () => V.cur === FILES && closeViewer(), beside: () => SP.beside(), changed: () => chatSecRefresh() }); const FSD = initFilesSides({ S, btwOpen, btwShade, fSection: (...a) => fSection(...a), closeViewer: () => V.cur === FILES && closeViewer(), beside: () => SP.beside(), changed: () => chatSecRefresh() }); /* FSD: Side chats (js/chat-sheets.js) */ const { followSection, chatFollows } = initFilesFollowing({ S, wide, beside: () => SP.beside(), go, fSection: (...a) => fSection(...a), paneAfter: () => V.el?.hidden && ((V.fq = ''), openViewer(FILES)), changed: () => pinsFollow() }); // Following row with the chat beside the pane: the pane again for the chat it opened, unless that chat showed its own viewer (SP.follow)
const pinSigOf = () => S.current + '|' + JSON.stringify(chatPins()) + '|' + JSON.stringify(chatHides()) + '|' + JSON.stringify(chatFollows());
function pinsFollow() { FM.follow(); const sig = pinSigOf(); if (sig !== pinSig) { pinSig = sig; pinsChanged(); } }
function pinsChanged() {
	pinSig = pinSigOf();
	msgPinMarks();
	chatSecRefresh();
	const b = V.el && !V.el.hidden && V.head?.querySelector('.vpin');
	if (b) pinBtnState(b, isPinned('file', b.dataset.ref));
}
function pinBtnState(b, on) {
	const hd = b.classList.contains('vpin'); // the viewer header's: drawn at the header's icon size, its shortcut in the title
	b.classList.toggle('on', on); b.innerHTML = pinSvg(on, hd ? 17 : 13);
	const label = on ? 'Unpin' : 'Pin to this chat'; b.title = label + (hd ? kl(' (⌃⇧P)') : ''); b.setAttribute('aria-label', label); b.setAttribute('aria-pressed', String(on)); // title first: recorded runs compare attribute order
}
// the small pin control on a pane row or tile (a span: the rows are buttons/links themselves)
function pinCtl(kind, ref, extra) {
	const b = h('span', { class: 'fpin', role: 'button', tabindex: -1 });
	pinBtnState(b, isPinned(kind, ref));
	b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePinned(kind, ref, extra); });
	return b;
}
// what a pane row or tile is, as a pin
function pinOf(el) {
	if (el.dataset.pinkind) return { kind: el.dataset.pinkind, ref: el.dataset.pinref, label: el.dataset.pinlabel || undefined, who: el.dataset.pinwho || undefined };
	if (el.dataset.fp) return { kind: 'file', ref: el.dataset.fp };
	return null;
}
const pinExtra = (p) => Object.fromEntries(Object.entries({ label: p.label, who: p.who }).filter(([, v]) => v));
// a pinned message: his (uuid) or a reply's text block (uuid:block). The chat may not have drawn it yet: older stretches are loaded first.
async function jumpToMsg(ref) {
	const find = () => $log.querySelector(`[data-pin="${CSS.escape(ref)}"]`);
	let el = find();
	if (!el && S.older) { toast('Finding the message…'); await loadAllOlder(); el = find(); }
	if (!el) return toast('That message is no longer in this chat’s history.');
	if (!SP.beside()) closeViewer();
	st.stuck = false; paintJump();
	el.scrollIntoView({ block: 'center' }); // not smooth: its first scroll event is still near the end, which would set `stuck` and pull the view back down
	el.classList.remove('pinflash'); void el.offsetWidth; el.classList.add('pinflash');
	setTimeout(() => el.classList.remove('pinflash'), 1800);
}
function msgPinRow(p) {
	const row = h('button', { class: 'vrow frow fmsg', type: 'button', 'data-pinkind': 'msg', 'data-pinref': p.ref, 'data-pinlabel': p.label || '', 'data-pinwho': p.who || '', 'data-q': (p.label || '') + ' message', title: 'Show this message in the chat' },
		h('span', { class: 'fnm' }, h('span', { class: 'fwhere' }, (p.who === 'user' ? 'You' : 'Claude') + (p.at ? ' · pinned ' + ago(p.at) + (ago(p.at) === 'now' ? '' : ' ago') : '')), h('span', { class: 'vn' }, p.label || 'Message')),
		h('span', { class: 'ftags' }, pinCtl('msg', p.ref, pinExtra(p))));
	row.addEventListener('click', () => jumpToMsg(p.ref));
	return row;
}
function pinSection(cwd) {
	const pins = chatPins();
	const msgs = pins.filter((p) => p.kind === 'msg');
	const tiles = pins.filter((p) => p.kind === 'media' || (p.kind === 'file' && mediaKind(p.ref)));
	const rows = pins.filter((p) => p.kind === 'link' || (p.kind === 'file' && !mediaKind(p.ref)));
	const make = (p) => p.kind === 'msg' ? msgPinRow(p) : p.kind === 'link' ? linkRow({ href: p.ref, text: p.label || '' }, null) : fileRow({ path: p.ref, how: new Set() }, cwd, null);
	const empty = fine ? 'Nothing pinned in this chat. Pin a file from its header, a row below with its pin, or a reply with the pin by its speaker.' : 'Nothing pinned in this chat. Tap the pin on a row below, on a reply, or in a file’s header.';
	const sec = fSection('pins', 'Pinned', [...msgs, ...rows], make, empty, 'vdir');
	sec.classList.add('fpins');
	const n = sec.querySelector('.fsech .sub'); if (n) n.textContent = pins.length ? String(pins.length) : '';
	if (!msgs.length && !rows.length && tiles.length) sec.querySelector('.fnone')?.remove();
	if (tiles.length) {
		const grid = h('div', { class: 'fgrid' }, tiles.map((p) => mediaTile(p.kind === 'media' ? { src: p.ref, name: p.label || p.ref.split('/').pop(), attached: true } : { path: p.ref }, null)));
		const more = sec.querySelector('.fmore'); if (more) sec.insertBefore(grid, more); else sec.append(grid);
	}
	return sec;
}
// pin marks on the messages in the log ([data-pin] = his message's uuid or a reply's uuid:block)
function msgPinMarks(root = $log) {
	const on = new Set(chatPins().filter((p) => p.kind === 'msg').map((p) => p.ref));
	for (const el of root.querySelectorAll('[data-pin]')) {
		const yes = on.has(el.dataset.pin);
		if (el.classList.contains('pinnedmsg') !== yes) el.classList.toggle('pinnedmsg', yes);
		const b = el.querySelector(':scope > .mpin'); if (b && b.classList.contains('on') !== yes) pinBtnState(b, yes);
	}
}
// a message's first words for the pane: Markdown links and pictures reduced to their text, marks and fences dropped
const msgLabel = (text) => trunc(String(text || '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/```[^\n]*/g, ' ').replace(/[#>*`|~]+/g, ' ').replace(/^\s*[-+]\s+/gm, ''), 160);
// a reply's own pin button (beside the read-aloud one)
function replyPin(box, ref, text) {
	if (!ref?.uuid) return box;
	const key = `${ref.uuid}:${ref.block || 0}`;
	box.dataset.pin = key; if (typeof text === 'string') box._src = text; // _src: its Markdown, for Copy message in its menu (js/reply-text.js)
	const b = h('button', { class: 'mpin', type: 'button' });
	pinBtnState(b, isPinned('msg', key)); box.classList.toggle('pinnedmsg', isPinned('msg', key));
	b.addEventListener('click', (e) => { e.stopPropagation(); togglePinned('msg', key, { label: msgLabel(text ?? box.textContent), who: 'claude' }); });
	box.append(b, h('button', { class: 'mmore', type: 'button', title: 'Share this reply or copy a link to it', 'aria-label': 'Share this reply: links and sharing', 'aria-haspopup': 'dialog', html: iconSvg('share', 15) })); // its menu: js/chat-sheets.js itemMenu (js/item-links.js)
	return box;
}
// a pane row or tile's menu: long press on a touch screen, right-click on desktop
function pinMenu(el) {
	const p = pinOf(el); if (!p) return;
	const on = isPinned(p.kind, p.ref), extra = pinExtra(p);
	const open = p.kind === 'file' ? viewTabUrl(p.ref) : p.kind === 'msg' ? null : p.ref;
	const items = [
		{ name: on ? 'Unpin' : 'Pin to this chat', run: () => setPin(p.kind, p.ref, !on, extra) },
		p.kind === 'msg' ? { name: 'Show in the chat', run: () => jumpToMsg(p.ref) } : null,
		p.kind !== 'msg' ? { name: p.kind === 'link' ? 'Copy link' : 'Copy path', run: () => { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(p.ref).then(() => toast('Copied'), () => toast(p.ref)); else toast(p.ref); } } : null,
		p.kind === 'file' && appWindows() ? { name: 'Open in a new window', run: () => popTarget({ fp: p.ref }) } : open ? { name: 'Open in a new tab', run: () => window.open(open, '_blank', 'noopener') } : null,
		p.kind === 'file' && !/^[\w.-]+:[/~\\]/.test(p.ref) ? { name: 'Share publicly\u2026', desc: 'A public link to this file alone, checked for secrets first', run: () => document.dispatchEvent(new CustomEvent('share-item', { detail: { kind: 'file', path: p.ref } })) } : null,
		p.kind !== 'msg' && !el.closest('.fpins, .fdir, .frecent') ? (isHidden(p.kind, p.ref) ? { name: 'Unhide', run: () => setHidden(p.kind, p.ref, false, extra) } : { name: 'Hide from this list', run: () => setHidden(p.kind, p.ref, true, extra) }) : null,
	].filter(Boolean);
	keyList({ title: p.kind === 'msg' ? trunc(p.label || 'Message', 60) : trunc(p.label || p.ref.split(/[\\/]/).pop() || p.ref, 60), items, onPick: (it) => { closeSheet(); it.run(); } });
}
// long press / right-click / P on the pane's rows and tiles (delegated on the viewer body, only while it shows the files pane)
(() => {
	let t = 0, x = 0, y = 0, swallow = 0;
	const target = (e) => filesShown() ? e.target.closest?.('.vfiles .frow:not(.ffollow), .vfiles .ftile, .vfiles .fdir .vrow:not(.up)') : null;
	const stop = () => { clearTimeout(t); t = 0; };
	document.addEventListener('pointerdown', (e) => {
		stop(); if (e.pointerType === 'mouse') return;
		const el = target(e); if (!el || e.target.closest('.fpin, .fcopy, .fhide, .frx')) return;
		x = e.clientX; y = e.clientY;
		t = setTimeout(() => { t = 0; swallow = Date.now() + 800; navigator.vibrate?.(8); pinMenu(el); }, 500);
	}, true);
	document.addEventListener('pointermove', (e) => { if (t && Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); }, true);
	for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, stop, true);
	document.addEventListener('click', (e) => { if (Date.now() < swallow && (target(e) || e.target.closest?.('#sheet'))) { e.preventDefault(); e.stopPropagation(); swallow = 0; } }, true); // the press that opened the menu is not also a tap (on the row, or on the menu item that opened under the finger)
	document.addEventListener('contextmenu', (e) => { const el = target(e); if (!el || e.shiftKey) return; e.preventDefault(); /* ⇧right-click: the browser's own menu */ if (Date.now() < swallow) return; pinMenu(el); }, true);
	document.addEventListener('keydown', (e) => {
		if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey && filesShown()) { const r = document.activeElement?.closest?.('.vfiles .frecent .frow'); if (r) { e.preventDefault(); const nx = [...V.body.querySelectorAll('.frecent .frow:not([hidden])')]; const i = nx.indexOf(r); FRm?.recentRemove(r.dataset.fp, S.current); chatSecRefresh(); (V.body.querySelectorAll('.frecent .frow:not([hidden])')[Math.min(i, nx.length - 2)] || V.body.querySelector('.ffilter'))?.focus({ preventScroll: true }); } return; }
		const k = e.key.toLowerCase(); if (!'pch'.includes(k) || k.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
		const el = filesShown() && document.activeElement?.closest?.('.vfiles .frow, .vfiles .ftile, .vfiles .fdir .vrow:not(.up)'), b = el && k !== 'p' && el.querySelector(k === 'c' ? '.fcopy' : '.fhide'); if (!el) return; if (k !== 'p') { if (b) { e.preventDefault(); b.click(); } return; } // C copies the link, H hides or unhides (Ben's task board, 2026-12-14: keyboard everywhere)
		const p = pinOf(el); if (!p) return;
		e.preventDefault(); togglePinned(p.kind, p.ref, pinExtra(p));
	});
})();
// Esc closes the viewer first (capture phase, so the chat's own Esc handlers never see it), unless a sheet or the slash list is the one open
addEventListener('keydown', (e) => {
	if (e.key !== 'Escape' || composing(e) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !V.el || V.el.hidden || !$('sheet').hidden || !$('slash').hidden || e.target === $('sq') || e.target?.isContentEditable || e.target?.classList?.contains('cv-md')) return; // Ctrl+Esc stops the turn; in the editor Esc only leaves the text (js/canvas-keys.js, js/canvas.js)
	if ((e.target?.classList?.contains('ffilter') && e.target.value) || (e.target?.classList?.contains('csvq') && e.target.value) || e.target?.closest?.('.csvcolmenu')) return; if (e.target?.closest?.('.dbcwrap')?._esc?.()) { e.preventDefault(); e.stopImmediatePropagation(); return; } // these close or clear themselves first: the Files filter, a CSV table's filter and Columns list (js/csv-view.js; the CSV check sat inside this comment 12-11 to 12-17: code goes before it, never after), a CAN database's search or open message (js/dbc-view.js)
	e.preventDefault(); e.stopImmediatePropagation(); if (!outlineHost()?._closeFloat?.()) closeViewer(); // an outline sliding over the text closes first (js/outline.js)
}, true);
// the shown preview that can have an outline (js/outline.js): rendered Markdown, or a PDF's / office file's page pictures
const outlineHost = () => V.body.querySelector(':scope > .vmd, :scope > .zdocwrap');
// an icon button for the header (Ben 2026-12-05: icons, not text labels): label is its name (aria-label), key a shortcut the title adds
const vIcon = (tag, cls, name, label, { key, title, ...attrs } = {}) => h(tag, { class: 'vbtn vicon ' + cls, ...(tag === 'button' ? { type: 'button' } : {}), title: (title || label) + (key ? ` (${key})` : ''), 'aria-label': label, ...attrs }, icon(name, 18));
const hasPages = (d) => Boolean(d && d.pages && !d.error && (d.kind === 'pdf' || (d.kind === 'office' && d.as === 'pdf')));
function paintViewer({ loading, error, data, refresh = false, quiet = false } = {}) {
	if (!refresh) FP.save(); // Source/Rendered, the editor: the place of the view being left (js/file-places.js)
	V.data = data || null;
	const head = [];
	const title = data?.path || V.cur || '';
	head.push(vIcon('button', 'vback', 'back', 'Back', { key: 'Alt+←', disabled: !V.stack.length, onclick: viewerBack }));
	head.push(h('button', { class: 'vpath', type: 'button', title: 'Copy the path', onclick: () => { navigator.clipboard?.writeText(title); toast('Path copied'); } }, h('span', { class: 'vdirname' }, title.replace(/[^/\\]*[/\\]?$/, '')), h('b', null, title.match(/[^/\\]*[/\\]?$/)?.[0] || title || 'File')));
	head.push(...CV.head(data)); if ((data?.kind === 'markdown' && V.mode !== 'edit') || isHtmlFile(data) || isCsv(data) || isDbc(data)) head.push(V.mode === 'source' ? vIcon('button', 'vsrcbtn', isCsv(data) || isDbc(data) ? 'columns' : 'eye', isCsv(data) ? 'Show the table' : isDbc(data) ? 'Show the messages and signals' : 'Show it rendered', { onclick: () => { V.mode = 'rendered'; paintViewer({ data }); } }) : vIcon('button', 'vsrcbtn', 'code', 'Show the source', { onclick: () => { V.mode = 'source'; paintViewer({ data }); } }), ...(data.kind === 'markdown' && V.mode === 'rendered' ? [outlineBtn(outlineHost), zoom.wideBtn(), MI.btn()] : []), ...(isCsv(data) && V.mode === 'source' && !data.tooBig ? [rainbowBtn(data)] : [])); // Outline (js/outline.js), Full width / Column (js/md-zoom.js), Inline previews (MI)
	if (hasPages(data)) head.push(outlineBtn(outlineHost)); // a PDF's (or a Word file's) bookmarks, headings or pages (js/outline.js)
	// Edit in VS Code (Ben, 2026-11-16) through this machine's VS Code tunnel (VSCODE_TUNNEL): the desktop app via
	// vscode:// at the line; on a touch device vscode.dev in the browser, opened on the file's folder
	if (data && !data.url && data.machine) head.push(vIcon('button', 'vscode', 'vscode', `Open in VS Code on ${data.host}`, { onclick: () => import('/js/machine-code.js').then((m) => m.openInCode({ id: data.machine, name: data.host }, { path: String(data.rpath || data.realpath || data.path).replace(`${data.machine}:`, ''), dir: data.kind === 'dir', line: data.line }, { desktop: fine }), fail) })); else if (data && !data.url && (data.host ? (fine && !data.win) : SITE.vscodeTunnel)) head.push(h('a', { class: 'vbtn vscode', href: vscodeUrl(data), target: fine ? null : '_blank', rel: 'noopener', 'aria-label': 'Open in VS Code', title: data.host ? `Open in VS Code over SSH (ssh-remote+${data.host})` : fine ? 'Open in VS Code (in an open VS Code window on this machine, or a new one)' : `Open the folder in vscode.dev (${SITE.vscodeTunnel} tunnel)`, onclick: fine && !data.host ? (e) => { e.preventDefault(); editInVscode(data); } : null }, icon('vscode')));
	// pin this file or folder to the open chat (Ben, 2026-11-24); ⌃⇧P does the same
	if (data && !data.url && !STANDALONE && S.current) { const pb = h('button', { class: 'vbtn vicon vpin', type: 'button', 'data-ref': data.path, onclick: () => togglePinned('file', data.path) }); pinBtnState(pb, isPinned('file', data.path)); head.push(pb); }
	if (data && !data.url && !STANDALONE) head.push(vIcon('a', 'vtab', 'popout', 'Pop out', { title: 'Open this preview in a window of its own', href: viewTabUrl(data.path + (data.line ? `:${data.line}${data.end ? '-' + data.end : ''}` : '')), target: '_blank', rel: 'noopener', onpointerdown: () => FP.handoff(), onclick: (e) => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !popTarget) return FP.handoff(); e.preventDefault(); popTarget({ route: e.currentTarget.getAttribute('href').slice(1) }); } })); // popTarget hands the place over itself (beforePop) // a plain click: a tabless popup window, as ⌘-click on a file link (js/shell.js popTarget; Ben, 2026-12-15); a middle click or the menu's "Open in new tab" stays the browser's; the window opens where this one is (js/file-places.js handoff)
	if (data && data.kind !== 'dir') head.push(vIcon('a', 'vraw', 'file', 'Raw file', { title: 'Raw file: the file itself, in a new tab', href: data.url || fileUrl(data.path, { raw: true }), target: '_blank', rel: 'noopener noreferrer' }), vIcon('a', 'vdl', 'download', 'Download', { href: data.url || fileUrl(data.path, { raw: true, download: true }), download: data.name }), ...(data.url || data.host || STANDALONE ? [] : [vIcon('button', 'vshare', 'globe', 'Share publicly', { title: 'A public link to this file alone, checked for secrets first', onclick: () => document.dispatchEvent(new CustomEvent('share-item', { detail: { kind: 'file', path: data.realpath || data.path } })) })])); // js/chat-sheets.js shareItem
	if (!STANDALONE) head.push(...PS.head(), ...OV.head(), SP.btn(), h('button', { class: 'vbtn vclose', type: 'button', 'aria-label': 'Close', title: 'Close (Esc)', onclick: closeViewer }, icon('close')));
	const hsl = V.head.scrollLeft; V.head.replaceChildren(...head); if (refresh) V.head.scrollLeft = hsl; else V.el.querySelector(':scope > .vfloat')?.remove(); // a live redraw keeps a phone header scrolled sideways; another file drops a floating "Updated" (calmSwap)
	V.body.className = 'view-body';
	let content;
	if (loading) content = h('div', { class: 'vmsg' }, 'Loading…');
	else if (error) content = h('div', { class: 'vmsg err' }, h('b', null, error), h('div', { class: 'sub' }, V.cur));
	else { V.refreshing = refresh; try { content = renderFile(data); } finally { V.refreshing = false; } } // the outline needs to know (js/outline.js)
	if (refresh) { // the file changed on disk: the same text in view (keepPlace in js/viewer-split.js; the end stays the end, for a file that is growing), focus left alone
		const put = keepPlace(V.body), told = calmSwap(V.body, content, LH), t = new Date(); V.body.replaceChildren(content); put(); // "Updated 2 · 14:32" below: redraws in this view and the latest's time; calmSwap: unchanged blocks kept, changes shine (js/viewer-split.js)
		head.at(-1)?.before?.(h('span', { class: 'vlive', role: 'status' }, `Updated ${V.liveN = (V.liveN || 0) + 1} · ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`)); told(V.head);
		FP.redrawn(data); return;
	}
	V.body.replaceChildren(content);
	V.body.scrollTop = 0;
	if (data?.line && V.body.querySelector('.vhl')) V.body.scrollTop = Math.max(0, (data.line - 1) * LH * (V.body.querySelector('.vcz')?._size() || 1) - V.body.clientHeight / 3);
	if (data && !loading && !error) FP.drawn(data, data.kind === 'markdown' || isHtmlFile(data) || isCsv(data) || isDbc(data) ? V.mode : 'rendered'); // its place from the last time it was open (not at a :line)
	if (!quiet && !(!loading && backFocus(true))) (!loading && (V.body.querySelector('.vrow') || V.body.querySelector('.zdoc')) || V.body).focus({ preventScroll: true }); // a PDF's pages take the arrow keys and Page Down
}
function vsrc(d) { // the source view, coloured when highlight.js knows the language (one span never crosses the 20 px line grid)
	const pre = h('pre', { class: 'vsrc' }, d.text);
	const lang = d.lang === 'html' ? 'xml' : d.lang;
	if (window.hljs && lang && d.text.length < 400_000 && hljs.getLanguage(lang)) { try { pre.innerHTML = hljs.highlight(d.text, { language: lang, ignoreIllegals: true }).value; pre.classList.add('hl'); } catch {} }
	if (isCsv(d)) import('/js/csv-view.js').then((m) => m.rainbow(pre, d)).catch(() => {}); if (isDbc(d) && d.text.includes('\uFFFD')) import('/js/dbc-view.js').then((m) => m.fixSource(pre, d, fileUrl)).catch(() => {}); // a Windows-1252 CAN database: its own text, not the server's UTF-8 reading // a CSV's columns in colour (Rainbow, on by default; the header button switches it)
	return pre;
}
/* Zoomable pictures (Ben, 2026-11-24: "let picture previews be zoomed on both Safari on Mac and on mobile"). The page itself
   never zooms (index.html, the gesture blocker at the end of this file), so the viewer's picture zooms inside its own box:
   a pinch (touch, through pointer events), a trackpad pinch (Safari: gesture events; Chrome and Firefox: ⌃+wheel), double-tap or
   double-click (fit ⇄ 2.5x, or 1:1 pixels up to 4x for a picture shrunk to fit), + − 0 on the keyboard (out to ZMIN). Zoomed in, one finger, the mouse or a
   two-finger scroll pans it, and the viewer's swipe-away stands aside; at fit size a swipe still closes the viewer. */
function zoomPic(src, alt) {
	const img = h('img', { src, alt, draggable: 'false' });
	const fitBtn = h('button', { class: 'zfit', type: 'button', title: 'Back to fit (0)', hidden: true });
	const box = h('div', { class: 'zpic' }, img, fitBtn);
	let s = 1, tx = 0, ty = 0, bw = 0, bh = 0, iw = 0, ih = 0, f = 1, max = 4, ready = false, off = () => Math.abs(s - 1) > 0.01; // in or out from fit
	const layout = () => {
		bw = box.clientWidth; bh = box.clientHeight;
		const nw = img.naturalWidth, nh = img.naturalHeight;
		if (!nw || !nh || !bw || !bh) return;
		f = Math.min(bw / nw, bh / nh, 1); iw = nw * f; ih = nh * f; // fitted, never blown up past its own size
		img.style.width = iw + 'px'; img.style.height = ih + 'px';
		max = Math.min(16, Math.max(4, 3 / f)); // a big picture can go to 3x its own pixels
		if (!ready) { ready = true; box.classList.add('ready'); if (box._want) return box._restore(box._want); } // a pop-out's zoom, waiting for the first layout (js/file-places.js)
		draw();
	};
	const axis = (t, size, room) => (size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, t)));
	function draw() {
		s = Math.min(max, Math.max(ZMIN, s));
		tx = axis(tx, iw * s, bw); ty = axis(ty, ih * s, bh);
		img.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
		const z = s > 1.01;
		box.classList.toggle('zoomed', z); fitBtn.hidden = !off();
		if (off()) fitBtn.textContent = Math.round(s * f * 100) + '%';
	}
	const at = (x, y) => { const r = box.getBoundingClientRect(); return [x - r.left, y - r.top]; };
	const zoomAt = (ns, px, py) => { ns = Math.min(max, Math.max(ZMIN, ns)); tx = px - ((px - tx) * ns) / s; ty = py - ((py - ty) * ns) / s; s = ns; draw(); };
	const animate = () => { box.classList.add('zanim'); clearTimeout(box._anim); box._anim = setTimeout(() => box.classList.remove('zanim'), 220); };
	const toggle = (px, py) => { animate(); if (off()) { s = 1; draw(); } else zoomAt(1 / f >= 2 ? Math.min(1 / f, 4) : 2.5, px, py); };
	img.addEventListener('load', layout);
	box._place = () => (ready && off() ? { s: +s.toFixed(3), u: +((bw / 2 - tx) / (iw * s)).toFixed(4), v: +((bh / 2 - ty) / (ih * s)).toFixed(4) } : null); box._restore = (p) => { box._want = ready ? null : p; if (ready) { s = p.s; tx = bw / 2 - p.u * iw * p.s; ty = bh / 2 - p.v * ih * p.s; draw(); } }; // zoom (from fit) and the point at the centre, for a pop-out (js/file-places.js handoff)
	img.addEventListener('error', () => { ready = false; box.classList.add('zerr'); box.replaceChildren(h('div', { class: 'vmsg err' }, h('b', null, 'Could not load the picture.'), h('div', { class: 'sub' }, alt || src))); });
	new ResizeObserver(layout).observe(box); let fitAt = -1e9;
	fitBtn.addEventListener('click', (e) => { e.stopPropagation(); fitAt = e.timeStamp; animate(); s = 1; draw(); box.closest('.view-body')?.focus({ preventScroll: true }); });
	fitBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
	// fingers and the mouse
	const pts = new Map();
	let pinch = null, pan = null, tap = { at: 0, x: 0, y: 0 }, moved = false, multi = false, lastType = 'mouse';
	box.addEventListener('pointerdown', (e) => {
		if (e.button || !ready || (e.pointerType === 'mouse' && e.ctrlKey)) return; // ⌃-click is a right-click on a Mac: its menu can swallow the pointerup
		lastType = e.pointerType;
		try { box.setPointerCapture(e.pointerId); } catch {}
		pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pts.size === 1) { moved = false; multi = false; }
		if (pts.size >= 2) {
			multi = true; pan = null;
			const [a, b] = [...pts.values()], [mx, my] = at((a.x + b.x) / 2, (a.y + b.y) / 2);
			pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s, cx: (mx - tx) / s, cy: (my - ty) / s };
		} else pan = { x: e.clientX, y: e.clientY, tx, ty };
		if (e.pointerType === 'mouse' && s > 1.01) box.classList.add('dragging');
	});
	box.addEventListener('pointermove', (e) => {
		const p = pts.get(e.pointerId); if (!p) return;
		p.x = e.clientX; p.y = e.clientY;
		if (pinch && pts.size >= 2) {
			const [a, b] = [...pts.values()], [mx, my] = at((a.x + b.x) / 2, (a.y + b.y) / 2);
			s = Math.min(max, Math.max(ZMIN, (pinch.s * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d));
			tx = mx - pinch.cx * s; ty = my - pinch.cy * s; draw(); moved = true;
			return;
		}
		if (!pan) return;
		const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
		if (Math.abs(dx) + Math.abs(dy) > 8) moved = true;
		if (s > 1.01) { tx = pan.tx + dx; ty = pan.ty + dy; draw(); }
	});
	const up = (e) => {
		if (!pts.delete(e.pointerId)) return;
		box.classList.remove('dragging');
		if (pts.size === 1) { const [q] = [...pts.values()]; pinch = null; pan = { x: q.x, y: q.y, tx, ty }; return; } // one finger left: it pans on
		if (pts.size) return;
		pinch = null; pan = null;
		if (e.type !== 'pointerup' || e.pointerType === 'mouse' || moved || multi) return;
		const now = e.timeStamp, [px, py] = at(e.clientX, e.clientY);
		if (now - tap.at < 320 && Math.hypot(px - tap.x, py - tap.y) < 40) { tap.at = 0; toggle(px, py); }
		else tap = { at: now, x: px, y: py };
	};
	box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
	box.addEventListener('lostpointercapture', up); // a pointer whose up never came (a context menu, the window losing focus) is forgotten
	box.addEventListener('contextmenu', () => { pts.clear(); pinch = null; pan = null; box.classList.remove('dragging'); });
	box.addEventListener('dblclick', (e) => { if (lastType !== 'mouse' || !ready || e.timeStamp - fitAt < 600) return; e.preventDefault(); toggle(...at(e.clientX, e.clientY)); });
	// Safari's trackpad pinch (macOS) arrives as gesture events; on iOS the same events come with the touches, which are handled above
	let g = null, gAt = 0;
	box.addEventListener('gesturestart', (e) => {
		e.preventDefault(); if (pts.size || !ready) return;
		const r = box.getBoundingClientRect(), cx = Number.isFinite(e.clientX) ? e.clientX - r.left : bw / 2, cy = Number.isFinite(e.clientY) ? e.clientY - r.top : bh / 2;
		g = { s, cx, cy }; gAt = Date.now();
	}, { passive: false });
	box.addEventListener('gesturechange', (e) => { e.preventDefault(); if (!g || pts.size) return; gAt = Date.now(); zoomAt(g.s * e.scale, g.cx, g.cy); }, { passive: false });
	box.addEventListener('gestureend', (e) => { e.preventDefault(); g = null; gAt = Date.now(); }, { passive: false });
	// Chrome and Firefox: a trackpad pinch is a wheel with ctrlKey (so is ⌃+mouse wheel); zoomed in, a plain wheel or two-finger scroll pans
	box.addEventListener('wheel', (e) => {
		if (!ready) return;
		if (e.ctrlKey) { e.preventDefault(); if (g || Date.now() - gAt < 300) return; const k = Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.01)); zoomAt(s * k, ...at(e.clientX, e.clientY)); return; }
		if (s > 1.01) { e.preventDefault(); const m = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bh : 1; tx -= e.deltaX * m; ty -= e.deltaY * m; draw(); }
	}, { passive: false });
	box._key = (e) => {
		if (!ready) return;
		if (e.key === '+' || e.key === '=') { e.preventDefault(); animate(); zoomAt(s * 1.5, bw / 2, bh / 2); }
		else if (e.key === '-' || e.key === '_') { e.preventDefault(); animate(); zoomAt(s / 1.5, bw / 2, bh / 2); }
		else if (e.key === '0') { e.preventDefault(); animate(); s = 1; draw(); }
	};
	box._state = () => ({ s, tx, ty, f, max, iw, ih, bw, bh }); // read by the tests
	return box;
}
const ZMIN = 0.25; // pictures zoom out to a quarter of fit, centred (Ben, 2026-12-01); the PDF view (js/zoom-doc.js) has the same
// PDF and Word/PowerPoint pages with their outline (js/zoom-doc.js), loaded the first time one is shown, not at page boot: until then a
// holder stands in, keeping a refresh's zoom and place (_restore) and handing the focus on
let zoomMod = null;
function zoomDoc(d) {
	const refresh = V.refreshing; if (zoomMod) return zoomMod.zoomDoc(d, { fileUrl, refresh }); // refresh: a live one keeps an open slide-over (js/outline.js)
	const hold = h('div', { class: 'zdocwrap' }); let keep = null;
	hold._restore = (p) => { keep = p; return hold; }; // keepPlace (js/viewer-split.js) hands a redraw's place here until the module has come
	import('/js/zoom-doc.js').then((m) => {
		zoomMod = m; if (!hold.isConnected) return;
		const el = m.zoomDoc(d, { fileUrl, refresh }), focus = document.activeElement === V.body || hold.contains(document.activeElement);
		hold.replaceWith(el); if (keep) el._restore(keep); if (focus) el.querySelector('.zdoc')?.focus({ preventScroll: true });
	}).catch(() => hold.replaceChildren(h('div', { class: 'vmsg' }, 'Could not load the page view. The raw file button in the header opens the file.')));
	return hold;
}
function dbcBody(d) { const hold = h('div', { class: 'dbcwrap' }, h('div', { class: 'vmsg' }, 'Loading the CAN database…')); let keep = null; hold._restore = (p) => { keep = p; return hold; }; import('/js/dbc-view.js').then((m) => { if (!hold.isConnected) return; const el = m.dbcView(d, { fileUrl, toast }), focus = document.activeElement === V.body || hold.contains(document.activeElement); hold.replaceWith(el); if (keep) el._restore(keep); if (focus) el._focus(); }).catch(() => hold.replaceChildren(h('div', { class: 'vmsg' }, 'Could not load the CAN database view. Source in the header shows the text.'))); return hold; } function csvBody(d) { const hold = h('div', { class: 'csvwrap' }, h('div', { class: 'vmsg' }, 'Loading the table…')); let keep = null; hold._restore = (p) => { keep = p; return hold; }; import('/js/csv-view.js').then((m) => { if (!hold.isConnected) return; const el = m.csvView(d, { fileUrl, toast }), focus = document.activeElement === V.body || hold.contains(document.activeElement); hold.replaceWith(el); if (keep) el._restore(keep); if (focus) el._focus(); }).catch(() => hold.replaceChildren(h('div', { class: 'vmsg' }, 'Could not load the table view. Source in the header shows the text.'))); return hold; } // a CSV or TSV file as a table (js/csv-view.js, loaded the first time); the holder keeps a place handed to it meanwhile (like zoomDoc)
function renderFile(d) {
	const raw = d.url || fileUrl(d.path, { raw: true, v: d.mtime });
	if (d.kind === 'dir') {
		const up = isRootPath(d.path) ? null : dirOf(d.path); // the list and its sort headers: dirView() in js/viewer-split.js
		return dirView(d, { up: up ? h('button', { class: 'vrow', type: 'button', 'data-fp': up }, h('span', { class: 'vn' }, '▸ ..')) : null, reload: () => (V.folder?.el.isConnected && V.folder.cwd === d.path ? loadFolder(V.folder) : openViewer(d.path, { keep: true, back: true })).then(() => V.body.querySelector('.vdsort.on')?.focus({ preventScroll: true })),
			row: (e) => h('button', { class: 'vrow' + (e.dir ? ' dir' : ''), type: 'button', 'data-fp': joinPath(d.path, e.name) }, h('span', { class: 'vn' }, e.dir ? '▸ ' : '  ', e.name, e.dir ? '/' : ''), h('span', { class: 'vm' }, e.dir ? '' : vSize(e.size), ' ', ago(e.mtime))) });
	}
	if (d.kind === 'image') { V.body.classList.add('vfull'); return PS.dress(zoomPic(d.url || raw, d.name)); }
	if (d.kind === 'video') return h('div', { class: 'vmedia' }, h('video', { src: raw, controls: true }));
	if (d.kind === 'audio') return h('div', { class: 'vmedia' }, h('audio', { src: raw, controls: true }));
	if (d.kind === 'pdf' && d.pages) { V.body.classList.add('vfull'); return zoomDoc(d); } // pages as pictures that zoom (see zoomDoc)
	if (d.kind === 'pdf') { V.body.classList.add('vfull'); return h('iframe', { class: 'vpdf', src: raw + '#view=FitH&zoom=page-width', title: d.name }); } // fit the width where the browser's PDF viewer honours it
	if (d.kind === 'model') { V.body.classList.add('vfull'); const box = h('div', { class: 'm3d' }, h('div', { class: 'm3d-prog' }, 'Loading the 3D viewer…')); import('/js/model-view.js').then((m) => m.modelView(box, d, raw), (e) => box.replaceChildren(h('div', { class: 'vmsg err' }, h('b', null, 'Could not load the 3D viewer'), h('div', { class: 'sub' }, e.message)))); return box; } if (d.kind === 'office') return officeBody(d, { fileUrl, zoomDoc, zoom, full: () => V.body.classList.add('vfull') }); if (isDbc(d) && V.mode !== 'source') { V.body.classList.add('vfull'); return dbcBody(d); /* any size: it reads the raw file (js/dbc-view.js) */ } if (isCsv(d) && V.mode !== 'source') { V.body.classList.add('vfull'); return zoom(csvBody(d), 'csv:' + d.path, 'vcsvz'); /* its own text size: pinch, ⌘+ − 0 (js/md-zoom.js) */ } if (d.kind === 'binary' || d.tooBig) return h('div', { class: 'vmsg' }, h('b', null, d.tooBig ? `Too big to show here (${vSize(d.size)})` : `Not a text file (${vSize(d.size)})`), h('div', { class: 'sub' }, 'Use the raw file or download button in the header.'));
	if (d.kind === 'markdown' && V.mode === 'edit') return zoom(CV.body(d), d.path); if (d.kind === 'markdown' && V.mode === 'rendered') return mdOutline(zoom(MI.apply(md(d.text, { dir: dirOf(d.path) })), d.path), () => V.body, d.path, V.refreshing); // its own font size: ⌘+ ⌘− ⌘0, pinch (js/md-zoom.js); its outline (js/outline.js)
	// an HTML file as the page it is (Ben, 2026-11-16): framed from ?render=1, which the server sandboxes (no reach into build)
	if (isHtmlFile(d) && V.mode === 'rendered') { V.body.classList.add('vfull'); return h('iframe', { class: 'vpdf vhtml', sandbox: 'allow-scripts allow-popups allow-modals', src: fileUrl(d.path, { v: d.mtime }) + '&render=1', title: d.name }); }
	const lines = d.text.split('\n'); if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
	const hl = d.line && d.line <= lines.length ? h('div', { class: 'vhl', style: `top:calc(${(d.line - 1) * LH}px * var(--mdz));height:calc(${(Math.min(d.end || d.line, lines.length) - d.line + 1) * LH}px * var(--mdz))` }) : null; // --mdz: the code view's own size
	return zoom(h('div', { class: 'vcode' }, hl, h('pre', { class: 'vgut', 'aria-hidden': 'true' }, lines.map((_, i) => i + 1).join('\n')), vsrc(d)), 'src:' + d.path, 'vcz'); // its own font size, apart from the rendered view's
}

inlineFiles.settle = fold.settle;
return { sidesChanged: () => FSD.changed(), fileUrl, localRef, linkFiles, inlObserver, inlineFiles, V, openViewer, closeViewer, FILES, filesShown, noteToolFile, filesSoon, mediaKind, toggleFiles, filesPull: FPL, filesSwipe: (el, blocked) => { if (!S.current || document.querySelector('.viewer:not([hidden])') || !el.closest?.('#chat') || blocked(el)) return false; document.activeElement?.blur?.(); toggleFiles(); return true; }, chatHasFiles: () => (st.R?.files?.size || 0) > 0, filesFollow, isPinned, togglePinned, pinsFollow, msgPinMarks, msgLabel, replyPin, viewerFollow: (...a) => { OV.drop(); return SP.follow(...a); }, beforePop: (id, fp) => { if (fp ? bareRef(fp) === V.data?.path : !id || id === V.chat) FP.handoff(); else FP.save(false); if (!fp && id && id === V.chat) SP.record(id); } }; // beforePop: a pop-out (js/shell.js) opens on the same file and place
}
