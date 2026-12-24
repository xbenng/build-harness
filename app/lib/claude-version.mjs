// Which Claude Code build expects, and whether the host's claude matches it (docs/features/packaging.md "Claude Code version";
// plan docs/research/2026-12-15-claude-version-currency.md). The one source of truth is the Agent SDK in package-lock.json: SDK 0.3.N
// bundles exactly claude 2.1.N (its package.json `claudeCodeVersion`). In host mode claude runs on the host (lib/runner.mjs), so it can
// differ: a NEWER host claude is fine (Claude Code keeps old flags working; the Windows PC's claude.exe updates itself), an OLDER one is
// the risky pairing (the SDK may pass a flag it does not know, and chats fail to start). Asked once at boot and every 6 h, never on a request.
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runnerOn, claudeExec, tcpTarget, runnerSocket } from './runner.mjs';

let sdkP = null;
// the claude version the installed SDK bundles ("2.1.325"), or null when it cannot be read
export function sdkClaudeVersion() {
	sdkP ||= (async () => {
		const main = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'); // its package.json is not exported: read it beside the entry
		const j = JSON.parse(await fs.readFile(path.join(path.dirname(main), 'package.json'), 'utf8')); // state-ok: a package's package.json, read only
		return { sdk: j.version || null, claude: typeof j.claudeCodeVersion === 'string' ? j.claudeCodeVersion : null };
	})().catch(() => ({ sdk: null, claude: null }));
	return sdkP;
}

const parts = (v) => (/^(\d+)\.(\d+)\.(\d+)/.exec(String(v || '')) || []).slice(1).map(Number);
// -1, 0, 1; null when either is not a version
export function cmpClaude(a, b) {
	const x = parts(a), y = parts(b);
	if (x.length !== 3 || y.length !== 3) return null;
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
	return 0;
}
export const versionOf = (out) => (/\d+\.\d+\.\d+/.exec(String(out || '')) || [null])[0];

// { have, expect, state: same | newer | older | unknown, text } for the host's claude; text is null when nothing needs saying
export function hostVerdict({ have, expect, windows = false }) {
	const c = cmpClaude(have, expect);
	if (c === null) return { have: have || null, expect: expect || null, state: 'unknown', text: have ? null : 'Could not ask the host runner which claude it runs.' };
	if (c === 0) return { have, expect, state: 'same', text: null };
	if (c > 0) return { have, expect, state: 'newer', text: null };
	const how = windows ? 'run "claude update" in PowerShell on this PC' : 'run install.sh again (it copies the claude this build expects to the host)';
	return { have, expect, state: 'older', text: `This computer runs claude ${have}, older than the ${expect} this build expects: chats may fail to start. To fix it, ${how}.` };
}

// The same for a paired machine's claude (issue #42; agent/claude-update.mjs): its Update button runs `claude update` there
export function machineVerdict({ have, expect, label }) {
	const c = cmpClaude(have, expect);
	if (c === null) return { have: have || null, expect: expect || null, state: 'unknown', text: have ? null : `Could not tell which Claude Code ${label} runs.` };
	if (c >= 0) return { have, expect, state: c ? 'newer' : 'same', text: null };
	return { have, expect, state: 'older', text: `${label} runs Claude Code ${have}, older than the ${expect} this build expects: chats there may fail to start. Update it here, or run "claude update" there.` };
}

// The periodic check in host mode. probe() -> the `claude --version` output through the runner (or throws).
export function startHostClaudeCheck({ probe, windows = false, everyMs = 6 * 3600_000, firstMs = 5000, log = console.log } = {}) {
	let last = null, said = '';
	const run = async () => {
		const { claude: expect } = await sdkClaudeVersion();
		let have = null; try { have = versionOf(await probe()); } catch {}
		last = { ...hostVerdict({ have, expect, windows }), at: Date.now() };
		const line = `[host mode] claude ${have || '?'} on the host; this build's SDK expects ${expect || '?'} (${last.state})`;
		if (line !== said) { said = line; (last.state === 'older' ? console.error : log)(last.text ? `${line}: ${last.text}` : line); }
	};
	const t1 = setTimeout(() => run().catch(() => {}), firstMs), t2 = setInterval(() => run().catch(() => {}), everyMs);
	t1.unref?.(); t2.unref?.();
	return { status: () => last, run, stop: () => { clearTimeout(t1); clearInterval(t2); } };
}

// server.mjs: the check when host mode is on (CLAUDE_RUNNER), else null
export function startHostClaude() {
	if (!runnerOn()) return null;
	return startHostClaudeCheck({ windows: Boolean(tcpTarget(runnerSocket())), probe: async () => { const r = await claudeExec(['--version']); if (r.code) throw new Error('claude --version failed'); return r.stdout; } });
}
