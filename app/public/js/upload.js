// Attachments that are not pictures go up on their own as soon as they are picked (issue #169): the raw file to
// POST /api/sessions/:id/uploads (lib/uploads.mjs streams it to disk), with XHR because fetch has no upload progress. The message then
// names the stored file ({ upload }) instead of carrying the bytes, so a file may be gigabytes. Nothing runs at load.
//
// An entry (composer.js S.files, kind 'pdf'): { name, mediaType, size, file, state: 'up' | 'done', sent, upload, xhr, paint }.
// paint(): set by the tile drawing it (thumbTiles), so progress updates that tile without redrawing the row.

// "1.2 GB", "340 MB", "12 KB"
export const fmtBytes = (n) => (n >= 1 << 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : n >= 1 << 20 ? `${(n / 2 ** 20).toFixed(n >= 100 << 20 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
// the tile's second line while it goes up: "45% · 340 MB of 750 MB"
export const progressText = (a) => `${pct(a)}% · ${fmtBytes(a.sent || 0)} of ${fmtBytes(a.size)}`;
export const pct = (a) => (a.size ? Math.min(100, Math.floor(((a.sent || 0) / a.size) * 100)) : 100);
export const uploading = (list) => list.some((a) => a.state === 'up');

// starts the upload of entry `a` to chat `chat`; onDone(a) when stored, onFail(a, error) when refused or broken off (not on cancel)
export function startUpload(a, chat, { onDone, onFail, XHR = globalThis.XMLHttpRequest } = {}) {
	const x = new XHR();
	Object.assign(a, { state: 'up', sent: 0, xhr: x });
	x.open('POST', `/api/sessions/${encodeURIComponent(chat)}/uploads?name=${encodeURIComponent(a.name)}&type=${encodeURIComponent(a.mediaType)}`);
	x.upload.onprogress = (e) => { a.sent = e.loaded; a.paint?.(); };
	x.onload = () => {
		let r = null; try { r = JSON.parse(x.responseText); } catch {}
		a.xhr = null;
		if (x.status === 201 && r?.upload) { Object.assign(a, { state: 'done', upload: r.upload, mediaType: r.mediaType || a.mediaType, sent: a.size, file: null }); a.paint?.(); onDone?.(a); }
		else { a.state = 'failed'; onFail?.(a, new Error(r?.error || `${a.name} did not upload (HTTP ${x.status}).`)); }
	};
	x.onerror = () => { a.xhr = null; a.state = 'failed'; onFail?.(a, new Error(`${a.name} did not upload: the connection broke off.`)); };
	x.onabort = () => { a.xhr = null; a.state = 'cancelled'; };
	x.send(a.file);
	return a;
}
export function cancelUpload(a) { if (a?.xhr) a.xhr.abort(); }
