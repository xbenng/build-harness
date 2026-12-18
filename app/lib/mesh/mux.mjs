// Streams and calls over one SecureChannel (docs/dev/remote-machines.md, "Inside the channel: streams").
// Frame: u8 type | u32 stream | payload. Streams the server opens have odd ids, the agent's even ones, so the two never collide.
//   OPEN  {kind, ...header}          a new stream of a kind the other side registered (onStream)
//   DATA  u32 seq | bytes            seq counts DATA frames per direction from 1 (milestone 5 resumes a stream from a seq)
//   END   {..}                       this direction is done (the stream closes when both are, or on RESET)
//   RESET {error}                    the stream is over, abnormally, both ways
//   REQ   u32 call | {method, params}
//   RES   u32 call | {ok, value} | {ok: false, error, code}
// A call or stream still open when the channel closes fails with code EMESHCLOSED.
import { EventEmitter } from 'node:events';

export const T = Object.freeze({ OPEN: 1, DATA: 2, END: 3, RESET: 4, REQ: 5, RES: 6 });
export const CALL_MS = 30_000;
const fail = (message, code = 'EMESHMUX') => Object.assign(new Error(message), { code });
const MAX_JSON = 16 << 20;

function pack(type, id, payload = Buffer.alloc(0)) {
	const h = Buffer.alloc(5); h[0] = type; h.writeUInt32BE(id >>> 0, 1);
	return Buffer.concat([h, payload]);
}
const json = (v) => Buffer.from(JSON.stringify(v ?? {}));
function unjson(buf) {
	if (buf.length > MAX_JSON) throw fail('frame too big');
	return buf.length ? JSON.parse(buf.toString('utf8')) : {};
}

export class Stream extends EventEmitter {
	constructor(mux, id, kind, header) {
		super();
		this.mux = mux; this.id = id; this.kind = kind; this.header = header;
		this.sent = 0; this.received = 0; this.ended = false; this.remoteEnded = false; this.closed = false;
	}
	write(bytes) {
		if (this.ended || this.closed) return false;
		const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes));
		const seq = Buffer.alloc(4); seq.writeUInt32BE(++this.sent);
		return this.mux._send(pack(T.DATA, this.id, Buffer.concat([seq, b])));
	}
	end(info) {
		if (this.ended || this.closed) return;
		this.ended = true;
		this.mux._send(pack(T.END, this.id, json(info)));
		if (this.remoteEnded) this._close();
	}
	reset(error = 'reset') {
		if (this.closed) return;
		this.mux._send(pack(T.RESET, this.id, json({ error: String(error) })));
		this._close(String(error));
	}
	_data(payload) {
		const seq = payload.readUInt32BE(0);
		if (seq !== this.received + 1) return this.reset(`stream ${this.id}: frame ${seq} after ${this.received}`);
		this.received = seq;
		this.emit('data', payload.subarray(4));
	}
	_end(info) { if (this.remoteEnded) return; this.remoteEnded = true; this.emit('end', info); if (this.ended) this._close(); }
	_close(error) {
		if (this.closed) return;
		this.closed = true;
		this.mux.streams.delete(this.id);
		if (error) this.emit('reset', error);
		this.emit('close', error || null);
	}
}

export class Mux extends EventEmitter {
	// side: 'server' (odd ids) or 'agent' (even ids)
	constructor(channel, side) {
		super();
		this.channel = channel; this.next = side === 'server' ? 1 : 2;
		this.streams = new Map(); this.calls = new Map(); this.kinds = new Map(); this.methods = new Map();
		this.closed = null;
		channel.on('message', (m) => { try { this._frame(m); } catch (e) { this.close(`bad frame: ${e.message}`); } });
		channel.once('close', (why) => this._closed(why));
	}
	_id() { const id = this.next; this.next += 2; if (this.next > 0xfffffff0) this.next -= 0xfffffff0; return id; }
	_send(buf) { return !this.closed && this.channel.send(buf); }

	/* calls */
	handle(method, fn) { this.methods.set(method, fn); return this; }
	call(method, params, { timeoutMs = CALL_MS } = {}) {
		if (this.closed) return Promise.reject(fail(this.closed, 'EMESHCLOSED'));
		const id = this._id();
		return new Promise((resolve, reject) => {
			const t = timeoutMs > 0 ? setTimeout(() => { this.calls.delete(id); reject(fail(`${method} timed out`, 'ETIMEDOUT')); }, timeoutMs) : null;
			t?.unref?.();
			this.calls.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
			this._send(pack(T.REQ, id, json({ method, params })));
		});
	}
	async _serve(id, { method, params }) {
		const fn = this.methods.get(method);
		let res;
		try {
			if (!fn) throw fail(`no method ${method}`, 'ENOMETHOD');
			res = { ok: true, value: await fn(params ?? {}, this) };
		} catch (e) { res = { ok: false, error: String(e?.message || e), code: e?.code || null }; }
		this._send(pack(T.RES, id, json(res)));
	}

	/* streams */
	onStream(kind, fn) { this.kinds.set(kind, fn); return this; }
	open(kind, header = {}) {
		if (this.closed) throw fail(this.closed, 'EMESHCLOSED');
		const s = new Stream(this, this._id(), kind, header);
		this.streams.set(s.id, s);
		this._send(pack(T.OPEN, s.id, json({ ...header, kind })));
		return s;
	}

	_frame(buf) {
		if (buf.length < 5) throw fail('short frame');
		const type = buf[0], id = buf.readUInt32BE(1), p = buf.subarray(5);
		if (type === T.REQ) return void this._serve(id, unjson(p));
		if (type === T.RES) { const c = this.calls.get(id); if (!c) return; this.calls.delete(id); const r = unjson(p); return r.ok ? c.resolve(r.value) : c.reject(fail(r.error || 'failed', r.code || 'EREMOTE')); }
		if (type === T.OPEN) {
			const { kind, ...header } = unjson(p);
			const fn = this.kinds.get(kind);
			const s = new Stream(this, id, kind, header);
			this.streams.set(id, s);
			if (!fn) return s.reset(`no stream kind ${kind}`);
			try { fn(s, header); } catch (e) { s.reset(e.message); }
			return;
		}
		const s = this.streams.get(id);
		if (!s) return; // a frame for a stream that already closed (a RESET crossed it): nothing to do
		if (type === T.DATA) return s._data(p);
		if (type === T.END) return s._end(unjson(p));
		if (type === T.RESET) return s._close(unjson(p).error || 'reset');
		throw fail(`unknown frame type ${type}`);
	}

	close(why = 'closed') { this.channel.close(why); this._closed(why); }
	_closed(why) {
		if (this.closed) return;
		this.closed = String(why || 'closed');
		for (const c of this.calls.values()) c.reject(fail(this.closed, 'EMESHCLOSED'));
		this.calls.clear();
		for (const s of [...this.streams.values()]) s._close(this.closed);
		this.emit('close', this.closed);
	}
}
