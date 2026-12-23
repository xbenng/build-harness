// The read-only file viewer (Ben, 2026-11-16): GET /api/file?path=&session=&raw=0|1, and the files pane's POST /api/files/check.
// The rules (roots, deny list, remote hosts) are in lib/files.mjs and lib/remote.mjs. The handlers moved here from server.mjs
// unchanged (architecture review, stage 3), indented into the factory; the roots, the deny list and the account's default host come in
// from server.mjs because the VS Code route and the chat code share them. Access rules are exactly as they were.
import { promises as fs, createReadStream, constants as fsConstants } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { json, body, file, HttpError } from '../lib/http.mjs';
import * as FV from '../lib/files.mjs';
import * as RF from '../lib/remote.mjs';
import { parseMap, toContainer, isWinPath } from '../lib/host-history.mjs';
import { hostHistoryConfig } from '../lib/config.mjs';
import { guessRel, guessOnMachine, relName, tail } from '../lib/fileguess.mjs';
import { createOffice } from '../lib/office.mjs';
import { createPdfOutline } from '../lib/pdf-outline.mjs';
import { createPdfText } from '../lib/pdf-text.mjs';
import { picsFor, picBox } from '../lib/picsize.mjs';
import { createRemoteCache } from '../lib/remote-cache.mjs';
import { Canvas } from '../lib/canvas.mjs';
import { canvasRoutes } from './canvas.mjs';

// a folder's entries in place, folders first: by name (numbers in order), or ?sort=name-desc | recent (newest first) | recent-asc
// (Ben, 2026-12-14: the page's Name | Modified headers; only the first 500 are sent, so the server must sort before cutting)
export function dirOrder(entries, url) {
	const sort = url?.searchParams.get('sort'), rev = sort === 'name-desc' || sort === 'recent-asc' ? -1 : 1, recent = sort === 'recent' || sort === 'recent-asc';
	const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
	return entries.sort((a, b) => (!!b.dir - !!a.dir) || rev * (recent ? (b.mtime || 0) - (a.mtime || 0) || byName(a, b) : byName(a, b)));
}
export function filesRoutes({ chat, DATA, HOME, PROJECTS, DEFAULT_ACCOUNT, UUID, REAL, FILE_ROOTS, FILE_RULES, HIDDEN, pics = picsFor(DATA), canvas = new Canvas({ projects: REAL(PROJECTS), rules: FILE_RULES, dataDir: DATA }), copies = createRemoteCache({ dir: path.join(DATA, 'cache', 'remote') }) }) { // canvas: the viewer's edit mode (lib/canvas.mjs); copies: local copies of remote files for previews (lib/remote-cache.mjs)
	// "<machine id>:<path>": a file on a paired machine (lib/remote-machine.mjs) named so it opens the same from any chat, a new tab,
	// a pin or search; the viewer answers a paired machine's files with paths in this form. null when the host is not a paired machine.
	const machineRef = (raw) => { let ref = null; try { ref = RF.parseRemote(raw); } catch {} const m = ref && chat.paired?.get?.(ref.host); return m ? { m, p: ref.p } : null; };
	// A Windows host's own path (C:\Users\you\Documents\x.html, or C:/…, with an optional :LINE) in a chat's reply, in host mode (HOST_PATH_MAP,
	// lib/host-history.mjs): the file is the mapped container folder's, so it is opened there. A drive path under no mapped folder cannot be
	// reached from here and says so. With no HOST_PATH_MAP the path is left alone (the ssh form host:C:\path, lib/remote.mjs).
	const winMap = parseMap(hostHistoryConfig().map);
	const mapWin = (raw, v) => {
		if (!winMap.length || (v?.machine && v.machine !== 'local')) return raw; // a chat on a paired machine: its C:\ paths are that machine's
		const sp = FV.splitLine(raw), p = sp.line ? sp.p : raw;
		if (!isWinPath(p)) return raw;
		const ctr = toContainer(p, winMap);
		if (!ctr) throw new HttpError(403, `${p} is outside the Windows folders shared with build (${winMap.map((m) => m.win).join(', ')}): it cannot be opened here. Move or copy it into one of them.`);
		return ctr + (sp.line ? raw.slice(sp.p.length) : '');
	};
	const machinePath = (raw) => machineRef(FV.splitLine(raw).p) || machineRef(raw);
	const ownFile = (raw) => /^local:(?=[/~])/.test(raw); // "local:<path>": a file on this server, as a chat on a machine was told of it (lib/file-carry.mjs)
	// the absolute path of what chat v calls `p`, on v's own computer, or null (lib/file-carry.mjs writes it out for another chat).
	// Only a file that is where the chat wrote it (its folder, or absolute): never the viewer's guess, which another chat would read as
	// fact (2026-12-23: a name missing from the sender's folder became another project's or another worktree's file).
	chat.fileRef = async (p, v) => {
		if (!v.machine || v.machine === 'local') { const f = await resolveLocal(p, v, v.id, { exact: true }).catch(() => null); return f && !f.guessed && FV.rootOf(f.real, FILE_ROOTS) && !HIDDEN(f.real, FILE_RULES) ? f.lex : null; }
		const m = chat.machineOf(v); if (!m.online) return null;
		return (await m.fileInfo(p, { len: 0, cwd: v.cwd }).catch(() => null))?.lex || null;
	};
	// A local reference -> { lex, real, line, end, guessed } or an HttpError (400, 403, 404). Shared by the viewer and by
	// the files pane's "can this be opened" check (fileStates), so the two never disagree. exact: no guessing (chat.fileRef).
	async function resolveLocal(raw, v, sid, { exact = false } = {}) {
		const ctx = { home: HOME, cwd: v?.cwd || null };
		let cands = [{ p: raw, line: 0, end: 0 }];
		const sp = FV.splitLine(raw); if (sp.line) cands.push(sp);
		let found = null, lastErr = null, lastLex = '';
		for (const c of cands) {
			const lex = FV.expand(c.p, ctx);
			if (!lex) throw new HttpError(400, 'A relative path needs the conversation it came from.');
			// a hidden path answers the same whether or not it exists; one that does not exist and lies outside the roots gets 403, not 404
			if (HIDDEN(lex, FILE_RULES)) throw new HttpError(403, 'hidden: may hold secrets');
			try { found = { ...c, lex, real: await fs.realpath(lex) }; break; } catch (e) { lastErr = e; lastLex = lex; }
		}
		// a relative reference that is not under the session's folder: look where the chat has been working (lib/fileguess.mjs)
		if (!found && v && !exact) {
			const tr = chat.pathFor(v.id || sid, v.cwd, v.account);
			look: for (const c of cands) {
				if (path.isAbsolute(c.p) || c.p[0] === '~') continue;
				for (const g of await guessRel(c.p, { cwd: v.cwd, transcript: tr, roots: FILE_ROOTS, projects: REAL(PROJECTS), home: HOME })) {
					if (HIDDEN(g, FILE_RULES)) continue;
					let real; try { real = await fs.realpath(g); } catch { continue; }
					if (!FV.rootOf(real, FILE_ROOTS) || HIDDEN(real, FILE_RULES)) continue;
					found = { ...c, lex: g, real, guessed: true }; break look;
				}
			}
		}
		if (!found) {
			if (!FV.rootOf(lastLex, [...FILE_ROOTS, path.resolve(HOME)])) throw new HttpError(403, 'outside the folders this viewer may open');
			throw new HttpError(lastErr?.code === 'EACCES' ? 403 : 404, 'not found');
		}
		if (!FV.rootOf(found.real, FILE_ROOTS)) throw new HttpError(403, 'outside the folders this viewer may open');
		if (HIDDEN(found.real, FILE_RULES)) throw new HttpError(403, 'hidden: may hold secrets');
		return found;
	}
	/* A relative name that is not in the folder of a chat on a paired machine (Thomas, 2026-12-19: a link "not found" that the files pane
	   opened): looked for where the chat has been working, as resolveLocal does here. fileInfo asks the machine's agent, whose own rules decide
	   what may be read. -> its fileInfo, or null. The transcript copy is kept 10 s.
	   Only paths the chat itself names, never a search through its folder: for a chat in a Mac's home that opened Desktop, Documents and
	   Downloads, and macOS holds each of those reads until someone answers its permission prompt. Four held reads are all of Node's file
	   threads, so the agent then answered nothing that touches a file (2026-12-19). */
	const held = new Map(), hold = (k, make) => { const now = Date.now(); for (const [x, e] of held) if (now - e.at > 10_000) held.delete(x); if (!held.has(k)) held.set(k, { at: now, p: make().catch(() => null) }); return held.get(k).p; };
	async function onMachine(m, v, raw, len) {
		const rel = relName(raw); if (!rel || !v?.cwd) return null;
		const t = await hold(`t ${v.id}`, () => m.cache.pull(v.id)), look = (p) => m.fileInfo(p, { len }).catch(() => null);
		for (const p of guessOnMachine(t?.file ? await tail(t.file) : '', rel, v.cwd)) { const i = await look(p); if (i) return i; }
		return null;
	}
	/* Files pane (2026-11-17): POST /api/files/check {paths, session} -> { states: { <path>: {ok:true, dir?, size, mtime} | {ok:false, why, status} } }.
	   Open previews poll it too (2026-11-24): a size or mtime other than the one they were drawn from means the file changed on disk.
	   "Can the viewer open this" for each path the chat mentions, by the viewer's own rules: a local path costs a realpath and a
	   stat; a path on another machine one ssh stat (hosts side by side, one path at a time on each, bounded by lib/remote.mjs's timeouts). Nothing is read. */
	const FILE_WHY = (st) => (st === 404 ? 'not found' : st === 403 ? 'not allowed' : st === 502 ? 'unreachable' : st === 504 ? 'timed out' : 'cannot open');
	async function fileState(raw0, v, sid, defaultHost) {
		let raw = raw0;
		try {
			if (!raw || raw.includes('\0') || raw.length > 4096) throw new HttpError(400, 'bad path');
			if (ownFile(raw)) { raw = raw.slice(6); v = null; }
			raw = mapWin(raw, v);
			const named = machinePath(raw);
			if (named || (v?.machine && v.machine !== 'local')) { // a chat on a paired machine: its paths are that machine's (lib/remote-machine.mjs fileInfo, the agent's own rules)
				const m = named ? named.m : chat.machineOf(v); let lastErr = null;
				for (const c of [raw, FV.splitLine(raw).line ? FV.splitLine(raw).p : null]) {
					if (!c) continue;
					try { const info = await m.fileInfo(ownPath(c, m), { len: 0, cwd: named ? '' : v.cwd }); return { ok: true, dir: info.type === 'd' || undefined, size: info.size, mtime: info.mtime }; } catch (e) { lastErr = e; if (e.status !== 404) throw e; }
				}
				if (!named) for (const c of [raw, FV.splitLine(raw).line ? FV.splitLine(raw).p : null]) { const i = c && await onMachine(m, v, c, 0); if (i) return { ok: true, dir: i.type === 'd' || undefined, size: i.size, mtime: i.mtime }; }
				throw lastErr || new HttpError(404, 'not found');
			}
			if (RF.parseRemote(FV.splitLine(raw).p, { defaultHost }) || RF.parseRemote(raw, { defaultHost })) {
				let lastErr = null;
				for (const c of [raw, FV.splitLine(raw).line ? FV.splitLine(raw).p : null]) {
					if (!c) continue;
					const ref = RF.parseRemote(c, { defaultHost }); if (!ref) continue;
					try { const info = await RF.fetchInfo(ref.host, ref.p, { len: 0 }); return { ok: true, dir: info.type === 'd' || undefined, size: info.size, mtime: info.mtime }; } catch (e) { lastErr = e; if (e.status !== 404) throw e; }
				}
				throw lastErr || new HttpError(404, 'not found');
			}
			const found = await resolveLocal(raw, v, sid);
			const st = await fs.stat(found.real).catch((e) => { throw new HttpError(e.code === 'EACCES' ? 403 : 404, 'not found'); });
			await fs.access(found.real, fsConstants.R_OK).catch(() => { throw new HttpError(403, 'permission denied'); });
			return { ok: true, dir: st.isDirectory() || undefined, size: st.size, mtime: st.mtimeMs }; // size + mtime: an open preview compares them to see the file changed
		} catch (e) { const status = e.status || 500; return { ok: false, status, why: FILE_WHY(status), detail: String(e.message || '').slice(0, 200) }; }
	}
	async function fileStates(b) {
		const sid = String(b.session || '');
		const v = UUID.test(sid) ? await chat.view(sid).catch(() => null) : null;
		const defaultHost = REMOTE_DEFAULTS[v?.account || DEFAULT_ACCOUNT] || null;
		const paths = [...new Set((Array.isArray(b.paths) ? b.paths : []).filter((p) => typeof p === 'string'))].slice(0, 200);
		const states = {}, hosts = new Map(); // one ssh at a time per host (sshd's MaxSessions), every host and all local paths at once
		const hostOf = (p) => { try { return (RF.parseRemote(FV.splitLine(p).p, { defaultHost }) || RF.parseRemote(p, { defaultHost }))?.host || ''; } catch { return ''; } };
		const locals = [];
		await Promise.all([...paths.map((p) => {
			const host = hostOf(p), run = async () => { states[p] = await fileState(p, v, sid, defaultHost); };
			if (!host) { locals.push(run); return null; }
			const next = (hosts.get(host) || Promise.resolve()).then(run); hosts.set(host, next); return next;
		}), ...Array.from({ length: 8 }, async () => { for (let run; (run = locals.shift());) await run(); })]); // local paths: a pool of 8
		return { states };
	}
	const FILE_MAX_TEXT = 2 << 20;
	const office = createOffice({ dataDir: DATA }); // Word/Excel/PowerPoint previews through LibreOffice (lib/office.mjs)
	async function serveFile(req, res, url) {
		let raw = String(url.searchParams.get('path') || '');
		if (!raw || raw.includes('\0') || raw.length > 4096) throw new HttpError(400, 'path required');
		const own = ownFile(raw); if (own) raw = raw.slice(6);
		const sid = url.searchParams.get('session') || '';
		const v = !own && UUID.test(sid) ? await chat.view(sid).catch(() => null) : null;
		raw = mapWin(raw, v);
		const defaultHost = REMOTE_DEFAULTS[v?.account || DEFAULT_ACCOUNT] || null;
		const named = machinePath(raw);
		if (named) return serveRemote(req, res, url, raw, null, named.m, ''); // "<machine id>:<path>", from whichever chat (or none)
		if (v?.machine && v.machine !== 'local') return serveRemote(req, res, url, raw, null, chat.machineOf(v), v.cwd, v); // a chat on a paired machine: its files are there (lib/remote-machine.mjs)
		// another machine (host:path, bare /Users/…, C:\…): lib/remote.mjs, over ssh
		if (RF.parseRemote(FV.splitLine(raw).p, { defaultHost }) || RF.parseRemote(raw, { defaultHost })) return serveRemote(req, res, url, raw, defaultHost);
		const found = await resolveLocal(raw, v, sid);
		const { lex, real, line, end } = found;
		if (!FV.rootOf(real, FILE_ROOTS)) throw new HttpError(403, 'outside the folders this viewer may open');
		if (HIDDEN(real, FILE_RULES)) throw new HttpError(403, 'hidden: may hold secrets');
		let st; try { st = await fs.stat(real); } catch (e) { throw new HttpError(e.code === 'EACCES' ? 403 : 404, 'not found'); }
		const name = path.basename(real);
		const base = { path: lex, realpath: real, name, size: st.size, mtime: st.mtimeMs, line, end, guessed: found.guessed || undefined };

		if (st.isDirectory()) {
			if (url.searchParams.get('raw') === '1') throw new HttpError(400, 'that is a folder');
			let names; try { names = await fs.readdir(real); } catch (e) { throw new HttpError(e.code === 'EACCES' ? 403 : 404, 'cannot read folder'); }
			const entries = [];
			for (const n of names) {
				if (HIDDEN(path.join(real, n), FILE_RULES)) continue;
				let s; try { s = await fs.stat(path.join(real, n)); } catch { continue; } // dead links
				entries.push({ name: n, dir: s.isDirectory() || undefined, size: s.size, mtime: s.mtimeMs });
			}
			dirOrder(entries, url);
			return json(res, 200, { ...base, kind: 'dir', entries: entries.slice(0, 500), more: Math.max(0, entries.length - 500) });
		}
		if (!st.isFile()) throw new HttpError(400, 'not a regular file');
		const ext = FV.extOf(name), media = FV.MEDIA[ext];
		// one page of a PDF as a picture (see pdfPage): what the chat's inline preview shows, so a PDF fits the width on every browser
		if (ext === 'pdf' && url.searchParams.get('page')) {
			if (url.searchParams.get('text') === '1') return pdfTextAnswer(res, real, st, Number(url.searchParams.get('page'))); // its words and their places (lib/pdf-text.mjs)
			const png = await pdfPage(real, st, Number(url.searchParams.get('page')), Number(url.searchParams.get('w')) || 1200, url.searchParams.get('thumb') === '1');
			return file(res, png, { 'cache-control': 'private, max-age=86400' });
		}
		// ?outline=1: the Outline panel's list for a PDF (lib/pdf-outline.mjs): its bookmarks, else headings found in it, else its pages
		if (ext === 'pdf' && url.searchParams.get('outline') === '1') return pdfOutlineAnswer(res, real, st);
		/* an office file (lib/office.mjs): ?page=N is a page of its PDF as a picture, ?render=1 a spreadsheet's HTML (sandboxed, no
		   script), the plain answer says how to show it ({kind: 'office', as, pages} or {kind: 'office', error}); raw=1 is the file itself */
		if (FV.OFFICE[ext] && url.searchParams.get('raw') !== '1') return officeAnswer(req, res, url, real, st, base);
		// an HTML file as a page, in a sandbox with no reach into build (FV.HTML_CSP); files next to it are inlined
		if (url.searchParams.get('render') === '1' && (ext === 'html' || ext === 'htm')) {
			if (st.size > FILE_MAX_TEXT) throw new HttpError(413, 'too big to render');
			const dir = path.dirname(real);
			// the page is the reader here, not Ben: only css/js/pictures inside the page's OWN folder, and the deny list applies even
			// when FILE_HIDE is off (architecture review, 2026-11-25; a hostile .html could otherwise post ~/.ssh to any https host)
			const INL = new Set(['css', 'js', 'mjs', ...Object.keys(FV.IMG_MIME)]);
			const read = async (rel, left) => {
				const lexp = path.resolve(dir, rel); const flat = FILE_ROOTS.some((r) => r === dir || path.resolve(r) === dir); if (flat && path.dirname(lexp) !== dir) return null; if (!FV.within(lexp, dir) || FV.hidden(lexp, FILE_RULES)) return null;
				const rp = await fs.realpath(lexp); if (!FV.within(rp, dir) || FV.hidden(rp, FILE_RULES) || !INL.has(FV.extOf(rp))) return null;
				const s = await fs.stat(rp); return s.isFile() && s.size <= Math.min(8 << 20, left) ? fs.readFile(rp) : null;
			};
			const body = Buffer.from(await FV.inlineHtml(await fs.readFile(real, 'utf8'), read));
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, 'content-security-policy': FV.HTML_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'private, no-cache' });
			return res.end(req.method === 'HEAD' ? undefined : body);
		}
		if (url.searchParams.get('raw') !== '1') {
			if (media && ext === 'pdf') return json(res, 200, { ...base, kind: media[1], mime: media[0], pages: await pdfPages(real, st) });
			if (media) return json(res, 200, { ...base, kind: media[1], mime: media[0] });
			if (st.size > FILE_MAX_TEXT) return json(res, 200, { ...base, kind: 'text', tooBig: true });
			const buf = await fs.readFile(real);
			if (!FV.isTextExt(name) && !FV.sniffText(buf)) return json(res, 200, { ...base, kind: 'binary', mime: 'application/octet-stream' });
			const text = buf.toString('utf8'), isMd = ext === 'md' || ext === 'markdown';
			return json(res, 200, { ...base, kind: isMd ? 'markdown' : 'text', lang: FV.langOf(name), text, ...(isMd ? canvas.meta(real, text, buf) : {}) }); // writable + hash: the viewer's Edit (lib/canvas.mjs)
		}
		// raw with a box (w, h, fit=cover): the picture shrunk to the size the page shows it (lib/picsize.mjs); else the file
		const box = url.searchParams.get('download') !== '1' && picBox(url.searchParams), small = box && await pics.sized(real, st, box, ext);
		if (small) return file(res, small, { 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': FV.RAW_CSP }); // no-cache: a picture written over is asked for again (its ETag answers 304 otherwise)
		// raw: the bytes, never able to run script on this origin
		const rr = rawPrep(req, url, name, st.size);
		if (rr.bad) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
		res.writeHead(rr.status, rr.headers);
		if (req.method === 'HEAD' || !st.size) return res.end();
		const rs = createReadStream(real, { start: rr.start, end: rr.stop });
		rs.on('error', () => res.destroy());
		res.on('close', () => rs.destroy());
		rs.pipe(res);
	}
	/* an office file (lib/office.mjs): ?page=N is a page of its PDF as a picture, ?render=1 a spreadsheet's HTML (sandboxed, no
	   script), the plain answer says how to show it ({kind: 'office', as, pages} or {kind: 'office', error}); raw=1 is the file itself.
	   real: a local file, or the local copy of one on another machine (serveRemote; base then names the remote file) */
	async function officeAnswer(req, res, url, real, st, base) {
		const officeAs = FV.OFFICE[FV.extOf(real)], render = url.searchParams.get('render') === '1';
		const want = render && url.searchParams.get('grid') === '1' ? 'fods' : undefined; // &grid=1: the sheet view's cells (lib/office.mjs gridXml)
		let conv = null, why = null;
		try { conv = await office.convert(real, st, want); } catch (e) { why = e; }
		if (why?.status === 409) { // it changed while waiting in line: once more, for the version on disk now
			try { st = await fs.stat(real); Object.assign(base, { size: st.size, mtime: st.mtimeMs }); conv = await office.convert(real, st, want); why = null; } catch (e) { why = e; }
		}
		if (url.searchParams.get('page')) {
			if (!conv || conv.as !== 'pdf') throw new HttpError(why?.status || 400, why?.message || 'no pages for this file');
			if (url.searchParams.get('text') === '1') return pdfTextAnswer(res, conv.file, await fs.stat(conv.file), Number(url.searchParams.get('page')));
			const png = await pdfPage(conv.file, await fs.stat(conv.file), Number(url.searchParams.get('page')), Number(url.searchParams.get('w')) || 1200, url.searchParams.get('thumb') === '1');
			return file(res, png, { 'cache-control': 'private, max-age=86400' });
		}
		if (url.searchParams.get('outline') === '1') { // a Word file's heading styles are its PDF's bookmarks (LibreOffice writes them)
			if (!conv || conv.as !== 'pdf') throw new HttpError(why?.status || 400, why?.message || 'no outline for this file');
			return pdfOutlineAnswer(res, conv.file, await fs.stat(conv.file), { path: real, st }); // a .docx: its own heading styles (lib/docx-headings.mjs)
		}
		if (render) { // a spreadsheet's HTML (shown in a sandboxed frame), or with &grid=1 its flat XML as text (read by js/sheet-view.js, never shown as a page)
			if (!conv || conv.as !== (want || 'html')) throw new HttpError(why?.status || 400, why?.message || 'not a spreadsheet');
			const gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && (await fs.stat(conv.file + '.gz').catch(() => null));
			const send = gz ? conv.file + '.gz' : conv.file, size = gz ? gz.size : (await fs.stat(conv.file)).size;
			res.writeHead(200, { 'content-type': want ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8', 'content-length': size, ...(gz ? { 'content-encoding': 'gzip', vary: 'Accept-Encoding' } : {}), 'content-security-policy': want ? FV.OFFICE_GRID_CSP : FV.OFFICE_HTML_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'private, no-cache' });
			if (req.method === 'HEAD') return res.end();
			const rs = createReadStream(send); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy());
			return rs.pipe(res);
		}
		if (!conv) return json(res, 200, { ...base, kind: 'office', as: officeAs, error: why.message || 'could not convert it' });
		if (conv.as === 'html') return json(res, 200, { ...base, kind: 'office', as: 'html' });
		const pages = await pdfPages(conv.file, await fs.stat(conv.file));
		return json(res, 200, pages ? { ...base, kind: 'office', as: 'pdf', pages } : { ...base, kind: 'office', as: 'pdf', error: 'the converted PDF could not be read' });
	}
	/* PDF pages as pictures (Ben, 2026-11-16: "for the pdf preview, can it fit width?"). A browser's PDF frame picks its own zoom,
	   and iOS shows only the first page in one, so the inline preview asks for PNGs instead: poppler's pdftoppm renders page N at a
	   given width into DATA/cache/pdfpages/<hash of path+size+mtime>-<N>-<W>.png, once. argv only (no shell), two at a time, 20 s
	   each, local files only; the viewer still frames the real PDF. */
	const PDF_PAGES = new Map(); // real path + size + mtime -> page count (null = poppler could not read it)
	const pdfKey = (real, st) => createHash('sha1').update(`${real}\0${st.size}\0${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 20);
	// two poppler runs at a time; low (the Outline panel's thumbnails) waits behind every page picture asked for meanwhile
	let pdfBusy = 0; const pdfWait = [], pdfLow = [];
	async function pdfSlot(fn, low = false) { if (pdfBusy >= 2) await new Promise((r) => (low ? pdfLow : pdfWait).push(r)); pdfBusy++; try { return await fn(); } finally { pdfBusy--; (pdfWait.shift() || pdfLow.shift())?.(); } }
	const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? null : String(stdout))));
	async function pdfPages(real, st) {
		const k = pdfKey(real, st); if (PDF_PAGES.has(k)) return PDF_PAGES.get(k);
		if (st.size > 200 << 20) return null;
		const out = await pdfSlot(() => run('pdfinfo', [real])), n = out ? Number(/^Pages:\s+(\d+)/m.exec(out)?.[1]) || null : null;
		if (PDF_PAGES.size > 2000) PDF_PAGES.clear();
		PDF_PAGES.set(k, n); return n;
	}
	let outlineBusy = Promise.resolve(); // the outline's poppler run (up to 30 s) has a lane of its own, one at a time, so it never holds the page pictures' slots
	const outlineSlot = (fn) => { const run = outlineBusy.then(fn, fn); outlineBusy = run.catch(() => {}); return run; };
	const pdfOutline = createPdfOutline({ dataDir: DATA, slot: outlineSlot });
	async function pdfOutlineAnswer(res, real, st, src) {
		const pages = await pdfPages(real, st);
		if (!pages) throw new HttpError(415, 'this PDF cannot be read here');
		const out = (await pdfOutline.outline(real, st, pages, src)) || { source: 'pages', items: [], titles: [], pages };
		return json(res, 200, out);
	}
	// ?page=N&text=1: page N's words with their places for the viewer's see-through text layer (js/zoom-doc.js); low lane, after pictures
	const pdfText = createPdfText({ dataDir: DATA, slot: (fn) => pdfSlot(fn, true) });
	async function pdfTextAnswer(res, real, st, page) {
		const n = await pdfPages(real, st);
		if (!n) throw new HttpError(415, 'this PDF cannot be read here');
		if (!Number.isInteger(page) || page < 1 || page > n) throw new HttpError(404, 'no such page');
		const ans = await pdfText.text(real, page, pdfKey(real, st));
		if (!ans) throw new HttpError(500, 'could not read that page');
		return json(res, 200, ans);
	}
	async function pdfPage(real, st, page, width, low = false) {
		const n = await pdfPages(real, st);
		if (!n) throw new HttpError(415, 'this PDF cannot be rendered here');
		if (!Number.isInteger(page) || page < 1 || page > n) throw new HttpError(404, 'no such page');
		const w = Math.max(400, Math.min(3200, Math.round(width / 200) * 200)); // a few fixed widths, so the cache is shared; 3200 for a zoomed page in the viewer
		const dir = path.join(DATA, 'cache', 'pdfpages'), stem = path.join(dir, `${pdfKey(real, st)}-${page}-${w}`), png = stem + '.png';
		try { await fs.access(png); return png; } catch {}
		await fs.mkdir(dir, { recursive: true });
		const ok = await pdfSlot(() => run('pdftoppm', ['-png', '-singlefile', '-f', String(page), '-l', String(page), '-scale-to-x', String(w), '-scale-to-y', '-1', real, stem + '.part']), low);
		if (ok == null) throw new HttpError(500, 'could not render that page');
		await fs.rename(stem + '.part.png', png);
		return png;
	}

	// headers (sandbox CSP, nosniff, text/plain for html), status and byte range for a raw answer; local and remote files share it
	function rawPrep(req, url, name, size) {
		const t = FV.rawType(name);
		const download = url.searchParams.get('download') === '1' || !t.inline;
		const headers = {
			'content-type': t.type, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'accept-ranges': 'bytes', 'cache-control': 'private, no-cache',
			'content-security-policy': t.type === 'application/pdf' ? FV.PDF_CSP : FV.RAW_CSP,
			'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
		};
		let start = 0, stop = size - 1, status = 200;
		const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
		if (m && (m[1] || m[2])) {
			if (m[1]) { start = Number(m[1]); if (m[2]) stop = Math.min(stop, Number(m[2])); } else { start = Math.max(0, size - Number(m[2])); }
			if (start > stop || start >= size) return { bad: true };
			status = 206; headers['content-range'] = `bytes ${start}-${stop}/${size}`;
		}
		headers['content-length'] = size ? stop - start + 1 : 0;
		return { status, headers, start, stop };
	}

	/* Files on other machines over plain ssh (lib/remote.mjs): host:/abs, host:~/x, host:C:\x, bare /Users/... (the session's
	   account picks the Mac), same JSON as local plus host. Read-only; no folder restriction; HIDDEN only with FILE_HIDE=1. */
	const REMOTE_DEFAULTS = Object.fromEntries(String(process.env.REMOTE_DEFAULTS || '').split(',').map((x) => x.split(':').map((y) => y.trim())).filter((x) => x[0] && x[1]));
	// machine: a paired machine (lib/remote-machine.mjs) instead of an ssh host; its paths are plain ("<machine id>:" in front is
	// dropped), a relative one taken in `cwd`. Its answers name files "<machine id>:<path>" (machineRef), so they open from anywhere.
	async function serveRemote(req, res, url, raw, defaultHost, machine = null, cwd = '', v = null) { // v: the chat a relative path comes from
		const wantRaw = url.searchParams.get('raw') === '1', q = (k) => url.searchParams.get(k);
		const cands = [{ p: raw, line: 0, end: 0 }], lenOf = (p) => { const x = FV.extOf(p.replace(/[\\/]+$/, '').split(/[\\/]/).pop()); return wantRaw || FV.MEDIA[x] || FV.OFFICE[x] ? 0 : FILE_MAX_TEXT + 1; }; // pictures, PDFs and office files: no bytes needed to say what they are
		const sp = FV.splitLine(raw); if (sp.line) cands.push(sp);
		let info = null, line = 0, end = 0, lastErr = null, guessed;
		for (const c of cands) {
			const ref = machine ? { host: machine.label, p: ownPath(c.p, machine) } : RF.parseRemote(c.p, { defaultHost });
			if (!ref) throw new HttpError(400, 'not a remote path');
			const len = lenOf(ref.p);
			try { info = machine ? await machine.fileInfo(ref.p, { len, cwd }) : await RF.fetchInfo(ref.host, ref.p, { len }); line = c.line; end = c.end; break; } catch (e) { lastErr = e; if (e.status !== 404) throw new HttpError(e.status || 502, e.message); }
		}
		if (!info && machine && v) for (const c of cands) { info = await onMachine(machine, v, c.p, lenOf(c.p)); if (info) { line = c.line; end = c.end; guessed = true; break; } }
		if (!info) throw lastErr;
		const { host, win, lex, real } = info;
		if (!win && HIDDEN(lex, FILE_RULES)) throw new HttpError(403, 'hidden: may hold secrets'); // no-op unless FILE_HIDE=1
		const name = lex.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || lex;
		const at = machine ? machine.id : host;
		const out = { path: `${at}:${lex}`, realpath: `${at}:${real}`, rpath: lex, host, win, name, size: info.size, mtime: info.mtime, line, end, guessed, ...(machine ? { machine: machine.id } : {}) };
		if (info.type === 'd') {
			if (wantRaw) throw new HttpError(400, 'that is a folder');
			const entries = dirOrder(info.entries, url);
			return json(res, 200, { ...out, kind: 'dir', entries: entries.slice(0, 500), more: Math.max(0, entries.length - 500) });
		}
		if (info.type !== 'f') throw new HttpError(400, 'not a regular file');
		const ext = FV.extOf(name), media = FV.MEDIA[ext];
		if (!wantRaw && q('render') === '1' && (ext === 'html' || ext === 'htm') && info.data && info.size <= FILE_MAX_TEXT) { // same sandbox; nothing inlined from the other machine
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': info.data.length, 'content-security-policy': FV.HTML_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'private, no-cache' });
			return res.end(info.data);
		}
		/* previews that need the file on this disk (lib/remote-cache.mjs): office files (LibreOffice), a PDF's pages, outline and words
		   (poppler), a picture shrunk to its box. The copy is fetched once per size + mtime; too big or not fetched = the plain answer. */
		const box = wantRaw && q('download') !== '1' && FV.IMG_MIME[ext] && picBox(url.searchParams);
		const officeAs = !wantRaw && FV.OFFICE[ext], pdf = ext === 'pdf' && (!wantRaw || q('page')); // raw=1 alone is the PDF itself, streamed
		if (officeAs || pdf || box) {
			let local = null, why = null;
			try { local = await copies.copy({ where: `${machine ? 'machine' : 'ssh'}:${at}:${lex}`, size: info.size, mtime: info.mtime, ext }, (ws) => (machine ? machine.pipeBytes(lex, 0, info.size - 1, ws) : RF.pipeBytes(host, lex, win, 0, info.size - 1, ws))); } catch (e) { why = e; }
			const st = local && await fs.stat(local);
			if (officeAs) {
				if (st) return officeAnswer(req, res, url, local, st, out);
				if (q('page') || q('outline') || q('render')) throw new HttpError(why?.status || 413, why?.message || 'too big to preview from another machine');
				return json(res, 200, { ...out, kind: 'office', as: officeAs, error: why ? `could not fetch it from ${host}: ${why.message}` : `too big to preview from another machine (over ${copies.maxFile >> 20} MB): download it instead` });
			}
			if (pdf && q('page')) {
				if (!st) throw new HttpError(why?.status || 413, why?.message || 'too big to show as pages');
				if (q('text') === '1') return pdfTextAnswer(res, local, st, Number(q('page')));
				return file(res, await pdfPage(local, st, Number(q('page')), Number(q('w')) || 1200, q('thumb') === '1'), { 'cache-control': 'private, max-age=86400' });
			}
			if (pdf && q('outline') === '1') { if (!st) throw new HttpError(why?.status || 413, why?.message || 'too big to outline'); return pdfOutlineAnswer(res, local, st); }
			if (pdf) return json(res, 200, { ...out, kind: media[1], mime: media[0], ...(st ? { pages: await pdfPages(local, st) } : {}) }); // no pages: the browser's own PDF frame
			const small = st && await pics.sized(local, st, box, ext);
			if (small) return file(res, small, { 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': FV.RAW_CSP });
		}
		if (!wantRaw) {
			if (media) return json(res, 200, { ...out, kind: media[1], mime: media[0] });
			if (info.size > FILE_MAX_TEXT) return json(res, 200, { ...out, kind: 'text', tooBig: true });
			const buf = info.data;
			if (!FV.isTextExt(name) && !FV.sniffText(buf)) return json(res, 200, { ...out, kind: 'binary', mime: 'application/octet-stream' });
			return json(res, 200, { ...out, kind: ext === 'md' || ext === 'markdown' ? 'markdown' : 'text', lang: FV.langOf(name), text: buf.toString('utf8') });
		}
		const rr = rawPrep(req, url, name, info.size);
		if (rr.bad) { res.writeHead(416, { 'content-range': `bytes */${info.size}` }); return res.end(); }
		if (win && !machine && info.size && rr.stop - rr.start + 1 > RF.WIN_MAX) throw new HttpError(413, 'too big to fetch from a Windows host (50 MB limit)'); // ssh to Windows buffers; a machine's agent streams
		res.writeHead(rr.status, rr.headers);
		if (req.method === 'HEAD' || !info.size) return res.end();
		await (machine ? machine.pipeBytes(lex, rr.start, rr.stop, res) : RF.pipeBytes(host, lex, win, rr.start, rr.stop, res)).catch(() => res.destroy());
	}
	// a path as the machine knows it: "<its id>:" in front dropped (the viewer's own form, machineRef), else as written
	const ownPath = (p, m) => (p.startsWith(`${m.id}:`) ? p.slice(m.id.length + 1) : p);

	return [
		[['GET', 'HEAD'], '/api/file', ({ req, res, url }) => serveFile(req, res, url)],
		['POST', '/api/files/check', async ({ req, res }) => json(res, 200, await fileStates(await body(req)))],
		...canvasRoutes({ canvas }),
	];
}
