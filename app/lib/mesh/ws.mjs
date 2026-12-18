// Message sockets over WebSocket for remote machines: accept() on build-relay (server side of RFC 6455, built on lib/wsbridge.mjs's
// frame code), connect() on the build server and build-agent (Node's global WebSocket client). Both give the same shape, a "link":
//   EventEmitter: 'message' (data: Buffer, text: boolean), 'close' (reason)
//   send(Buffer | string)   a Buffer goes as a binary frame, a string as a text frame
//   close(reason)
//   bufferedAmount          bytes queued and not yet written (for flow control)
import { EventEmitter } from 'node:events';
import { FrameReader, frame, refuse, acceptKey } from '../wsbridge.mjs';

export const MAX_MESSAGE = 32 << 20;
export const PING_MS = 25_000;

class AcceptedSocket extends EventEmitter {
	constructor(socket, head, { maxMessage = MAX_MESSAGE, pingMs = PING_MS } = {}) {
		super();
		this.socket = socket; this.closed = null; this.max = maxMessage;
		let parts = [], size = 0, textMsg = false, alive = true;
		const reader = new FrameReader((op, data, fin) => {
			if (op === 8) return this.close('peer closed');
			if (op === 9) { try { socket.write(frame(data, 10)); } catch {} return; }
			if (op === 10) { alive = true; return; }
			if (op === 1 || op === 2) { if (parts.length) return this.close('new message inside a fragmented one'); textMsg = op === 1; }
			else if (op === 0) { if (!parts.length) return this.close('continuation frame with no message started'); }
			else return this.close(`bad opcode ${op}`);
			size += data.length;
			if (size > this.max) return this.close('message too big');
			parts.push(data);
			if (fin) { const m = parts.length === 1 ? parts[0] : Buffer.concat(parts); parts = []; size = 0; this.emit('message', m, textMsg); }
		}, { max: this.max });
		const feed = (chunk) => { try { reader.push(chunk); } catch (e) { this.close(`bad frame: ${e.message}`); } };
		socket.on('data', feed);
		socket.on('close', () => this._closed('connection closed'));
		socket.on('error', (e) => this._closed(`socket error: ${e.code || e.message}`));
		// a peer that stops answering pings (a laptop that slept, a NAT that forgot us) is dropped within two intervals
		this.ping = setInterval(() => { if (!alive) return this.close('no pong'); alive = false; try { socket.write(frame(Buffer.alloc(0), 9)); } catch {} }, pingMs);
		this.ping.unref?.();
		if (head?.length) queueMicrotask(() => feed(head)); // frames that arrived with the upgrade request, once the caller has listeners
	}
	get bufferedAmount() { return this.socket.writableLength; }
	send(data) {
		if (this.closed) return false;
		const text = typeof data === 'string';
		return this.socket.write(frame(text ? Buffer.from(data) : data, text ? 1 : 2));
	}
	close(reason = 'closed') {
		if (this.closed) return;
		const p = Buffer.alloc(2); p.writeUInt16BE(1000);
		try { this.socket.write(frame(Buffer.concat([p, Buffer.from(String(reason).slice(0, 120))]), 8)); this.socket.end(); } catch {}
		setTimeout(() => { try { this.socket.destroy(); } catch {} }, 1000).unref?.();
		this._closed(reason);
	}
	_closed(reason) {
		if (this.closed) return;
		this.closed = String(reason);
		clearInterval(this.ping);
		try { this.socket.destroy(); } catch {}
		this.emit('close', this.closed);
	}
}

// Completes the WebSocket upgrade for an http 'upgrade' event and returns the link, or answers with an error and returns null.
export function accept(req, socket, head, opts) {
	const key = req.headers['sec-websocket-key'];
	if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || !/^[A-Za-z0-9+/]{22}==$/.test(key)) { refuse(socket, 400, 'not a WebSocket handshake'); return null; }
	if (String(req.headers['sec-websocket-version']) !== '13') { refuse(socket, 426, 'WebSocket version 13 only'); return null; }
	socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptKey(key)}`, '', ''].join('\r\n'));
	socket.setNoDelay(true);
	return new AcceptedSocket(socket, head, opts);
}

class ClientSocket extends EventEmitter {
	constructor(ws) {
		super();
		this.ws = ws; this.closed = null;
		ws.binaryType = 'arraybuffer';
		ws.addEventListener('message', (ev) => {
			if (typeof ev.data === 'string') this.emit('message', Buffer.from(ev.data), true);
			else this.emit('message', Buffer.from(ev.data), false);
		});
		ws.addEventListener('close', (ev) => this._closed(ev.reason || `closed (${ev.code})`));
		ws.addEventListener('error', () => this._closed('connection error'));
	}
	get bufferedAmount() { return this.ws.bufferedAmount; }
	send(data) { if (this.closed) return false; this.ws.send(data); return true; }
	close(reason = 'closed') { if (this.closed) return; try { this.ws.close(1000, String(reason).slice(0, 120)); } catch {} this._closed(reason); }
	_closed(reason) { if (this.closed) return; this.closed = String(reason); this.emit('close', this.closed); }
}

// Opens a WebSocket to url (ws: or wss:); resolves the link once open, rejects if it cannot connect within timeoutMs.
export function connect(url, { timeoutMs = 15_000 } = {}) {
	return new Promise((resolve, reject) => {
		let ws;
		try { ws = new WebSocket(url); } catch (e) { return reject(e); }
		const t = setTimeout(() => { try { ws.close(); } catch {} reject(Object.assign(new Error(`could not reach ${new URL(url).host} (timed out)`), { code: 'ETIMEDOUT' })); }, timeoutMs);
		t.unref?.();
		const link = new ClientSocket(ws);
		ws.addEventListener('open', () => { clearTimeout(t); resolve(link); }, { once: true });
		link.once('close', (why) => { clearTimeout(t); reject(Object.assign(new Error(`could not reach ${new URL(url).host}: ${why}`), { code: 'ECONNREFUSED' })); });
	});
}

// The relay's address as a WebSocket URL for one endpoint: https://relay.example.com → wss://relay.example.com/v1/<path>
export function relayUrl(base, endpoint) {
	const u = new URL(String(base));
	if (u.protocol === 'https:') u.protocol = 'wss:'; else if (u.protocol === 'http:') u.protocol = 'ws:';
	if (u.protocol !== 'wss:' && u.protocol !== 'ws:') throw new Error(`relay address must be https:// (or http:// for a test): ${base}`);
	u.pathname = `${u.pathname.replace(/\/+$/, '')}/v1/${endpoint}`;
	u.search = ''; u.hash = '';
	return u.toString();
}
