// Who is asking: the caller's address and whether the passkey lock is on.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json } from '../lib/http.mjs';
import { siteInfo } from '../lib/site.mjs';

export function meRoutes({ auth }) {
	return [
		['GET', '/api/me', ({ res, who }) => json(res, 200, { ip: who.ip, user: who.user || null, hasPasskeys: auth.locked, sleepAfterMin: Math.round(Number(process.env.SLEEP_AFTER_MS || 30 * 60_000) / 60000), site: siteInfo() })],
	];
}
