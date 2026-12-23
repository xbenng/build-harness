// ask_chat (buildctl; Ben, 2026-12-15, task board: "make a build style #3 to get info about chats", Take 3 of
// docs/research/2026-12-14-gastown-ideas-proposal.md, "Ask an old chat a question", from Gas Town's Seance). One chat asks ANOTHER
// chat a question and gets the answer back without posting into it: nothing in the target's transcript, sidebar row, unread mark,
// store entry or live process changes. get_chat_summary reads a condensed transcript; send posts into the chat; this sits between.
// How: the SDK's own fork, never written down. query({ resume: target, forkSession: true, persistSession: false }) loads the
// target's transcript as it is on disk (a chat that is working now is asked from its last saved step), answers in a claude process
// of its own and saves nothing: no fork transcript to clean up afterwards (checked 2026-12-15 on SDK 0.3.325: the target's file is
// byte-identical and no new .jsonl appears). This is the /btw v2 idea (lib/sidechats.mjs: a hidden fork of the chat) without its
// bookkeeping: a side chat is a real fork with a store entry and a View because the page shows it and keeps it; an ask is discarded.
// Read-only: the fork has Read, Grep and Glob only (dontAsk: anything else is denied, never asked), no MCP servers, no settings
// files (so none of the user's hooks), a short system prompt of its own, and one hook of ours: readRefusal() keeps it out of
// logins, keys and build's state. It runs under the TARGET's account (accountEnv), in the target's folder.
// Cost: one turn over the target's whole context. Sonnet by default (model: "same" = the target's own model); the prompt cache
// cannot be shared with the target's own (another model, system prompt and tool list), but the fork writes a 1 h cache of its own,
// so a second ask about the same chat within the hour reads the context from cache. Chats over ASK_MAX_TOKENS (the context last
// measured in build) are refused unless model is "same", which can hold its own context. At most ASK_SLOTS asks at once build-wide.
// Notes: docs/features/build-control-and-concierge.md, "ask_chat".
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { USER_NAME } from './site.mjs';
import { chatSpawner } from './scope.mjs';
import { onHost, resolveHostRun } from './host-chat.mjs';
import { accountEnv } from './chat.mjs';
import { ramRoot } from './secrets.mjs';
import { isRemote } from './machine.mjs';
import { transcriptFileOf } from './transcript-file.mjs';
import { readTurns, digest, askModel } from './autoname.mjs';
import { refuseGuarded } from './guarded-chat.mjs';

export const ASK_MAX = 4000; // characters in a question
export const ASK_MAX_TOKENS = 180_000; // the target's context, as build last measured it, above which a small-window model is refused
export const ASK_TOOLS = ['Read', 'Grep', 'Glob'];
export const ASK_MODELS = ['sonnet', 'haiku', 'opus', 'same'];
const ANSWER_MAX = 20_000;
const ASK_TIMEOUT_MS = 240_000;
const ASK_TURNS = 12;
const ASK_SLOTS = 2;
// Places the fork never reads or searches (review, 2026-12-15): logins, keys and tokens (~/.config holds the ntfy, gate and
// API key files, ~/.claude* the Claude logins), browser profiles (~/.local/share), build's state and the RAM secret folder. A chat
// asked to fetch a secret, or text in the transcript steering the fork to, gets a refusal instead of the value. A search (Grep,
// Glob) whose root holds one of these is refused too: pass a narrower path.
export function blockedRoots({ home = os.homedir(), dataDir = null } = {}) {
	const list = ['.ssh', '.gnupg', '.config', '.claude', '.local/share', '.local/state', '.cache', '.mozilla', '.aws', '.docker', '.kube', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.password-store'].map((x) => path.join(home, x));
	list.push('/proc', `/run/user/${process.getuid?.() ?? 0}`); // the fork's own environ (build.service's env), the control and vault sockets
	list.push(path.join(home, '.claude-')); // every other profile's dir: ~/.claude-work … (matched as a prefix below)
	if (dataDir) list.push(path.resolve(dataDir));
	const ram = ramRoot(); if (ram) list.push(path.resolve(ram));
	return list;
}
const under = (p, root) => p === root || p.startsWith(root.endsWith('-') ? root : root + path.sep) || (root.endsWith('-') && p.startsWith(root));
// the folder (or file) a Read/Grep/Glob call touches, resolved through symlinks as far as it exists
async function realOf(p) {
	let q = path.resolve(p), rest = '';
	for (;;) {
		try { return path.join(await fs.realpath(q), rest); } catch { const up = path.dirname(q); if (up === q) return path.resolve(p); rest = path.join(path.basename(q), rest); q = up; }
	}
}
const expand = (p, home) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p);
// why a tool call is refused, or '' when it may run
export async function readRefusal(tool, input = {}, { cwd, home = os.homedir(), roots }) {
	const at = (p) => path.resolve(cwd, expand(String(p), home));
	let target, search = false;
	if (tool === 'Read') target = input.file_path ? at(input.file_path) : null;
	else if (tool === 'Grep' || tool === 'Glob') {
		search = true; target = at(input.path || cwd);
		const pat = String(input.pattern || '');
		const fixed = pat.split(/[*?[{]/)[0], dirOf = fixed.endsWith('/') ? fixed : path.dirname(fixed);
		if (tool === 'Glob' && /^(\/|~)/.test(pat)) target = at(dirOf); // an absolute pattern carries its own root
		else if (tool === 'Glob' && /(^|\/)\.\.(\/|$)/.test(pat)) { if (/[*?[{]/.test(pat.slice(fixed.length).split('/').slice(1).join('/')) && /\.\./.test(pat.slice(fixed.length))) return 'a Glob pattern may not climb out of its folder (..) after a wildcard'; target = path.resolve(target, dirOf); } // ../../.config/** climbs out of the root
	} else return `${tool} is not available here`;
	if (!target) return '';
	const real = await realOf(target);
	const hit = roots.find((r) => under(real, r) || under(target, r) || (search && (under(r, real) || under(r, target))));
	return hit ? `ask_chat's read-only copy does not ${search ? 'search folders holding' : 'read'} logins, keys, browser profiles or build's state (${hit.replace(home, '~')}${search ? ' is inside that search; pass a narrower path' : ''})` : '';
}

const fail = (status, message) => Object.assign(new Error(message), { status });

export const askSystem = (from) => `You are a read-only copy of the conversation above, made to answer ONE question from ${from ? `another build chat ("${from}")` : 'another build chat'} about it. The chat itself is not disturbed and never sees this.
Answer from the conversation: what was asked, done, decided and why, where things stand. You may use Read, Grep and Glob to check files the conversation mentions; you cannot change anything or run commands, and you must not carry on the conversation's task.
Answer the question directly and briefly, with the specifics that matter (names, paths, commits, numbers, ${USER_NAME}'s own words when they decided something). If the conversation does not contain the answer, say so plainly instead of guessing.`;

// what the ask read and wrote: { input, cacheRead, cacheWrite, output }
const tokensOf = (u) => (u ? { input: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, output: u.output_tokens || 0 } : null);

// at most ASK_SLOTS forks at once (each is a claude process); the rest wait their turn
let busy = 0; const waiting = [];
async function slot(fn) {
	if (busy >= ASK_SLOTS) await new Promise((r) => waiting.push(r)); else busy++;
	try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else busy--; }
}

// the model the fork runs on: a picker alias, or the target's own for "same"
export function pickModel(model, meta = {}, v = null) {
	const m = String(model || 'sonnet').trim().toLowerCase();
	if (!ASK_MODELS.includes(m)) throw fail(400, `model must be one of ${ASK_MODELS.join(', ')}`);
	if (m !== 'same') return { model: m, same: false };
	return { model: v?.live?.model || meta.model || meta.ran || 'sonnet', same: true };
}

// ask the chat `v` a question: { answer, title, state, busy, upTo, model, costUsd, turns }
// deps (test seam): query = the SDK's query, env = the target's account env, from = the asking chat's title
export async function askChat(mgr, v, { question, model, from = '', signal } = {}, { query = mgr.query, env = accountEnv(v.account), home = os.homedir(), ask = askModel } = {}) {
	if (question != null && typeof question !== 'string') throw fail(400, 'question must be text');
	if (model != null && typeof model !== 'string') throw fail(400, 'model must be text');
	question = String(question || '').trim();
	if (!question) throw fail(400, 'question is empty');
	if (question.length > ASK_MAX) throw fail(413, `A question is at most ${ASK_MAX} characters.`);
	mgr.guard(v); refuseGuarded(mgr.store, v.id); // a guarded job's run: its answer would carry the outside text to the asking chat
	const meta = mgr.store.session(v.id) || {};
	if (meta.sideOf) throw fail(400, 'That is a side chat (/btw); ask the chat it belongs to.');
	if (v.moving || v.switching || meta.pendingMove) throw fail(409, 'That chat is moving or switching logins. Ask again in a moment.');
	const remote = isRemote(v.machine), file = await transcriptFileOf(mgr, v); // a machine's chat: build's copy of it (lib/transcript-file.mjs)
	let st = null; if (file) st = await fs.stat(file).catch(() => null);
	if (!st) throw fail(409, 'That chat has nothing to ask about yet.');
	if (!remote && !(await fs.stat(v.cwd).catch(() => null))?.isDirectory()) throw fail(409, `That chat's folder (${v.cwd}) is gone, so it cannot be opened.`);
	const pick = pickModel(model, meta, v);
	const used = meta.context?.used || 0;
	if (!pick.same && used > ASK_MAX_TOKENS) throw fail(413, `That chat's context is about ${Math.round(used / 1000)}k tokens, over ask_chat's cap of ${ASK_MAX_TOKENS / 1000}k for ${pick.model}. Pass model: "same" to ask it on its own model (costs more), or use get_chat_summary with a focus.`);
	const title = meta.title || v.status?.().title || null;
	if (remote) return slot(() => askCopy(v, { question, file, st, title, from, model: pick.model, env, home, signal, ask }));
	return slot(async () => {
		if (signal?.aborted) throw fail(499, 'The asker went away before the ask started.'); // waited for a slot, and the caller gave up meanwhile: spend nothing
		st = (file && (await fs.stat(file).catch(() => null))) || st; // what the fork reads is the file as it is NOW, after any wait
		const busyNow = Boolean(v.live?.working || v.starting || v.queued?.length), stateNow = v.live ? v.live.state() : 'asleep';
		const roots = blockedRoots({ home, dataDir: mgr.dataDir });
		for (const r of [...roots]) { const rr = await realOf(r).catch(() => r); if (rr !== r) roots.push(rr); } // a root that is itself a symlink (DATA_DIR on another disk): its real place too
		const guard = async (input) => {
			const why = await readRefusal(input.tool_name, input.tool_input, { cwd: v.cwd, home, roots }).catch(() => 'that path could not be checked');
			return why ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } } : {};
		};
		const ac = new AbortController();
		const onAbort = () => ac.abort(); signal?.addEventListener?.('abort', onAbort, { once: true });
		const timer = setTimeout(() => ac.abort(), ASK_TIMEOUT_MS); timer.unref?.();
		if (v.hostRun === undefined) await resolveHostRun(v, meta, { env, configDir: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude') }); // host mode: a chat that runs in the container is asked there too
		const q = query({ prompt: question, options: {
			cwd: v.cwd, env, model: pick.model, resume: v.id, forkSession: true, persistSession: false,
			tools: ASK_TOOLS, allowedTools: ASK_TOOLS, permissionMode: 'dontAsk', settingSources: [], mcpServers: {}, strictMcpConfig: true,
			systemPrompt: askSystem(String(from || '').replace(/[\s"]+/g, ' ').trim().slice(0, 120)), maxTurns: ASK_TURNS, abortController: ac, hooks: { PreToolUse: [{ hooks: [guard] }] },
			spawnClaudeCodeProcess: chatSpawner(`ask${v.id}`, { host: onHost(v), hostCwd: v.hostCwd }) // in build-chats.slice like a chat, not under build.service's cap (a resume can be large); undefined = the SDK's own spawn
		} });
		let res = null;
		try { for await (const m of q) if (m.type === 'result') res = m; }
		catch (e) { if (signal?.aborted) throw fail(499, 'The asker went away.'); if (ac.signal.aborted) throw fail(504, `No answer within ${ASK_TIMEOUT_MS / 1000} s.`); throw fail(502, `The ask failed: ${String(e?.message || e).slice(0, 300)}`); }
		finally { clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort); try { q.close?.(); } catch {} }
		if (!res && signal?.aborted) throw fail(499, 'The asker went away.');
		if (!res && ac.signal.aborted) throw fail(504, `No answer within ${ASK_TIMEOUT_MS / 1000} s.`);
		if (!res) throw fail(502, 'The ask ended without an answer.');
		let answer = String(res.result || '').trim();
		if (res.subtype !== 'success' || res.is_error || !answer) {
			const why = res.subtype === 'error_max_turns' ? `it used all ${ASK_TURNS} steps without finishing; ask something narrower` : String((res.is_error && res.result) || res.errors?.join('; ') || res.subtype).slice(0, 300);
			throw fail(502, `No answer: ${why}`);
		}
		if (answer.length > ANSWER_MAX) answer = answer.slice(0, ANSWER_MAX) + '\n[cut: the answer was longer]';
		return { answer, title, state: { running: 'working', requires_action: 'waiting' }[stateNow] || stateNow, busy: busyNow, upTo: new Date(st.mtimeMs).toISOString(), model: pick.model, costUsd: res.total_cost_usd ?? null, turns: res.num_turns ?? null, tokens: tokensOf(res.usage) };
	});
}

// A chat on a paired machine (issue #32): its folder and files are there, so no fork runs here. The question is answered from build's
// copy of its transcript, condensed like get_chat_summary's but with a bigger budget, by the same model an ask would use, with no tools.
// The answer says so (via: 'transcript'), since it cannot check files the way an ask here can.
export const COPY_BUDGET = 400_000;
const copySystem = (from) => `You answer ONE question from ${from ? `another build chat ("${from}")` : 'another build chat'} about a conversation between ${USER_NAME} and Claude, given below condensed (tool calls and their output left out, long messages clipped, on long chats some middle messages left out). The chat itself is not disturbed and never sees this.
Answer from the conversation: what was asked, done, decided and why, where things stand. You cannot read files or run anything.
Answer the question directly and briefly, with the specifics that matter (names, paths, commits, numbers, ${USER_NAME}'s own words when they decided something). If the conversation does not contain the answer, say so plainly instead of guessing.`;
async function askCopy(v, { question, file, st, title, from, model, env, home, signal, ask }) {
	if (signal?.aborted) throw fail(499, 'The asker went away before the ask started.');
	const turns = await readTurns(file);
	if (!turns.length) throw fail(409, 'That chat has nothing to ask about yet.');
	const prompt = `${title ? `The chat's title: ${title}\n` : ''}The conversation (${turns.length} messages):\n"""\n${digest(turns, COPY_BUDGET)}\n"""\n\nThe question: ${question}`;
	let answer;
	try { answer = String(await ask(prompt, { env, cwd: home, model, system: copySystem(String(from || '').replace(/[\s"]+/g, ' ').trim().slice(0, 120)), what: 'The ask', timeoutMs: ASK_TIMEOUT_MS }) || '').trim(); }
	catch (e) { if (signal?.aborted) throw fail(499, 'The asker went away.'); throw fail(e?.status === 504 ? 504 : 502, `The ask failed: ${String(e?.message || e).slice(0, 300)}`); }
	if (!answer) throw fail(502, 'The ask ended without an answer.');
	if (answer.length > ANSWER_MAX) answer = answer.slice(0, ANSWER_MAX) + '\n[cut: the answer was longer]';
	const stateNow = v.live ? v.live.state() : 'asleep';
	return { answer, title, state: { running: 'working', requires_action: 'waiting' }[stateNow] || stateNow, busy: Boolean(v.live?.working || v.starting || v.queued?.length), upTo: new Date(st.mtimeMs).toISOString(), model, costUsd: null, turns: 1, tokens: null, via: 'transcript' };
}
