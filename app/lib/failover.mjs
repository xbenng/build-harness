// ChatManager.failover (moved out of lib/chat.mjs on 2026-12-10, when it learned model caps): what happens when a chat's turn was refused
// because the login paying for it is out. Who may pay next is lib/spares.mjs (choose, the per-profile policy); this file carries the chat
// over: another spare login, the same login on another model when only the model's own weekly cap is used up (modelFallback), an API key
// only where Allow API fallback is on, else a note and a wake at the reset. `mgr` = the ChatManager.
import { randomUUID } from 'node:crypto';
import { spareName, isSpare, limitWake, family, famName, scopedKey } from './spares.mjs';
import { isRemote } from './machine.mjs'; import { noteWithTimes, fmtAt } from './local-times.mjs';

export function tasksRunning(l) { if (l.bgTasks.length) return true; if (l.tasks) for (const x of l.tasks.values()) if (x.background) return true; return false; }
// Claude Code's Monitor (a background watcher whose output lines wake the chat): a deploy does not wait for one (issue #127); the
// restart's wake-up tells the chat it stopped (lib/restart-wakes.mjs). bgTasks and tasks both carry the CLI's task_type as `type`.
export const isMonitor = (t) => /^monitor/.test(t?.type || '');
// the background tasks that are real work (not monitors), deduplicated across bgTasks and the task map: [{ id, type, description }]
export function workTasks(l) { const m = new Map(); for (const t of l?.bgTasks || []) m.set(t.id, t); for (const x of l?.tasks?.values?.() || []) if (x.background && !m.has(x.id)) m.set(x.id, x); return [...m.values()].filter((t) => !isMonitor(t)); }
export function monitors(l) { const m = new Map(); for (const t of l?.bgTasks || []) m.set(t.id, t); for (const x of l?.tasks?.values?.() || []) if (x.background && !m.has(x.id)) m.set(x.id, x); return [...m.values()].filter(isMonitor); }
export const spareLabel = (SP, l) => (isSpare(l) ? `${SP.kindOf(l) === 'api' ? 'API key' : 'spare login'} "${spareName(l)}"` : `${l} login`);
export const SPARE_KEEPS = 'same folder, conversation, memory and local tools; claude.ai connectors such as Gmail and Drive are off while on a spare';

export async function failover(mgr, v, live) {
	if (v.live !== live) return;
	if (isRemote(v.machine) && v.payKey) return machineLimit(mgr, v, live); // a machine on an account none of build's profiles uses
	const SP = mgr.spares, label = (l) => spareLabel(SP, l), model = live.model, fam = family(model);
	// only this chat's model's own cap (Fable's weekly cap) refused it: the login itself still has room for other models (2026-12-10)
	const scoped = fam && !SP.limitedUntil(live.payer) && SP.limitedUntil(scopedKey(live.payer, fam)) ? fam : null;
	(v.tried ||= new Set()).add(scoped ? scopedKey(live.payer, fam) : live.payer); if (isSpare(live.payer)) for (const k of fam ? [v.account, scopedKey(v.account, fam)] : [v.account]) await SP.recheck(k, () => mgr.usage(v.account, { fresh: true })); // own login (or its cap on this model) back early?
	await SP.recheckKeys().catch(() => false); // an API key whose spend cap was raised since
	let pick = SP.choose(v.account, v.tried, { model });
	const stay = (text, times = []) => { live.switching = false; v.tried = null; if (text) v.emit(noteWithTimes(text, [...times, [SP.limitedFor(v.account, model), 'full'], [SP.limitedFor(live.payer, model), 'full']])); return live.afterTurn(); }; // times: shown in the page's own zone (lib/local-times.mjs)
	const why = scoped ? `is out of ${famName(fam)} (its weekly cap for that model)` : { authentication_failed: 'was refused (its token or key no longer works)', billing_error: 'is out of credit', spend_cap: "is at its account's spend limit" }[SP.d.limits[live.payer]?.type] || 'hit its usage limit';
	const pol = SP.policyOf(v.account), to = scoped && pol.modelFallback && family(pol.modelFallback) !== fam ? pol.modelFallback : null;
	// a model's own cap: another subscription login (a spare login) keeps the model; failing that, the chat changes model on its own
	// login (policy modelFallback, default Opus) before any API key is considered (only with apiModel on)
	if (to && pick.kind !== 'oauth') return modelFallback(mgr, v, live, fam, to, stay);
	if (pick.none) { // nothing left: a wake hook at the reset (lib/spares.mjs limitWake)
		const woke = await limitWake(SP, mgr.wakes, v, Date.now(), model), at = (t) => fmtAt(t, 'wday');
		const keys = SP.d.spares.some((s) => s.kind === 'api'), apiOff = keys && !(scoped ? pol.apiModel : pol.apiAll);
		const what = scoped ? `${famName(fam)}'s own weekly cap on the ${v.account} login is used up (${SP.reason(v.account, model) || 'until it resets'}). Pick another model to carry on now.` : '';
		const back = woke ? ` build wakes this chat when the ${v.account} login's ${scoped ? famName(fam) + ' cap' : 'limit'} resets (${at(woke)}).` : '';
		const off = apiOff ? ` The API key is not used for ${scoped ? famName(fam) + ' in ' : ''}${v.account} chats (Settings, Spare logins: Allow API fallback).` : '';
		return stay((scoped ? what : !SP.on ? 'Switching to a spare login is turned off (Settings, Spare logins).' : SP.names().length ? `${isSpare(live.payer) ? `The ${label(live.payer)} ${why}. ` : ''}No other spare has room left.` : 'Add a spare login or an API key in Settings to carry on when a login runs out.') + off + back, [[woke, 'wday']]);
	}
	// background commands and agents would die with the process: keep it, and switch at the next message once they are done
	if (tasksRunning(live)) return stay(`Background work is still running here, so this chat stays on the ${label(live.payer)} for now. Send a message once it is done to carry on with the ${label(pick.login)}.`);
	v.switching = true;
	try {
		v.emit({ t: 'note', text: `The ${label(live.payer)} ${why}. Carrying on with the ${label(pick.login)} (${SPARE_KEEPS}${pick.kind === 'api' ? `; billed per token, because API fallback is on for ${scoped ? famName(fam) + ' in ' : ''}${v.account} chats` : ''}).` });
		await live.sleep('idle');
		await mgr.deliver(v, { id: randomUUID().slice(0, 8), hidden: true, images: [], files: [], text: `<system-reminder>Your last request was refused because the Claude login paying for this conversation hit its usage limit. The conversation now runs on another login, with the same folder, memory, history and locally configured tools (MCP servers, skills, hooks). claude.ai connectors (such as Gmail, Google Calendar, Google Drive, Slack) and claude.ai-provided skills are not available on this login; if the request needs one, say so. Carry on exactly where you left off with the user's latest request; there is no need to mention the switch otherwise.</system-reminder>` });
	} catch (e) { v.tried = null; v.emit({ t: 'error', text: `Could not carry on with a spare login: ${e.message}` }); }
	finally { v.switching = false; v.pushStatus(); mgr.drain(v); }
}

/* A chat whose model's own weekly cap is used up on its own login (2026-12-10: work's Fable cap, Dec 13): it carries on with another
   model on the SAME login (no API billing), as Claude Code itself suggests ("Switch to another model to continue"). The pick is stored
   like one from the model menu, so the chat stays on it until Ben switches back; the note says so. */
// who: the login that is out ({ login, label }); default the chat's profile
export async function modelFallback(mgr, v, live, fam, to, stay, { login = v.account, label = `${v.account} login` } = {}) {
	if (tasksRunning(live)) return stay(`Background work is still running here, so this chat stays as it is for now. ${famName(fam)}'s weekly cap is used up: pick another model, or send a message once the work is done to carry on with ${famName(family(to))}.`);
	v.switching = true;
	try {
		v.emit(noteWithTimes(`${famName(fam)}'s own weekly cap on the ${label} is used up (${mgr.spares.reason(login, live.model) || 'until it resets'}). This chat now runs on ${famName(family(to))} on the same login, not an API key. Switch back with the model menu after the reset.`, [[mgr.spares.limitedFor(login, live.model), 'full']]));
		mgr.store.upsertSession(v.id, { model: to }); v.tried = null;
		await live.sleep('idle');
		await mgr.deliver(v, { id: randomUUID().slice(0, 8), hidden: true, images: [], files: [], text: `<system-reminder>Your last request was refused because this conversation's model (${famName(fam)}) hit its own weekly usage cap on this login. The conversation now runs on ${famName(family(to))}, on the same login, with the same folder, memory, history and tools. Carry on exactly where you left off with the user's latest request; there is no need to mention the switch otherwise.</system-reminder>` });
	} catch (e) { v.tried = null; v.emit({ t: 'error', text: `Could not carry on with ${famName(family(to))}: ${e.message}` }); }
	finally { v.switching = false; v.pushStatus(); mgr.drain(v); }
}

/* A chat on another machine signed in to a Claude account that none of build's profiles uses hit its usage limit (docs/dev/remote-machines.md,
   "Usage limits and accounts"). A machine on one of the profiles' accounts is that profile's chat and goes through the failover above like
   any other. This one is tracked on its own (live.payer "account:<email>"), and build's spare logins belong to its profiles, so: another
   model on the same login when just one model's weekly cap is used up (as modelFallback does for a profile), else a note and a wake when
   the limit resets. */
export async function machineLimit(mgr, v, live) {
	const SP = mgr.spares, login = live.payer, model = live.model, fam = family(model), name = mgr.machineOf(v).label;
	const email = login.startsWith('account:') ? login.slice('account:'.length) : '';
	const who = { login, label: `Claude login${email ? ` ${email}` : ''} on ${name}` };
	const stay = (text, times = []) => { live.switching = false; v.tried = null; if (text) v.emit(noteWithTimes(text, [...times, [SP.limitedFor(login, model), 'full']])); return live.afterTurn(); };
	const scoped = fam && !SP.limitedUntil(login) && SP.limitedUntil(scopedKey(login, fam)) ? fam : null;
	const pol = SP.policyOf(v.account), to = scoped && pol.modelFallback && family(pol.modelFallback) !== fam ? pol.modelFallback : null;
	if (to) return modelFallback(mgr, v, live, fam, to, stay, who);
	const woke = await limitWake(SP, mgr.wakes, v, Date.now(), model, who), at = (t) => fmtAt(t, 'wday');
	const why = SP.reason(login, model) || 'until it resets';
	return stay(`The ${who.label} is out (${why}). That account is not one of build's profiles, so no spare login is used for it (sign ${name} in to a profile's account to share its spares).${scoped ? ' Pick another model to carry on now.' : ''}${woke ? ` build wakes this chat when it resets (${at(woke)}).` : ''}`, [[woke, 'wday']]);
}
