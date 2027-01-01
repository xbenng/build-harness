// What a stretch of a chat's log points at, for the files pane (Ben, 2026-11-19: "have the server answer the files pane's list
// directly instead of reading it off the page"). The page lists the files, links and pictures of what it has DRAWN by walking
// the log (chatRefs() in public/js/viewer.js); a long chat now draws only its latest stretch, so the server answers for the part before it:
// GET /api/sessions/:id/refs?before=<seq>&epoch= → {files, links, pics}, each item with the `seq` of the event it came from.
// The rules mirror the page's: the same Markdown parser (marked), localRef()'s path patterns, DOMPurify dropping hrefs with an
// unknown scheme (the link text is used then, as linkFiles() does), remote pictures shown as links, links to build itself not
// counted. Relative paths are returned as written: the page resolves them against the chat's folder, as it does its own.
import { marked } from 'marked';
import { PUBLIC_ORIGIN } from './site.mjs';

// ---- copied from public/js/viewer.js (localRef() and its patterns, without the viewer's `dir`); keep in step with it ----
// (ABS_CODE_SP and spacedLink below live in public/js/markdown.js; test/refs.test.mjs checks the copies match)
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
const ABS_LOCAL = /^(?:\/(?:home|mnt|tmp)\/|~\/)/;
const SUFFIX = '(?::\\d+(?:-\\d+)?(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?';
const REL_HREF = new RegExp(`^(?:\\.{1,2}/)?(?:[\\w@+.\\- ]+/)*[\\w@+.\\- ]*\\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)${SUFFIX}$`);
const REL_CODE = /^(?:\.{1,2}\/)?(?:[\w@+.\-]+\/)+[\w@+.\-]*\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)(?::\d+(?:-\d+)?)?$/;
const ABS_CODE = /^(?:~|\/(?:home|mnt|tmp))\/[\w@+.\-/]*(?::\d+(?:-\d+)?)?$/;
/* A path with spaces (or other letters) in code (Ben, 2026-12-09: "handle file links with spaces"): `/mnt/…/QS 48V Report - Rev A0.pdf`.
   It must end in a file extension (or a "/" for a folder), and nothing in it may look like a command line: no " -x" flag, no
   second path after a space, no "script.sh arg", no shell characters. Kept apart from ABS_CODE so plain paths behave as before. */
const ABS_CODE_SP = /^(?:~|\/(?:home|mnt|tmp))\/(?!.* -[\w-])(?!.* [/~])(?!.*\.(?:sh|bash|zsh|py|mjs|cjs|js|ts|rb|pl|exe) )[\p{L}\p{N}\p{M}_@+.\-/ ()&,'!\[\]{}#%]*?(?:\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)(?::\d+(?:-\d+)?)?|\/)$/u;
const REMOTE_HREF = /^(?:[A-Za-z0-9._@-]{2,}:(?:\/(?!\/)|~\/|[A-Za-z]:[\\/])|\/Users\/|[A-Za-z]:[\\/])/;
const REMOTE_CODE = /^(?:(?:[A-Za-z0-9._@-]{2,}:(?:\/(?!\/)|~\/|[A-Za-z]:[\\/])|[A-Za-z]:[\\/])[\w@+.\-/\\() ]*[\w@+.\-/\\)]|\/Users\/[\w@+.\-/]+)(?::\d+(?:-\d+)?)?$/;
export const isRemote = (s) => REMOTE_HREF.test(String(s ?? '')); // host:/path, /Users/…, C:\…: a file on another machine
export function localRef(raw, { code = false } = {}) {
	let s = String(raw ?? '').trim(); if (!s || s.length > 1000) return null;
	if (!code) { try { s = decodeURIComponent(s); } catch {} }
	if (!code) s = s.replace(/#(?!L\d)[^#]*$/, '');
	s = s.replace(/^\/(?=[A-Za-z]:[\\/])/, ''); // "/C:/x", the file-URI way of writing C:/x
	if (code ? REMOTE_CODE.test(s) : REMOTE_HREF.test(s)) return s;
	if (SCHEME.test(s) || s[0] === '#' || s.startsWith('//') || /^\/(?:uploads|cache|vendor|api)\//.test(s)) return null;
	if (code ? ABS_CODE.test(s) || ABS_CODE_SP.test(s) : ABS_LOCAL.test(s)) return s;
	if (s[0] === '/' || s[0] === '~') return null;
	if (!(code ? REL_CODE : REL_HREF).test(s)) return null;
	if (code && !/^\.{1,2}\//.test(s) && /^[\w-]+(\.[\w-]+)+\//.test(s)) return null;
	return s;
}
// ---- end of copied code ----

// ---- copied from public/js/markdown.js (spacedLink); keep in step with it ----
/* A link or picture to a local path with raw spaces (Ben, 2026-12-09): CommonMark ends a link destination at a space, so
   "[report](/mnt/a b/QS Report.pdf)" is not a link at all, only text (it needs "%20" or "<…>", which already work). Claude writes
   it that way anyway, so for a destination that starts like a local path (/home, /mnt, /tmp, ~/), holds a space and ends in a file
   extension (one level of brackets allowed: "Report (1).pdf"), it becomes the link or picture marked would have made. Anything
   else, web links included, is left to marked. */
const SP_LINK = /^(!?)\[((?:\\.|[^[\]\\\n])*)\]\(((?:~|\/(?:home|mnt|tmp))\/(?:[^()<>\n]|\([^()<>\n]{0,200}\)){0,600}?\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)?)\)/;
const spacedLink = { name: 'spacedLocalLink', level: 'inline', // no start(): marked's text rule already stops before every "[" and "!"
	tokenizer(src) { const m = SP_LINK.exec(src); if (!m || !m[3].includes(' ')) return undefined; return { type: m[1] ? 'image' : 'link', raw: m[0], href: m[3], title: null, text: m[2], tokens: this.lexer.inlineTokens(m[2]) }; } };
marked.use({ extensions: [spacedLink] });
// ---- end of copied code ----

// DOMPurify's default ALLOWED_URI_REGEXP: an href it would drop (an unknown scheme such as "x.mjs:12") leaves the link without one
const PURIFY_OK = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;
const keptHref = (href) => { const s = String(href ?? '').replace(/[\s\x00-\x1f]/g, ''); return PURIFY_OK.test(s) ? href : null; }; // DOMPurify strips whitespace before testing
// appRoute() in app.js: a link to build itself becomes an in-app route, not a web link
const buildRoute = (href) => { try { const u = new URL(href); return u.origin === PUBLIC_ORIGIN && u.pathname === '/' && !u.search && (!u.hash || u.hash === '#' || u.hash === '#/' || /^#\/(s\/[0-9a-f-]{36}|board|jobs|view\?p=.+)$/.test(u.hash)); } catch { return false; } };
// what the page's DOM ends up with: marked writes hrefs through encodeURI (its cleanUrl), and the text with entities decoded
const asHref = (h) => { try { return encodeURI(h).replace(/%25/g, '%'); } catch { return h; } };
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
const unent = (t) => String(t).replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, k) => ENT[k]);
const plain = (tokens) => (tokens || []).map((t) => (t.type === 'image' ? t.text || '' : t.tokens ? plain(t.tokens) : t.type === 'codespan' ? t.text : unent(t.text ?? t.raw ?? ''))).join('');
const UPLOAD = /^\/(?:uploads|cache)\//;
const picName = (src) => { let name = src.split(/[?#]/)[0].split('/').pop() || 'picture'; try { name = decodeURIComponent(name); } catch {} return name; };

const TOOL_HOW = { Read: 'read', Edit: 'edited', MultiEdit: 'edited', NotebookEdit: 'edited', Write: 'wrote' };

// One reply's Markdown → its references, in reading order, as the page's walk over the drawn reply sees them (chatRefs() in
// public/js/viewer.js: links and paths in code via linkFiles(), pictures via app.js's md())
function image(t, add) {
	const p = localRef(t.href);
	if (p) { add.file(p); return 'img'; } // drawn as a picture through /api/file
	const src = String(t.href || '');
	if (UPLOAD.test(src)) { const enc = asHref(src); add.pic(enc, picName(enc)); return 'img'; } // a picture of ours, kept as it is (src as marked writes it)
	if (/^data:image\//i.test(src)) return 'img'; // drawn as a picture, nothing listed
	if (src.startsWith('/') && !src.startsWith('//')) return 'img'; // another local picture: drawn, but nothing the pane lists
	if (/^https?:\/\//i.test(src)) add.link(asHref(src), t.text || src); // md() turns a remote picture into a link
	return null;
}
function walk(tokens, add) {
	for (const t of tokens || []) {
		if (t.type === 'code' || t.type === 'html') continue;
		if (t.type === 'codespan') { const p = localRef(t.text, { code: true }); if (p) add.file(p); continue; }
		if (t.type === 'image') { image(t, add); continue; }
		if (t.type === 'link') {
			const href = keptHref(t.href), text = plain(t.tokens).replace(/\s+/g, ' ').trim();
			const p = localRef(href ?? text);
			if (p) { add.file(p); continue; } // a file link: what is inside it is part of it (the page skips it)
			const at = add.mark(); let img = false; // the link comes before what is inside it, in the page's order
			for (const k of t.tokens || []) if (k.type === 'image' && image(k, add) === 'img') img = true; // code inside a link is not a file mark
			if (href && /^https?:\/\//i.test(href) && !buildRoute(href) && !img) add.link(asHref(href), text, at);
			continue;
		}
		if (t.tokens) walk(t.tokens, add);
		if (t.items) for (const it of t.items) walk(it.tokens, add);
		if (t.type === 'table') { for (const c of t.header || []) walk(c.tokens, add); for (const r of t.rows || []) for (const c of r) walk(c.tokens, add); }
	}
}
export function textRefs(text, add) {
	let tokens; try { tokens = marked.lexer(String(text || '')); } catch { return; }
	walk(tokens, add);
}

// The events of a log stretch → {files: [{path, how, seq}], links: [{href, text, seq}], pics: [{src, name, seq}]}, newest last
// Each event's own references are worked out once (parsing every reply of a long chat takes a while) and kept with it
const PER_EVENT = new WeakMap();
function eventRefs(ev) {
	let out = PER_EVENT.get(ev); if (out) return out;
	out = []; const add = { file: (p, how = 'linked') => out.push(['f', p, how]), link: (href, text, at = out.length) => out.splice(at, 0, ['l', href, text]), pic: (src, name) => out.push(['p', src, name]), mark: () => out.length };
	collect(ev, add); PER_EVENT.set(ev, out); return out;
}
// Parse what is not parsed yet a slice at a time, so the first ask about a huge chat does not hold the server up (2,500 replies
// took about 350 ms in one go)
export async function warmRefs(events, slice = 150) {
	let n = 0;
	for (const ev of events) { if (PER_EVENT.has(ev)) continue; eventRefs(ev); if (++n % slice === 0) await new Promise((r) => setImmediate(r)); }
}
export function logRefs(events) {
	const files = new Map(), links = new Map(), pics = new Map();
	for (const ev of events) {
		const seq = ev.seq || 0;
		for (const [k, a, b] of eventRefs(ev)) {
			if (k === 'f') { const f = files.get(a) || { path: a, how: [], seq }; if (!f.how.includes(b)) f.how.push(b); f.seq = seq; files.delete(a); files.set(a, f); }
			else if (k === 'l') { const old = links.get(a); links.delete(a); links.set(a, { href: a, text: b && b !== a ? b : old?.text || '', seq }); }
			else { pics.delete(a); pics.set(a, { src: a, name: b, seq }); }
		}
	}
	return { files: [...files.values()], links: [...links.values()], pics: [...pics.values()] };
}
function collect(ev, add) {
	if (ev.t === 'assistant' && !ev.parent && !ev.needsLogin && !ev.synthetic) {
		for (const b of ev.blocks || []) {
			if (b.type === 'text') textRefs(b.text, add);
			else if (b.type === 'tool_use' && TOOL_HOW[b.name]) { const p = b.input?.file_path || b.input?.notebook_path; if (typeof p === 'string' && p) add.file(p, TOOL_HOW[b.name]); }
		}
	} else if (ev.t === 'plan' && ev.plan) textRefs(ev.plan, add);
	else if (ev.t === 'user') {
		for (const src of ev.images || []) {
			if (typeof src === 'string' && UPLOAD.test(src)) add.pic(src, picName(src));
		}
	}
}
