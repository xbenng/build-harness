// The client side of build-relay's endpoints (relay/build-relay.mjs), shared by the build server (control, link) and build-agent
// (agent, pair). Each call opens one WebSocket, answers the relay's challenge, and resolves once the relay accepted it.
import { connect, relayUrl } from './ws.mjs';
import { DOMAINS, sign } from './keys.mjs';

const fail = (message, code = 'EMESHRELAY') => Object.assign(new Error(message), { code });
const b64 = (b) => Buffer.from(b).toString('base64');

// Resolves the next JSON text frame (skipping binary ones), or rejects on close or timeout. An {t:"error"} frame rejects with its text.
export function nextText(ws, timeoutMs = 15_000, { want } = {}) {
	return new Promise((resolve, reject) => {
		const done = (fn, v) => { clearTimeout(t); ws.off('message', onMsg); ws.off('close', onClose); fn(v); };
		const onMsg = (buf, text) => {
			if (!text) return;
			let m; try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
			if (m?.t === 'error') return done(reject, fail(m.error || 'the relay refused'));
			if (want && !want.includes(m?.t)) return;
			done(resolve, m);
		};
		const onClose = (why) => done(reject, fail(`the relay closed the connection: ${why}`, 'EMESHCLOSED'));
		const t = timeoutMs > 0 ? setTimeout(() => done(reject, fail('the relay did not answer in time', 'ETIMEDOUT')), timeoutMs) : null;
		t?.unref?.();
		ws.on('message', onMsg); ws.once('close', onClose);
	});
}

// Opens `endpoint`, signs the challenge as `who` ("server", "agent", "pair") and sends `fields` with the signature.
// Resolves { ws, reply } where reply is the relay's first answer (one of `ok`).
export async function login(relay, endpoint, identity, who, fields, { ok, timeoutMs = 15_000 } = {}) {
	const ws = await connect(relayUrl(relay, endpoint), { timeoutMs });
	try {
		const ch = await nextText(ws, timeoutMs, { want: ['challenge'] });
		const n = Buffer.from(String(ch.n || ''), 'base64');
		if (n.length !== 32) throw fail('the relay sent a bad challenge');
		ws.send(JSON.stringify({ ...fields, sig: b64(sign(identity, DOMAINS.relay, Buffer.concat([Buffer.from(`${who}\0`), n]))) }));
		const reply = ok ? await nextText(ws, timeoutMs, { want: ok }) : null;
		return { ws, reply };
	} catch (e) { ws.close('login failed'); throw e; }
}
