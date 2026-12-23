// A message sent twice is delivered once (public issue #114): the message box gives every message it composes an id (`cid`), kept
// with the text until the send is answered, so pressing send again after a lost answer or a timeout carries the same id. A repeat
// of an id this chat has seen in the last few minutes is answered with the first send's result (`repeat: true`) instead of being
// delivered again; while the first is still on its way, the repeat waits for it. A first send that failed is forgotten, so its
// retry goes through. In memory only, small and bounded: ids are per chat, live SEEN_MS and at most SEEN_MAX are kept per chat.
// A request without an id is not looked at (Quick thought, the outbox, voice, other chats, the native apps today).
export const SEND_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const SEEN_MS = 10 * 60_000;
export const SEEN_MAX = 200;

export function sendOnce(seen = new Map()) { // seen: chat id -> Map(cid -> { at, p }), insertion order = time order
	function sweep(now) { for (const [chat, ids] of seen) { for (const [k, e] of ids) { if (now - e.at <= SEEN_MS) break; ids.delete(k); } if (!ids.size) seen.delete(chat); } }
	let swept = 0;
	return {
		seen,
		async run(chat, cid, send) {
			if (cid == null) return send();
			const now = Date.now();
			if (now - swept > 60_000) { swept = now; sweep(now); } // whole map at most once a minute; this chat's own list every time
			let ids = seen.get(chat);
			if (ids) for (const [k, e] of ids) { if (now - e.at <= SEEN_MS) break; ids.delete(k); }
			const hit = ids?.get(cid);
			if (hit) return { ...(await hit.p), repeat: true };
			if (!ids) seen.set(chat, (ids = new Map()));
			const p = Promise.resolve().then(send);
			ids.set(cid, { at: now, p });
			while (ids.size > SEEN_MAX) ids.delete(ids.keys().next().value);
			try { return await p; } catch (e) { if (ids.get(cid)?.p === p) ids.delete(cid); throw e; }
		},
	};
}
