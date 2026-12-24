// inAccount() (lib/chat.mjs) switches process.env.CLAUDE_CONFIG_DIR to the session's account for the length of an SDK call, which
// can be seconds. Anything else that reads or copies process.env meanwhile would see the wrong account (a work login in the voice
// fallback's credential read, a child that inherits it). This keeps the value the server booted with; read the account folder
// from here, and build a child's environment with baseEnv(). (architecture review, 2026-11-25)
import os from 'node:os';
import path from 'node:path';
export const BOOT_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR; // undefined = Claude Code's default, ~/.claude
export const defaultConfigDir = () => BOOT_CONFIG_DIR || path.join(os.homedir(), '.claude');
export function baseEnv() {
	const env = { ...process.env };
	if (BOOT_CONFIG_DIR === undefined) delete env.CLAUDE_CONFIG_DIR; else env.CLAUDE_CONFIG_DIR = BOOT_CONFIG_DIR;
	env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = '1'; // Claude Code 2.1.339+: a headless run stops before continuing a session another account or API key started; build does that on purpose (spare logins, API-key failover, Move), so never ask
	delete env.BUILD_LIVE; // the unit's flag is for the server alone: nothing a chat starts may count as the live service (lib/config.mjs)
	return env;
}
// Claude Code offers its task tools (TaskCreate, TaskUpdate, TaskList, TaskGet) to 5.x models only when this is set; the progress card is drawn from
// them (Ben, 2026-12-24: "yes todo tools should be enabled"). For a chat's own process (Live in lib/chat.mjs), not the one-shot helpers.
// Passed on to paired machines and the host runner like any CLAUDE_CODE_*. (The server's own CLAUDE_CODE_* are dropped at boot, so none competes.)
export function taskTools(env) { env.CLAUDE_CODE_ENABLE_TODO_TOOLS = '1'; return env; }
