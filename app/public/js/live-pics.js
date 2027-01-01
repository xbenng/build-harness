// Pictures in a shown Markdown follow the file on disk (issue #185): the live poll (js/viewer.js livePoll) asked only about the
// Markdown file, and its pictures load from /api/file with no version in the URL (js/markdown.js), so a picture written over kept
// the browser's copy until the page was reloaded. Each /api/file picture in the viewer's body and in the open inline rows is now
// one more path in the same POST /api/files/check (a stat, nothing read). The first answer for a path is only noted; a size or
// mtime other than the one noted puts the mtime in that picture's URL (v=), so the browser loads the new file and nothing else
// is redrawn. SEEN is for the page: a picture drawn again after a change (the Markdown redrawn, the file opened again) gets the
// newest v as soon as it is found, since an <img> with the old URL would get the copy the page already holds.
const SEEN = new Map(); // path -> { sig, v, changed }

function pathOf(img) {
	try { const u = new URL(img.getAttribute('src') || '', location.href); return u.origin === location.origin && u.pathname === '/api/file' ? u.searchParams.get('path') : null; } catch { return null; }
}
function setV(img, v) {
	const u = new URL(img.getAttribute('src'), location.href);
	if (u.searchParams.get('v') === String(v)) return;
	u.searchParams.set('v', String(v)); img.setAttribute('src', u.pathname + u.search);
}

// roots: the elements to look in (null ones skipped); sigOf(state): the live poll's size:mtime signature
export function picTargets(roots, sigOf) {
	const by = new Map();
	for (const root of roots) {
		if (!root) continue;
		for (const img of root.querySelectorAll('img[src^="/api/file?"]')) {
			const p = pathOf(img); if (!p) continue;
			const seen = SEEN.get(p); if (seen?.changed) setV(img, seen.v);
			if (!by.has(p)) by.set(p, []); by.get(p).push(img);
		}
	}
	if (SEEN.size > 500) SEEN.clear();
	return [...by].map(([path, imgs]) => ({ path, sig: SEEN.get(path)?.sig ?? null, run: (t, st) => {
		const v = Math.floor(st.mtime), before = SEEN.get(path);
		SEEN.set(path, { sig: sigOf(st), v, changed: Boolean(before) });
		if (before) for (const img of imgs) setV(img, v);
	} }));
}
