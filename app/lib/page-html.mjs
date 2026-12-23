// The page's module URLs carry the page version (Ben, 2026-11-30: "URGENT regression: something broke Enter to send"). The modules
// lived at fixed URLs (/app.js, /js/*.js), and a Mac Safari tab reloaded after a deploy kept an old /js/scroll-memory.js from its cache
// next to the new app.js: app.js's message-box key handler called scroll-memory's new fineKey(), which the old file did not export, so
// every key press there threw and Enter fell through to a new line until a reload from origin (⌥⌘R). Now index.html is served with an
// import map that sends every /js/… import to /v/<version>/js/…, and its preloads and app.js at /v/<version>/…: a new version is a new
// URL, so no cache can hand a tab an old module. The source index.html keeps the plain paths (the stubs and scripts/check-arch.mjs
// read it as it is); the server maps /v/<anything>/app.js and /v/<anything>/js/<name>.js back to public/ (versionedPath).
import { createHash } from 'node:crypto';

let memo = { key: '', out: null };
// index.html as the page gets it: version filled in, import map added (its hash goes into the CSP: the page allows no inline script)
export function pageHtml(src, version, csp) {
	const key = version + '\0' + src.length;
	if (memo.key === key && memo.src === src) return memo.out;
	const v = encodeURIComponent(version), map = `<script type="importmap">{"imports":{"/js/":"/v/${v}/js/"}}</script>`;
	const hash = createHash('sha256').update(map.slice(map.indexOf('>') + 1, map.lastIndexOf('<'))).digest('base64');
	let html = src.replaceAll('__BUILD_VERSION__', version);
	html = html.replace(/(<meta name="build-version"[^>]*>)/, `$1\n${map}`); // before the first preload and module script
	html = html.replace(/(<link rel="modulepreload" href=")\/js\//g, `$1/v/${v}/js/`).replace('<script type="module" src="/app.js">', `<script type="module" src="/v/${v}/app.js">`);
	const out = { html, csp: csp.replace("default-src 'self';", `default-src 'self'; script-src 'self' 'sha256-${hash}';`) };
	memo = { key, src, out };
	return out;
}

// /v/<version>/app.js and /v/<version>/js/<name>.js are the plain files (the version only makes the URL new); anything else: null
export function versionedPath(seg) {
	if (seg[0] !== 'v' || seg.length < 3 || !/^[\w-][\w.-]*$/.test(seg[1])) return null;
	const rest = seg.slice(2);
	if (rest.length === 1 && rest[0] === 'app.js') return rest;
	if (rest.length === 2 && rest[0] === 'js' && /^[\w-]+\.js$/.test(rest[1])) return rest;
	return null;
}

// The module files of the last few page versions, exactly as server.mjs's pageVersion() read them to hash them (2026-12-23, public issue
// #115). A /v/<version>/… request is answered from here, so (1) it can be cached for good ("immutable", lib/http.mjs sendKept): that
// URL can only ever carry that version's bytes, and (2) a page left open across a page-only deploy (no restart) that imports a module
// on first use still gets its own version's copy, never the new file next to its old app.js. A file the next version did not change
// shares the same Buffer, so an extra version costs only what changed. A version not kept (evicted, or from before a restart): null.
const KEEP = 8, KEPT = new Map(); // version -> Map(rel 'app.js' | 'js/x.js' -> Buffer), oldest first
export function keepVersion(version, files) {
	const last = [...KEPT.values()].at(-1), m = new Map();
	for (const [rel, buf] of files) { const old = last?.get(rel); m.set(rel, old && old.equals(buf) ? old : buf); }
	KEPT.delete(version); KEPT.set(version, m);
	while (KEPT.size > KEEP) KEPT.delete(KEPT.keys().next().value);
}
export const keptFile = (version, rel) => KEPT.get(version)?.get(rel) || null;
