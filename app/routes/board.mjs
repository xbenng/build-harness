// The task board's routes (lib/board.mjs): the board itself, the control socket's dispatch and updates, and a card's actions.
// Moved out of server.mjs's route chain, handler bodies unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';
import { trackSend, untrack } from '../lib/board-track.mjs';

export function boardRoutes({ board, store, UUID, carry = null }) {
	// who dispatched (every chat has buildctl since 2026-11-19): the concierge's cards are 'concierge' (its status notes, recent_updates),
	// another chat's carry its id, so its own recent_updates lists them. No caller (curl on the socket): the concierge, as before.
	const callerOf = (x) => (UUID.test(x || '') && !store.session(x)?.concierge ? x : 'concierge');
	return [
		['POST', '/api/board/dispatch', async ({ req, res, who }) => { if (!who.ctl) throw new HttpError(403, 'only on the control socket'); const b = await body(req); return json(res, 200, await board.submit({ text: b.text, hint: typeof b.hint === 'string' ? b.hint : undefined, account: typeof b.account === 'string' ? b.account : undefined, machine: typeof b.machine === 'string' ? b.machine : undefined, model: typeof b.model === 'string' ? b.model : undefined, effort: typeof b.effort === 'string' ? b.effort : undefined, from: callerOf(b.from) })); }],
		// buildctl send with track: true (lib/board-track.mjs; Ben, 2026-12-11): a card for work sent to a chat by name or to a new chat
		['POST', '/api/board/track', async ({ req, res, who }) => {
			if (!who.ctl) throw new HttpError(403, 'only on the control socket'); const b = await body(req);
			if (!UUID.test(b.session || '')) throw new HttpError(400, 'session: the chat the work goes to');
			const v = await board.chat.view(b.session).catch(() => null); if (!v) throw new HttpError(404, 'no such chat');
			return json(res, 201, await trackSend(board, { session: v.id, text: b.text, from: callerOf(b.from), cwd: v.cwd || null, account: v.account || null, newChat: Boolean(b.newChat), title: typeof b.title === 'string' ? b.title : null }));
		}],
		['POST', '/api/board/track/:id/cancel', async ({ res, who, params }) => { if (!who.ctl) throw new HttpError(403, 'only on the control socket'); return json(res, 200, await untrack(board, params.id)); }, { where: { id: /^[0-9a-f]{8}$/ } }],
		['GET', '/api/board/updates', async ({ res, who, url }) => { if (!who.ctl) throw new HttpError(403, 'only on the control socket'); await board.load(); const rows = board.updates(Number(url.searchParams.get('since')) || 0, { from: callerOf(url.searchParams.get('from')) }) || []; return json(res, 200, { now: Date.now(), updates: await (carry ? carry.rows(rows, UUID.test(url.searchParams.get('from') || '') ? url.searchParams.get('from') : null) : rows) }); }],
		// task board (Ben, 2026-11-17): quick thoughts in, dispatcher, cards that follow their chats (lib/board.mjs)
		['GET', '/api/board', async ({ res }) => json(res, 200, await board.view())],
		['POST', '/api/board', async ({ req, res }) => { const b = await body(req); return json(res, 201, await board.add({ text: b.text, source: typeof b.source === 'string' ? b.source : 'thought', account: b.account, context: b.context, from: b.from, title: b.title, link: b.link, key: b.key, model: typeof b.model === 'string' ? b.model : undefined, effort: typeof b.effort === 'string' ? b.effort : undefined })); }],
		['POST', '/api/board/:id/:action', async ({ req, res, params }) => { const b = await body(req); return json(res, 200, await board.act(params.id, params.action, b)); }, { where: { id: /^[0-9a-f]{8}$/ } }],
	];
}
