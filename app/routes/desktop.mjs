// Virtual desktops (lib/desktop.mjs; Ben, 2026-11-28). Same IP/Origin/passkey gates as every /api call; the stream itself is the
// WebSocket /api/desktop/<id>/ws?t=<ticket> handled by server.mjs's upgrade handler (lib/wsbridge.mjs). Over the control socket
// (tools/build-mcp.mjs, scripts on this box) the same routes let any local program start a desktop and act on it.
import { json, body, HttpError } from '../lib/http.mjs';
import { promises as fsp } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { USER_NAME } from '../lib/config.mjs';
import { cleanEvents, shareText, shareTargets, shareDelivery, SHARE_MIN_GAP_MS } from '../lib/desk-share.mjs';

// a file from his phone for the desktops (Ben, 2026-11-29: "full featured mobile remote desktop"): ~/Downloads on this machine, where any
// program on any desktop can open it. The name is cut to its last part and cleaned; an existing file is never overwritten ("name (2).ext").
export const UPLOAD_MAX = 512 << 20;
export function safeName(raw) {
	let n = path.basename(String(raw || '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f/]/g, '').trim();
	n = n.replace(/^\.+/, ''); // no hidden files, no '..'
	// at most 200 bytes of UTF-8 (filesystems allow 255), cut between whole characters
	let out = '', bytes = 0;
	for (const ch of n) { const b = Buffer.byteLength(ch); if (bytes + b > 200) break; out += ch; bytes += b; }
	return out || 'upload';
}
async function freePath(dir, name) {
	const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
	for (let i = 1; i < 1000; i++) {
		const p = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
		try { await fsp.access(p); } catch { return p; }
	}
	throw new HttpError(409, 'too many files with that name');
}

// what a chat's Claude is told when Ben docks a desktop in it: a tunnel machine (its own fields are cleaned in Desktops.pub), or one of
// build's own desktops or an attached display (Ben, 2026-12-07: "dock or open any desktop in any chat"; env: its X display, when it has one)
export function deskNotice(d, on, env = null) {
	if (d.kind !== 'tunnel') {
		const what = `desktop ${d.display}${d.label ? ` ("${d.label}")` : ''}${d.remote ? `, an ${String(d.remote.protocol).toUpperCase()} session to ${d.remote.host}` : d.kind === 'attach' ? ', an X display already running on this machine' : ''}`;
		const x = env ? ` or start programs on it with:  export ${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ')}` : '';
		return on ? `<system-reminder>${USER_NAME} docked ${what} (desktop id ${d.id}) beside this chat in build, so they see it there. You can look at it with desktop_screenshot and drive it with desktop_act (id "${d.id}"; it is this chat's desktop now, so the id may be left out)${x}. Do something on it only when ${USER_NAME} asks; no need to reply to this note on its own.</system-reminder>`
			: `<system-reminder>${USER_NAME} took ${what} (desktop id ${d.id}) out of this chat; it is no longer this chat's desktop (desktop_list still shows it while it runs).</system-reminder>`;
	}
	const t = d.tunnel || {}, who = [t.osVersion || t.os, t.user && `user ${t.user}`, t.hostname && `host ${t.hostname}`, t.addr && `address ${t.addr}`, t.isNew ? 'joined in the last day' : null].filter(Boolean).join(', ');
	return on ? `<system-reminder>${USER_NAME} docked their tunnel machine "${d.display}" (desktop id ${d.id}${who ? `; ${who}` : ''}) beside this chat in build, so they see it there. You can look at it with desktop_screenshot and drive it with desktop_act (id "${d.id}"; it is this chat's desktop now, so the id may be left out), and run commands on it through the tunnel CLI (tunnel exec ${t.id || d.display} '...', or the tunnel skill). Do something on it only when ${USER_NAME} asks; no need to reply to this note on its own.</system-reminder>`
		: `<system-reminder>${USER_NAME} took the tunnel machine "${d.display}" (desktop id ${d.id}) out of this chat; it is no longer this chat's desktop (desktop_list still shows it while it is online).</system-reminder>`;
}
export const TUNNEL_UPLOADS_AT_ONCE = 2;
export function desktopRoutes({ desktops, chat, UUID, ID_RE, downloads = process.env.DESKTOP_DOWNLOADS || null, dataDir = null }) {
	const where = { id: ID_RE };
	const need = () => { if (!desktops.available()) throw new HttpError(503, 'TigerVNC (Xvnc) is not installed on this box'); };
	const ping = (sid) => { const v = sid && chat.views.get(sid); if (v) v.pushStatus(); };
	const shareAt = new Map(); // desktop id -> last share post (SHARE_MIN_GAP_MS)
	// a shared burst's screen, written (async) into the chat's uploads only when it is sent (lib/desk-share.mjs shareDelivery)
	const storeShot = async (v, jpg) => {
		const dir = path.join(chat.dataDir, 'uploads', v.id), name = `desk-${Date.now().toString(36)}.jpg`;
		await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(path.join(dir, name), jpg);
		return [{ mediaType: 'image/jpeg', data: jpg.toString('base64'), url: `/uploads/${v.id}/${name}` }];
	};
	const deliverShare = shareDelivery(chat, { store: storeShot });
	/* a file for a tunnel machine waits on disk while `tunnel cp` sends it: <DATA_DIR>/cache/upload-tmp (0700), not /tmp, which is RAM here
	   and counts against build.service's memory cap (review, 2026-12-07), and under cache/, which the Pi sync and borg leave out (second
	   review: a file on its way must not land in backups). Whatever a crash left there goes at the first use after a start; at most
	   TUNNEL_UPLOADS_AT_ONCE at a time. No DATA_DIR (unit tests): a private folder of this process's own, never one shared with others */
	let STAGE = dataDir ? path.join(dataDir, 'cache', 'upload-tmp') : null;
	let staged = null, staging = 0;
	const stage = () => (staged ||= (async () => {
		if (!STAGE) { STAGE = await fsp.mkdtemp(path.join(os.tmpdir(), 'build-upload-')); return; } // mkdtemp makes it 0700
		await fsp.rm(STAGE, { recursive: true, force: true }); await fsp.mkdir(STAGE, { recursive: true, mode: 0o700 }); await fsp.chmod(STAGE, 0o700);
	})().catch((e) => { staged = null; throw e; }));
	// the names of the chats the desktops belong to, for the page's cards (the store is in memory)
	const titles = (list) => Object.fromEntries([...new Set(list.flatMap((d) => [d.session, ...(d.chats || [])]))].filter(Boolean).map((id) => [id, chat.store.session(id)?.title || null]));
	return [
		['GET', '/api/desktop', async ({ res }) => { const list = desktops.pageList(); return json(res, 200, { ok: desktops.available(), max: desktops.max, running: desktops.usage().running, desktops: list, titles: titles(list), displays: desktops.displays().filter((d) => !d.attached), tunnel: desktops.tunnelInfo() }); }],
		['POST', '/api/desktop', async ({ req, res }) => {
			need();
			const b = await body(req);
			const session = UUID.test(b.session || '') ? b.session : null;
			const d = await desktops.start({ label: typeof b.label === 'string' ? b.label : null, session, by: 'user', width: b.width, height: b.height });
			ping(session);
			return json(res, 201, { desktop: d, desktops: desktops.pageList() });
		}],
		['POST', '/api/desktop/attach', async ({ req, res }) => { need(); const b = await body(req); const d = await desktops.attach(String(b.display ?? '').replace(/^:/, '')); return json(res, 201, { desktop: d, desktops: desktops.pageList() }); }],
		['DELETE', '/api/desktop/:id', async ({ res, params }) => { const d = await desktops.stop(params.id, 'stopped from the page'); ping(d.session); return json(res, 200, { desktops: desktops.pageList() }); }, { where }],
		['POST', '/api/desktop/:id/label', async ({ req, res, params }) => { const b = await body(req); if (b.label != null && typeof b.label !== 'string') throw new HttpError(400, 'label: text'); const d = desktops.rename(params.id, b.label); ping(d.session); return json(res, 200, { desktop: d, desktops: desktops.pageList() }); }, { where }],
		// a one-time ticket for the WebSocket, and what the page needs to open it the right way
		['POST', '/api/desktop/:id/ticket', async ({ res, params }) => {
			await desktops.ensure(params.id);
			const d = desktops.pub(desktops.get(params.id));
			return json(res, 200, { ticket: desktops.ticket(params.id), desktop: d });
		}, { where }],
		['GET', '/api/desktop/:id/shot', async ({ res, url, params }) => {
			const jpg = await desktops.shot(params.id, { width: Number(url.searchParams.get('w')) || 480, quality: 7 });
			res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store', 'content-length': jpg.length });
			return res.end(jpg);
		}, { where }],
		['POST', '/api/desktop/:id/upload', async ({ req, res, url, params }) => {
			if (!desktops.caps(params.id).upload) throw new HttpError(400, `files cannot be sent to ${desktops.pub(desktops.get(params.id)).display}`); // only for a desktop that exists (404 otherwise)
			const len = Number(req.headers['content-length'] || 0);
			if (len > UPLOAD_MAX) throw new HttpError(413, `files up to ${UPLOAD_MAX >> 20} MB`);
			const name = safeName(url.searchParams.get('name'));
			// counted from the moment the body is piped (attached in the same tick as pipeline(): a 'data' listener starts the flow)
			let n = 0;
			const count = () => req.on('data', (c) => { n += c.length; if (n > UPLOAD_MAX) req.destroy(new HttpError(413, `files up to ${UPLOAD_MAX >> 20} MB`)); });
			/* a tunnel machine (Ben, 2026-12-07: "send a file to a tunnel machine (via the tunnel CLI)"): the body goes to a private temp
			   folder first, then `tunnel cp` puts it in the machine's own Downloads folder under a free name (TunnelDesk.put); the folder goes */
			if (!desktops.localFiles(params.id)) {
				if (staging >= TUNNEL_UPLOADS_AT_ONCE) throw new HttpError(409, 'another upload is still going');
				staging++;
				let tmp = null;
				try {
					await stage(); tmp = await fsp.mkdtemp(path.join(STAGE, 'u-'));
					const f = path.join(tmp, name);
					const out = (await fsp.open(f, 'wx', 0o600)).createWriteStream();
					count();
					try { await pipeline(req, out); } catch (e) { throw e.status ? e : new HttpError(400, 'the upload broke off'); }
					const d = desktops.pub(desktops.get(params.id)), r = await desktops.sendFile(params.id, f, name);
					console.log(`[desktop] upload to ${params.id}: ${d.display}:${r.path} (${n} bytes)`);
					return json(res, 201, { path: r.path, bytes: n, machine: d.display });
				} finally { staging--; if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
			}
			const dir = path.join(downloads || path.join(os.homedir(), 'Downloads'));
			await fsp.mkdir(dir, { recursive: true });
			// the file is created exclusively ('wx'); two uploads with one name at once: the loser takes the next free name. Only a file
			// this request created is removed when it fails, never someone else's
			let dest, out;
			for (let tries = 0; !out; tries++) {
				dest = await freePath(dir, name);
				try { const fh = await fsp.open(dest, 'wx', 0o644); out = fh.createWriteStream(); }
				catch (e) { if (e.code !== 'EEXIST' || tries > 20) throw new HttpError(e.code === 'EEXIST' ? 409 : 400, `cannot save ${name}: ${e.code || e.message}`); }
			}
			count();
			try { await pipeline(req, out); }
			catch (e) { await fsp.rm(dest, { force: true }).catch(() => {}); throw e.status ? e : new HttpError(400, 'the upload broke off'); }
			const home = os.homedir();
			console.log(`[desktop] upload to :${params.id}: ${dest} (${n} bytes)`);
			return json(res, 201, { path: dest.startsWith(home + path.sep) ? '~' + dest.slice(home.length) : dest, bytes: n });
		}, { where }],
		// dock a desktop in a chat, or take it out (Ben, 2026-12-01: "open connected tunnels in a chat similar to the desktop view"; any kind
		// since 2026-12-07: "dock or open any desktop in any chat")
		['POST', '/api/desktop/:id/chat', async ({ req, res, params }) => {
			const b = await body(req);
			if (!UUID.test(b.session || '')) throw new HttpError(400, 'session must be a chat id');
			if (b.on != null && typeof b.on !== 'boolean') throw new HttpError(400, 'on is true or false');
			// Ben docked (or took out) a desktop here: the chat's Claude is told, so it knows it can drive it (Ben, 2026-12-02); into a
			// running turn, else with the chat's next message (no turn of its own). Claude docking one itself (desktop_act) needs no word.
			if (desktops.link(params.id, b.session, b.on !== false)) {
				const v = await chat.view(b.session).catch(() => null), env = (() => { try { return desktops.env(params.id); } catch { return null; } })();
				if (v) await chat.noteFollow(v, null, { text: deskNotice(desktops.pub(desktops.get(params.id)), b.on !== false, env) }).catch((e) => console.error('[desktop] notice', e.message));
			}
			ping(b.session);
			return json(res, 200, { desktops: desktops.forChat(b.session) });
		}, { where }],
		/* Ben's own clicks and keys while the viewer's Share switch is on (lib/desk-share.mjs, public/desktop/share.js): worded for the chat the
		   desktop belongs to and handed to Claude at once (Ben's picks on the card, 2026-12-07: live, a turn of its own when the chat is idle;
		   later "always send it screenshots": a picture of the screen goes along); a desktop with no chat of its own goes to the chat
		   Ben picked in the viewer (Ben, same day: "not just remote desktop, but also desktop"); every chat attached to the desktop hears it
		   (shareTargets; Ben, same day: "each chat should be able to be attached to a desktop, and should be subscribed to it") */
		['POST', '/api/desktop/:id/share', async ({ req, res, params }) => {
			const b = await body(req);
			const d = desktops.pub(desktops.get(params.id), true);
			const sids = shareTargets(d, b.session, UUID);
			if (!sids.length) throw new HttpError(409, 'no chat to share with: pick one in the viewer');
			const events = cleanEvents(b.events);
			if (!events.length) return json(res, 200, { sent: 0 });
			const last = shareAt.get(d.id) || 0;
			if (Date.now() - last < SHARE_MIN_GAP_MS) throw new HttpError(429, 'too soon');
			shareAt.set(d.id, Date.now());
			// the chat that started it and a chat Ben picked always hear it; a chat it is merely docked in (Claude there may have docked it by
			// using it) only when it is one of Ben's live chats: not archived (it would work unseen), not a scheduled job's (origin 'job' from
			// the built-in runner, or no build record at all) (review)
			const docked = (sid) => { const m = chat.store.session(sid); return Boolean(m && !m.archived && m.origin !== 'job' && !m.job && (m.origin || m.lastUserAt)); };
			const keep = (sid) => sid === d.session || !(d.chats || []).includes(sid) || docked(sid);
			const views = (await Promise.all(sids.filter(keep).map((sid) => chat.view(sid).catch(() => null)))).filter(Boolean);
			if (!views.length) throw new HttpError(404, 'that chat is gone');
			const now = Date.now(), start = Math.max(now - 3_600_000, Number(b.start) || now), end = Math.min(now, Math.max(start, Number(b.end) || now));
			// live (Ben's pick, 2026-12-07), at most one turn per chat per SHARE_TURN_GAP_MS (shareDelivery). Answered at once: waking a cold
			// chat can outlast the page's request timeout, and the page has nothing to wait for
			// a screenshot of the screen at the end with every burst, typing or not (Ben, 2026-12-07: "always send it screenshots", then "actually
			// screenshots don't need to be toggleable"): taken once; shareDelivery attaches the newest to each chat at most once per gap. Answered
			// at once: the picture and the delivery happen after the reply
			json(res, 202, { sent: events.length, chats: views.length });
			const jpg = await desktops.shot(d.id, { width: 1280, quality: 6 }).catch((e) => { console.error('[desktop] share shot', e.message); return null; });
			const text = shareText(d, events, { start, end, user: USER_NAME });
			for (const v of views) deliverShare(v, text, { jpg, id: d.id }).catch((e) => console.error('[desktop] share', e.message));
			return;
		}, { where }],
		['POST', '/api/desktop/:id/act', async ({ req, res, params }) => { const b = await body(req); const done = await desktops.act(params.id, b.actions); return json(res, 200, { done }); }, { where }]
	];
}
