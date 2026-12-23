// The chat's PreToolUse matcher fails closed (private issue #41, audit RUN-4; lib/pretooluse.mjs): against the SDK's real bundled
// Claude Code, a Bash call whose hook THROWS and one whose hook never answers within the timeout are both blocked: the command never runs.
// Two real Haiku turns (well under a cent). No build instance needed:
//   node app/test/e2e-hook-fail-closed.mjs
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { preToolUse } from '../lib/pretooluse.mjs';

const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) process.exitCode = 1; };
const dir = mkdtempSync(path.join(os.tmpdir(), 'hook-fail-closed-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE_CODE_')));
async function run(kind, hook, timeout) {
	const mark = path.join(dir, `ran-${kind}`), results = [];
	const q = query({ prompt: `Run this exact Bash command once: touch ${mark}\nThen reply DONE.`, options: {
		cwd: dir, env, model: 'claude-haiku-4-5-20251001', permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true,
		settingSources: [], persistSession: false, strictMcpConfig: true, maxTurns: 3, tools: ['Bash'],
		hooks: { PreToolUse: preToolUse(hook, timeout) } } });
	try { for await (const m of q) if (m.type === 'user') for (const c of m.message?.content || []) if (c.type === 'tool_result') results.push(JSON.stringify(c.content)); }
	catch (e) { results.push(`ERR ${e.message}`); }
	ok(!existsSync(mark), `${kind}: the command did not run`);
	ok(results.some((r) => /block|not executed|timeout/i.test(r)), `${kind}: the tool result says it was blocked (${(results[0] || 'no tool result').slice(0, 160)})`);
}
try {
	await run('throw', async (input) => { if (input.hook_event_name === 'PreToolUse') throw new Error('the hook broke'); return {}; });
	await run('timeout', async (input) => { if (input.hook_event_name === 'PreToolUse') await new Promise((r) => setTimeout(r, 8000)); return {}; }, 2);
} finally { rmSync(dir, { recursive: true, force: true }); }
