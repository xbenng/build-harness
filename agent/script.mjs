// run_script for a chat on this machine (issue #40): the script runs in build's sandbox on the server, which checks each call and
// shows its cards; what a call is (its paths, against this machine's home and real paths) and doing it happen here, with the same
// code the server uses for its own chats (app/lib/script-ops.mjs). MCP calls never come here: they go to the chat's claude.
//   script.prepare {tool, args, cwd} -> {t, outside}   script.op {id, tool, a, t} -> the call's value   script.stop {id}
import path from 'node:path';
import { asTool, inside, performOp } from '../app/lib/script-ops.mjs';

const READ_MAX = 8 * 1024 * 1024; // a read's text must fit one mesh frame (16 MiB) after JSON escaping
const running = new Map(); // id -> AbortController
const folder = (cwd) => { const c = String(cwd || ''); if (!path.isAbsolute(c)) throw new Error('the chat’s folder is not an absolute path'); return c; };
export const scriptOps = {
	prepare: async ({ tool, args, cwd }) => {
		if (tool === 'mcp') throw new Error('an MCP call is made by the chat’s claude, not here');
		const c = folder(cwd), t = asTool(String(tool || ''), args && typeof args === 'object' ? args : {}, c);
		return { t, outside: Boolean(t.where) && !(await inside(t.where, c)) };
	},
	op: async ({ id, tool, a, t }) => {
		if (tool === 'mcp' || !t || typeof t !== 'object' || !t.input) throw new Error('bad call');
		const ac = new AbortController(), key = String(id || ''); running.get(key)?.abort(); running.set(key, ac);
		try { return await performOp(String(tool), { ...(a || {}), _cwd: folder(a?._cwd) }, t, { signal: ac.signal, readMax: READ_MAX }); }
		finally { if (running.get(key) === ac) running.delete(key); }
	},
	stop: ({ id }) => { running.get(String(id || ''))?.abort(); return { ok: true }; }
};
