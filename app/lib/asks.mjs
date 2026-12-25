// Question cards and secret forms of a chat, moved out of chat.mjs (Stage 7). Each function takes the ChatManager as its first
// argument; state stays on it (meta asks/secrets in the store, secretWaits, secretBusy, secretFiles), and ChatManager keeps one-line
// delegates with the same names. See the notes above ASK_POSTED in chat.mjs.
import path from 'node:path';
import { USER_NAME, cap } from './site.mjs';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { SAVED_TEXT, SAVED_FIELDS_TEXT, CANCELLED_TEXT, checkTarget, secretBody, writeSecret, isCardNumber, secretThere } from './secrets.mjs';
import { isRemote } from './machine.mjs';
import { saveVault } from './vault-secrets.mjs';
import { onNas, nasRealpath } from './nas.mjs';

const SECRET_WAIT_MS = 400; // how long a secret check waits for a NAS probe slot (nas.mjs keeps one slot for it)
export const ASKS_KEPT = 60; // answered and dismissed cards are kept for the transcript rebuild; the oldest go
export function askDeclineText(id, reason) {
	return `${cap(USER_NAME)} declined to answer your question card [${id}]${reason ? `, saying: ${reason}` : ''}. Do not ask the same questions again. Carry on without the answers if you can, choosing what seems most sensible and saying what you chose; if you cannot, say in a line what you would need and stop.`;
}
// the `resolved` event of a card that was not answered: declined (Claude was told), withdrawn by Claude, dismissed
export function askDoneEv(a) {
	if (a?.state === 'declined') return { cancelled: true, declined: true, ...(a.note ? { note: a.note } : {}) };
	if (a?.state === 'withdrawn') return { cancelled: true, withdrawn: true, ...(a.reason ? { reason: a.reason } : {}), ...(a.by ? { by: a.by } : {}) }; // by 'build': not Claude (lib/stale-cards.mjs)
	return { cancelled: true };
}
export function askAnswerText(id, questions, answers, annotations, note) {
	const said = answersText(questions, answers, annotations) || '(nothing picked)';
	return `${cap(USER_NAME)} answered your question card [${id}]: ${said}.${note ? ` About the answers as a whole: ${note}.` : ''} Read the answers (and any notes) carefully and carry on with them in mind; if they ask for changes or that you not proceed, follow what they say.`;
}
// a form with several fields (request_secret fields) carries `fields` instead of path/multiline/replace; a one-secret form is unchanged
const fieldCard = (x) => ({ label: x.label, note: x.note || '', placeholder: x.placeholder || '', ...(x.vault ? { vault: x.vault } : { path: x.path }), multiline: Boolean(x.multiline), replace: Boolean(x.replace), ...(x.replaced ? { replaced: true } : {}) });
export const secretCard = (id, f) => ({ t: 'secret', reqId: id, label: f.label, note: f.note || '', ...(Array.isArray(f.fields) ? { fields: f.fields.map(fieldCard) }
	: { ...(f.vault ? { vault: f.vault } : { path: f.path }), multiline: Boolean(f.multiline), replace: Boolean(f.replace), ...(f.passwords ? { passwords: true, site: f.site || '' } : {}) }), state: f.state, ...(f.replaced ? { replaced: true } : {}), ...(f.reason ? { reason: f.reason } : {}), ...(f.by ? { by: f.by } : {}) });
export const SECRETS_KEPT = 40; // saved and cancelled forms kept for the transcript rebuild; the oldest go
// The answers laid out the way Claude Code writes them into an AskUserQuestion tool result (2.1.274):
// `"Q"="A" notes: …` per question, joined with ", ". Used when the result is written here (an overall note).
export function answersText(questions, answers, annotations) {
	return (questions || []).map(({ question }) => {
		const a = answers?.[question], n = annotations?.[question]?.notes;
		if (!a && !n) return null;
		return `"${question}"=${a ? `"${a}"` : '(no option selected)'}${n ? ` notes: ${n}` : ''}`;
	}).filter(Boolean).join(', ');
}

// question cards that do not hold the chat (see ASK_POSTED)
export function asksOf(mgr, id) { return mgr.store.session(id)?.asks || {}; }
export function openAskIds(mgr, id) { return Object.entries(mgr.asksOf(id)).filter(([, a]) => a?.state === 'open').map(([k]) => k); }
export function openAsks(mgr, id) { let n = mgr.openSecrets(id); for (const a of Object.values(mgr.asksOf(id))) if (a?.state === 'open') n++; return n; } // secret forms count: they wait for Ben too
export function openAsk(mgr, v, id, questions) {
	const asks = { ...mgr.asksOf(v.id), [id]: { state: 'open', questions, at: Date.now() } };
	const done = Object.entries(asks).filter(([, a]) => a.state !== 'open').sort((x, y) => (x[1].at || 0) - (y[1].at || 0));
	for (const [k] of done.slice(0, Math.max(0, Object.keys(asks).length - ASKS_KEPT))) delete asks[k];
	mgr.store.upsertSession(v.id, { asks });
	mgr.pingFeed();
	mgr.notice?.(v.id, 'ask', { text: questions?.[0]?.question || questions?.[0]?.header || '', sub: 'card', questions, reqId: id, events: v.events }); // lib/notify.mjs
}
/* ----- secret forms (lib/secrets.mjs): like question cards, they do not hold the chat; meta keeps label, path and state, never the value ----- */
export function secretsOf(mgr, id) { return mgr.store.session(id)?.secrets || {}; }
export function openSecrets(mgr, id) { let n = 0; for (const f of Object.values(mgr.secretsOf(id))) if (f?.state === 'open') n++; return n; }
export function openSecret(mgr, v, id, spec) {
	const secrets = { ...mgr.secretsOf(v.id), [id]: { ...spec, state: 'open', at: Date.now() } };
	if (spec.ram && mgr.ramOpen) mgr.ramOpen.set(id, v.id);
	const done = Object.entries(secrets).filter(([, f]) => f.state !== 'open').sort((x, y) => (x[1].at || 0) - (y[1].at || 0));
	for (const [k] of done.slice(0, Math.max(0, Object.keys(secrets).length - SECRETS_KEPT))) delete secrets[k];
	mgr.store.upsertSession(v.id, { secrets });
	v.emit(secretCard(id, secrets[id]));
	v.pushStatus(); mgr.pingFeed();
	mgr.notice?.(v.id, 'ask', { text: `a secret to enter (${spec.label || 'a secret'})`, sub: 'secret' }); // lib/notify.mjs
}
// a tool call that waits for Ben (wait_s, or a subagent's call): resolves with { state, path, replaced } or null at the time limit / Stop
export function waitSecret(mgr, sid, id, ms, signal) {
	mgr.secretWaits ||= new Map();
	return new Promise((resolve) => {
		const done = (r) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); if (mgr.secretWaits.get(id) === done) mgr.secretWaits.delete(id); resolve(r); };
		const stop = () => done(null);
		const timer = setTimeout(stop, ms); timer.unref?.();
		if (signal?.aborted) return done(null);
		signal?.addEventListener('abort', stop, { once: true });
		mgr.secretWaits.set(id, done);
	});
}
// A RAM-only form (lib/secrets.mjs ramFolder): its paths are judged inside its own folder, which must still be there and in
// time (a save after it was shredded would make a folder no timer removes). An on-disk form refuses a card number.
const ramCheck = async (f) => {
	if (!f.ram) return {};
	if (Date.now() >= f.ram.expiresAt) throw Object.assign(new Error('This RAM-only form has expired and its folder is gone; nothing was written. Ask Claude for a new form.'), { status: 410 });
	const st = await fsp.lstat(f.ram.dir).catch(() => null);
	if (!st?.isDirectory()) throw Object.assign(new Error('This RAM-only form\'s folder is gone (its desktop stopped, or build restarted past its time); nothing was written. Ask Claude for a new form.'), { status: 410 });
	return { roots: [f.ram.dir] };
};
// A form posted for a chat on a paired machine is written there (secretThere); one whose chat has since moved is refused.
const farOf = (mgr, v, f) => {
	if ((f.machine || null) !== (isRemote(v.machine) ? v.machine : null)) throw Object.assign(new Error('This chat moved to another computer after the form was posted; nothing was written. Ask Claude for a new form.'), { status: 409 });
	return f.machine ? secretThere(mgr, f.machine) : null;
};
const CARD_ON_DISK = 'That looks like a payment card number, and this form would keep it in a file on disk. Nothing was saved. Cancel it and ask Claude for a RAM-only form, which keeps it in memory and deletes it after use; if it is not a card number, tell Claude so and it can post the form again allowing it.';
// Ben's value, from the page: checked again, written (lib/secrets.mjs writeSecret), then Claude is told where, never what.
// Errors carry .status and never quote the value. Answers { path, replaced }.
export async function saveSecret(mgr, v, id, value) {
	const f = mgr.secretsOf(v.id)[id];
	if (!f || f.state !== 'open') throw Object.assign(new Error('That form is no longer open.'), { status: 410 });
	if (f.vault) return saveVault(mgr, v, id, f, value); // into the vault, not a file (lib/vault-secrets.mjs)
	if (Array.isArray(f.fields)) return saveFields(mgr, v, id, f, value);
	const body = secretBody(value, { multiline: f.multiline });
	if (!f.ram && !f.cardOk && isCardNumber(body)) throw Object.assign(new Error(CARD_ON_DISK), { status: 422 });
	mgr.secretBusy ||= new Set();
	if (mgr.secretBusy.has(id)) throw Object.assign(new Error('That form is already being saved.'), { status: 409 });
	mgr.secretBusy.add(id);
	let r;
	try {
		const far = farOf(mgr, v, f);
		const t = far ? await far.check(f.path, v.cwd) : await checkTarget(f.path, { cwd: v.cwd, dataDir: mgr.dataDir, ...(await ramCheck(f)) });
		if (t.path !== f.path) throw Object.assign(new Error(`${f.path} now leads somewhere else (${t.path}); nothing was written. Ask Claude for a new form.`), { status: 409 });
		if (t.exists && !f.replace) throw Object.assign(new Error(`${f.path} appeared meanwhile; nothing was written over it.`), { status: 409 });
		r = await (far ? far.write(f.path, body, Boolean(f.replace)) : writeSecret(f.path, body, { replace: Boolean(f.replace), mkdir: !f.ram })).catch((e) => { throw f.ram && e.code === 'ENOENT' ? Object.assign(new Error('This RAM-only form\'s folder is gone; nothing was written. Ask Claude for a new form.'), { status: 410 }) : e; });
		// written: from here it counts as saved whatever else fails (cancel is refused while secretBusy holds the id)
		mgr.store.upsertSession(v.id, { secrets: { ...mgr.secretsOf(v.id), [id]: { ...(mgr.secretsOf(v.id)[id] || f), state: 'saved', ...(r.replaced ? { replaced: true } : {}), doneAt: Date.now() } } });
		mgr.markSecretFile(f.path, f.machine);
	} finally { mgr.secretBusy.delete(id); }
	console.log(`[secret] ${v.id.slice(0, 8)} form ${id.slice(-8)} saved to ${f.path}${r.replaced ? ' (replaced)' : ''}`); // where, never what
	v.emit({ t: 'resolved', reqId: id, secret: 'saved', path: f.path, ...(r.replaced ? { replaced: true } : {}) });
	const waiter = mgr.secretWaits?.get(id);
	if (waiter) waiter({ state: 'saved', path: f.path, replaced: r.replaced }); // the tool call is still waiting: it tells Claude
	else {
		try { await mgr.tellClaude(v, SAVED_TEXT(id, f.label, f.path, { replaced: r.replaced })); }
		catch (e) { console.error(`[secret] ${v.id.slice(0, 8)} saved, but Claude could not be told:`, e.message); v.emit({ t: 'note', bad: true, text: `The secret was saved to ${f.path}, but Claude could not be told (${e.message}). Send it a message saying it is saved.` }); }
	}
	v.pushStatus(); mgr.pingFeed();
	return { path: f.path, replaced: r.replaced };
}
// A form with several fields: `values` is a list, one string per field in order. Every value and every file is checked before
// anything is written; then each is written in turn, and if one fails, the files this save had just made are removed again
// (a file it replaced cannot be put back; the error says which) and the form stays open to try again. Answers { fields }.
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
async function saveFields(mgr, v, id, f, values) {
	if (!Array.isArray(values) || values.length !== f.fields.length) throw bad(`values: one per field (${f.fields.length}), in order`);
	const bodies = f.fields.map((x, i) => { try { return secretBody(values[i], { multiline: x.multiline }); } catch (e) { throw bad(`${x.label}: ${e.message}`, e.status || 400); } });
	const cardAt = f.ram || f.cardOk ? -1 : bodies.findIndex((b) => isCardNumber(b));
	if (cardAt >= 0) throw bad(`${f.fields[cardAt].label}: ${CARD_ON_DISK}`, 422);
	mgr.secretBusy ||= new Set();
	if (mgr.secretBusy.has(id)) throw bad('That form is already being saved.', 409);
	mgr.secretBusy.add(id);
	const done = [];
	try {
		const ro = await ramCheck(f), far = farOf(mgr, v, f);
		for (const x of f.fields) {
			const t = await (far ? far.check(x.path, v.cwd) : checkTarget(x.path, { cwd: v.cwd, dataDir: mgr.dataDir, ...ro })).catch((e) => { throw bad(`${x.label}: ${e.message}`, e.status || 400); });
			if (t.path !== x.path) throw bad(`${x.label}: ${x.path} now leads somewhere else (${t.path}); nothing was written. Ask Claude for a new form.`, 409);
			if (t.exists && !x.replace) throw bad(`${x.label}: ${x.path} appeared meanwhile; nothing was written.`, 409);
		}
		try {
			// each file goes on the Read-refusal list the moment it holds a value (a file rolled back below stays on it: harmless)
			for (const [i, x] of f.fields.entries()) { done.push({ ...x, replaced: (await (far ? far.write(x.path, bodies[i], Boolean(x.replace)) : writeSecret(x.path, bodies[i], { replace: Boolean(x.replace), mkdir: !f.ram })).catch((e) => { throw f.ram && e.code === 'ENOENT' ? bad('This RAM-only form\'s folder is gone; nothing was written. Ask Claude for a new form.', 410) : e; })).replaced }); mgr.markSecretFile(x.path, f.machine); }
		} catch (e) {
			for (const d of done) if (!d.replaced) await (far ? far.remove(d.path) : fsp.unlink(d.path)).catch(() => {});
			const kept = done.filter((d) => d.replaced).map((d) => d.path);
			const x = f.fields[done.length];
			throw bad(`${x.label}: ${e.status ? e.message : `could not write ${x.path} (${e.code || 'error'})`}. Nothing was saved${kept.length ? `, except that ${kept.join(', ')} already held the new value (the old one is gone)` : ''}; the form is still open.`, e.status || 500);
		}
		const fields = f.fields.map((x, i) => ({ ...x, ...(done[i].replaced ? { replaced: true } : {}) }));
		mgr.store.upsertSession(v.id, { secrets: { ...mgr.secretsOf(v.id), [id]: { ...(mgr.secretsOf(v.id)[id] || f), fields, state: 'saved', doneAt: Date.now() } } });
	} finally { mgr.secretBusy.delete(id); }
	const out = done.map((d) => ({ path: d.path, replaced: d.replaced }));
	console.log(`[secret] ${v.id.slice(0, 8)} form ${id.slice(-8)} saved ${out.length} fields to ${out.map((d) => d.path + (d.replaced ? ' (replaced)' : '')).join(', ')}`); // where, never what
	v.emit({ t: 'resolved', reqId: id, secret: 'saved', fields: out });
	const told = f.fields.map((x, i) => ({ label: x.label, path: x.path, replaced: done[i].replaced }));
	const waiter = mgr.secretWaits?.get(id);
	if (waiter) waiter({ state: 'saved', fields: told });
	else {
		try { await mgr.tellClaude(v, SAVED_FIELDS_TEXT(id, f.label, told)); }
		catch (e) { console.error(`[secret] ${v.id.slice(0, 8)} saved, but Claude could not be told:`, e.message); v.emit({ t: 'note', bad: true, text: `The secrets were saved (${out.map((d) => d.path).join(', ')}), but Claude could not be told (${e.message}). Send it a message saying they are saved.` }); }
	}
	v.pushStatus(); mgr.pingFeed();
	return { fields: out };
}
export async function cancelSecret(mgr, v, id) {
	const f = mgr.secretsOf(v.id)[id];
	if (!f || f.state !== 'open') return false;
	if (mgr.secretBusy?.has(id)) throw Object.assign(new Error('That form is being saved right now.'), { status: 409 });
	mgr.store.upsertSession(v.id, { secrets: { ...mgr.secretsOf(v.id), [id]: { ...f, state: 'cancelled', doneAt: Date.now() } } });
	v.emit({ t: 'resolved', reqId: id, secret: 'cancelled', cancelled: true });
	const waiter = mgr.secretWaits?.get(id);
	if (waiter) waiter({ state: 'cancelled' });
	else await mgr.tellClaude(v, CANCELLED_TEXT(id, f.label)).catch((e) => console.error(`[secret] ${v.id.slice(0, 8)} cancelled, but Claude could not be told:`, e.message));
	v.pushStatus(); mgr.pingFeed();
	return true;
}
// Claude withdraws a form Ben has not filled in (cancel_secret; Ben, 2026-11-30: "build agent should be able to cancel waiting
// for secret prompt"). Like cancelSecret, but Claude is not told (it asked); a tool call still waiting on the form (wait_s, a
// subagent's call) gets {state: 'withdrawn'}. False when it is not open; refused while Ben's value is being written.
export function withdrawSecret(mgr, v, id, reason = '', { by } = {}) { // by 'build': build withdrew it, not Claude (lib/stale-cards.mjs)
	const f = mgr.secretsOf(v.id)[id];
	if (!f || f.state !== 'open') return false;
	if (mgr.secretBusy?.has(id)) throw Object.assign(new Error(`${cap(USER_NAME)} is saving that form right now.`), { status: 409 });
	const why = String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
	mgr.store.upsertSession(v.id, { secrets: { ...mgr.secretsOf(v.id), [id]: { ...f, state: 'withdrawn', ...(why ? { reason: why } : {}), ...(by ? { by } : {}), doneAt: Date.now() } } });
	v.emit({ t: 'resolved', reqId: id, secret: 'withdrawn', cancelled: true, withdrawn: true, ...(why ? { reason: why } : {}), ...(by ? { by } : {}) });
	mgr.secretWaits?.get(id)?.({ state: 'withdrawn' });
	v.pushStatus(); mgr.pingFeed();
	return true;
}
// RAM-only forms whose folder is past its time or gone (timer, sweep, a desktop stop, a restart): withdrawn with a reason, so the
// card folds instead of offering a Save that can only fail; a call waiting on it returns. Open RAM forms are kept in mgr.ramOpen
// (openSecret adds them; the first run finds those from before a restart in meta, once). Run every minute by ChatManager.
export async function expireRamForms(mgr, now = Date.now()) {
	if (!mgr.ramOpen) {
		mgr.ramOpen = new Map();
		for (const [sid, m] of Object.entries(mgr.store.data.sessions || {})) for (const [id, f] of Object.entries(m?.secrets || {})) if (f?.state === 'open' && f.ram) mgr.ramOpen.set(id, sid);
	}
	for (const [id, sid] of mgr.ramOpen) {
		const f = mgr.secretsOf(sid)[id];
		if (!f || f.state !== 'open' || !f.ram) { mgr.ramOpen.delete(id); continue; }
		const gone = now >= f.ram.expiresAt || !(await fsp.lstat(f.ram.dir).catch(() => null))?.isDirectory();
		if (!gone || mgr.secretBusy?.has(id)) continue;
		const v = mgr.views.get(sid) || { id: sid, emit() {}, pushStatus() {} };
		const waiting = mgr.secretWaits?.has(id);
		try { withdrawSecret(mgr, v, id, 'RAM-only form expired (its time ran out or its desktop stopped); nothing was saved'); } catch { continue; }
		// a call waiting on it got WITHDRAWN_TEXT; otherwise a chat that is open hears it (one that is not loaded is not woken for this)
		if (!waiting && mgr.views.has(sid)) mgr.tellClaude?.(v, `The RAM-only secret form [${id}] (${f.label}) expired (its time ran out or its desktop stopped) before ${USER_NAME} saved it; its files are gone and nothing was kept. If you still need it, post a new form.`).catch(() => {});
		mgr.ramOpen.delete(id);
	}
}
// the open forms of a chat, newest first (cancel_secret with no form id takes the first); reversed before the stable sort, so of
// two posted in the same millisecond the later one is first (latestAsk's >= does the same for cards)
export function openSecretIds(mgr, id) { return Object.entries(mgr.secretsOf(id)).filter(([, f]) => f?.state === 'open').reverse().sort((x, y) => (y[1].at || 0) - (x[1].at || 0)).map(([k]) => k); }
// a file some chat saved through a secret form (the hook keeps Read off it); judged on the real path
// The list is kept apart from each chat's forms (store `secretFiles`), so it outlives forms trimmed from meta and deleted chats.
export function secretFileSet(mgr) {
	if (!mgr.secretFiles) {
		mgr.secretFiles = new Set(Array.isArray(mgr.store.data.secretFiles) ? mgr.store.data.secretFiles : []);
		for (const m of Object.values(mgr.store.data.sessions || {})) for (const f of Object.values(m?.secrets || {})) if (f?.state === 'saved') for (const x of Array.isArray(f.fields) ? f.fields : [f]) if (x?.path) mgr.secretFiles.add(secretKey(f.machine, x.path));
	}
	return mgr.secretFiles;
}
// a file on a paired machine is kept as m:<machine>:<path>, apart from this server's paths
export const secretKey = (machine, p) => (isRemote(machine) ? `m:${machine}:${p}` : p);
export function markSecretFile(mgr, p0, machine) {
	const p = secretKey(machine, p0);
	mgr.secretFileSet().add(p);
	const kept = Array.isArray(mgr.store.data.secretFiles) ? mgr.store.data.secretFiles : [];
	if (!kept.includes(p)) { mgr.store.data.secretFiles = [...kept, p].slice(-2000); mgr.store.saveSoon?.(); }
}
// Is this path (or what a symlink in it points at) a file a secret form saved? Rule (architecture review, 2026-11-25):
//  1. the lexical path is a recorded secret: deny at once, no probe;
//  2. no secret is recorded at all: allow at once;
//  3. otherwise a symlink might lead to one, so the real path is asked. A NAS path (nas.mjs onNas: /mnt, PROJECTS_DIR, home
//     symlinks into /mnt) is asked through nas.mjs, which keeps one probe slot for secret checks so list()'s cwd refreshes
//     cannot starve them; it waits up to SECRET_WAIT_MS for a slot (FIFO), then up to 2 s for the answer;
//  4. no answer (busy, stalled, timed out): deny ONLY when the lexical path could be a recorded secret (it has the basename
//     of one); any other file is allowed, since the Read of an unrelated file on a healthy system must not fail.
export async function isSecretFile(mgr, p, cwd, v) {
	if (typeof p !== 'string' || !p) return false;
	if (!mgr.secretFileSet().size) return false;
	if (isRemote(v?.machine)) return farSecret(mgr, p, cwd, v);
	const abs = path.resolve(cwd || os.homedir(), p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
	if (mgr.secretFiles.has(abs)) return true;
	const real = await mgr.secretRealpath(abs);
	if (real != null) return mgr.secretFiles.has(real);
	const base = path.basename(abs);
	for (const f of mgr.secretFiles) if (path.basename(f) === base) return true;
	return false;
}
// The same rule for a chat on a paired machine: its own recorded files only; the path is resolved there (secret.real), and when
// that takes too long or the machine is offline, a file named like one of them is refused.
const baseOf = (s) => s.split(/[\\/]/).pop();
async function farSecret(mgr, p, cwd, v) {
	const pre = `m:${v.machine}:`, mine = [...mgr.secretFiles].filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length));
	if (!mine.length) return false;
	if (mine.includes(p)) return true;
	const r = await mgr.machineOf(v).call('secret.real', { path: p, cwd }, { timeoutMs: 2000 }).catch(() => null);
	if (r && typeof r.abs === 'string') return mine.includes(r.abs) || mine.includes(r.real);
	return mine.some((f) => baseOf(f) === baseOf(p));
}
// resolves the real path, or null when it could not be learned in time (budget busy, stalled mount, or the file is missing)
export async function secretRealpath(mgr, abs) {
	const timeout = (ms) => new Promise((r) => setTimeout(() => r(null), ms).unref?.());
	if (!onNas(abs)) return Promise.race([fsp.realpath(abs).catch(() => null), timeout(2000)]); // local disk (not under a NAS root): a plain call, 2 s cap
	const r = await nasRealpath(abs, { timeoutMs: 2000, secret: true, waitMs: SECRET_WAIT_MS }); // a timed-out call keeps its slot until the mount answers
	return r.ok ? r.value : null;
}
// The newest card this chat's Claude posted that is still open (wait_for_answer / cancel_question with no card id)
export function latestAsk(mgr, id) { let best = null; for (const [k, a] of Object.entries(mgr.asksOf(id))) if (a?.state === 'open' && (!best || (a.at || 0) >= (best[1].at || 0))) best = [k, a]; return best?.[0] || null; }
// Claude waits on a card (wait_for_answer): resolves {state: answered|declined|withdrawn|dismissed, …} when he settles it,
// {state: 'open', timedOut: true} when `ms` runs out (0 or none: no limit), {state: 'stopped'} when the call is aborted
export function waitAsk(mgr, v, id, { ms = 0, signal } = {}) {
	const a = mgr.asksOf(v.id)[id];
	if (!a) return Promise.resolve({ state: 'unknown' });
	if (a.state !== 'open') return Promise.resolve({ ...a, questions: undefined });
	return new Promise((resolve) => {
		v.askWaits ||= new Map();
		const prev = v.askWaits.get(id); if (prev) prev.resolve({ state: 'stopped', replaced: true });
		let timer = null;
		const w = { live: v.live, until: ms > 0 ? Date.now() + ms : null, resolve: (r) => { if (v.askWaits.get(id) === w) v.askWaits.delete(id); clearTimeout(timer); signal?.removeEventListener('abort', onAbort); v.pushStatus(); resolve(r); } };
		const onAbort = () => w.resolve({ state: 'stopped' });
		if (ms > 0) timer = setTimeout(() => w.resolve({ state: 'open', timedOut: true }), ms);
		signal?.addEventListener('abort', onAbort, { once: true });
		v.askWaits.set(id, w);
		v.pushStatus();
	});
}
// Claude withdraws a card he has not answered yet (cancel_question); false when it is not open
export function withdrawAsk(mgr, v, id, reason = '', { by } = {}) { // by 'build': build withdrew it, not Claude (lib/stale-cards.mjs)
	const a = mgr.asksOf(v.id)[id];
	if (!a || a.state !== 'open') return false;
	const why = String(reason || '').trim().slice(0, 500);
	const done = { ...a, state: 'withdrawn', ...(why ? { reason: why } : {}), ...(by ? { by } : {}), doneAt: Date.now() };
	mgr.store.upsertSession(v.id, { asks: { ...mgr.asksOf(v.id), [id]: done } });
	v.emit({ t: 'resolved', reqId: id, ...askDoneEv(done) });
	v.askWaits?.get(id)?.resolve({ state: 'withdrawn' });
	v.pushStatus(); mgr.pingFeed();
	return true;
}
// his answers ({answers, notes, note}), {decline: true, note} (Claude is told he chose not to answer) or {dismiss: true}
// (closed, Claude is not told); false when no such card is waiting. Claude waiting on it (wait_for_answer) gets it as the
// tool's result; otherwise it goes as a hidden message.
export async function answerAsk(mgr, v, id, { answers = {}, notes = {}, note = '', dismiss = false, decline = false } = {}) {
	const a = mgr.asksOf(v.id)[id];
	if (!a || a.state !== 'open') return false;
	const overall = typeof note === 'string' ? note.trim().slice(0, 4000) : '';
	const waiter = v.askWaits?.get(id);
	const live = waiter && waiter.live === v.live && v.live ? waiter : null;
	if (dismiss || decline) {
		const done = { ...a, state: decline ? 'declined' : 'dismissed', ...(decline && overall ? { note: overall } : {}), doneAt: Date.now() };
		mgr.store.upsertSession(v.id, { asks: { ...mgr.asksOf(v.id), [id]: done } });
		v.emit({ t: 'resolved', reqId: id, ...askDoneEv(done) });
		if (live) { waiter.resolve({ state: done.state, ...(done.note ? { note: done.note } : {}) }); return true; }
		waiter?.resolve({ state: 'stopped' });
		v.pushStatus();
		if (!decline) return true;
		await mgr.tellClaude(v, askDeclineText(id, overall)); v.pushStatus();
		return true;
	}
	const annotations = {}; for (const [q, n] of Object.entries(notes || {})) if (typeof n === 'string' && n.trim()) annotations[q] = { notes: n.trim().slice(0, 4000) };
	const shown = Object.fromEntries(Object.entries(annotations).map(([q, x]) => [q, x.notes]));
	const res = { answers, ...(Object.keys(shown).length ? { notes: shown } : {}), ...(overall ? { note: overall } : {}) };
	mgr.store.upsertSession(v.id, { asks: { ...mgr.asksOf(v.id), [id]: { ...a, state: 'answered', ...res, doneAt: Date.now() } } });
	v.emit({ t: 'resolved', reqId: id, ...res });
	if (live) { waiter.resolve({ state: 'answered', text: askAnswerText(id, a.questions, answers, annotations, overall), ...res }); return true; }
	waiter?.resolve({ state: 'stopped' });
	await mgr.tellClaude(v, askAnswerText(id, a.questions, answers, annotations, overall));
	v.pushStatus();
	return true;
}
