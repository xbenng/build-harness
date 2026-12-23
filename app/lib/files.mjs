// The read-only file viewer's rules (Ben, 2026-11-16): which paths /api/file may open, and what each file is.
// Pure functions, so test/fileview.test.mjs can table-test them. server.mjs does the I/O.
import path from 'node:path';

// Where a path may point once symlinks are followed. Everything else is refused.
// home, the workspace, and /tmp (Ben, 2026-11-18: screenshots Claude reads are mostly in /tmp, and he chose "allow all of /tmp")
export function roots({ home, projects, tmp }) { return [...new Set([home, projects, tmp].filter(Boolean).map((r) => path.resolve(r)))]; }
export const within = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
export const rootOf = (p, rs) => rs.find((r) => within(p, r)) || null;

const SECRET_NAME = /(^|[._-])(token|secret|secrets|credentials?|password|passwd)([._-]|$)/i;
const KEY_EXT = /\.(key|pem|p12|pfx|kdbx)$/i;
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)(-.*|\..*)?$/i;
const DOTENV = /^\.env(\..*)?$|\.env$/; // .env, .env.local, and db.env-style files
const WALLET_DIR = /^(wallets?|sparrow|\.bitcoin|\.sparrow)$/i;
// ~/.config is hidden whole (reviewed 2026-11-16): on a typical box it holds gh, tunnel, sunshine, transmission, kalshi… tokens
const HOME_DENY = ['.ssh', '.gnupg', '.config', '.local/state/build', '.local/share/keyrings', '.password-store', '.bitcoin', '.aws', '.kube', '.git-credentials', '.netrc', '.npmrc', '.pypirc', '.pgpass', '.claude.json', '.claude-work/.claude.json', '.docker/config.json'];

// A reason string when the (absolute) path must stay hidden, else null. Call it on the path as written AND on its
// realpath. `home` and `roots` are the allowed roots; folder names are judged below the root that holds the path,
// so the names of a root's parent folders never matter.
export function hidden(p, { home, roots: rs }) {
	const abs = path.resolve(p);
	const inHome = within(abs, home);
	const base = inHome ? home : rootOf(abs, rs);
	if (!base) return null; // outside every root: refused elsewhere
	const rel = path.relative(base, abs);
	const under = (d) => rel === d || rel.startsWith(d + path.sep);
	if (inHome) {
		if (HOME_DENY.some(under) || /^\.claude(-work)?\/\.credentials/.test(rel)) return 'hidden: may hold secrets';
	}
	if (/(^|\/)\.git\/config$/.test(rel)) return 'hidden: may hold secrets'; // remote URLs can carry tokens
	for (const s of rel.split(path.sep).filter(Boolean)) {
		if (DOTENV.test(s) || WALLET_DIR.test(s) || s === '.ssh' || s === '.gnupg' || SECRET_NAME.test(s) || KEY_EXT.test(s) || SSH_KEY.test(s)) return 'hidden: may hold secrets';
	}
	return null;
}

// "app/x.mjs:12", "a.md#L3-L9", "/p/f.md:73-80" -> { p, line, end }. Only the suffix is read here; the caller tries
// the whole string first when that is a real file.
export function splitLine(raw) {
	const m = /^(.*?)(?::(\d+)(?:-(\d+))?(?::\d+)?|#L(\d+)(?:-L?(\d+))?)$/.exec(raw);
	if (!m || !m[1]) return { p: raw, line: 0, end: 0 };
	return { p: m[1], line: Number(m[2] || m[4]), end: Number(m[3] || m[5] || 0) };
}

// ~ and relative paths -> absolute (not yet symlink-resolved). Relative paths need the session's folder.
export function expand(p, { home, cwd }) {
	if (p === '~') return home;
	if (p.startsWith('~/')) return path.join(home, p.slice(2));
	if (path.isAbsolute(p)) return path.resolve(p);
	if (!cwd) return null;
	return path.resolve(cwd, p);
}

const TEXT_EXT = new Set('md markdown txt text log json jsonl yaml yml toml ini cfg conf csv tsv xml html htm css scss js mjs cjs jsx ts tsx py rb go rs java c h cpp hpp cs php sh bash zsh fish sql lua pl r swift kt gradle service timer rst tex bib diff patch gitignore lock vue svelte dbc kcd arxml'.split(' ')); // dbc/kcd/arxml: CAN databases (the viewer's js/dbc-view.js); not .sym, which is also a binary symbol file's name
const LANG = { kcd: 'xml', arxml: 'xml', md: 'markdown', markdown: 'markdown', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', sh: 'bash', bash: 'bash', zsh: 'bash', yml: 'yaml', yaml: 'yaml', json: 'json', jsonl: 'json', html: 'html', htm: 'html', css: 'css', rs: 'rust', go: 'go', rb: 'ruby', sql: 'sql', toml: 'toml', xml: 'xml' };
export const MEDIA = {
	pdf: ['application/pdf', 'pdf'], png: ['image/png', 'image'], jpg: ['image/jpeg', 'image'], jpeg: ['image/jpeg', 'image'], gif: ['image/gif', 'image'], webp: ['image/webp', 'image'], svg: ['image/svg+xml', 'image'], avif: ['image/avif', 'image'], bmp: ['image/bmp', 'image'], ico: ['image/x-icon', 'image'],
	mp3: ['audio/mpeg', 'audio'], m4a: ['audio/mp4', 'audio'], wav: ['audio/wav', 'audio'], ogg: ['audio/ogg', 'audio'], flac: ['audio/flac', 'audio'], opus: ['audio/ogg', 'audio'],
	mp4: ['video/mp4', 'video'], m4v: ['video/mp4', 'video'], webm: ['video/webm', 'video'], mov: ['video/quicktime', 'video'],
	// 3D models: drawn in the page by js/model-view.js (three.js; STEP/IGES through OpenCascade in WASM, lib/vendor3d.mjs), never parsed here
	stl: ['model/stl', 'model'], obj: ['model/obj', 'model'], glb: ['model/gltf-binary', 'model'], '3mf': ['model/3mf', 'model'], step: ['model/step', 'model'], stp: ['model/step', 'model'], iges: ['model/iges', 'model'], igs: ['model/iges', 'model'],
};
export const extOf = (name) => path.extname(name).slice(1).toLowerCase();
export const langOf = (name) => LANG[extOf(name)] || '';
export const isTextExt = (name) => TEXT_EXT.has(extOf(name)) || /^(makefile|dockerfile|readme|license)$/i.test(path.basename(name));
export const sniffText = (buf) => !buf.subarray(0, 8192).includes(0);

// Content-Type, and whether the browser may show it inline. HTML is served as text so it can never run.
export function rawType(name) {
	const e = extOf(name);
	if (e === 'html' || e === 'htm') return { type: 'text/plain; charset=utf-8', inline: true };
	if (MEDIA[e]) return { type: MEDIA[e][0], inline: true };
	if (isTextExt(name)) return { type: 'text/plain; charset=utf-8', inline: true };
	return { type: 'application/octet-stream', inline: false };
}
export const RAW_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'";
// Chrome will not draw a PDF inside a sandboxed document. A PDF runs in the browser's viewer, not on build's origin.
/* A rendered HTML file (Ben, 2026-11-16: "html preview for file viewing"): scripts run, but in a sandbox WITHOUT
   allow-same-origin, so the page has an opaque origin and no reach into build (cookies, storage, readable /api answers). It may
   load from https (CDN charts, fonts). Relative stylesheets, scripts and pictures next to the file are inlined by inlineHtml,
   since a sandboxed frame cannot fetch them through build's sign-in. */
export const HTML_CSP = "sandbox allow-scripts allow-popups allow-modals; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src https:; worker-src blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
export const IMG_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp' };
const relRef = (u) => { u = String(u || '').trim(); if (!u || u[0] === '/' || u[0] === '#' || u.startsWith('\\') || /^[a-z][a-z0-9+.-]*:/i.test(u)) return null; u = u.replace(/[?#].*$/, ''); try { u = decodeURIComponent(u); } catch {} u = path.posix.normalize(u); return u === '..' || u.startsWith('../') || u.includes('\0') ? null : u; }; // a reference that climbs out of the page's folder is not inlined (architecture review, 2026-11-25)
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? (m[1] ?? m[2] ?? m[3]) : null; };
// `read(relativePath, bytesLeft)` answers a Buffer or null (missing, outside the page's folder, hidden, bigger than bytesLeft). At most 12 MB is
// inlined; each distinct file is read once, one after another, and at most 200 tags are looked at (architecture review, 2026-11-25).
export async function inlineHtml(html, read) {
	let budget = 12 << 20, tags = 0;
	const seen = new Map();
	const get = async (u) => {
		const rel = relRef(u); if (!rel) return null;
		if (!seen.has(rel)) seen.set(rel, budget > 0 ? await Promise.resolve(read(rel, budget)).catch(() => null) : null);
		const b = seen.get(rel); if (!b || b.length > budget) return null;
		budget -= b.length; return b;
	};
	const done = [];
	const re = /<link\b[^>]*>|<script\b[^>]*>\s*<\/script\s*>|<img\b[^>]*>/gi;
	for (let m; (m = re.exec(html)) && tags < 200;) {
		const tag = m[0], low = tag.slice(0, 7).toLowerCase();
		let r = null;
		if (low.startsWith('<link')) { if (/\srel\s*=\s*["']?stylesheet/i.test(tag)) { tags++; const b = await get(attr(tag, 'href')); if (b) r = [m.index, tag.length, `<style>${b.toString('utf8').replace(/<\/style/gi, '<\\/style')}</style>`]; } }
		else if (low.startsWith('<script')) { const open = tag.slice(0, tag.indexOf('>') + 1); if (attr(open, 'src')) { tags++; const b = await get(attr(open, 'src')); if (b) r = [m.index, tag.length, `${open.replace(/\ssrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '')}${b.toString('utf8').replace(/<\/script/gi, '<\\/script')}</script>`]; } }
		else { const src = attr(tag, 'src'), mime = IMG_MIME[extOf(relRef(src) || '')]; if (mime) { tags++; const b = await get(src); if (b) r = [m.index, tag.length, tag.replace(/(\ssrc\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/i, (_, p) => `${p}"data:${mime};base64,${b.toString('base64')}"`)]; } }
		if (r) done.push(r);
	}
	done.sort((a, b) => b[0] - a[0]);
	for (const [i, len, rep] of done) html = html.slice(0, i) + rep + html.slice(i + len);
	return html;
}
export const PDF_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'";
// Office files the viewer previews through LibreOffice (lib/office.mjs, Ben 2026-12-02): documents and slides become a PDF (shown as
// page pictures, like any PDF), spreadsheets an HTML page of tables (scrolls and stays readable on a phone, where a wide sheet as a PDF
// page is unreadable). Macro-enabled files (.docm/.xlsm/.pptm) are not converted.
export const OFFICE = { docx: 'pdf', doc: 'pdf', odt: 'pdf', pptx: 'pdf', ppt: 'pdf', odp: 'pdf', xlsx: 'html', xls: 'html', ods: 'html' };
// a converted spreadsheet: no script at all, pictures only as data: (lib/office.mjs inlines LibreOffice's chart pictures), links open a new tab
// a spreadsheet's cells as LibreOffice's flat XML (lib/office.mjs gridXml), read by the page with fetch + DOMParser (js/sheet-view.js): text, never a page
export const OFFICE_GRID_CSP = "sandbox; default-src 'none'; frame-ancestors 'none'";
export const OFFICE_HTML_CSP = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
