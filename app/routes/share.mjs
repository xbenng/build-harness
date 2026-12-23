// Public view links (lib/share.mjs): the global switch and the list; a chat's own link is POST /api/sessions/:id/share.
// This is the signed-in side only; the public listener that serves the links is not here.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';
import { whoTag } from '../lib/gate.mjs';
import { USER_NAME } from '../lib/site.mjs';

export function shareRoutes({ setShareEnabled, shareInfo, chat }) {
	return [
		['GET', '/api/share', async ({ res, who }) => { const r = await shareInfo(); if (who?.ctl) r.links = r.links.map(({ url, ...l }) => l); return json(res, 200, r); }], // a chat (control socket) sees which chats are shared, not their links (2026-12-10)
		['PUT', '/api/share', async ({ req, res, who }) => { const b = await body(req); if (typeof b.enabled !== 'boolean') throw new HttpError(400, 'enabled: true or false'); if (b.enabled && who.ctl) throw new HttpError(403, `Only ${USER_NAME} can turn public links on, from their page.`); /* a chat may turn them off (2026-12-10) */ setShareEnabled(b.enabled); console.log(`[share] public links ${b.enabled ? 'ON' : 'off'} (${whoTag(who)})`); chat.pingFeed(); return json(res, 200, await shareInfo()); }],
	];
}
