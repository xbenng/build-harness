// A Claude folder per build profile on this machine (issue #41, step 2): ~/.claude-build-<key>, beside the machine's own login
// (CLAUDE_CONFIG_DIR, else ~/.claude). Each is a whole Claude Code config folder (its own sign-in, transcripts, memory). The server
// names a folder only by its key (a profile name made safe, lib/remote-machine.mjs profileKey), never by a path.
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';

export const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const PREFIX = '.claude-build-';
export function folderOf(key, home = os.homedir()) {
	if (!KEY.test(String(key))) throw Object.assign(new Error('not a profile folder name'), { code: 'EBADPATH' });
	return path.join(home, PREFIX + key);
}
// the profile folders this machine has: [{ key, dir }]
export async function profileFolders(home = os.homedir()) {
	const out = [];
	for (const d of await fsp.readdir(home, { withFileTypes: true }).catch(() => [])) {
		const key = d.isDirectory() && d.name.startsWith(PREFIX) ? d.name.slice(PREFIX.length) : '';
		if (KEY.test(key)) out.push({ key, dir: path.join(home, d.name) });
	}
	return out;
}
