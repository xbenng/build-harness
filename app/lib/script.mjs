// run_script (Ben, 2026-11-17: "how might we implement some of [Code Mode's] concepts" → picked "run_script tool").
// Claude Code's Code Mode (CLAUDE_CODE_EXPERIMENTAL_CODE_MODE) lets the model write one JavaScript script that makes many
// tool calls, with only the script's output coming back into context. It is terminal-only: not -p, not the Agent SDK,
// so not build. This is build's own version, as an in-process MCP tool (`mcp__build__run_script`):
//   - the script runs in a child node under the permission model (lib/script-child.mjs): no fs, processes or network of its own;
//   - each `tools.*` call comes back here, goes through checkDanger() and the session's permission mode (a hit or an
//     "ask" becomes the usual Approve / Deny card, via Live.canUseTool), is performed, and shows as a nested step under
//     the script's step in the chat (the same `parent` events a subagent's steps use);
//   - those steps are not in the Claude transcript, so they are also appended to DATA_DIR/scripts/<session>/<tool use id>.jsonl
//     and replayed from there when the history is read back (scriptSteps()).
// Every call is checked with its real, runtime-computed input, except under auto mode, where (as in Code Mode) the classifier's
// verdict on the whole script stands for its calls (decide, issue #96). Off with SCRIPT_TOOL=0.

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { USER_NAME, cap } from './site.mjs';
import { z } from 'zod';
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkDanger } from './danger.mjs';
import { asTool, inside, performOp, clip } from './script-ops.mjs';
import { isRemote } from './machine.mjs';
import { scopeArgv } from './scope.mjs';
import { requestSecret, secretToolOn, DESCRIPTION as SECRET_DESCRIPTION } from './secrets.mjs';

export const SCRIPT_TOOL = 'mcp__build__run_script';
const REMOTE_OFF = new Set(['vault_list', 'vault_run', 'vault_type', 'vault_file', 'vault_generate', 'vault_report']); // see scriptServer
export const scriptToolOn = () => process.env.SCRIPT_TOOL !== '0';
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'script-child.mjs');
const MAX_RESULT = 20_000; // characters of script output handed back to Claude
const SECRET_REFUSAL = `That file holds a secret ${USER_NAME} entered through a secret form, and reading it would put the value into this chat. Use it by its path instead (a program or option that reads the file, or "$(cat <path>)" inside a command whose output does not include it).`; // same words as secretHook in chat.mjs
const STEP_CLIP = 2_000; // characters of each inner result kept for the chat
const DEFAULT_TIMEOUT_S = 300, MAX_TIMEOUT_S = 1800;
// The limit is checked every TICK_MS and is never under MIN_TIMEOUT_S. Tests shorten both (script.test.mjs) so a timeout case
// costs a fraction of a second instead of two; production never sets them.
const TICK_MS = Number(process.env.SCRIPT_TICK_MS) || 1000, MIN_TIMEOUT_S = Number(process.env.SCRIPT_MIN_TIMEOUT_S) || 1;

const DESCRIPTION = `Run a JavaScript script (async function body, top-level await) that makes many tool calls in one step. Only what the script prints (print() / console.log) and returns comes back to you; the intermediate tool results stay inside the script. Use it when a task needs many reads, searches or commands whose raw output you would only filter, count or summarise (sweeping a folder, checking many files, collecting numbers, applying the same edit in many places). For one or two calls, use the normal tools.

Available inside the script (paths are relative to the session's working folder; ~ works):
  await tools.read(path, {offset, limit})          -> file text (offset = first line, 1-based; limit = lines)
  await tools.write(path, content)                 -> {bytes}
  await tools.edit(path, oldString, newString, {all}) -> {replaced}; oldString must be unique unless all:true
  await tools.glob(pattern, {cwd})                 -> [paths] (skips node_modules and .git)
  await tools.grep(pattern, {path, glob, ignoreCase, maxCount, fixed}) -> [{file, line, text}] (ripgrep regex)
  await tools.bash(command, {timeout, cwd})        -> {code, stdout, stderr} (timeout in seconds, default 120, max 600)
  await tools.fetch(url, {method, headers, body})  -> {status, ok, headers, text}
  await tools.mcp('mcp__server__tool', args)       -> the tool's structuredContent if it has one, else its text (JSON.parse it yourself); a tool error throws
  print(...values)
Each call is checked like a normal tool call: one the session's permission mode or the user's danger list holds back waits for the user to approve it, and a denied call throws an Error with .denied = true. Outside the session's working folder, reads and searches ask too unless the session runs with permissions skipped. Await every call: anything still running when the script ends is stopped. The process global is not available. The script itself has no file, process or network access except through tools; require/import are not available. Default time limit ${DEFAULT_TIMEOUT_S} s (timeout_s, up to ${MAX_TIMEOUT_S}), not counting time spent waiting for approval. Output over ${MAX_RESULT} characters is cut, so print summaries, not dumps. Any MCP tool this session has can be called with tools.mcp (it is checked exactly like your own call to it), except this run_script tool itself.`;

// May this call run without asking? Mirrors the session's mode: skip-permissions runs everything (the danger list still
// pauses), accept-edits lets file changes through, plan mode is read-only, and every other mode asks for anything with an effect.
// `outside` = the call reaches beyond the session's folder: as in Claude Code, only skip-permissions lets that through
// unasked, for reads too (review 2026-11-17: acceptEdits wrote to ../, plan mode read ~/.ssh). `auto` (issue #96, Thomas
// 2026-12-22: "Trust the script fully"): the CLI's classifier has already judged the whole run_script call, script included, and
// the CLI cannot judge the calls inside it one by one, so they run as under skip-permissions; the danger list still pauses.
export function decide(mode, effect, danger, outside = false) {
	if (danger) return 'ask';
	if (mode === 'bypassPermissions' || mode === 'auto') return 'allow';
	if (!effect) return !outside ? 'allow' : mode === 'dontAsk' ? 'deny' : 'ask';
	if (mode === 'plan') return 'deny';
	if (mode === 'acceptEdits' && effect === 'edit' && !outside) return 'allow';
	if (mode === 'dontAsk') return 'deny';
	return 'ask';
}

// An MCP tool runs inside the session's own claude (the `mcp_call` control request): its servers, its logins. With
// check_permissions the CLI decides it as it would the model's own call (settings rules, mode, PreToolUse hooks, so
// build's danger hook too; an ask reaches Live.canUseTool as the usual card). A CLI that cannot check is refused, since
// it would run the tool unchecked. `request` is the Query's own control-request method (not in its types, 0.3.325).
async function mcpCall(live, tool, args) {
	live.caps ||= live.q.initializationResult().then((r) => r?.capabilities || [], () => []);
	if (!(await live.caps).includes('mcp_call_check_permissions_v1')) throw new Error('mcp: this Claude Code cannot check MCP calls made for a script, so build will not make them (update the Agent SDK)');
	const r = await live.q.request({ subtype: 'mcp_call', tool, arguments: args, check_permissions: true, result_not_for_model: true });
	const res = r?.response || {};
	if (res.isError) throw new Error((res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n') || 'the tool reported an error');
	if (res.structuredContent != null) return res.structuredContent;
	return (res.content || []).map((c) => (c.type === 'text' ? c.text : `[${c.type}${c.mimeType ? ' ' + c.mimeType : ''}]`)).join('\n');
}

const sideFile = (dataDir, session, toolUseId) => path.join(dataDir, 'scripts', session, `${String(toolUseId).replace(/[^\w-]/g, '_')}.jsonl`);

// The nested steps of one script, for loadHistory(): the same events that were emitted live.
export function scriptSteps(dataDir, session, toolUseId) {
	const f = sideFile(dataDir, session, toolUseId);
	if (!existsSync(f)) return [];
	try { return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

// One MCP server per running claude: the handler needs that session's mode, cards, env and event log.
// build's own tools: run_script (SCRIPT_TOOL=0 drops it) and request_secret (lib/secrets.mjs, SECRET_TOOL=0 drops it)
export const buildServerOn = () => scriptToolOn() || secretToolOn();
export function scriptServer(live, more = []) {
	const tools = [];
	if (scriptToolOn()) tools.push(tool('run_script', DESCRIPTION, {
		code: z.string().describe('The body of an async function. Use await, tools.*, print(); `return` a value to hand it back too.'),
		description: z.string().optional().describe('A few words on what the script does, shown to the user'),
		timeout_s: z.number().optional().describe(`Time limit in seconds (default ${DEFAULT_TIMEOUT_S}, max ${MAX_TIMEOUT_S})`)
	}, (args, extra) => runScript(live, args, extra), { alwaysLoad: true }));
	if (secretToolOn()) tools.push(tool('request_secret', SECRET_DESCRIPTION, {
		name: z.string().optional().describe('PREFERRED: the vault name to save it under, e.g. openai/api_key or github/token (lowercase letters, digits, . _ -, parts joined with /). The value goes straight into the vault, never a file; you then use it with vault_run / vault_type. With fields, give each field its own name'),
		kind: z.enum(['api-key', 'token', 'password', 'private-key', 'card', 'bank', 'env', 'other']).optional().describe('With name: what it is (default: guessed from the label; card and bank are asked about on every use)'),
		path: z.string().optional().describe('Only when a program must read a file: where to save it, e.g. ~/.config/openai/api_key (absolute, ~/..., or relative to the chat folder). Required unless name or fields is given'),
		label: z.string().describe('What it is, shown as the form\'s title, e.g. "OpenAI API key" (with fields: the whole form\'s, e.g. "Card for the checkout")'),
		fields: z.array(z.object({
			label: z.string().describe('This field\'s name on the card, e.g. "Card number"'),
			path: z.string().optional().describe('Where this value is saved (same rules as path); or give name for the vault'),
			name: z.string().optional().describe('The vault name for this field, e.g. card/number'),
			kind: z.enum(['api-key', 'token', 'password', 'private-key', 'card', 'bank', 'env', 'other']).optional().describe('With name: what it is'),
			note: z.string().optional().describe('A hint or format note under the field, e.g. "MM/YY"'),
			placeholder: z.string().optional().describe('Shown in the empty field, e.g. "MM/YY"'),
			multiline: z.boolean().optional().describe('A multi-line value; default one line'),
			replace: z.boolean().optional().describe('Allow replacing a file that already exists at this path')
		})).optional().describe('Several secrets in ONE form (one card, one Save), each to its own file: give this instead of path'),
		note: z.string().optional().describe(`One or two lines for ${USER_NAME}: where to find or create it, what access it needs`),
		multiline: z.boolean().optional().describe('A multi-line secret (PEM key, JSON); default one line. With fields, set it per field'),
		replace: z.boolean().optional().describe('Allow replacing a file that already exists at path (with fields: the default for every field)'),
		passwords: z.boolean().optional().describe(`A login password ${USER_NAME} keeps in Apple Passwords: the card is a login-shaped field iPhone Safari can fill from their saved logins (Face ID). One line; only the password is saved`),
		site: z.string().optional().describe('With passwords: the site whose login to pick, e.g. "github.com"'),
		ephemeral: z.boolean().optional().describe('RAM-only: the file(s) go to memory, never disk or backups, and are shredded after ttl_min or when this chat\'s desktop stops. On by itself when the label, field labels or file names name a card number, CVC, expiry, IBAN or routing number; false turns that guess off'),
		allow_card_number: z.boolean().optional().describe(`Only when ${USER_NAME} says the value is not a payment card number: lets an on-disk form save a number that passes the card check`),
		ttl_min: z.number().optional().describe('With ephemeral: minutes before the files are shredded (default 30, max 240)'),
		wait_s: z.number().optional().describe(`Wait up to this many seconds for ${USER_NAME} (max 1800). Default 0 (return at once) in the main chat, 900 in a subagent`)
	}, (args, extra) => requestSecret(live, args, extra), { alwaysLoad: true }));
	// a chat on another machine (docs/dev/remote-machines.md): the vault acts on THIS server's disk and processes, so it is not
	// offered there at all rather than quietly doing its work on the wrong computer (run_script and request_secret work there)
	if (isRemote(live?.view?.machine)) return createSdkMcpServer({ name: 'build', version: '1.0.0', tools: [...tools, ...more].filter((t) => !REMOTE_OFF.has(t.name)) });
	return createSdkMcpServer({ name: 'build', version: '1.0.0', tools: [...tools, ...more] });
}

export async function runScript(live, { code, timeout_s }, extra = {}) {
	const v = live.view, mgr = live.mgr, cwd = v.cwd;
	// a chat on a paired machine (issue #40): each call's paths and real paths are that machine's, and the machine does the work
	// (agent/script.mjs over lib/script-ops.mjs); the script, the checks and the cards stay here. MCP calls go to the chat's claude either way.
	const rm = isRemote(v.machine) ? mgr.machineOf(v) : null;
	const there = (method, p, opts) => rm.call(`script.${method}`, p, opts).catch((e) => { throw e?.code === 'ENOMETHOD' ? new Error(`${rm.label} has an older build agent without run_script; it updates itself when it next connects`) : e; });
	const toolUseId = extra?._meta?.['claudecode/toolUseId'] || `script-${randomUUID().slice(0, 8)}`;
	// `signal` ends everything this run started (commands, searches, fetches, open cards): Stop, the time limit, a crash,
	// or the script returning with calls it never awaited (review 2026-11-17: a timed-out script's bash kept running)
	const ac = new AbortController(); const signal = ac.signal;
	if (extra?.signal?.aborted) return { isError: true, content: [{ type: 'text', text: 'Script error: Stopped.' }] };
	const file = sideFile(mgr.dataDir, v.id, toolUseId);
	const log = (ev) => { v.emit(ev); try { mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); appendFileSync(file, JSON.stringify(ev) + '\n', { mode: 0o600 }); } catch {} }; // 0600: inner results can hold file contents
	const limit = Math.min(MAX_TIMEOUT_S, Math.max(MIN_TIMEOUT_S, Number(timeout_s) || DEFAULT_TIMEOUT_S)) * 1000;
	let calls = 0, waited = 0, started = Date.now(), finished = false;

	const child = fork(CHILD, [], { execArgv: ['--permission', `--allow-fs-read=${CHILD}`, '--max-old-space-size=512'], env: {}, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced' });
	let stray = '', partial = ''; // partial: what print() sent so far, for a run that ends without its 'done' (time limit, Stop, crash)
	child.stdout.on('data', (d) => { if (stray.length < 100_000) stray += d; });
	child.stderr.on('data', (d) => { if (stray.length < 100_000) stray += d; });

	const result = await new Promise((resolve) => {
		const end = (r) => { if (finished) return; finished = true; clearInterval(clock); extra?.signal?.removeEventListener('abort', stop); try { child.kill('SIGKILL'); } catch {} ac.abort(); resolve(r); };
		const stop = () => end({ error: 'Stopped.' });
		// the time limit does not count time a card waited for the user (any card of this session: MCP asks come from the CLI)
		const clock = setInterval(() => { live.lastActivity = Date.now(); if (live.pending?.size) waited += TICK_MS; if (Date.now() - started - waited > limit) end({ error: `Timed out after ${+(limit / 1000).toFixed(1)} s (not counting time waiting for approval).` }); }, TICK_MS);
		extra?.signal?.addEventListener('abort', stop, { once: true });
		child.on('exit', (c, sig) => setTimeout(() => end({ error: `The script process ended unexpectedly (${sig || 'code ' + c}).${stray ? '\n' + stray.slice(0, 2000) : ''}` }), 150)); // a 'done' message may still be in flight
		child.on('error', (e) => end({ error: `Could not start the script: ${e.message}` }));
		child.on('message', async (m) => {
			if (m?.t === 'ready') { child.send({ t: 'run', code: String(code || '') }); return; }
			if (m?.t === 'done') { end(m); return; }
			if (m?.t === 'out') { if (partial.length < 2_000_000) partial += (partial ? '\n' : '') + String(m.s ?? ''); return; }
			if (m?.t !== 'call') return;
			const n = ++calls, stepId = `${toolUseId}:${n}`;
			const reply = (value, error, denied) => { if (!finished) child.send({ t: 'reply', id: m.id, value, error, denied }); };
			let t;
			let pre = null; // the machine's view of the call: {t, outside}
			try { if (rm && m.tool !== 'mcp') ({ t } = pre = await there('prepare', { tool: m.tool, args: m.args || {}, cwd })); else t = asTool(m.tool, m.args || {}, cwd); } catch (e) { reply(undefined, e.message); return; }
			const answer = (text, isError, plain) => { try { log({ t: 'tool_result', parent: toolUseId, id: stepId, isError: Boolean(isError), text: plain ? text : clip(text, STEP_CLIP) }); } catch {} };
			try {
				log({ t: 'assistant', parent: toolUseId, blocks: [{ type: 'tool_use', id: stepId, name: t.cc, input: clipInput(t.input) }] });
				// a file Ben entered through a secret form must not be read into the chat by a script either (as secretHook does for Read/Grep; isSecretFile is async since the engine review, so it is awaited)
				if ((m.tool === 'read' || m.tool === 'grep') && await live.mgr?.isSecretFile?.(t.cc === 'Read' ? t.input.file_path : t.input.path, cwd, v)) { const msg = `${m.tool}: ${SECRET_REFUSAL}`; answer(msg, true); reply(undefined, msg, true); return; }
				// an MCP call is checked by the CLI itself (mcpCall); everything else here
				const danger = t.effect === 'mcp' ? null : checkDanger(t.cc, t.input, { cwd });
				const outside = pre ? Boolean(pre.outside) : Boolean(t.where) && !(await inside(t.where, cwd));
				const how = t.effect === 'mcp' ? 'allow' : decide(live.mode, t.effect, danger, outside);
				if (how === 'deny') { const msg = live.mode === 'plan' ? `${m.tool}: not allowed in plan mode (read-only)` : `${m.tool}: not allowed in this permission mode`; answer(msg, true); reply(undefined, msg, true); return; }
				if (how === 'ask') {
					if (danger) live.dangerReasons.set(stepId, danger);
					const r = await live.canUseTool(t.cc, t.input, { toolUseID: stepId, suggestions: [], signal });
					if (r?.behavior !== 'allow') { const msg = `${m.tool}: the user tapped Deny${r?.message ? ` (${r.message})` : ''}`; answer(msg, true); reply(undefined, msg, true); return; }
				}
				if (finished) { answer(`${m.tool}: not run, the script had already ended`, true); return; }
				// a glob that stays in the folder by its pattern must not list what a symlink in it points out to
				const a = { ...(m.args || {}), _cwd: cwd, _confine: !outside && live.mode !== 'bypassPermissions' };
				const value = m.tool === 'mcp' ? await mcpCall(live, t.cc, t.input) : rm ? await performThere(there, stepId, m.tool, a, t, signal) : await performOp(m.tool, a, t, { env: live.env, signal, wrap: (cmd, args, env) => scopeArgv(live?.view?.id || 'script', cmd, args, env) });
				if (m.tool === 'read') answer(`(${Buffer.byteLength(String(value))} bytes read)`, false, true); // the contents stay out of the page and the side file
				else answer(typeof value === 'string' ? value : JSON.stringify(value), false);
				reply(value);
			} catch (e) { const msg = `${m.tool}: ${e?.message || e}`; answer(msg, true); reply(undefined, msg, /^The tool did not run/.test(e?.message || '')); }
		});
	});

	const parts = [];
	const output = 'output' in result ? result.output : partial; // a run that did not finish still hands back what it printed
	if (output) parts.push(output);
	if (stray) parts.push(stray.trim());
	if (result.value != null) parts.push(`[returned] ${result.value}`);
	let text = parts.join('\n') || '(no output)';
	text = clip(text, MAX_RESULT);
	text += `\n(${calls} tool call${calls === 1 ? '' : 's'}, ${((Date.now() - started) / 1000).toFixed(1)} s)`;
	if (result.error) return { isError: true, content: [{ type: 'text', text: `Script error: ${result.error}\n${text}` }] };
	return { content: [{ type: 'text', text }] };
}

// one call done on the machine: given up after its own limit (a command's timeout, else 10 minutes) plus a margin; Stop or the
// script's end stops it there too
async function performThere(there, id, tool, a, t, signal) {
	const ms = (tool === 'bash' ? Math.min(600, Math.max(1, Number(a.timeout) || 120)) : 600) * 1000 + 30_000;
	const stop = () => { there('stop', { id }).catch(() => {}); };
	if (signal?.aborted) throw new Error('stopped');
	signal?.addEventListener('abort', stop, { once: true });
	try { return await there('op', { id, tool, a, t }, { timeoutMs: ms }); } finally { signal?.removeEventListener('abort', stop); }
}

function clipInput(input) {
	const out = {};
	for (const [k, val] of Object.entries(input)) out[k] = typeof val === 'string' && val.length > 4000 ? val.slice(0, 4000) + '…' : val;
	return out;
}
