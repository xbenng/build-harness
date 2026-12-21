// This machine's MCP servers, plugins and claude.ai connectors for build's Tools & connectors page (docs/dev/remote-machines.md, "Tools
// and plugins"): the server's own module (app/lib/tools.mjs) over this machine's Claude folder. Only names, statuses and masked
// addresses leave the machine, never a value of an env, a header or a sign-in. What chats here saw of the servers is kept in tools.json
// in the agent's folder. Installing plugins is not here: build runs `claude plugin ...` on this machine as it runs claude for a chat.
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { Tools } from '../app/lib/tools.mjs';

const MAC_ASKS = ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'];
const under = (p, root) => p === root || p.startsWith(root + path.sep);
// macOS asks the person before a program may read in these; a background agent's read would hang on that question and, a few of them
// later, hang the agent. A project there is left out (its own .mcp.json servers are then not listed). Following links reads no folder.
export async function asksFirst(folder, { platform = process.platform, home = os.homedir() } = {}) {
	if (platform !== 'darwin') return false;
	const hit = (p) => under(p, '/Volumes') || MAC_ASKS.some((d) => under(p, path.join(home, d)));
	return hit(folder) || hit(await fsp.realpath(folder).catch(() => folder));
}

const ME = 'machine';
let kept = null;
export function machineTools(dir, env = process.env) {
	const dataDir = dir || os.tmpdir();
	if (kept?.dataDir === dataDir) return kept.api;
	const t = new Tools({ accounts: [{ name: ME, dir: env.CLAUDE_CONFIG_DIR || null }], dataDir, editable: true, skip: asksFirst });
	const api = {
		view: async () => (await t.view()).accounts[0],
		set: ({ kind, id, enabled }) => t.set(ME, { kind, id, enabled }),
		note: async ({ list, info }) => { await t.noteLive(ME, list, info || {}); return { ok: true }; },
		list: ({ id }) => t.toolsOf(ME, String(id || ''))
	};
	kept = { dataDir, api };
	return api;
}
