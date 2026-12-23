// Public links to one reply or one file (lib/share-items.mjs; Ben, 2026-12-10). The signed-in side only: the public listener that serves
// them is lib/share.mjs. Making and listing them is not reachable from a chat's control socket (ctl: 'never'); revoking is (it only closes).
// (A process on this box can still reach the signed-in API through the Pi like any LAN device: build's LAN trust, not changed here.)
//   POST   /api/share-items/check  { session, ref }   a reply (ref = <uuid>.<n> or <uuid>:<n>, from the chat's events)
//                                  { session?, path }  a file (absolute, ~/ or relative to the chat's folder)
//          -> { draft, kind, title, name, size, view, findings: [{kind, line, sample}], checked, canRedact, on }
//   POST   /api/share-items        { draft, title, days: 0|1|7|30, confirm, redact }  -> the link (409 without confirm when something
//                                  was found or the content cannot be checked)
//   GET    /api/share-items[?session=]   { enabled, links: [...] }
//   DELETE /api/share-items/<token>      revoke
// A file passes the private viewer's path rules (FILE_ROOTS) AND the secret deny list (lib/files.mjs hidden()), always: the private
// viewer's FILE_HIDE switch does not apply here. Nothing in build's own state folder (DATA) is ever shared.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { json, body, HttpError } from '../lib/http.mjs';
import { whoTag } from '../lib/gate.mjs';
import * as FV from '../lib/files.mjs';
import { ITEM_TOKEN } from '../lib/share-items.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// items(), base(): the ShareItems and <SHARE_ORIGIN>/s/ (both made after the route table, hence getters); isOn(): the Public links switch
export function shareItemRoutes({ items, chat, HOME, DATA, FILE_ROOTS, FILE_RULES, base, isOn }) {
	const link = (r) => ({ ...r, url: base() + r.token });
	const fail = (e) => { throw new HttpError(e.status || 500, e.message); };
	// the text of one text block of Claude's message (the n-th, as the page numbers them), from the chat's events
	function replyText(v, ref) {
		const m = /^([0-9a-f-]{36})[.:](\d{1,3})$/i.exec(String(ref || ''));
		if (!m || !UUID.test(m[1])) throw new HttpError(400, 'ref: <message uuid>.<block>');
		const ev = v.events.find((e) => e.t === 'assistant' && e.uuid === m[1] && !e.parent && !e.synthetic);
		const text = ev?.blocks?.filter((b) => b.type === 'text')[Number(m[2])]?.text;
		if (typeof text !== 'string') throw new HttpError(404, 'That reply is not in this chat’s loaded history.');
		return { text, ref: `${m[1]}.${Number(m[2])}` };
	}
	// a local file the PUBLIC rules allow -> its realpath
	async function allowed(raw, v) {
		raw = String(raw || '').trim();
		if (!raw || raw.length > 4096 || raw.includes('\0')) throw new HttpError(400, 'path: a file on this machine');
		if (!path.isAbsolute(raw) && raw[0] !== '~' && /^[\w.-]+:(?!\d+(?:-\d+)?$)/.test(raw)) throw new HttpError(400, 'Only files on this machine can be shared publicly.'); // host:path, not name.md:12
		const tries = [raw]; const sp = FV.splitLine(raw); if (sp.line) tries.push(sp.p); // a path:LINE reference
		let lex = null, real = null, lastErr = null;
		for (const p of tries) {
			lex = FV.expand(p, { home: HOME, cwd: v?.cwd || null });
			if (!lex) throw new HttpError(400, 'A relative path needs the chat it came from.');
			if (!FV.rootOf(lex, FILE_ROOTS)) throw new HttpError(403, 'Outside the folders build may open.');
			if (FV.hidden(lex, FILE_RULES)) throw new HttpError(403, 'Public links never share this: its name says it may hold secrets.');
			try { real = await fs.realpath(lex); break; } catch (e) { lastErr = e; }
		}
		if (!real) throw new HttpError(lastErr?.code === 'EACCES' ? 403 : 404, 'not found');
		if (!FV.rootOf(real, FILE_ROOTS)) throw new HttpError(403, 'It leads outside the folders build may open.');
		if (FV.hidden(real, FILE_RULES)) throw new HttpError(403, 'Public links never share this: where it leads may hold secrets.');
		const data = await fs.realpath(DATA).catch(() => path.resolve(DATA));
		if (FV.within(real, data)) throw new HttpError(403, 'Build’s own state is never shared.');
		return real;
	}
	return [
		['POST', '/api/share-items/check', async ({ req, res }) => {
			const b = await body(req), I = items();
			const v = b.session ? (UUID.test(b.session) ? await chat.view(b.session) : null) : null;
			if (b.session && !v) throw new HttpError(404, 'no such chat');
			if (b.ref != null) {
				if (!v) throw new HttpError(400, 'session: the chat the reply is in');
				const { text, ref } = replyText(v, b.ref);
				return json(res, 200, await I.checkReply({ session: v.id, ref, text, title: v.status().title }).catch(fail));
			}
			const real = await allowed(b.path, v);
			return json(res, 200, await I.checkFile({ session: v?.id || '', real }).catch(fail));
		}, { ctl: 'never' }],
		['POST', '/api/share-items', async ({ req, res, who }) => {
			const b = await body(req);
			if (typeof b.draft !== 'string') throw new HttpError(400, 'draft: the id the check answered');
			const r = await items().create(b.draft, { title: b.title, days: Number(b.days) || 0, confirm: b.confirm === true, redact: b.redact === true, who: whoTag(who) }).catch(fail);
			chat.pingFeed?.();
			return json(res, 200, { ...link(items().list().find((x) => x.token === r.token)), enabled: isOn() });
		}, { ctl: 'never' }],
		['GET', '/api/share-items', async ({ res, url }) => {
			await items().ready;
			const session = url.searchParams.get('session'); if (session && !UUID.test(session)) throw new HttpError(400, 'session');
			return json(res, 200, { enabled: isOn(), base: base(), links: items().list({ session }).map(link) });
		}, { ctl: 'never' }],
		['DELETE', '/api/share-items/:token', async ({ res, params, who }) => {
			if (!(await items().revoke(params.token, 'revoked', whoTag(who)))) throw new HttpError(404, 'no such link');
			chat.pingFeed?.();
			return json(res, 200, { ok: true });
		}, { where: { token: ITEM_TOKEN } }],
	];
}
