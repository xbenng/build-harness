// The model picker's rows, as Claude Code itself lists them (the page loads them at start, before any session opens).
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json } from '../lib/http.mjs';

export function modelsRoutes({ chat }) {
	return [
		['GET', '/api/models', ({ res }) => json(res, 200, { models: chat.models, commands: chat.store.data.commands || [] })],
	];
}
