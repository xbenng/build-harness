// Spare logins (Ben, 2026-11-18: "can we have profiles fail over, or log in to another account that still has usage limits
// remaining, while keeping access to the same tools?"; he chose "switch automatically" and "only spare logins").
//
// A chat's profile (personal, work, …) decides EVERYTHING about how its claude runs: CLAUDE_CONFIG_DIR, so settings, MCP
// servers, skills, hooks, memory and where the transcript lives. Which login PAYS for the model is a separate thing:
// Claude Code takes `CLAUDE_CODE_OAUTH_TOKEN` over the profile's stored login and keeps everything else from the config
// folder (checked 2026-11-18 on 2.1.327: a personal-config claude with the work token listed the personal MCP servers and
// was refused with the work account's 5-hour limit). So a spare login is just such a token, made once with
// `claude setup-token` (1-year, inference-only) and kept here. When a chat's own login is refused for a usage limit,
// build restarts that chat's process with a spare's token and tells Claude to carry on: same tools, folder and transcript.
//
// Personal and work never pay for each other (his choice): only spares lend. A spare covers every profile.
// API keys (Ben, 2026-11-18: "can we also add api usage as well"; "API key as last failover", "no cap"): a spare of kind 'api'
// is an Anthropic API key, passed as ANTHROPIC_API_KEY (Claude Code bills it over the stored login: authMethod api_key).
// Keys come after every login spare, whatever order they were added in; what they cost is only counted and shown.
// A spare whose token or key is refused (authentication_failed) or out of credit (billing_error) is set aside for a while
// (markBad), the same way a limited one is.
// DATA_DIR/spares.json = { on: bool, spares: [{ name, token, addedAt }], limits: { <login>: { until, type } }, seen: { <login>: { at, windows } },
// policy: { <profile>: { apiAll, apiModel, modelFallback } }, alerts: { every }, pushed: { step } }
// (0600: it holds tokens). A "login" below is a profile name (its own login) or "spare:<name>"; "<login>@<family>" is one model's
// own weekly cap on that login (scopedKey; 2026-12-10, below).
//
// Model caps vs the whole login (Ben, 2026-12-10: "why is work profile using api, we only ran out of fable not overall credits"). Claude
// Code reports a refusal's rateLimitType: five_hour and seven_day (and overage, and none) stop every model on the login, but
// seven_day_opus, seven_day_sonnet and seven_day_overage_included (Claude Code's own label for it: "Fable limit"; also
// errorCode credits_required: "Fable 5.2 requires usage credits") stop only the model that asked. Until 2026-12-10 note() marked the
// whole login for any of them, so one Fable chat's weekly cap moved every work chat, Opus and Sonnet ones too, onto the API key for
// 2.6 days. Now such a refusal is kept as "<login>@<family>" and only chats on that model are affected: they switch model on the same
// login (policy modelFallback, default Opus) or, only if Ben allows it per profile (policy apiModel), go to an API key. A whole-login
// limit goes to spare logins first and to an API key only when the profile's apiAll is on (default off, Ben 2026-12-10: "never
// silently bill API").

import { fmtAt } from './local-times.mjs';
import { spawn, execFile } from 'node:child_process';
import { writeFileSync, renameSync } from 'node:fs';
import { loadStateSync } from './store.mjs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { baseEnv } from './bootenv.mjs';
import { LIVE, PUBLIC_ORIGIN } from './config.mjs';
const SETTINGS_LINK = `${PUBLIC_ORIGIN}/#/settings`; // the push opens Settings (its own lock-screen entry: the tag is the path)
import { tmpdir } from 'node:os';
import { runnerOn, runnerSpawn, runnerExec } from './runner.mjs';

const NAME = /^[a-z][a-z0-9-]{1,23}$/;
const TOKEN = /sk-ant-oat\d+-[A-Za-z0-9_-]{20,}/;
// any Anthropic key the API takes as x-api-key: sk-ant-api03-…, and newer kinds such as sk-ant-usr-… (seen 2026-11-18, works as
// ANTHROPIC_API_KEY); not OAuth tokens (oat, the spare-login kind) or admin keys. The free /v1/models check decides the rest.
const API_KEY = /^sk-ant-(?!oat|admin)[a-z]+\d*-[A-Za-z0-9_-]{20,}$/;
const URL_RE = /https:\/\/\S+\/oauth\/authorize\?\S+/;
const FLOW_MS = 10 * 60_000;
export const spareKey = (name) => `spare:${name}`;
export const isSpare = (login) => typeof login === 'string' && login.startsWith('spare:');
export const spareName = (login) => (isSpare(login) ? login.slice(6) : null);
// model families with caps of their own; null = unknown (Claude Code's default model, a local one)
export const family = (model) => { const m = String(model || '').toLowerCase(); return ['fable', 'mythos', 'opus', 'sonnet', 'haiku'].find((f) => m.includes(f)) || null; };
export const scopedKey = (login, fam) => `${login}@${fam}`;
const ownOf = (key) => String(key).split('@')[0];
const isScoped = (key) => String(key).includes('@');
const SCOPED = { seven_day_opus: 'opus', seven_day_sonnet: 'sonnet' }; // seven_day_overage_included: the model that asked
const FAM_NAME = { fable: 'Fable', mythos: 'Mythos', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
export const famName = (f) => FAM_NAME[f] || f;
/* Which a refusal stops: a model family (only chats on that model) or null (the whole login). `model` = the model of the process that
   was refused, for the "included allowance used up" kind, which names no model in rate_limit_info (Claude Code: "Fable limit"). */
export function limitScope(info = {}, model = null) {
	if (SCOPED[info.rateLimitType]) return SCOPED[info.rateLimitType];
	// the model that asked; unknown (before the process's init, Claude Code's default): the whole login, as before, rather than a cap
	// no chat would ever be matched against (its turn would just end, with no note and no wake)
	if (info.rateLimitType === 'seven_day_overage_included' || info.errorCode === 'credits_required') return family(model);
	return null;
}
const LIMIT_NAME = { five_hour: '5-hour limit', seven_day: 'weekly limit', overage: 'usage credit limit' };

// the binary the sessions run (the SDK's bundled one), as lib/login.mjs finds it; CLAUDE_LOGIN_BIN = a stand-in for tests
function claudeBin() {
	if (process.env.CLAUDE_LOGIN_BIN) return process.env.CLAUDE_LOGIN_BIN;
	try { return path.join(path.dirname(createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`)), 'claude'); } catch { return 'claude'; }
}
// a terminal screen as text: escapes out, and Ink's box drawing
const plain = (s) => String(s).replace(/\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g, ' $1 ').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, ' ').replace(/\x1b\[[0-9;?>=]*[ -\/]*[@-~]/g, '').replace(/\x1b[()][A-Z0-9]|\x1b[=>]/g, '').replace(/[\r\x00-\x08\x0b-\x1f]/g, '');

export class Spares {
	// usage(profile) -> ChatManager.usage rows; envFor(profile) -> the env a claude of that profile runs with (accountEnv): both for
	// recheck/sweep below. alert(argv, opts) -> a push through the router (server.mjs sets it once the notifier exists; unset = none). probe: a test seam.
	// fetch: what keyRoom() asks Anthropic with (a test seam).
	constructor({ dataDir, now = () => Date.now(), usage = null, envFor = null, alert = null, probe = null, fetch: fetchImpl = globalThis.fetch }) {
		this.file = path.join(dataDir, 'spares.json'); this.now = now;
		this.usageFn = usage; this.envFor = envFor; this.pendingAlerts = []; this.alertFn = alert || ((...a) => { if (this.pendingAlerts.length < 20) this.pendingAlerts.push(a); }); this.probeFn = probe; this.fetchFn = fetchImpl; this.alerted = new Map();
		// a limited own login, and an API key at its spend cap, are rechecked every 10 minutes even with no chat sending (an idle chat, the page closed)
		if (LIVE && usage) setInterval(() => this.sweep().catch((e) => console.error('spares sweep', e)), 10 * 60_000).unref();
		const r = loadStateSync(this.file, () => ({})); this.d = r.data; this.readOnly = !r.writable; // unreadable (its tokens!): left as it is, never saved over this run
		this.d.on ??= true; this.d.spares ||= []; this.d.limits ||= {}; this.d.seen ||= {}; this.d.policy ||= {}; this.d.pushed ||= {};
		// a model's own cap kept as a whole-login limit before 2026-12-10 (work, Fable, until Dec 13): moved to the model's key
		for (const [k, l] of Object.entries(this.d.limits)) {
			const fam = !isScoped(k) && !isSpare(k) && limitScope({ rateLimitType: l?.type }, 'fable');
			if (fam) { this.d.limits[scopedKey(k, fam)] = { ...l, model: fam }; delete this.d.limits[k]; console.log(`spares: ${k} ${l.type} kept as ${famName(fam)}'s own cap, not the whole login`); }
		}
		this.flows = new Map(); // name -> SpareLogin in progress
	}
	save() { if (this.readOnly) return; const tmp = this.file + '.tmp'; writeFileSync(tmp, JSON.stringify(this.d), { mode: 0o600 }); renameSync(tmp, this.file); }

	get on() { return this.d.on !== false; }
	setOn(on) { this.d.on = Boolean(on); this.save(); }
	/* Per profile (Ben, 2026-12-10): apiAll = an API key may pay when the whole login is out (default off); apiModel = an API key may pay
	   for a chat whose model's own cap is used up (default off); modelFallback = the model such a chat switches to on the same login
	   (default 'opus'; null = stop and wake at the reset). */
	policyOf(profile) { const p = this.d.policy[profile] || {}; return { apiAll: p.apiAll === true, apiModel: p.apiModel === true, modelFallback: p.modelFallback === undefined ? 'opus' : p.modelFallback }; }
	setPolicy(profile, patch = {}) {
		if (!/^[a-z][a-z0-9_-]{0,31}$/i.test(String(profile || ''))) throw Object.assign(new Error('bad profile'), { status: 400 });
		const p = { ...this.policyOf(profile) };
		for (const k of ['apiAll', 'apiModel']) if (k in patch) { if (typeof patch[k] !== 'boolean') throw Object.assign(new Error(`${k} is true or false`), { status: 400 }); p[k] = patch[k]; }
		if ('modelFallback' in patch) { const m = patch.modelFallback; if (m !== null && !['opus', 'sonnet', 'haiku'].includes(m)) throw Object.assign(new Error('modelFallback is opus, sonnet, haiku or null'), { status: 400 }); p.modelFallback = m; }
		this.d.policy[profile] = p; this.save();
	}
	// spend pushes ( Ben, 2026-12-10: "each time it spends 10"): a push every time all API keys together have spent another `every`
	// US$ (0 = never)
	alertsOf() { const a = this.d.alerts || {}; return { every: Number.isFinite(a.every) ? a.every : 10 }; }
	setAlerts(patch = {}) {
		const a = this.alertsOf();
		if ('every' in patch) { const n = Number(patch.every); if (!(n >= 0) || n > 100_000) throw Object.assign(new Error('every is a dollar amount'), { status: 400 }); a.every = n; }
		this.d.alerts = a; this.d.pushed.step = a.every > 0 ? Math.floor(this.keySpend().total / a.every) : undefined; this.save(); // counted afresh from now
	}
	// every API key's spend together: today, this month (counted from 2026-12-10) and in all
	keySpend(day = new Date(this.now()).toLocaleDateString('en-CA')) {
		const r = { today: 0, thisMonth: 0, total: 0 };
		for (const k of this.d.spares.filter((x) => x.kind === 'api')) { const sp = this.d.seen[spareKey(k.name)]?.spent; if (!sp) continue; r.total += sp.total || 0; if (sp.day === day) r.today += sp.today || 0; if (sp.month === day.slice(0, 7)) r.thisMonth += sp.thisMonth || 0; }
		return r;
	}
	names() { return this.d.spares.map((s) => s.name); }
	token(name) { return this.d.spares.find((s) => s.name === name)?.token || null; }
	add(name, token, kind = 'oauth') {
		if (!NAME.test(name)) throw Object.assign(new Error('Use 2-24 letters, digits or dashes, starting with a letter.'), { status: 400 });
		if (kind === 'api' ? !API_KEY.test(token) : !TOKEN.test(token)) throw Object.assign(new Error(kind === 'api' ? 'That is not an Anthropic API key (sk-ant-…; not an sk-ant-oat login token or an admin key).' : 'That is not a Claude Code token.'), { status: 400 });
		this.d.spares = this.d.spares.filter((s) => s.name !== name).concat({ name, token, kind, addedAt: this.now() });
		delete this.d.limits[spareKey(name)]; this.save();
	}
	kindOf(login) { const n = spareName(login); return n ? this.d.spares.find((s) => s.name === n)?.kind || 'oauth' : null; }
	// login spares first, then API keys (they cost money per token): each group in the order added
	ordered() { return [...this.d.spares.filter((s) => s.kind !== 'api'), ...this.d.spares.filter((s) => s.kind === 'api')]; }
	// a spare that was refused or is out of credit: not chosen again for a while
	markBad(login, ms, why) {
		if (!isSpare(login)) return; this.d.limits[login] = { until: this.now() + ms, type: why }; this.save();
		if (why === 'rate_limit') return; // an API key's own short 429: not worth a push
		const what = { authentication_failed: 'was refused (its token or key no longer works)', billing_error: 'is out of credit', spend_cap: "is at its account's spend limit" }[why] || 'was refused';
		this.alert(`bad:${login}:${why}`, `The ${this.label(login)} ${what}. build will not use it until ${when(this.now() + ms)}.`);
	}
	label(login) { return isSpare(login) ? `${this.kindOf(login) === 'api' ? 'API key' : 'spare login'} "${spareName(login)}"` : `${login} login`; }
	// server.mjs: the router exists now; alerts raised while build was booting (the spend counter already moved) go out first
	attach(fn) { this.alertFn = fn; for (const a of this.pendingAlerts.splice(0)) try { fn(...a); } catch (e) { console.error('spares alert', e); } }
	// a push to Ben's phone, at most once per key every 6 hours (choose() runs often)
	alert(key, text) {
		const at = this.alerted.get(key) || 0; if (this.now() - at < 6 * 3600_000) return;
		this.alerted.set(key, this.now());
		try { this.alertFn(['-t', 'build: Claude logins', '--click', SETTINGS_LINK, text], { why: 'spares' }); } catch (e) { console.error('spares alert', e); }
	}
	// what an API key has cost (the result's total_cost_usd), per local day and in total; with a store, the chat `id`'s share too
	// (meta apiSpent, all told: the $ on its row and header in API usage mode, js/apicost.js; Ben, 2026-12-01)
	spend(login, usd, store = null, id = null) {
		if (!(usd > 0) || this.kindOf(login) !== 'api') return;
		if (store && id) store.upsertSession(id, { apiSpent: (store.session(id)?.apiSpent || 0) + usd });
		const day = new Date(this.now()).toLocaleDateString('en-CA'), month = day.slice(0, 7);
		const s = (this.d.seen[login] ||= { at: this.now(), windows: {} });
		const sp = (s.spent ||= { total: 0, day, today: 0 });
		if (sp.day !== day) { sp.day = day; sp.today = 0; }
		if (sp.month !== month) { sp.thisMonth = sp.month === undefined && sp.day === day ? sp.today : 0; sp.month = month; } // counted from 2026-12-10 (before: total and today only)
		sp.total += usd; sp.today += usd; sp.thisMonth += usd;
		this.spendAlert(day, usd); this.save();
	}
	// one push each time the keys' spend in all crosses another multiple of `every` (pushed.step = the last multiple told; remembered across
	// restarts; the first spend after this was built starts counting from what was spent before it, not a push for every $10 since November)
	spendAlert(day, usd) {
		const { every } = this.alertsOf(); if (!(every > 0)) return;
		const s = this.keySpend(day), step = Math.floor(s.total / every), $ = (v) => '$' + v.toFixed(2);
		if (!Number.isFinite(this.d.pushed.step)) this.d.pushed.step = Math.floor((s.total - usd) / every);
		if (step <= this.d.pushed.step) return;
		this.d.pushed.step = step;
		try { this.alertFn(['-t', 'build: API spend', '--click', SETTINGS_LINK, `API keys have spent another ${$(every)}: ${$(s.today)} today, ${$(s.thisMonth)} this month, ${$(s.total)} in all. Settings, Spare logins says which profiles may use them.`], { why: 'spares' }); } catch (e) { console.error('spares alert', e); }
	}
	// "API usage mode" (Ben, 2026-12-01: "show the $ value of usage for each chat, as well as the total usage in the sidebar"):
	// some profile's own login is at its limit and an API key, not a spare login, would pay its next process. null with no key.
	// `today`/`total` sum every key's spend (spend()); `mode` = which of `accounts` an API key pays for now.
	apiInfo(accounts = []) {
		const keys = this.d.spares.filter((s) => s.kind === 'api'); if (!keys.length) return null;
		const day = new Date(this.now()).toLocaleDateString('en-CA'); let today = 0, total = 0;
		for (const s of keys) { const sp = this.d.seen[spareKey(s.name)]?.spent; if (!sp) continue; total += sp.total || 0; if (sp.day === day) today += sp.today || 0; }
		const mode = accounts.filter((a) => this.choose(a, undefined, { quiet: true }).kind === 'api');
		return { mode, today, total };
	}
	remove(name) { const n = this.d.spares.length; this.d.spares = this.d.spares.filter((s) => s.name !== name); delete this.d.limits[spareKey(name)]; delete this.d.seen[spareKey(name)]; this.save(); return this.d.spares.length < n; }

	// one rate_limit_event (every API call carries one): a refusal marks the login until its window resets, anything else clears it
	// `model`: the model of the process the event came from, for a cap of that model's own (limitScope). A refusal with no reset time
	// waits retryAfter seconds when the event names one (a plain 429), else 15 minutes.
	note(login, info = {}, model = null) {
		if (!login) return;
		const fam = info.status === 'rejected' ? limitScope(info, model) : null, key = fam ? scopedKey(login, fam) : login;
		const was = this.d.limits[key];
		if (info.status === 'rejected') {
			const until = Number(info.resetsAt) > 0 ? Number(info.resetsAt) * 1000 : this.now() + (Number(info.retryAfter) > 0 ? Number(info.retryAfter) * 1000 : 15 * 60_000);
			if (was?.until === until && was?.type === info.rateLimitType) return;
			this.d.limits[key] = { until, type: info.rateLimitType || null, at: this.now(), ...(fam ? { model: fam } : {}) }; // at: when it was refused (recheck leaves a fresh one alone)
		} else if (info.status) {
			// allowed: the call went through, so the whole login has room; a model's own cap goes only when the event shows its window under
			// 100% (a Sonnet subagent's call in a Fable chat says nothing about Fable)
			let changed = false;
			if (this.d.limits[login]) { delete this.d.limits[login]; changed = true; }
			for (const [k, l] of Object.entries(this.d.limits)) {
				if (!isScoped(k) || ownOf(k) !== login) continue;
				const w = info.unifiedWindows?.[l.type]; if (typeof w?.utilization === 'number' && w.utilization < 1) { delete this.d.limits[k]; changed = true; }
			}
			if (!changed) { this.seen(login, info); return; }
		} else return;
		this.seen(login, info, false); this.save(); this.onLimit?.(login); // the profile's usage bar shows it at once (lib/usage-live.mjs)
	}
	// the limit records in force for an own login and its models' own caps ([{ type, until, model? }]): the usage bars show them (lib/usage-live.mjs)
	limitsOf(login) { return Object.keys(this.d.limits).filter((k) => k === login || (isScoped(k) && ownOf(k) === login)).filter((k) => this.limitedUntil(k)).map((k) => ({ type: this.d.limits[k].type || null, until: this.d.limits[k].until, ...(this.d.limits[k].model ? { model: this.d.limits[k].model } : {}) })); }
	// is `login` out for a chat on `model`: the whole login, or that model's own cap -> until (ms) or 0
	limitedFor(login, model) { const f = family(model); return this.limitedUntil(login) || (f ? this.limitedUntil(scopedKey(login, f)) : 0); }
	// why `own` is not paying for a chat on `model`, in words ("Fable weekly cap until Sun, Dec 13, 6:00 AM"); '' when it is not out
	reason(own, model = null) {
		const f = family(model), k = this.limitedUntil(own) ? own : f && this.limitedUntil(scopedKey(own, f)) ? scopedKey(own, f) : null;
		if (!k) return '';
		const l = this.d.limits[k], name = l.model ? `${famName(l.model)} weekly cap` : LIMIT_NAME[l.type] || 'usage limit';
		return `${name} until ${when(l.until)}`;
	}
	// how full each window was the last time this login was used (spares have no usage query: their token is inference-only)
	seen(login, info, save = true) {
		const w = info.unifiedWindows; if (!w || typeof w !== 'object') return;
		const windows = {}; for (const [k, x] of Object.entries(w)) if (typeof x?.utilization === 'number') windows[k] = { percent: Math.round(x.utilization * 100), resetsAt: Number(x.resetsAt) * 1000 || null };
		const prev = this.d.seen[login]; this.d.seen[login] = { at: this.now(), windows };
		if (save && (!prev || this.now() - prev.at > 60_000)) this.save();
	}
	/* A profile's own login marked limited is only cleared by a rate_limit_event from a process it pays for, and while it is
	   marked nothing runs on it: so a limit reset early (2026-12-01: personal marked 100% of the week until Dec 2 while its plan
	   showed 0%) was never noticed and chats stayed on a spare, here an API key that then hit its own spend cap. ChatManager
	   calls this before a message is sent and before failing over from a spare. `usage` = ChatManager.usage for that profile
	   (plan usage, no tokens); asked at most every 5 minutes per login. The record goes when the window it names has room. */
	async recheck(login, usage) {
		if (!this.limitedUntil(login)) return false;
		// refused less than 5 minutes ago: plan usage can lag the refusal (2026-12-04: work refused at 02:01:15 with its 5-hour window at
		// 100%, "cleared early" 30 s later from a usage answer that still showed room, so its stalled chats had no reset time to wait for)
		if (this.now() - (this.d.limits[login]?.at || 0) < 5 * 60_000) return false;
		this.checkedAt ||= {};
		if (this.now() - (this.checkedAt[login] || 0) < 5 * 60_000) return false;
		this.checkedAt[login] = this.now();
		usage ||= this.usageFn && (() => this.usageFn(ownOf(login))); // "work@fable" is asked about as work
		const rows = (usage && (await Promise.resolve().then(usage).catch(() => null))?.rows) || [];
		// plan usage unreadable (the SDK call is experimental and may change): ask the login itself with a one-word haiku turn,
		// whose rate_limit_event note() reads like any other (allowed clears the record). Both failing: tell Ben once.
		if (!rows.length) {
			if (isScoped(login)) return false; // the probe asks haiku, which says nothing about another model's cap
			const ok = await this.probe(login).catch(() => null);
			if (ok == null) this.alert(`blind:${login}`, `build cannot check whether the ${login} login's usage limit is still on (plan usage and a test call both failed). Chats stay on spares until ${when(this.limitedUntil(login))}.`);
			else if (!this.d.limits[login]) console.log(`spares: ${login} limit cleared early by a test call`);
			return ok === true && !this.d.limits[login];
		}
		const type = this.d.limits[login]?.type, fam = this.d.limits[login]?.model;
		const label = { five_hour: 'Current session', seven_day: 'Current week (all models)' }[type];
		// a model's own cap: its row ("Current week (Fable)", from the plan's model_scoped list); none shown -> wait for the reset
		const look = fam ? rows.filter((r) => r.label.startsWith('Current week (') && r.label.toLowerCase().includes(fam)) : label ? rows.filter((r) => r.label === label) : rows;
		if (!look.length || look.some((r) => r.percent >= 100) || !this.d.limits[login]) return false;
		delete this.d.limits[login]; this.save(); this.onLimit?.(login);
		console.log(`spares: ${login} limit (${type || '?'}) cleared early, plan usage shows room`);
		return true;
	}
	// every limited own login (not spares: they have no usage query), rechecked; the live service runs this every 10 minutes
	async sweep() { for (const k of Object.keys(this.d.limits)) if (!isSpare(k)) await this.recheck(k); await this.recheckKeys(); }
	/* An API key set aside for its org's spend cap (refusalOf: until the date Anthropic names, up to a month away) comes back as soon
	   as the cap is raised in Console (2026-12-04: the key sat out a whole month because nothing looked again; Ben then raised the
	   limit). keyRoom() asks the free count_tokens endpoint, which answers with the same cap error. At most every 10 minutes per key;
	   the 10-minute sweep and failover() call this. -> true when some key came back. */
	async recheckKeys() {
		this.keyCheckedAt ||= {};
		const due = this.d.spares.filter((s) => { const k = spareKey(s.name); return s.kind === 'api' && this.d.limits[k]?.type === 'spend_cap' && this.limitedUntil(k) && this.now() - (this.keyCheckedAt[k] || 0) >= 10 * 60_000; });
		for (const s of due) this.keyCheckedAt[spareKey(s.name)] = this.now();
		const room = await Promise.all(due.map((s) => keyRoom(s.token, this.fetchFn))); // side by side: failover waits on this
		let back = false;
		due.forEach((s, i) => {
			const k = spareKey(s.name); if (room[i] !== true || this.d.limits[k]?.type !== 'spend_cap') return;
			delete this.d.limits[k]; back = true;
			console.log(`spares: ${k} spend cap lifted (count_tokens answers), back in the failover order`);
		});
		if (back) this.save();
		return back;
	}
	// when `login`'s full windows reset, from the last rate_limit_event (seen): the reset time a chat refused on it can wait for when the
	// limit record itself is gone or unknown. 0 if none is known.
	resetOf(login, model = null) {
		const until = this.limitedFor(login, model); if (until) return until;
		const full = Object.values(this.d.seen[login]?.windows || {}).filter((w) => w.percent >= 100 && w.resetsAt > this.now());
		return full.length ? Math.max(...full.map((w) => w.resetsAt)) : 0;
	}
	// one tiny turn on `login`'s own credentials -> true (allowed), false (still refused), null (could not tell)
	async probe(login) {
		if (this.probeFn) { const info = await this.probeFn(login); if (info) this.note(login, info); return info?.status ? info.status !== 'rejected' : null; }
		if (!this.envFor) return null;
		const env = { ...this.envFor(login) }; delete env.CLAUDE_CODE_OAUTH_TOKEN; delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN;
		const out = await new Promise((resolve) => execFile(claudeBin(), ['-p', 'Reply with: ok', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--no-session-persistence', '--max-turns', '1'],
			{ cwd: tmpdir(), env, timeout: 90_000, maxBuffer: 4 << 20 }, (_e, stdout) => resolve(String(stdout || ''))));
		let info = null;
		for (const line of out.split('\n')) { try { const m = JSON.parse(line); if (m.type === 'rate_limit_event') info = m.rate_limit_info; } catch {} }
		if (!info?.status) return null;
		this.note(login, info); return info.status !== 'rejected';
	}
	limitedUntil(login) { const l = this.d.limits[login]; if (!l) return 0; if (l.until <= this.now()) { delete this.d.limits[login]; return 0; } return l.until; }

	// Who pays for a process starting now for a chat of profile `own` on `model`. `tried`: logins (or "<login>@<family>") already refused
	// during this turn. { login: own } when neither the login nor the model's own cap on it is known to be out; else the first spare
	// login with room; then an API key, only when the profile's policy lets one pay for this kind of limit (apiAll / apiModel); else
	// { login: own, none: true, scoped } (it will be refused and say so; scoped = the family when only that model's cap is in the way).
	choose(own, tried = new Set(), { model = null, quiet = false } = {}) {
		const f = family(model);
		const out = (login) => tried.has(login) || this.limitedUntil(login) || (f && (tried.has(scopedKey(login, f)) || this.limitedUntil(scopedKey(login, f))));
		if (!out(own)) return { login: own };
		const scoped = !tried.has(own) && !this.limitedUntil(own) ? f : null, pol = this.policyOf(own), apiOk = scoped ? pol.apiModel : pol.apiAll;
		if (this.on) for (const s of this.ordered()) {
			const k = spareKey(s.name); if (out(k)) continue;
			if (s.kind === 'api') { if (!apiOk) continue; if (!quiet) this.alert(`api:${own}:${scoped || 'all'}`, `The ${own} login is out (${this.reason(own, model) || 'usage limit'}), so its ${scoped ? famName(scoped) + ' ' : ''}chats now run on the API key "${s.name}", billed per token.`); }
			return { login: k, token: s.token, kind: s.kind || 'oauth' };
		}
		const keys = this.d.spares.some((s) => s.kind === 'api');
		if (!quiet && !scoped && this.on && this.d.spares.length && this.limitedUntil(own)) this.alert(`none:${own}`, `The ${own} login is at its usage limit and no spare login${apiOk ? ' or API key' : ''} has room${keys && !apiOk ? ` (API fallback is off for ${own})` : ''}, so its chats cannot run until ${when(this.limitedUntil(own))}.`);
		return scoped ? { login: own, none: true, scoped } : { login: own, none: true };
	}

	view(profiles = Object.keys(this.d.policy)) {
		const lim = (k) => { const u = this.limitedUntil(k); return u ? { until: u, type: this.d.limits[k]?.type || null, ...(this.d.limits[k]?.model ? { model: this.d.limits[k].model } : {}) } : null; };
		const spentNow = (k) => { const sp = this.d.seen[k]?.spent; if (!sp) return null; return { total: sp.total, today: sp.day === new Date(this.now()).toLocaleDateString('en-CA') ? sp.today : 0 }; };
		return { on: this.on, spares: this.ordered().map((s) => ({ name: s.name, kind: s.kind || 'oauth', spent: s.kind === 'api' ? spentNow(spareKey(s.name)) : undefined, addedAt: s.addedAt, limited: lim(spareKey(s.name)), seen: this.d.seen[spareKey(s.name)] || null, pending: this.flows.get(s.name)?.url || null })),
			limits: Object.fromEntries(Object.keys(this.d.limits).map((k) => [k, lim(k)]).filter(([, v]) => v)),
			policy: Object.fromEntries(profiles.map((p) => [p, this.policyOf(p)])), alerts: this.alertsOf() };
	}

	// adding one: `claude setup-token` through a pseudo-terminal (it is an Ink screen and will not run on pipes)
	login(name) { let f = this.flows.get(name); if (!f) { f = new SpareLogin({ onDone: () => this.flows.delete(name) }); this.flows.set(name, f); } return f; }
	async start(name) {
		if (!NAME.test(name)) throw Object.assign(new Error('Use 2-24 letters, digits or dashes, starting with a letter.'), { status: 400 });
		return this.login(name).start();
	}
	async finish(name, code) {
		const f = this.flows.get(name);
		if (!f) throw Object.assign(new Error('That sign-in is no longer open. Start again.'), { status: 410, restart: true });
		const token = await f.finish(code);
		this.add(name, token);
		return { name };
	}
	cancel(name) { this.flows.get(name)?.cancel(); this.flows.delete(name); }
}

export class SpareLogin {
	constructor({ bin = claudeBin(), onDone } = {}) { this.bin = bin; this.onDone = onDone; this.flow = null; }
	get url() { return this.flow?.url || null; }
	start() {
		this.stop(); // a second start under the same name replaces the attempt; the Spares entry stays
		// util-linux `script` gives it a terminal; a wide one, so the link and the token are each one line
		const cmd = `stty cols 3000 rows 60 2>/dev/null; exec ${JSON.stringify(this.bin)} setup-token`;
		const env = { ...baseEnv(), CLAUDE_CODE_OAUTH_TOKEN: '', TERM: 'xterm-256color', COLUMNS: '3000' };
		// host mode: the runner gives the host's claude that terminal itself
		const child = runnerOn() ? runnerSpawn(['setup-token'], { env, pty: { cols: 3000, rows: 60 } }) : spawn('script', ['-qfec', cmd, '/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'], env });
		const flow = (this.flow = { child, url: null, raw: '', out: '', sent: false });
		flow.done = new Promise((resolve) => { child.on('error', () => resolve(-1)); child.on('close', (c) => resolve(c ?? -1)); });
		flow.done.then(() => { clearTimeout(flow.timer); if (this.flow === flow) { this.flow = null; this.onDone?.(); } });
		flow.timer = setTimeout(() => child.kill(), FLOW_MS);
		child.stdin.on('error', () => {});
		const read = (d) => { flow.raw = (flow.raw + d).slice(-40_000); flow.out = plain(flow.raw); };
		child.stderr.on('data', read);
		return new Promise((resolve, reject) => {
			const giveUp = setTimeout(() => { child.kill(); reject(new Error('Claude Code did not print a sign-in link.')); }, 25_000);
			child.stdout.on('data', (d) => {
				read(d);
				const hit = !flow.url && URL_RE.exec(flow.out);
				if (hit && flow.out.length > hit.index + hit[0].length) { flow.url = hit[0]; clearTimeout(giveUp); resolve({ url: flow.url }); }
			});
			flow.done.then(() => { clearTimeout(giveUp); if (!flow.url) reject(new Error(lastLine(flow.out) || 'Claude Code could not start a sign-in.')); });
		});
	}
	// the code the sign-in page shows; resolves with the token setup-token prints
	async finish(code) {
		const flow = this.flow;
		code = String(code || '').replace(/\s+/g, '');
		if (!code) throw Object.assign(new Error('Paste the code from the sign-in page.'), { status: 400 });
		if (!flow?.url || flow.sent) throw Object.assign(new Error('That sign-in link is no longer good. Start again.'), { status: 410, restart: true });
		flow.sent = true; const from = flow.out.length;
		flow.child.stdin.write(code); setTimeout(() => flow.child.stdin.write('\r'), 150);
		let tick, cap;
		const token = await new Promise((resolve) => {
			tick = setInterval(() => { const m = TOKEN.exec(flow.out.slice(from)); if (m) resolve(m[0]); }, 100);
			flow.done.then(() => setTimeout(() => resolve(TOKEN.exec(flow.out.slice(from))?.[0] || null), 100));
			cap = setTimeout(() => resolve(null), 60_000);
		}).finally(() => { clearInterval(tick); clearTimeout(cap); });
		const why = lastLine(flow.out.slice(from));
		this.cancel();
		if (!token) throw Object.assign(new Error(/invalid|expired|failed|error|accepted/i.test(why) ? `Sign-in failed: ${why.slice(0, 200)}` : 'Claude did not hand out a token. Start again with a new link.'), { status: 400, restart: true });
		return token;
	}
	stop() { const f = this.flow; if (!f) return; this.flow = null; clearTimeout(f.timer); try { f.child.kill(); } catch {} }
	cancel() { this.stop(); this.onDone?.(); }
}

// Is an API key good? GET /v1/models costs nothing. 401/403 = refused; anything else (network, 5xx) is not held against it.
export async function checkApiKey(key, fetchImpl = fetch) {
	try {
		const r = await fetchImpl('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10_000) });
		if (r.status === 401 || r.status === 403) return { ok: false, why: 'Anthropic refused that key.' };
		return { ok: true, checked: r.ok };
	} catch { return { ok: true, checked: false }; }
}

/* A turn refused for a usage limit with nothing left to fail over to (Ben, 2026-12-04: "make sure every work chat stalled on the
   usage limit is woken automatically when the session or weekly limit resets, using the wake mechanism"): ChatManager.failover sets a
   wake hook (lib/wakes.mjs, by 'limit') a minute after the chat's own login resets, which tells it to carry on. One per chat: a newer
   one replaces it. -> when it fires (ms), or 0 (no reset time known, no wakes, or the hook was refused). */
// who: the login that is out and how to name it; default the chat's profile (a remote chat passes its machine's: lib/failover.mjs machineLimit)
export async function limitWake(spares, wakes, v, now = Date.now(), model = null, { login = v.account, label = `${v.account} login` } = {}) {
	const until = spares.resetOf(login, model);
	if (!wakes || !until) return 0;
	const f = family(model), what = f && !spares.limitedUntil(login) && spares.limitedUntil(scopedKey(login, f)) ? `${famName(f)} weekly cap` : 'usage limit';
	for (const w of wakes.waiting(v.id)) if (w.by === 'limit') try { wakes.cancel(v.id, w.id); } catch {}
	const at = Math.min(until + 60_000, now + 7 * 86400_000 - 60_000);
	try {
		await wakes.create(v.id, { at, message: `The ${label}'s ${what} has reset (this chat stopped on it with no spare login or API key left to carry on). Carry on exactly where you left off with the latest request.` }, { by: 'limit' });
		return at;
	} catch (e) { console.error('[spares] limit wake', e.message); return 0; }
}

// a turn that ended normally: its chat is running again, so a limit wake set for it would only start an unwanted turn later
export function dropLimitWakes(wakes, chatId) { if (wakes) for (const w of wakes.waiting(chatId)) if (w.by === 'limit') try { wakes.cancel(chatId, w.id); } catch {} }

// Has an API key room to spend? POST /v1/messages/count_tokens is free and, checked 2026-12-04, refuses with the org's spend-cap
// error ("You have reached your specified API usage limits", 400) like a real call. -> true (200), false (that error), null (anything else).
export async function keyRoom(key, fetchImpl = fetch) {
	try {
		const r = await fetchImpl('https://api.anthropic.com/v1/messages/count_tokens', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'claude-haiku-4-5', messages: [{ role: 'user', content: 'ok' }] }), signal: AbortSignal.timeout(10_000) });
		if (r.ok) return true;
		const text = await r.text().catch(() => '');
		return apiCapUntil(text) ? false : null;
	} catch { return null; }
}

// Does a token work? `claude auth status` with it (no model call). Not used for the switch itself.
export function checkToken(token, bin = claudeBin()) {
	if (runnerOn()) return runnerExec(['auth', 'status'], { timeout: 15_000, env: { ...baseEnv(), CLAUDE_CODE_OAUTH_TOKEN: token } }).then((r) => { let s = null; try { s = JSON.parse(r.stdout); } catch {} return Boolean(s?.loggedIn); });
	return new Promise((resolve) => execFile(bin, ['auth', 'status'], { timeout: 15_000, env: { ...baseEnv(), CLAUDE_CODE_OAUTH_TOKEN: token } }, (err, stdout) => { let s = null; try { s = JSON.parse(stdout); } catch {} resolve(Boolean(s?.loggedIn)); }));
}

// A 429's wait, from the error text Claude Code shows after its own retries ("retry-after: 30", "retry after 30 seconds", "try again in
// 2 minutes") -> ms, or 0 when it names none
export function retryAfterOf(m) {
	const s = (m?.message?.content || []).map((b) => b?.text || '').join(' ');
	const x = /retry[- ]after[:\s]+(\d+)\s*(s|sec|seconds?|m|min|minutes?)?\b/i.exec(s) || /try again in (\d+)\s*(s|sec|seconds?|m|min|minutes?)\b/i.exec(s);
	if (!x) return 0;
	return Number(x[1]) * (/^m/i.test(x[2] || '') ? 60_000 : 1000);
}

// Why an assistant message refuses a spare, for markBad: { why, ms } or null. A bad token or key (authentication_failed: 6 h),
// no credit (billing_error: 1 h), or an API key past its org's spend cap (below: until the date it names).
export function refusalOf(m, now = Date.now()) {
	if (m.error === 'authentication_failed') return { why: m.error, ms: 6 * 3600_000 };
	if (m.error === 'billing_error') return { why: m.error, ms: 3600_000 };
	const until = apiCapUntil((m.message?.content || []).map((b) => b?.text || '').join(' '), now);
	return until ? { why: 'spend_cap', ms: Math.max(60_000, until - now) } : null;
}

// An API key's org spend cap (Console → Limits), seen 2026-12-01 on 2.1.325: the assistant message has error 'unknown',
// apiErrorStatus 400, and the text "API Error: 400 You have reached your specified API usage limits. You will regain access on
// 2027-01-01 at 00:00 UTC." Returns when access comes back (ms; an hour from now if the date is missing), or 0 if not this error.
export function apiCapUntil(text, now = Date.now()) {
	const s = String(text || '');
	if (!/reached your specified API usage limits/i.test(s)) return 0;
	const m = /regain access on (\d{4}-\d{2}-\d{2})(?: at (\d{2}:\d{2}))?/i.exec(s);
	const t = m ? Date.parse(`${m[1]}T${m[2] || '00:00'}:00Z`) : NaN;
	return t > now ? t : now + 3600_000;
}

const when = (t) => (t ? fmtAt(t, 'full') : 'it resets'); // lib/local-times.mjs: a page shows it in its own zone
const lastLine = (s) => String(s || '').split('\n').map((l) => l.replace(/[│╭╮╰╯─]/g, '').trim()).filter(Boolean).pop() || '';
