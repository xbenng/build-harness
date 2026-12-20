// Plan usage for an account (the Settings sheet and the sidebar's weekly line).
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json } from '../lib/http.mjs';

export function usageRoutes({ chat, DEFAULT_ACCOUNT }) {
	return [
		['GET', '/api/usage', async ({ res, url }) => json(res, 200, await chat.usageLive(url.searchParams.get('account') || DEFAULT_ACCOUNT))],
	];
}
