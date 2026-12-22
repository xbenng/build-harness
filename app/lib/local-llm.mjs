// Local model rows for the picker and the env a chat on one of them runs with (Ben, 2026-12-05, "Picker entry only").
// Config: localLlm() in lib/config.mjs (LOCAL_LLM_URL, LOCAL_LLM_MODELS, LOCAL_LLM_KEY_FILE, LOCAL_LLM_CONTEXT). Spec:
// docs/features/settings-and-prefs.md "Local model in the picker".
//
// Claude Code talks to the server as if it were the Anthropic API (ANTHROPIC_BASE_URL), with three things that matter:
// - tool search stays OFF: its results are `tool_reference` blocks only Anthropic's API expands; llama.cpp's chat template
//   refuses them (HTTP 500, tested 2026-12-05). So every tool's schema goes up front, and a local chat gets build's own MCP
//   servers only (the profile's servers cost ~50k tokens: 75k in all, 130 s before the first word, against 25k for Claude Code alone);
// - the real context window (CLAUDE_CODE_MAX_CONTEXT_TOKENS), or Claude Code never compacts;
// - Haiku/Sonnet/Opus and subagents all map to the same local model: no Anthropic login is used, so nothing is billed.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { localLlm } from './config.mjs';
import { isRemote } from './machine.mjs';

export const LOCAL = localLlm();
// tools that cannot work against a local server (WebSearch is Anthropic's server tool) or only spend its context
export const LOCAL_DISALLOWED = ['WebSearch', 'Workflow', 'DesignSync', 'ReportFindings', 'PushNotification', 'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger'];

export const LOCAL_OPTIONS = { strictMcpConfig: true, disallowedTools: LOCAL_DISALLOWED };

let key = '';
const expand = (p) => (p.startsWith('~/') ? os.homedir() + p.slice(1) : p);
// read once at boot and again whenever a local chat starts (async; the env is built synchronously from the last value)
export async function loadLocalKey(cfg = LOCAL) {
	if (!cfg.on || !cfg.keyFile) return '';
	try { key = (await readFile(expand(cfg.keyFile), 'utf8')).trim(); } catch (e) { console.error('local model key', e.message); }
	return key;
}
if (LOCAL.on) loadLocalKey().catch(() => {});

export const isLocal = (model, cfg = LOCAL) => Boolean(cfg.on && model && cfg.models.some((m) => m.id === model));
// will a chat whose stored model is `model` (null = the default) start on the local server?
export const wantsLocal = (model, cfg = LOCAL) => isLocal(model || cfg.defaultModel, cfg);

// Rows in the shape ChatManager.setModels() keeps (value, name, description, efforts…); `local: true` marks them so a refreshed
// SDK list replaces only Claude's rows and the dispatcher can leave them out of its own guess.
export const localRows = (cfg = LOCAL) => (cfg.on ? cfg.models.map((m) => ({ value: m.id, resolvedModel: m.id, name: m.name, description: `Runs on this machine's GPU: free, slower and weaker than Claude, one chat at a time; build's own tools only, ${cfg.searchUrl ? 'web search through SearXNG' : 'no web search'} (${Math.round(cfg.context / 1024)}k context)`, noEffort: true, local: true })) : []);
export const withLocal = (rows, cfg = LOCAL) => [...(rows || []).filter((r) => !r?.local), ...localRows(cfg)];

// Turn a chat's env into one that talks to the local server with `model`. Every Anthropic credential goes, so a mistake can't bill.
export function localEnv(env, model, cfg = LOCAL, k = key) {
	for (const v of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL']) delete env[v];
	Object.assign(env, {
		ANTHROPIC_BASE_URL: cfg.url,
		ANTHROPIC_AUTH_TOKEN: k || 'none', // llama-server without --api-key accepts anything; with one, a wrong key is a clear 401
		ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
		CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(cfg.context), CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(cfg.context),
		ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
	});
	return env;
}

// Live's constructor: point this chat's env at the local server. The payer is the profile itself (no spare: nothing is billed).
export function startLocal(live, env, view, cfg = LOCAL) {
	localEnv(env, live.model, cfg); live.localModel = live.model; live.payer = view.account;
	loadLocalKey(cfg).catch(() => {}); // a key changed on disk is picked up by the next local chat
	return true;
}
// A chat on a paired machine (issue #46) runs Claude, never a local model: the local server is this computer's (often 127.0.0.1, which
// the machine cannot reach), and the agent passes no API address or token to its claude on purpose. A local pick for such a chat runs on
// Claude Code's default model there, and the chat says so once per process; the picker does not offer local rows for it.
export function noLocalThere(view, model, cfg = LOCAL) {
	if (!isRemote(view?.machine) || !isLocal(model, cfg)) return model;
	view.emit?.({ t: 'note', text: `${cfg.models.find((m) => m.id === model)?.name || model} runs on this server only, so this chat on another computer uses Claude's default model instead.` });
	return null;
}
// Does a live process run on the wrong server for the chat's stored model (null = the default)? A local process runs one local
// model (its subagents are mapped to it in the env), so moving between two local models needs a fresh process too.
export function localMismatch(live, model, cfg = LOCAL) {
	if (!live) return false;
	const want = model || cfg.defaultModel || null;
	if (isRemote(live.view?.machine)) return false; // a paired machine's chat stays on Claude (noLocalThere)
	return (isLocal(want, cfg) ? want : null) !== (live.localModel || null);
}
// The model sheet picked `model` for a chat with a live process. A process can't change servers, so a pick to or from a local model
// is only stored: the next message starts a fresh process on the same transcript (ChatManager.send, localMismatch), even with more
// messages queued (those go to the new server too); only background work still running in the old process holds it back. Returns true when
// it handled the pick; false leaves it to the SDK's live setModel (Claude to Claude). Claude <-> local resumes checked 2026-12-05.
export function switchLater(mgr, v, model, cfg = LOCAL) {
	const want = model === 'default' ? null : model;
	if (!isLocal(want || cfg.defaultModel, cfg) && !v.live.local) return false;
	mgr.store.upsertSession(v.id, { model: want }); v.pushStatus();
	if (localMismatch(v.live, want, cfg)) v.emit({ t: 'note', text: `${mgr.models.find((r) => r.value === model)?.name || model} takes over with the next message (a fresh process on the same conversation, once background work running here has finished).` }, { store: false });
	return true;
}
