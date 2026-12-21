// "Restart Claude" for one chat (/restart, the chat's settings sheet): lib/restart-chat.mjs. Nothing runs at load.
import { api, toast, fail } from '/js/core.js';
export async function restartClaude(id) {
	if (!id) return;
	toast('Restarting Claude…');
	try {
		const r = await api('POST', `/api/sessions/${id}/restart`, {});
		toast(r.queued ? `Claude is busy (${r.why}): it restarts when that is over.` : r.state === 'restarted' ? 'Claude restarted. It has the current settings and MCP servers.' : 'Claude restarts with your next message.');
	} catch (e) { fail(e); }
}
