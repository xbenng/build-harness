/* Push to the native Windows app over a stream it keeps open (Ben, 2026-12-18: "build pushes to the app over a stream it keeps open").
   WebView2 has no Web Push and Windows has no APNs, so the app registers an `apps` entry with env 'stream' (token = an app-made random id,
   base64url, 32-64 chars) and holds GET /api/push/stream open (the id in an X-Build-Stream header) (routes/push.mjs). lib/push.mjs sends through this class, which has
   the same shape as lib/apns.mjs: send(device, msg) and sendBackground(device, data) -> { ok, status, reason, gone }.
   A send is delivered (ok) ONLY while that token has an open stream; otherwise { ok: false, status: 0, reason: 'not connected', gone: false },
   so lib/notify.mjs falls back to a toast as for any failed push, and the entry is never dropped as dead (the app is just not running).
   Events (docs/features/notifications.md): `notify` {title, body, url, tag?, kind?, badge?, build?} and `widget` (lib/widget.mjs snapshot). */
import { apnsPayload } from './apns.mjs';
import { fitPayload } from './widget.mjs';

export const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
export const MAX_STREAMS = 20;
export const PING_MS = 25_000;
// a reader that stops reading (a PC asleep without closing the socket; build's socket is to the Pi's Caddy, which notices only after
// minutes) must not count as reached nor pile up memory: past BACKLOG queued bytes a send is not delivered (the toast fallback runs);
// still past BACKLOG at STUCK_PINGS pings in a row (~75 s), or past DROP at any time, the stream is closed (as lib/feed.mjs does for page
// feeds); the app reconnects when it wakes
export const BACKLOG = 64 * 1024;
export const DROP = 4 * 1024 * 1024;
export const STUCK_PINGS = 3;

export class AppStream {
	constructor({ max = MAX_STREAMS, pingMs = PING_MS } = {}) { this.max = max; this.pingMs = pingMs; this.open = new Map(); /* token -> { res, timer } */ }
	has(token) { return this.open.has(token); }
	// take over `res` (already past auth) for this token; a second connection for the same token closes the first. -> false when over the cap
	attach(token, req, res, { onOpen } = {}) {
		if (!this.open.has(token) && this.open.size >= this.max) return false;
		this.drop(token);
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
		res.on('error', () => {}); // a late write to a closed socket must not crash the server
		try { res.socket?.setKeepAlive(true, 30_000); } catch {} // a dead next hop (the Pi, or the PC on the LAN) is found in about a minute
		const s = { res, timer: null, stuck: 0 };
		s.timer = setInterval(() => {
			s.stuck = res.writableLength > BACKLOG ? s.stuck + 1 : 0;
			if (res.writableLength > DROP || s.stuck >= STUCK_PINGS) this.drop(token, true); else res.write(': ping\n\n');
		}, this.pingMs);
		s.timer.unref?.();
		const timer = s.timer;
		this.open.set(token, s);
		const gone = () => { clearInterval(timer); if (this.open.get(token) === s) this.open.delete(token); };
		req.on('close', gone); res.on('close', gone);
		res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
		onOpen?.();
		return true;
	}
	drop(token, hard = false) { const s = this.open.get(token); if (!s) return; this.open.delete(token); clearInterval(s.timer); if (hard) s.res.destroy(); else s.res.end(); } // hard: a stuck reader (ending would only queue more)
	closeAll() { for (const t of [...this.open.keys()]) this.drop(t); }
	write(token, event, data) {
		const s = this.open.get(token);
		if (!s || s.res.destroyed || s.res.writableEnded) return { ok: false, status: 0, reason: 'not connected', gone: false };
		if (s.res.writableLength > DROP) { this.drop(token, true); return { ok: false, status: 0, reason: 'not connected', gone: false }; }
		if (s.res.writableLength > BACKLOG) return { ok: false, status: 0, reason: 'backlogged', gone: false };
		s.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
		return { ok: true, status: 200, reason: '', gone: false };
	}
	async send(device, msg) {
		const p = apnsPayload(msg), o = { title: p.aps.alert.title, body: p.aps.alert.body, url: p.url };
		if (msg.tag) o.tag = String(msg.tag).slice(0, 64);
		if (msg.rich?.kind) o.kind = msg.rich.kind;
		if (Number.isInteger(p.aps.badge)) o.badge = p.aps.badge;
		if (p.build) o.build = p.build;
		return this.write(device.token, 'notify', o);
	}
	async sendBackground(device, data) {
		if (!data?.widget) return { ok: false, status: 0, reason: 'no widget data', gone: false };
		return this.write(device.token, 'widget', fitPayload(data.widget));
	}
}
