/* Public view links (Ben, 2026-11-18: "a public remote viewing link for build ... reachable over the whole internet at an
   obfuscated URL that Ben can share. Ben must be able to control access per chat and disable the public link. Keep it off by
   default"). He chose: at <SHARE_ORIGIN>/s/<token> (the private site need not be public; the public site routes /s/* , before any login, to SHARE_PORT), showing everything (messages, thinking, tool calls and their output), live.

   State: DATA_DIR/share.json = { enabled: false, links: { <session id>: { token, at } } }. A chat is reachable only while the
   global switch is on AND it has a token; turning a chat off deletes its token (a later share gets a new one, so an old link
   never comes back). Tokens are 128 random bits as hex.

   Served by a SEPARATE listener (SHARE_PORT, default 3010) that knows nothing but the routes below, so nothing of build's own
   API can ever be reached through the public route. It accepts loopback and TRUSTED_PROXY only, GET/HEAD only, never reads
   cookies. The viewer page runs in a CSP sandbox (opaque origin): even if a transcript smuggled script past DOMPurify, it
   could not read the private site's API with the owner's cookie, because to the browser it is not that origin. Its fetches are
   therefore cross-origin, so every answer carries Access-Control-Allow-Origin: * (no credentials).

     GET /s/<token>                 the viewer page (public/share/index.html)
     GET /s/<token>/data?epoch=&after=   { title, state, epoch, seq, reset, events, older, partial }
     GET /s/<token>/older?epoch=&before=  { events, older }
     GET /s/<token>/cache/<name>    a picture the chat's own events show (nothing else in the cache)
     GET /s/_/<file>                the viewer's script, styles, fonts and vendored libraries
     GET /s/_/js/<module>, /s/_/3d/<file>   the few page modules and three.js files a shared file's preview uses (their /js/ and
                                    /vendor/3d/ paths rewritten to these)
   A token may instead name ONE reply or ONE file (lib/share-items.mjs, Ben 2026-12-10); then only these answer:
     GET /s/<token>                 the same viewer page, titled with the item's title
     GET /s/<token>/data            { title, item: {kind, view, name, size, pages…}, events: [the reply] | [] }
     GET /s/<token>/raw[?dl=1]      the file's frozen copy (ranges; sandboxed; attachment for anything not previewed)
     GET /s/<token>/page/<n>.png    page n of a PDF or document, rendered when the link was made
   Anything else, an unknown token, or the switch off: the same plain 404. Every page load is a line in the audit log (DATA/share-audit.jsonl). */
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { injected, NOT_FROM, quickThought } from '../public/js/injected.js';
import { USER_NAME } from './site.mjs';
import { load3d, FILES as FILES3D } from './vendor3d.mjs';
import { MIME as ITEM_MIME } from './share-items.mjs';
import { readdirSync, writeFileSync, renameSync, promises as fs } from 'node:fs';
import { loadStateSync } from './store.mjs';
import path from 'node:path';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
const gz = promisify(gzip);

export const TOKEN = /^[0-9a-f]{32}$/;

export class Shares {
	constructor({ file }) {
		this.file = file;
		const r = loadStateSync(file, () => ({})), s = r.data; this.readOnly = !r.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		this.enabled = s.enabled === true; // off unless he turned it on
		this.links = new Map();
		for (const [id, l] of Object.entries(s.links || {})) if (l && TOKEN.test(l.token)) this.links.set(id, { token: l.token, at: Number(l.at) || 0, ...(l.suggest === true ? { suggest: true } : {}), ...deskOf(l) });
		this.byToken = new Map([...this.links].map(([id, l]) => [l.token, id]));
	}
	save() {
		const tmp = this.file + '.tmp';
		if (!this.readOnly) { writeFileSync(tmp, JSON.stringify({ enabled: this.enabled, links: Object.fromEntries(this.links) }, null, 1), { mode: 0o600 }); renameSync(tmp, this.file); }
		try { this.onChange?.(); } catch (e) { console.error('[share] onChange', e.message); } // lib/share-desk.mjs re-judges every desktop stream
	}
	setEnabled(on) { const was = this.enabled; this.enabled = Boolean(on); this.save(); if (was !== this.enabled) this.audit?.note({ ev: this.enabled ? 'switch on' : 'switch off' }); }
	of(id) { return this.links.get(id) || null; }
	share(id, { fresh = false } = {}) {
		const old = this.links.get(id);
		if (old && !fresh) return old;
		if (old) this.byToken.delete(old.token);
		const l = { token: randomBytes(16).toString('hex'), at: Date.now(), ...(old?.suggest ? { suggest: true } : {}), ...deskOf(old || {}) };
		this.links.set(id, l); this.byToken.set(l.token, id); this.save();
		this.audit?.note({ ev: 'create', kind: 'chat', link: l.token.slice(0, 8), session: id, replaces: old ? old.token.slice(0, 8) : undefined }); // the audit log (lib/share-items.mjs Audit)
		return l;
	}
	// suggestions from this chat's link (Ben, 2026-11-18): per chat, off unless he turns them on; needs a link
	setSuggest(id, on) { const l = this.links.get(id); if (!l) return false; if (on) l.suggest = true; else delete l.suggest; this.save(); return true; }
	/* desktops on the link (Ben, 2026-12-03; lib/share-desk.mjs): `desk` shows the chat's desktops while they are in use, `paused` holds
	   every stream of the chat, `deskOk` = the tunnel machines and RDP/VNC sessions he confirmed past the warning ({<key>: at}, the key
	   names that exact machine or session, so a reused desktop number never inherits it). A New link keeps all three. */
	setDesk(id, on) { const l = this.links.get(id); if (!l) return false; if (on) l.desk = true; else delete l.desk; this.save(); return true; }
	setPaused(id, on) { const l = this.links.get(id); if (!l) return false; if (on) l.paused = true; else delete l.paused; this.save(); return true; }
	okDesk(id, key, on) {
		const l = this.links.get(id); if (!l || typeof key !== 'string' || key.length > 120) return false;
		const ok = { ...(l.deskOk || {}) }; if (on) ok[key] = Date.now(); else delete ok[key];
		if (Object.keys(ok).length) l.deskOk = ok; else delete l.deskOk;
		this.save(); return true;
	}
	unshare(id) { const l = this.links.get(id); if (!l) return false; this.links.delete(id); this.byToken.delete(l.token); this.save(); this.audit?.note({ ev: 'revoked', kind: 'chat', link: l.token.slice(0, 8), session: id }); return true; }
	// the session a token opens right now: null while the switch is off
	session(token) { return this.enabled && TOKEN.test(token || '') ? this.byToken.get(token) || null : null; }
	list() { return [...this.links].map(([id, l]) => ({ id, token: l.token, at: l.at, suggest: Boolean(l.suggest), desk: Boolean(l.desk), paused: Boolean(l.paused) })); }
}
// the desktop settings of a saved or replaced link, cleaned
function deskOf(l) {
	const ok = l.deskOk && typeof l.deskOk === 'object' && !Array.isArray(l.deskOk) ? Object.fromEntries(Object.entries(l.deskOk).filter(([k, v]) => k.length <= 120 && Number.isFinite(v)).slice(0, 50)) : {};
	return { ...(l.desk === true ? { desk: true } : {}), ...(l.paused === true ? { paused: true } : {}), ...(Object.keys(ok).length ? { deskOk: ok } : {}) };
}

/* Suggestions (Ben, 2026-11-18: "allow chat suggestions that may be approved by me"; he chose: per chat, off by default; a card
   in the chat with Send / Edit / Dismiss plus a push; the suggester sees pending / sent / not sent; an optional name).
   DATA_DIR/suggestions.json = { <session id>: [{ id, name, text, at, state: pending|sent|dismissed, done }] }. Nothing reaches
   Claude until he taps Send in build; then the text (as he left it) goes in as his own message. The id is 128 random bits and
   is what the suggester's page holds to ask about its own suggestions; it is never listed publicly. */
export const SUGGEST_MAX = 4000, NAME_MAX = 40, PENDING_MAX = 20;
// characters that draw as nothing (or reorder what is drawn): format and control characters except ZWJ/ZWNJ, tab and newline;
// variation selectors (the supplement block outright, the basic ones unless a single one follows an emoji), Hangul fillers
export function hiddenText(s) {
	s = String(s).replace(/(\p{Extended_Pictographic})[\ufe0e\ufe0f]/gu, '$1');
	return /[\p{Cf}\p{Cc}\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u3164\u115f\u1160\uffa0]/u.test(s.replace(/[\u200c\u200d\t\n]/g, ''));
}
export class Suggestions {
	constructor({ file }) {
		this.file = file;
		const r = loadStateSync(file, () => ({})), s = r.data; this.readOnly = !r.writable;
		this.by = new Map(Object.entries(s).filter(([, v]) => Array.isArray(v)));
		for (const list of this.by.values()) for (const x of list) if (x.state === 'sending') x.state = 'pending'; // a send cut off by a restart
	}
	save() {
		const tmp = this.file + '.tmp', week = Date.now() - 7 * 86400_000;
		for (const [id, list] of this.by) { const keep = list.filter((x) => x.state === 'pending' || (x.done || x.at) > week).slice(-100); if (keep.length) this.by.set(id, keep); else this.by.delete(id); }
		if (this.readOnly) return; // unreadable at start: left as it is (lib/store.mjs)
		// "sending" lives only in memory: on disk it is still pending, so a crash mid-send leaves a card he can act on
		writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.by), (k, v) => (k === 'state' && v === 'sending' ? 'pending' : v), 1), { mode: 0o600 });
		renameSync(tmp, this.file);
	}
	pending(session) { return (this.by.get(session) || []).filter((x) => x.state === 'pending' || x.state === 'sending'); }
	add(session, { name, text }) {
		text = String(text ?? '').replace(/\r\n?/g, '\n').trim(); name = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
		// runs of blank lines (whitespace-only, incl. U+2800 braille blank) become one, so the card cannot hide a tail below a long gap (architecture review, 2026-11-25)
		text = text.replace(/(?:\n[\p{White_Space}\u2800]*){2,}\n/gu, '\n\n').trim();
		if (!text) throw Object.assign(new Error('Write something first.'), { status: 400 });
		// invisible text would let a card show one thing while Claude reads another: format characters (zero-width, bidi
		// overrides, Unicode tags) and control characters are refused, except ZWJ/ZWNJ (emoji, some scripts), tab and newline
		if (hiddenText(name + text)) throw Object.assign(new Error('That has hidden or control characters in it (some emoji count too). Type it plainly.'), { status: 400 });
		if (text.length > SUGGEST_MAX) throw Object.assign(new Error(`Keep it under ${SUGGEST_MAX} characters.`), { status: 413 });
		if (this.pending(session).length >= PENDING_MAX) throw Object.assign(new Error('Too many suggestions are waiting already. Try again later.'), { status: 429 });
		const x = { id: randomBytes(16).toString('hex'), name, text, at: Date.now(), state: 'pending' };
		const list = this.by.get(session) || []; list.push(x); this.by.set(session, list); this.save();
		return x;
	}
	get(session, id) { return (this.by.get(session) || []).find((x) => x.id === id) || null; }
	// claim one for sending, so two taps (phone and desktop) cannot both send it; release() puts it back if sending failed
	claim(session, id) {
		const x = this.get(session, id);
		if (!x) throw Object.assign(new Error('No such suggestion.'), { status: 404 });
		if (x.state !== 'pending') throw Object.assign(new Error(x.state === 'sending' ? 'That suggestion is being sent already.' : `That suggestion was already ${x.state === 'sent' ? 'sent' : 'dismissed'}.`), { status: 409 });
		x.state = 'sending'; return x;
	}
	release(session, id) { const x = this.get(session, id); if (x?.state === 'sending') x.state = 'pending'; }
	settle(session, id, state, text) {
		const x = this.get(session, id);
		if (!x) throw Object.assign(new Error('No such suggestion.'), { status: 404 });
		if (x.state !== 'pending' && !(x.state === 'sending' && state === 'sent')) throw Object.assign(new Error(`That suggestion was already ${x.state === 'sent' ? 'sent' : 'dismissed'}.`), { status: 409 });
		x.state = state; x.done = Date.now(); if (typeof text === 'string') x.sentText = text; this.save();
		return x;
	}
	// what a suggester's page may know about the ids it holds: their state only
	states(session, ids) { const out = {}; for (const id of ids) { if (!TOKEN.test(id)) continue; const x = this.get(session, id); out[id] = x ? (x.state === 'sending' ? 'pending' : x.state) : 'gone'; } return out; }
}

// the viewer's files, all flat in /s/_/: its own, the vendored libraries, build's stylesheet, KaTeX and every font file
const escHtml = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function shareFiles({ PUBLIC, HERE, VENDOR }) {
	const nm = (k) => path.join(HERE, 'node_modules', VENDOR[k]), f = { 'katex.css': nm('katex.css'), 'app.css': path.join(PUBLIC, 'app.css'), 'tokens.css': path.join(PUBLIC, 'tokens.css') };
	for (const n of ['index.html', 'share.js', 'share.css', 'share-desk.js', 'share-file.js']) f[n] = path.join(PUBLIC, 'share', n);
	for (const k of ['marked.js', 'purify.js', 'highlight.js', 'katex.js']) f[k] = nm(k);
	for (const x of readdirSync(path.join(PUBLIC, 'fonts')).filter((y) => /^[\w.-]+\.woff2$/.test(y))) f[x] = path.join(PUBLIC, 'fonts', x);
	try { for (const x of readdirSync(path.join(HERE, 'node_modules/katex/dist/fonts')).filter((y) => /^KaTeX_[\w-]+\.(woff2|woff|ttf)$/.test(y))) f[x] = path.join(HERE, 'node_modules/katex/dist/fonts', x); } catch {}
	return f;
}

/* ----- what a viewer is sent ----- */
const SHOWN = new Set(['user', 'assistant', 'tool_result', 'note', 'error', 'compact', 'peer', 'taskdone', 'question', 'plan', 'resolved', 'permission', 'result', 'memory']);
const cacheUrl = (u) => typeof u === 'string' && /^\/cache\/[\w.-]+$/.test(u) && !u.includes('..');
const cut = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);
// a message's transcript uuid, only in that exact form: the page's deep links (<link>#<uuid> or #<uuid>.<n>, public/share/share.js) need it
const uuidOf = (ev) => (typeof ev.uuid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ev.uuid) ? ev.uuid : undefined);
// one log event, reduced to what the page draws. Upload links and file chips' paths are left out (/uploads/ is not served here).
// build's own message (a status update, a wake-up: public/js/injected.js), told apart for the public page, which draws it as build's row
// (public/share/share.js). No chat ids: a viewer cannot open the other chats, and their titles are in the text already.
const noIds = (t) => String(t || '').replace(/ ?\[chat [0-9a-f-]{36}\]/g, '').replace(/\b(?:build )?chat [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, 'another chat');
function injPublic(ev) {
	const inj = injected(ev.text, ev.src, null); if (!inj) return {};
	// text '': the row carries it (not sent twice)
	return { text: '', inj: { kind: inj.kind, label: inj.label, summary: noIds(inj.summary), body: noIds(inj.body), items: inj.items.map((i) => ({ title: i.title, state: i.state, text: noIds(i.text) })) }, notFrom: `${NOT_FROM} ${USER_NAME}` };
}
// a Quick thought (public/js/injected.js quickThought): his words and a plain "Quick thought" mark; never the box's guess (other chats' titles and ids)
const qtPublic = (ev) => { if (ev.qt) return { quick: true }; const q = quickThought(ev.text); return q ? { text: q.text, quick: true } : {}; };
export function publicEvent(ev) {
	if (!ev || !SHOWN.has(ev.t)) return null;
	const o = { t: ev.t, seq: ev.seq, at: ev.at };
	switch (ev.t) {
		case 'user': return { ...o, uuid: uuidOf(ev), text: ev.text || '', midTurn: ev.midTurn || undefined, ...qtPublic(ev), ...injPublic(ev), images: (ev.images || []).filter(cacheUrl), files: (ev.files || []).map((f) => ({ name: String(f?.name || 'file') })) };
		case 'assistant': return { ...o, uuid: uuidOf(ev), parent: ev.parent || null, synthetic: ev.synthetic || undefined, blocks: (ev.blocks || []).map((b) => b.type === 'tool_use' ? { type: 'tool_use', id: b.id, name: b.name, input: b.input } : b.type === 'thinking' ? { type: 'thinking', text: b.text, took: b.took, tokens: b.tokens } : { type: b.type, text: b.text }) };
		case 'tool_result': return { ...o, id: ev.id, parent: ev.parent || null, isError: Boolean(ev.isError), text: cut(ev.text || '', 20_000), images: ev.images || 0 };
		case 'question': return { ...o, reqId: ev.reqId, questions: ev.questions };
		case 'plan': return { ...o, reqId: ev.reqId, plan: ev.plan };
		case 'permission': return { ...o, reqId: ev.reqId, tool: ev.tool, input: ev.input };
		case 'resolved': { const r = { ...o, reqId: ev.reqId }; for (const k of ['cancelled', 'decision', 'answers', 'notes', 'note']) if (ev[k] !== undefined) r[k] = ev[k]; return r; }
		case 'peer': return { ...o, from: ev.from, text: ev.text };
		case 'taskdone': return { ...o, taskId: ev.taskId, status: ev.status, summary: ev.summary, result: cut(ev.result || '', 4000) };
		case 'result': return { ...o, isError: Boolean(ev.isError), text: ev.isError ? cut(ev.text || '', 2000) : undefined, errors: ev.errors };
		case 'memory': return { ...o, memories: (ev.memories || []).map((m) => ({ name: m.name, content: cut(m.content || '', 8000) })) };
		case 'compact': return { ...o, text: ev.text || '', trigger: ev.trigger, preTokens: ev.preTokens };
		default: return { ...o, text: ev.text || '', bad: ev.bad || undefined, trigger: ev.trigger };
	}
}
const pub = (events) => events.map(publicEvent).filter(Boolean);

/* ----- the public listener ----- */
// generous for a person reading, tight enough that one address cannot hammer the box or walk tokens
const RATE = { windowMs: 60_000, max: 240, missMax: 30, globalMax: 1500 };
// page modules a shared file's preview loads (public/share/share-file.js): the 3D viewer and the CSV parser, and what they import
const PAGE_MODULES = { 'core.js': 1, 'swipe-away.js': 1, 'gesture.js': 1, 'model-view.js': 1, 'csv-parse.js': 1 };

// desks(session) = the chat's desktops a viewer may know about (lib/share-desk.mjs), or null; novnc = the vendored noVNC folder
// items: lib/share-items.mjs ShareItems (links to one reply or one file), audit: its Audit (page loads of every link); pub: the public/ folder
export function shareHandler({ shares, chat, trusted, files, historyCut, tail = 150, log = console, suggestions = null, onSuggest = () => {}, desks = () => null, novnc = null, items = null, audit = null, pub: PUB = null }) {
	const hits = new Map(); // ip -> { at, n, miss }
	const posts = new Map(); // ip -> [times of suggestions in the last 10 minutes]
	const bulk = new Map(); // ip -> { at, n, bytes }: a shared file's bytes and page pictures, 60 answers and 300 MB a minute per address (a 50 MB file is not a page of JSON)
	const BULK_BYTES = 300 << 20;
	const assets = new Map(); // /s/_/js and /s/_/3d answers, rewritten once (a fixed list, so this stays small)
	const POST_MAX = 6, POST_WINDOW = 10 * 60_000;
	setInterval(() => { const old = Date.now() - RATE.windowMs; for (const [k, v] of bulk) if (v.at < old) bulk.delete(k); for (const [k, v] of hits) if (v.at < old) hits.delete(k); for (const [k, t] of posts) if (t.every((x) => Date.now() - x > POST_WINDOW)) posts.delete(k); }, RATE.windowMs).unref();
	const COMMON = { 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow, noarchive', 'cross-origin-resource-policy': 'cross-origin' };
	let all = { at: 0, n: 0 }; // every caller together, so many addresses cannot add up to a load on build's own event loop
	// zipped off the event loop; `zipped` = an already gzipped copy (the cached first answer of a chat)
	const send = async (req, res, status, type, body, extra = {}) => {
		let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
		const h = { ...COMMON, 'content-type': type, 'cache-control': 'no-store', ...extra };
		if (buf.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && /json|javascript|css|html/.test(type)) { buf = await gz(buf, { level: 4 }); h['content-encoding'] = 'gzip'; h.vary = 'Accept-Encoding'; }
		h['content-length'] = buf.length;
		res.writeHead(status, h); res.end(req.method === 'HEAD' ? undefined : buf);
	};
	const nope = (req, res) => send(req, res, 404, 'text/plain; charset=utf-8', 'Not found.\n');
	const json = (req, res, v) => send(req, res, 200, 'application/json', JSON.stringify(v));
	// the page's policy: sandboxed (opaque origin); scripts, styles and fonts only from /s/_/ on this host, data and pictures only
	// from /s/ (the host also serves other pages, e.g. the artifacts site: none of those may load here)
	// connect-src also names the WebSocket form of /s/ (a shared desktop's picture, lib/share-desk.mjs): Safari's https source does not cover wss:
	const pageCsp = (base) => `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src ${base}_/; style-src ${base}_/ 'unsafe-inline'; img-src ${base} data: blob:; font-src ${base}_/; connect-src ${base} ${base.replace(/^http/, 'ws')}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
	// the events of a chat's first answer (no epoch yet) are the same for every viewer until the log moves: serialised once per
	// (epoch, seq); title, state and the streamed text are added per request
	const firsts = new Map(); // session id -> { key, json, older }

	/* one reply or one file (lib/share-items.mjs). The page is the chat viewer's page (share.js draws the reply as a one-message transcript,
	   share-file.js the file); nothing here reads the chat or the original file: only the copy made when the link was. */
	const titled = (html, t) => html.replace('<title>Shared chat</title>', () => `<title>${t}</title>\n<meta property="og:title" content="${t}">\n<meta name="twitter:title" content="${t}">`);
	async function itemAnswer(req, res, it, seg, url, who, now) {
		const action = seg[2] || '';
		if (req.method === 'POST') return nope(req, res);
		if (!action && seg.length === 2) {
			const host = /^[A-Za-z0-9.-]+(:\d+)?$/.test(req.headers.host || '') ? req.headers.host : 'localhost';
			const base = `${who === 'local' ? 'http' : 'https'}://${host}/s/`;
			let html; try { html = await fs.readFile(files('index.html'), 'utf8'); } catch { return nope(req, res); }
			items.viewed(it, who);
			// link previews get the title he gave it and nothing else: never a word of the reply or the file
			return send(req, res, 200, 'text/html; charset=utf-8', titled(html, escHtml(it.title)), { 'content-security-policy': pageCsp(base).replace('; connect-src', `; media-src ${base}; connect-src`), 'x-frame-options': 'DENY' });
		}
		if (action === 'data' && seg.length === 3) {
			const epoch = 'item-' + it.token.slice(0, 12);
			const head = { title: it.title, state: 'idle', since: null, epoch, seq: 1, partial: null, suggest: false, desks: null,
				item: { kind: it.kind, at: it.at, expires: it.expires || 0, ...(it.kind === 'file' ? { view: it.view, name: it.name, ext: it.ext, size: it.size, pages: it.pages || null } : {}) } };
			if (url.searchParams.get('epoch') === epoch) return json(req, res, { ...head, reset: false, older: 0, events: [] });
			let text = null; if (it.kind === 'reply') { try { text = await items.replyText(it); } catch { return nope(req, res); } }
			return json(req, res, { ...head, reset: true, older: 0, events: text == null ? [] : [{ t: 'assistant', seq: 1, at: it.at, parent: null, blocks: [{ type: 'text', text }] }] });
		}
		if (it.kind !== 'file' || !(action === 'raw' && seg.length === 3) && !(action === 'page' && seg.length === 4 && /^\d{1,3}\.png$/.test(seg[3]))) return nope(req, res);
		let b = bulk.get(who); if (!b || now - b.at > RATE.windowMs) { b = { at: now, n: 0, bytes: 0 }; bulk.set(who, b); }
		if (++b.n > 60 || b.bytes > BULK_BYTES) { res.writeHead(429, { ...COMMON, 'retry-after': '60', 'content-type': 'text/plain' }); return res.end('Too many requests.\n'); }
		if (action === 'page') {
			const n = Number(seg[3].split('.')[0]); if (!(n >= 1 && n <= (it.pages?.shown || 0))) return nope(req, res);
			let data; try { data = await fs.readFile(items.pathOf(it.token, `p${n}.png`)); } catch { return nope(req, res); }
			b.bytes += data.length;
			return send(req, res, 200, 'image/png', data, { 'content-security-policy': "sandbox; default-src 'none'" });
		}
		// the frozen copy: never run (HTML and every text as text/plain, everything sandboxed), a download unless the page previews it
		const file = items.pathOf(it.token, 'bin'); let size; try { size = (await fs.stat(file)).size; } catch { return nope(req, res); }
		const type = it.ext === 'pdf' ? 'application/pdf' : /^(text|markdown|csv)$/.test(it.view) ? 'text/plain; charset=utf-8' : ITEM_MIME[it.ext] || 'application/octet-stream';
		// a PDF (or a document's PDF) is only ever a download: the page shows its pages as pictures, and a PDF opened in place could not be sandboxed
		const inline = it.view !== 'download' && it.ext !== 'pdf' && url.searchParams.get('dl') !== '1';
		const h = { ...COMMON, 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes', 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(it.name || 'file')}`,
			'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'" };
		let start = 0, end = size - 1, status = 200;
		const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
		if (rg && size) {
			if (rg[1]) { start = Number(rg[1]); if (rg[2]) end = Math.min(end, Number(rg[2])); } else start = Math.max(0, size - Number(rg[2]));
			if (start > end || start >= size) { res.writeHead(416, { ...COMMON, 'content-range': `bytes */${size}` }); return res.end(); }
			status = 206; h['content-range'] = `bytes ${start}-${end}/${size}`;
		}
		h['content-length'] = size ? end - start + 1 : 0;
		if (req.method !== 'HEAD') b.bytes += h['content-length'];
		res.writeHead(status, h);
		if (req.method === 'HEAD' || !size) return res.end();
		res.setTimeout(60_000, () => res.destroy()); // a reader that stops reading lets go of its file after a minute
		pipeline(createReadStream(file, { start, end }), res, () => {}); // closes the file however the answer ends (a reader gone, the timeout)
	}

	return async (req, res) => {
		try {
			const who = trusted(req);
			if (!who) { res.writeHead(403); return res.end(); }
			const now = Date.now(); let hit = hits.get(who);
			if (!hit || now - hit.at > RATE.windowMs) { hit = { at: now, n: 0, miss: 0 }; hits.set(who, hit); }
			if (now - all.at > RATE.windowMs) all = { at: now, n: 0 };
			// an address over its own limit is refused before it can use up the shared one
			if (++hit.n > RATE.max || hit.miss > RATE.missMax || ++all.n > RATE.globalMax) { res.writeHead(429, { ...COMMON, 'retry-after': '60', 'content-type': 'text/plain' }); return res.end('Too many requests.\n'); }
			const url = new URL(req.url, 'http://x'), seg = url.pathname.split('/').filter(Boolean);
			// the one thing that may be posted: a suggestion (text/plain carrying JSON, so the sandboxed page needs no preflight)
			const posting = req.method === 'POST' && seg.length === 3 && seg[2] === 'suggest';
			if (req.method !== 'GET' && req.method !== 'HEAD' && !posting) { res.writeHead(405, COMMON); return res.end(); }
			if (seg[0] !== 's' || !seg[1] || url.pathname.includes('..') || /%2f|%5c|%2e/i.test(req.url)) return nope(req, res);
			// the page's own files: open whether or not anything is shared (they hold nothing but code)
			if (seg[1] === '_') {
				// noVNC for a shared desktop's picture: its own modules import each other by relative paths, so it keeps its folders
				// a shared file's preview (public/share/share-file.js): a fixed list of page modules and three.js files, their absolute
				// /js/ and /vendor/3d/ paths pointed here; nothing else (the 3D STEP worker is not: a sandboxed page cannot start one)
				if ((seg[2] === 'js' && seg.length === 4 && Object.hasOwn(PAGE_MODULES, seg[3]) && PUB) || (seg[2] === '3d' && seg.length >= 4 && seg.length <= 6 && Object.hasOwn(FILES3D, seg.slice(3).join('/')) && !seg[3].startsWith('occt'))) {
					// a page module is read again when it changed (a page-only deploy does not restart build); three.js only changes with a restart
					const key = seg.slice(2).join('/'), mt = seg[2] === 'js' ? (await fs.stat(path.join(PUB, 'js', seg[3])).catch(() => null))?.mtimeMs ?? -1 : 0;
					let a = assets.get(key);
					if (!a || a.mt !== mt) { let src; try { src = seg[2] === 'js' ? (await fs.readFile(path.join(PUB, 'js', seg[3]))).toString('utf8') : (await load3d(seg.slice(3).join('/'))).body.toString('utf8'); } catch { return nope(req, res); } a = { mt, body: Buffer.from(src.replace(/(['"])\/js\//g, '$1/s/_/js/').replace(/(['"])\/vendor\/3d\//g, '$1/s/_/3d/')), gz: null }; assets.set(key, a); }
					const body = a.body;
					if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { const z = a.gz ||= await gz(body, { level: 6 }); res.writeHead(200, { ...COMMON, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'content-encoding': 'gzip', vary: 'Accept-Encoding', 'content-length': z.length }); return res.end(req.method === 'HEAD' ? undefined : z); }
					return send(req, res, 200, 'text/javascript; charset=utf-8', body, { 'cache-control': 'public, max-age=3600' });
				}
				const deep = novnc && seg[2] === 'novnc' && seg.length > 3 && seg.length <= 8 && seg.slice(3).every((x) => /^[\w-][\w.-]*$/.test(x)) && /\.js$/.test(seg.at(-1));
				const abs = deep ? path.join(novnc, ...seg.slice(3)) : seg.length === 3 && /^[\w.-]+$/.test(seg[2]) ? files(seg[2]) : null;
				if (!abs) return nope(req, res);
				let data; try { data = await fs.readFile(abs); } catch { return nope(req, res); }
				const ext = path.extname(abs).slice(1);
				// stylesheets name their fonts at /fonts/… (build's) or fonts/… (KaTeX): here they all live in /s/_/
				if (ext === 'css') data = Buffer.from(data.toString('utf8').replace(/url\((["']?)\/?fonts\//g, 'url($1/s/_/'));
				const type = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf' }[ext] || 'application/octet-stream';
				return send(req, res, 200, type, data, { 'cache-control': 'public, max-age=3600' });
			}
			const id = shares.session(seg[1]);
			if (!id) {
				const it = items?.open(seg[1]); // one reply or one file (lib/share-items.mjs): its own few answers, nothing of the chat
				if (!it) { hit.miss++; return nope(req, res); }
				return itemAnswer(req, res, it, seg, url, who, now);
			}
			const v = await chat.view(id).catch(() => null);
			if (!v) return nope(req, res);
			const action = seg[2] || '';
			if (posting) {
				if (!suggestions || !shares.of(id)?.suggest) return nope(req, res);
				const times = (posts.get(who) || []).filter((t) => now - t < POST_WINDOW);
				if (times.length >= POST_MAX) return send(req, res, 429, 'application/json', JSON.stringify({ error: 'That is a lot of suggestions. Wait a few minutes.' }), { 'retry-after': '600' });
				times.push(now); posts.set(who, times); // counted before the body is read, so parallel posts cannot all slip under the limit
				const chunks = []; let size = 0;
				for await (const c of req) { size += c.length; if (size > 16_384) return send(req, res, 413, 'application/json', '{"error":"Too long."}'); chunks.push(c); }
				let b; try { b = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(req, res, 400, 'application/json', '{"error":"bad request"}'); }
				if (!b || typeof b !== 'object' || Array.isArray(b)) return send(req, res, 400, 'application/json', '{"error":"bad request"}');
				let x; try { x = suggestions.add(id, { name: b.name, text: b.text }); } catch (e) { return send(req, res, e.status || 400, 'application/json', JSON.stringify({ error: e.message })); }
				try { onSuggest(id, x, who); } catch (e) { log.error('[share] onSuggest', e?.message); }
				return json(req, res, { id: x.id, state: x.state });
			}
			if (!action && seg.length <= 2) {
				// through the Pi the page is https on the public name; from this box (tests) plain http
				const host = /^[A-Za-z0-9.-]+(:\d+)?$/.test(req.headers.host || '') ? req.headers.host : 'localhost';
				const base = `${who === 'local' ? 'http' : 'https'}://${host}/s/`;
				let html; try { html = await fs.readFile(files('index.html'), 'utf8'); } catch { return nope(req, res); }
				// link previews (iMessage, Slack) read the title tags of this response, they do not run the page: the chat's title and
				// nothing else goes in (no description, no image, no host), the same title the page itself shows
				const t = escHtml(v.status().title || 'Untitled chat');
				html = html.replace('<title>Shared chat</title>', () => `<title>${t}</title>\n<meta property="og:title" content="${t}">\n<meta name="twitter:title" content="${t}">`);
				audit?.view({ link: seg[1].slice(0, 8), kind: 'chat', session: id }, who);
				return send(req, res, 200, 'text/html; charset=utf-8', html, { 'content-security-policy': pageCsp(base), 'x-frame-options': 'DENY' });
			}
			if (action === 'data' && seg.length === 3) {
				const st = v.status(), after = Number(url.searchParams.get('after') || 0);
				const same = url.searchParams.get('epoch') === v.epoch && after >= v.floor && after <= v.seq;
				const start = same ? v.events.findIndex((e) => e.seq > after) : historyCut(v.events, v.events.length, tail);
				const mine = (url.searchParams.get('mine') || '').split(',').filter(Boolean).slice(0, 50);
				const head = { title: st.title || 'Untitled chat', state: st.state, since: st.since || null, epoch: v.epoch, seq: v.seq, partial: v.partial?.text ? cut(v.partial.text, 60_000) : null, suggest: Boolean(suggestions && shares.of(id)?.suggest), desks: desks(id), ...(mine.length && suggestions ? { mine: suggestions.states(id, mine) } : {}) };
				if (same) return json(req, res, { ...head, reset: false, older: 0, events: start < 0 ? [] : pub(v.events.slice(start)) });
				const key = `${v.epoch}|${v.seq}`;
				let f = firsts.get(id);
				if (!f || f.key !== key) {
					f = { key, json: JSON.stringify(pub(v.events.slice(start))), older: start > 0 ? v.events[start].seq : 0 };
					firsts.set(id, f);
					if (firsts.size > 50) firsts.delete(firsts.keys().next().value);
				}
				return send(req, res, 200, 'application/json', `${JSON.stringify({ ...head, reset: true, older: f.older }).slice(0, -1)},"events":${f.json}}`);
			}
			if (action === 'older' && seg.length === 3) {
				if (url.searchParams.get('epoch') !== v.epoch) return send(req, res, 409, 'application/json', '{"error":"history changed"}');
				const before = Number(url.searchParams.get('before') || 0), end = v.events.findIndex((e) => e.seq >= before);
				const stop = end < 0 ? v.events.length : end, start = historyCut(v.events, stop, tail * 2);
				return json(req, res, { events: pub(v.events.slice(start, stop)), older: start > 0 ? v.events[start].seq : 0 });
			}
			if (action === 'cache' && seg.length === 4 && /^[\w-]+\.(png|jpg|webp|gif)$/.test(seg[3])) {
				const u = `/cache/${seg[3]}`;
				if (!v.events.some((e) => e.t === 'user' && e.images?.includes(u))) return nope(req, res);
				let data; try { data = await fs.readFile(path.join(chat.dataDir, 'cache', seg[3])); } catch { return nope(req, res); }
				return send(req, res, 200, { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[seg[3].split('.').pop()], data, { 'cache-control': 'private, max-age=86400', 'content-security-policy': "sandbox; default-src 'none'" });
			}
			return nope(req, res);
		} catch (err) {
			log.error('[share]', err?.message || err);
			if (!res.headersSent) { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Something broke.\n'); } else res.end();
		}
	};
}
