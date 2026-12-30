// The /api/sessions routes (architecture review, stage 3 part 3): the list, create and everything on one session. Moved out of
// server.mjs's route chain with the handler bodies unchanged; what is new is the table, the shared prelude (the chat.view lookup and its
// 404) and the control-socket ban on respond and secret as a row flag (it runs before the lookup, as the chain's first line did).
import { start as startTask, close as closeTask, told } from '../lib/sidetasks.mjs';
import { gzipSync } from 'node:zlib';
import { promises as fs } from 'node:fs';
import { MIME, HttpError, json, body, sse } from '../lib/http.mjs';
import { whoTag } from '../lib/gate.mjs';
import { wakesRoute } from './wakes.mjs';
import { vaultRoute, vaultApproval, vaultReplaceRefusal } from './vault.mjs';
import { projectName, DEFAULT_ACCOUNT, ACCOUNTS, cleanMark, markOf, safeName } from '../lib/chat.mjs';
import { streamUpload } from '../lib/uploads.mjs';
import { UPLOAD_MAX_BYTES } from '../lib/config.mjs';
import { CHAT_MAX as PROMPT_CHAT_MAX } from '../lib/prompts.mjs';
import { cleanPinOp, applyPin, cleanHideOp, applyHide } from '../lib/pins.mjs';
import { ASK_ID, newAskId, askText, askState, JOB_NAME } from '../lib/askreply.mjs';
import { logRefs, warmRefs } from '../lib/refs.mjs';
import { moveFolder } from '../lib/folders.mjs';
import { askBtw } from '../lib/btw.mjs';
import { askChat } from '../lib/askchat.mjs';
import { setCompact, compactNow } from '../lib/compaction.mjs';
import { readTail, taskSummary } from '../lib/task-summary.mjs';
import { folderThere } from '../lib/machine-projects.mjs';
import { USER_NAME } from '../lib/site.mjs';
import { sendOnce, SEND_ID } from '../lib/send-once.mjs';

// a new chat on a paired machine (docs/dev/remote-machines.md): the folder is that machine's own path, and it must exist there
async function createRemote(chat, b, res) {
	const m = chat.paired?.get(String(b.machine));
	if (!m) throw new HttpError(404, 'no such machine');
	let cwd; try { cwd = await folderThere(chat, m, b.cwd); } catch (e) { throw new HttpError(e.status || 503, e.message); }
	const v = await chat.create({ cwd, account: b.account || DEFAULT_ACCOUNT, machine: m.id });
	return json(res, 201, { id: v.id, status: v.status(), machine: m.id });
}

// the names server.mjs hands over that are defined after the table is built (shares, suggestions, ctlWhen) arrive as functions
export function sessionsRoutes({ chat, store, sections = null, auth, wakes, watcher, records, bgReplies, carry = null, UUID, defaults = null, moveRoots, pageVersion, HISTORY_TAIL, historyCut, LOCK_LOCAL, suggestions, suggestionList, suggestPing, shares, shareOf, ctlWhen }) {
	const where = { id: UUID };
	const once = sendOnce(); // POST /messages: a repeat of a message id is answered with the first result (lib/send-once.mjs, #114)
	// the prelude of every per-session route: the chat's view, or 404
	const withView = (fn) => async (ctx) => {
		const v = await chat.view(ctx.params.id);
		if (!v) throw new HttpError(404, 'no such session');
		return fn({ ...ctx, v });
	};
	// the same for the POST actions: the chain answered anything but POST with 405 and read the JSON body before looking at the action
	const postOnly = (fn) => withView(async (ctx) => {
		if (ctx.M !== 'POST') throw new HttpError(405, 'method not allowed');
		const b = await body(ctx.req);
		return fn({ ...ctx, b });
	});
	return [
		// the marks of chats the page draws before its list knows them (Ben, 2026-12-21: "why does it sometimes show up as wrong color"): a chat
		// just started, an archived one, a chip naming another chat. Since 2026-12-05 a new chat's colour is drawn from a bag on the server
		// (lib/marks.mjs autoHue), so the page cannot work it out from the id. From build's own records only (no transcript is read).
		['GET', '/api/marks', async ({ res, url }) => {
			const ids = String(url.searchParams.get('ids') || '').split(',').filter((x) => /^[0-9a-f][0-9a-f-]{7,39}$/i.test(x)).slice(0, 60), marks = {};
			for (const id of ids) marks[id] = markOf(chat.store.session(id));
			return json(res, 200, { marks });
		}],
		['GET', '/api/sessions', async ({ req, res, url }) => {
			{ const sessions = await chat.list({ scope: url.searchParams.get('scope') || 'main', q: url.searchParams.get('q') || '', project: url.searchParams.get('project') || '', account: url.searchParams.get('account') || '', limit: Math.min(Number(url.searchParams.get('limit')) || 200, 2000), jobs: Math.min(Math.max(0, Number(url.searchParams.get('jobs')) || 0), 2000) }); return json(res, 200, (url.searchParams.get('scope') || 'main') === 'main' ? { sessions, archived: chat.archivedCount ?? 0, api: chat.spares.apiInfo(ACCOUNTS.map((a) => a.name)), ...(sections ? { sections: sections.list(), sectionLayout: sections.layout() } : {}) } : { sessions }); } // sections: the sidebar's own categories ride on the list, so the feed's "changed" ping syncs them to every page (lib/sections.mjs)
		}],
		['POST', '/api/sessions', async ({ req, res, url }) => {
			// any folder, like Move (lib/folders.mjs; 2026-11-30: New session completes paths); `create` makes a missing one, after the run check
			// no cwd: the profile's default folder for new chats, or Home when it has none or it is gone (lib/default-folder.mjs; 2026-12-03)
			const b = await body(req);
			if (!ACCOUNTS.some((a) => a.name === (b.account || DEFAULT_ACCOUNT))) throw new HttpError(400, 'unknown account');
			if (b.machine === 'default') b.machine = chat.newMachineFor ? await chat.newMachineFor(b.account || DEFAULT_ACCOUNT) : 'local'; // the machine this profile's new chats start on (Settings)
			if (b.machine && b.machine !== 'local') return createRemote(chat, b, res); // a paired machine's folder: checked there, never resolved here
			if (!String(b.cwd ?? '').trim() && defaults) b.cwd = (await defaults.resolve(b.account || DEFAULT_ACCOUNT)).cwd;
			const dest = await moveFolder(b.cwd, { ...moveRoots, create: b.create === true });
			if (chat.mayRun && !chat.mayRun(dest.cwd)) throw new HttpError(403, 'This instance may only run sessions inside its scratch folder.');
			await dest.make?.(); const v = await chat.create({ cwd: dest.cwd, account: b.account || DEFAULT_ACCOUNT }); return json(res, 201, { id: v.id, status: v.status(), ...(dest.created ? { created: true } : {}) });
		}],
		// a secret form (lib/secrets.mjs): {id, value} writes Ben's value to the form's file ({id, values: [...]} one per field of a
		// form with several), {id, cancel: true} closes it.
		// Only from his page (never the control socket: no chat may fill in a form for him). The value is in this request only:
		// it is not logged, stored or sent anywhere, and no answer or error quotes it.
		['*', '/api/sessions/:id/secret/**', postOnly(async ({ req, res, who, v, b }) => {
			if (who.ctl) throw new HttpError(403, 'not available on the control socket');
			const id = typeof b.id === 'string' ? b.id : '';
			if (!id || !chat.secretsOf(v.id)[id]) throw new HttpError(404, 'No such secret form in this chat.');
			// a vault form that REPLACES a secret is exempt from Face ID (the vault trusts form: true), so it must come from Ben's page,
			// never from a request made on this machine: a chat could post its own form's value with curl (stage 2 review, 2026-12-07)
			const why = vaultReplaceRefusal(chat.secretsOf(v.id)[id], b, who, req); if (why) throw new HttpError(403, why);
			if (b.cancel === true) { if (!(await chat.cancelSecret(v, id))) throw new HttpError(410, 'That form is no longer open.'); return json(res, 200, { ok: true, state: 'cancelled' }); }
			const many = Array.isArray(b.values); // a form with several fields: one value per field, in order
			if (many ? !b.values.every((x) => typeof x === 'string') : typeof b.value !== 'string') throw new HttpError(400, many ? 'values: one text per field' : 'value: the secret, as text');
			try { const r = await chat.saveSecret(v, id, many ? b.values : b.value); return json(res, 200, r.fields ? { ok: true, state: 'saved', fields: r.fields } : { ok: true, state: 'saved', path: r.path, replaced: r.replaced }); }
			catch (e) { throw new HttpError(e.status || 500, e.status ? e.message : `Could not save it: ${e.code || 'error'}. Nothing was sent to Claude.`); }
		}), { where, ctl: 'never' }],
		['*', '/api/sessions/:id/respond/**', postOnly(async ({ req, res, who, v, b }) => {
			if (who.ctl) throw new HttpError(403, 'not available on the control socket');
			const pending = v.live?.pending.get(String(b.reqId));
			// a vault card (secret use, or sudo as root) is never approved from this machine itself, and with stage 2 needs the Face ID
			// assertion the vault checks (routes/vault.mjs vaultApproval; its challenge is the vault's, so auth.loginVerify is not used for it)
			if (pending?.vault) await vaultApproval({ req, who, v, b, pending, HttpError });
			if (pending?.danger && !pending.stage2 && b.decision === 'allow' && auth.locked && !(who.local && !LOCK_LOCAL)) {
				if (who.remote && !who.https) throw new HttpError(403, 'Approving this needs Face ID, which a plain-http device cannot do. Approve it on the PC, or open build over https.'); // remote access (docs/features/remote-access.md)
				if (!b.assertion) throw new HttpError(401, 'Approving this needs Face ID.');
				await auth.loginVerify(req.headers.origin, b.assertion, 'approve', String(b.reqId));
			}
			const answers = b.answers && typeof b.answers === 'object' ? b.answers : null;
			// Sean, 2026-09-30: `notes` is a note per answer (Claude Code's `annotations`), `note` one about the answers as a whole
			// a question card that does not hold the chat (lib/chat.mjs openAsk): answered or dismissed whether or not Claude is running
			if (chat.asksOf(v.id)[String(b.reqId)]) {
				if (!(await chat.answerAsk(v, String(b.reqId), b.dismiss ? { dismiss: true } : b.decline ? { decline: true, note: typeof b.note === 'string' ? b.note : '' } : { answers: answers || {}, notes: b.notes && typeof b.notes === 'object' ? b.notes : {}, note: typeof b.note === 'string' ? b.note : '' }))) throw new HttpError(410, 'That question was already answered.');
				console.log(`[respond] ${v.id.slice(0, 8)} card ${String(b.reqId).slice(0, 12)} ${b.dismiss ? 'dismissed' : b.decline ? 'declined' : 'answered'} by ${whoTag(who)}`); // who answered (audit #40): the address and the signed-in email
				return json(res, 200, { ok: true });
			}
			const ok = v.live?.respond(String(b.reqId), b.decline ? { decline: true, note: typeof b.note === 'string' ? b.note : '' } : answers ? { answers, notes: b.notes && typeof b.notes === 'object' ? b.notes : {}, note: typeof b.note === 'string' ? b.note : '' } : { decision: b.decision === 'allow' ? 'allow' : 'deny', always: Boolean(b.always), feedback: String(b.feedback || '').slice(0, 4000) });
			if (!ok) throw new HttpError(410, 'That request is no longer waiting.');
			console.log(`[respond] ${v.id.slice(0, 8)} ${String(b.reqId).slice(0, 12)} ${b.decline ? 'declined' : answers ? 'answered' : b.decision === 'allow' ? (b.always ? 'allowed always' : 'allowed') : 'denied'} by ${whoTag(who)}`);
			return json(res, 200, { ok: true });
		}), { where, ctl: 'never' }],
		// a suggested side task's card (lib/sidetasks.mjs): { id, action: 'start' | 'dismiss' }. The user's page only: a chat never starts its own
		['POST', '/api/sessions/:id/sidetask', postOnly(async ({ res, who, v, b }) => {
			if (who.ctl) throw new HttpError(403, 'not available on the control socket');
			if (!['start', 'dismiss'].includes(b.action)) throw new HttpError(400, 'action: start or dismiss');
			try {
				const t = b.action === 'start' ? await startTask(chat, v, String(b.id || '')) : closeTask(chat, v, String(b.id || ''), 'dismissed');
				await chat.noteFollow(v, null, { text: told(t, b.action) }).catch(() => {}); return json(res, 200, { ok: true });
			} catch (e) { throw new HttpError(e.status || 500, e.message); }
		}), { where, ctl: 'never' }],
		['*', '/api/sessions/:id/wakes/**', withView(async ({ req, res, who, M, seg, v }) => {
			if (await wakesRoute({ req, res, seg, M, who, v, wakes, body, json, HttpError })) return; // wake hooks (routes/wakes.mjs)
		}), { where }],
		// this chat's Secrets panel and grants (routes/vault.mjs; Ben's page only: a chat could grant itself a secret)
		['*', '/api/sessions/:id/vault/**', withView(async ({ req, res, who, M, seg, v }) => { await vaultRoute({ req, res, seg, M, who, v, body, json, HttpError, auth }); }), { where, ctl: 'never' }],
		['GET', '/api/sessions/:id', withView(async ({ res, v }) => {
			return json(res, 200, { status: v.status(), project: projectName(v.cwd) });
		}), { where }],
		['PATCH', '/api/sessions/:id', withView(async ({ req, res, who, v }) => {
			const b = await body(req);
			const mark = 'mark' in b ? cleanMark(b.mark, store.session(v.id)?.mark) : undefined; // checked before anything is applied
			if (b.section !== undefined && sections) { if (b.section !== null && typeof b.section !== 'string') throw new HttpError(400, 'section: a section id or null'); if (sections.readOnly) throw new HttpError(409, 'the sections were saved by a newer build; this one only reads them'); if (b.section !== null && !sections.get(b.section)) throw new HttpError(404, 'no such section'); } // also before anything is applied
			if (typeof b.title === 'string' && b.title.trim()) await chat.rename(v, b.title.trim().slice(0, 120));
			if (typeof b.model === 'string') await chat.setModel(v, b.model);
			if (typeof b.effort === 'string') await chat.setEffort(v, b.effort);
			if (typeof b.ultracode === 'boolean') await chat.setUltracode(v, b.ultracode);
			// where this chat compacts its context (lib/compaction.mjs): tokens, "200k", 'off', 'auto' or 'default' (its kind's); a running process takes it at the next message
			if (b.compactAt !== undefined) { try { setCompact(chat, v, b.compactAt); } catch (e) { throw new HttpError(e.status || 400, e.message); } }
			// this chat's own system prompt (lib/prompts.mjs): added after its kind's segments; a running
			// process picks it up at the next message (ChatManager.promptStale)
			if (typeof b.systemPrompt === 'string') {
				if (b.systemPrompt.length > PROMPT_CHAT_MAX) throw new HttpError(400, `Too long: ${PROMPT_CHAT_MAX.toLocaleString()} characters at most.`);
				const m0 = store.session(v.id) || {};
				store.upsertSession(v.id, { systemPrompt: b.systemPrompt.replace(/\r\n/g, '\n').trim() || undefined, origin: m0.origin || 'adopted', cwd: v.cwd });
				v.pushStatus();
			}
			if (typeof b.mode === 'string') { if (who.ctl) throw new HttpError(403, 'not available on the control socket'); if (!['default', 'acceptEdits', 'bypassPermissions', 'plan', 'auto'].includes(b.mode)) throw new HttpError(400, 'bad mode'); await chat.setMode(v, b.mode); }
			// conversation mode (Ben, 2026-11-16): any chat, on or off. A process already running is told with its next message.
			if (typeof b.convo === 'boolean') chat.setConvo(v, b.convo, { by: 'page' });
			if (typeof b.meeting === 'boolean' && Boolean(store.session(v.id)?.meeting) !== b.meeting) { store.upsertSession(v.id, { meeting: b.meeting, origin: store.session(v.id)?.origin || 'adopted', cwd: v.cwd }); v.pushStatus(); if (!b.meeting) { watcher.close(v.id); records.close(v.id); } }
			// the chat's bell (lib/notify.mjs; Ben, 2026-11-29): 'all' | 'asks' | 'off', or 'default' to follow App Settings; muteUntil: a time or null
			if (b.notify !== undefined || b.muteUntil !== undefined) {
				if (b.notify !== undefined && !['all', 'asks', 'off', 'default'].includes(b.notify)) throw new HttpError(400, 'bad notify level');
				if (b.muteUntil !== undefined && b.muteUntil !== null && !(Number.isFinite(b.muteUntil) && b.muteUntil > 0)) throw new HttpError(400, 'bad muteUntil');
				const m0 = store.session(v.id) || {};
				store.upsertSession(v.id, { ...(b.notify !== undefined ? { notify: b.notify === 'default' ? undefined : b.notify } : {}), ...(b.muteUntil !== undefined ? { muteUntil: b.muteUntil || undefined } : {}), origin: m0.origin || 'adopted', cwd: v.cwd });
				v.pushStatus();
			}
			if (mark !== undefined) { store.upsertSession(v.id, { mark, origin: store.session(v.id)?.origin || 'adopted', cwd: v.cwd }); v.pushStatus(); }
			// a pin inside the chat (lib/pins.mjs): a file, link, attached picture or message; the page gets the list in status.pins
			if (b.pin !== undefined) {
				let op; try { op = cleanPinOp(b.pin); } catch (e) { throw new HttpError(400, e.message); }
				const m0 = store.session(v.id) || {};
				store.upsertSession(v.id, { pins: applyPin(m0.pins, op), origin: m0.origin || 'adopted', cwd: v.cwd });
				v.pushStatus();
			}
			// an item hidden from the files pane (lib/pins.mjs): the page gets the list in status.hides
			if (b.hide !== undefined) {
				let op; try { op = cleanHideOp(b.hide); } catch (e) { throw new HttpError(400, e.message.replace(/^pin:/, 'hide:')); }
				const m0 = store.session(v.id) || {};
				store.upsertSession(v.id, { hides: applyHide(m0.hides, op), origin: m0.origin || 'adopted', cwd: v.cwd });
				v.pushStatus();
			}
			if (typeof b.pinned === 'boolean') chat.pin(v, b.pinned, { by: 'page' });
			// file it in one of his sidebar sections (lib/sections.mjs; Ben, 2026-12-10): a section id, or null to take it out (back under its project)
			if (b.section !== undefined && sections) { const m0 = store.session(v.id) || {}; sections.assign(v.id, b.section, { origin: m0.origin || 'adopted', cwd: v.cwd }); }
			if (typeof b.archived === 'boolean') await chat.archive(v, b.archived, { by: 'page' });
			chat.pingFeed();
			return json(res, 200, { status: v.status() });
		}), { where }],
		['GET', '/api/sessions/:id/branches/**', withView(async ({ res, v }) => {
			return json(res, 200, await chat.branches(v));
		}), { where }],
		['POST', '/api/sessions/:id/autoname/**', withView(async ({ res, v }) => {
			return json(res, 200, await chat.autoName(v));
		}), { where }],
		// /btw (lib/btw.mjs): a side question about the chat, answered from its context without a turn; nothing is stored. The answer
		// comes back in this reply; a page that goes away cancels it.
		['POST', '/api/sessions/:id/btw/**', postOnly(async ({ req, res, v, b }) => {
			const ac = new AbortController(); res.on('close', () => { if (!res.writableFinished) ac.abort(); });
			return json(res, 200, await askBtw(chat, v, { question: b.question, history: b.history, signal: ac.signal }));
		}), { where }],
		// side chats (lib/sidechats.mjs): /btw with tools, a hidden fork of the chat kept under it. `side` on a chat starts one with
		// {question}; on a side chat GET `side` is what its panel needs (where its own part starts), `open` makes it an ordinary chat
		['POST', '/api/sessions/:id/side/**', postOnly(async ({ res, v, b }) => json(res, 201, await chat.sides.start(v, { question: b.question }))), { where }],
		['GET', '/api/sessions/:id/side/**', withView(async ({ res, v }) => json(res, 200, await chat.sides.info(v))), { where }],
		['GET', '/api/sessions/:id/sides/**', withView(async ({ res, v }) => json(res, 200, { sides: chat.sides.list(v.id) })), { where }],
		['POST', '/api/sessions/:id/side-open/**', postOnly(async ({ res, v }) => json(res, 200, await chat.sides.open(v))), { where }],
		['POST', '/api/sessions/:id/summary/**', withView(async ({ req, res, v }) => {
			const b = await body(req); return json(res, 200, { id: v.id, ...(await chat.summarize(v, { focus: typeof b.focus === 'string' ? b.focus : '' })) });
		}), { where }],
		// ask_chat (buildctl, lib/askchat.mjs): a question to this chat answered by a throwaway, unsaved, read-only fork of it; the chat itself is not touched
		['POST', '/api/sessions/:id/ask-chat/**', postOnly(async ({ res, v, b }) => {
			const from = typeof b.from === 'string' ? b.from : '';
			if (from && from === v.id) throw new HttpError(400, 'that is the asking chat itself');
			const fromTitle = from ? store.session(from)?.title || '' : '';
			const ac = new AbortController(); res.on('close', () => { if (!res.writableFinished) ac.abort(); }); // a caller that gave up (the tool's 300 s) cancels a queued or running ask
			const r = await askChat(chat, v, { question: b.question, model: b.model, from: fromTitle, signal: ac.signal });
			return json(res, 200, { id: v.id, ...r, ...(carry && typeof r.answer === 'string' ? { answer: await carry.text(r.answer, v.id, UUID.test(from) ? from : null) } : {}) });
		}), { where }],
		// the slash commands and skills this chat can run, running or asleep (lib/commands.mjs): the message box asks when a / is typed
		['GET', '/api/sessions/:id/commands', withView(async ({ res, v }) => { await chat.commands.fill(v); return json(res, 200, { commands: chat.commands.for(v) }); }), { where }],
		['GET', '/api/sessions/:id/suggestions/**', withView(async ({ res, v }) => {
			return json(res, 200, { items: suggestionList(v.id) });
		}), { where }],
		['GET', '/api/sessions/:id/events/**', withView(async ({ req, res, who, url, v }) => {
			const after = Number(url.searchParams.get('after') || 0);
			const sameLog = url.searchParams.get('epoch') === v.epoch && after >= v.floor && after <= v.seq;
			// lazy history (Ben, 2026-11-17: "lazy loading so that we don't have to wait when we're selecting"): a page starting over with
			// `tail=1` gets the latest stretch only; `older` (the first seq sent) is where GET …/older picks up when it scrolls up
			// `side=1` (a side chat's card, js/btw.js; lib/sidechats.mjs): starting over, only its own part, found again on every connect (a restart
			// or a reload renumbers the log), never the copied chat: nothing old at all while its first question is not in the log yet
			const side = !sameLog && url.searchParams.get('side') === '1' ? chat.sides.startSeq(v) : -1, sideAt = side > 0 ? v.events.findIndex((e) => e.seq >= side) : side === 0 ? v.events.length : -1;
			const start = sideAt >= 0 ? sideAt : !sameLog && url.searchParams.get('tail') ? historyCut(v.events, v.events.length, HISTORY_TAIL) : 0;
			sse(req, res);
			res.write(`data: ${JSON.stringify({ t: 'hello', version: pageVersion(), epoch: v.epoch, reset: !sameLog, older: start > 0 && v.events[start] ? v.events[start].seq : 0, status: v.status(), partial: v.partial, project: projectName(v.cwd), models: chat.models })}\n\n`);
			for (let i = start; i < v.events.length; i++) { const ev = v.events[i]; if (!sameLog || ev.seq > after) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`); }
			res.write(`data: {"t":"caughtup"}\n\n`);
			v.subs.add(res); res.on('error', () => v.subs.delete(res)); // a write to a dead socket must not be an uncaught 'error'
			req.on('close', () => { v.subs.delete(res); v.lastTouched = Date.now(); });
			return;
		}), { where }],
		// the stretch before `before` (a seq of this log): JSON {events, older}; 409 when the log was rebuilt since (the page starts over)
		['GET', '/api/sessions/:id/older/**', withView(async ({ req, res, who, url, v }) => {
			if (url.searchParams.get('epoch') !== v.epoch) throw new HttpError(409, 'history changed');
			const before = Number(url.searchParams.get('before') || 0), end = v.events.findIndex((e) => e.seq >= before);
			const stop = end < 0 ? v.events.length : end, start = historyCut(v.events, stop, HISTORY_TAIL * 2);
			// a stretch is a few hundred KB of JSON: gzip it (level 1, a few ms) when the browser takes it; phones on VPN feel the difference
			const out = Buffer.from(JSON.stringify({ events: v.events.slice(start, stop), older: start > 0 ? v.events[start].seq : 0, seq: v.seq }));
			const gz = out.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'] || '') ? gzipSync(out, { level: 1 }) : null;
			res.writeHead(200, { 'content-type': MIME.json, 'cache-control': 'no-store', vary: 'Accept-Encoding', ...(gz ? { 'content-encoding': 'gzip' } : {}), 'content-length': (gz || out).length });
			return res.end(gz || out);
		}), { where }],
		// what the part of the log before `before` points at, for the files pane (lib/refs.mjs): the page lists what it has drawn
		// itself and no longer loads a whole long chat to list the rest (Ben, 2026-11-19). 409 when the log was rebuilt since.
		['GET', '/api/sessions/:id/refs/**', withView(async ({ req, res, who, url, v }) => {
			if (url.searchParams.get('epoch') !== v.epoch) throw new HttpError(409, 'history changed');
			const before = Number(url.searchParams.get('before') || 0), end = v.events.findIndex((e) => e.seq >= before);
			const evs = v.events.slice(0, end < 0 ? v.events.length : end);
			await warmRefs(evs); // parsed a slice at a time the first time: a huge chat does not hold the server up
			if (url.searchParams.get('epoch') !== v.epoch) throw new HttpError(409, 'history changed');
			return json(res, 200, logRefs(evs));
		}), { where }],
		// one tool step's full input and output (Ben, 2026-11-19: the page lets go of a folded step's details once its turn is
		// done and asks for them again when the step is opened): {input, result, isError, images}; 404 when the log no longer has it
		['GET', '/api/sessions/:id/step/**', withView(async ({ req, res, who, url, v }) => {
			const id = String(url.searchParams.get('id') || '');
			let input, found = false, result = null, isError = false, images = 0;
			for (let i = v.events.length - 1; i >= 0 && !found; i--) {
				const e = v.events[i];
				if (e.t === 'tool_result' && e.id === id && !e.parent && result == null) { result = e.text ?? ''; isError = Boolean(e.isError); images = e.images || 0; }
				else if (e.t === 'assistant' && !e.parent) { const b = e.blocks?.find((x) => x.type === 'tool_use' && x.id === id); if (b) { input = b.input; found = true; } }
			}
			if (!found) throw new HttpError(404, 'That step is no longer in this chat\'s history.');
			return json(res, 200, { input: input ?? {}, result, isError, images });
		}), { where }],
		// a chat's whole reply to one message sent with /ask (control socket only; lib/askreply.mjs): long-polls up to `wait` s (max 60)
		['GET', '/api/sessions/:id/reply/**', withView(async ({ req, res, who, url, v }) => {
			if (!who.ctl) throw new HttpError(403, 'only on the control socket');
			const ask = url.searchParams.get('ask') || '';
			if (!ASK_ID.test(ask)) throw new HttpError(400, 'bad ask id');
			const until = Date.now() + Math.min(60, Math.max(0, Number(url.searchParams.get('wait')) || 0)) * 1000;
			let gone = false; req.on('close', () => { gone = true; });
			for (;;) {
				const st = askState(v, ask, store.session(v.id) || {});
				if (!['working', 'queued'].includes(st.status) || Date.now() >= until || gone) {
					// a caller that reads the final reply itself does not get it posted as well (lib/bgreply.mjs)
					const from = url.searchParams.get('from') || '';
					if (!gone && UUID.test(from) && ['replied', 'failed'].includes(st.status)) bgReplies.drop({ target: v.id, ask, from });
					// final / narration split `reply` for the background note (lib/bgreply.mjs); here they would only repeat it
					const { final, narration, far, ...rest } = carry ? await carry.state(st, v.id, UUID.test(from) ? from : null) : st;
					return json(res, 200, { id: v.id, ask, title: store.session(v.id)?.title || null, ...rest });
				}
				await new Promise((r) => setTimeout(r, 400));
			}
		}), { where }],
		['POST', '/api/sessions/:id/messages/**', postOnly(async ({ req, res, who, v, b }) => {
			const text = typeof b.text === 'string' ? b.text : '';
			if (text.length > 200_000) throw new HttpError(413, 'That message is too long (200,000 characters at most). Put it in a file and point Claude at it.');
			if (b.images !== undefined && (!Array.isArray(b.images) || b.images.some((i) => !i || typeof i.mediaType !== 'string' || typeof i.data !== 'string'))) throw new HttpError(400, 'images must be a list of { mediaType, data }');
			if ((b.images || []).length > 12) throw new HttpError(400, 'At most 12 images per message.');
			const images = (b.images || []).map((i) => ({ mediaType: i.mediaType, data: i.data }));
			if (b.files !== undefined && (!Array.isArray(b.files) || b.files.some((f) => !f || typeof f.name !== 'string' || typeof f.mediaType !== 'string' || (typeof f.data !== 'string' && typeof f.upload !== 'string')))) throw new HttpError(400, 'files must be a list of { name, mediaType, data } or { name, mediaType, upload }');
			if ((b.files || []).length > 8) throw new HttpError(400, 'At most 8 files per message.');
			const files = (b.files || []).map((f) => (typeof f.upload === 'string' ? { name: f.name, mediaType: f.mediaType, upload: f.upload } : { name: f.name, mediaType: f.mediaType, data: f.data }));
			if (!text.trim() && !images.length && !files.length) throw new HttpError(400, 'empty message');
			if (b.cid !== undefined && (typeof b.cid !== 'string' || !SEND_ID.test(b.cid))) throw new HttpError(400, 'cid must be 8 to 64 letters, digits, - or _');
			// from another chat (the control socket: buildctl send) the default is INTO the running turn, so it is seen at
			// the chat's next step without cutting its work (Ben, 2026-11-19, replacing 11-18's preempt default); `queue: true`
			// waits behind the turn; a cut needs `when: "interrupt"` AND `cut: true` (ctlWhen). Bare `after` / `interrupt` from
			// tool processes started before the change count as the default, so running chats get it at once.
			const when = who.ctl ? ctlWhen(b) : ['after', 'interrupt'].includes(b.when) ? b.when : 'now';
			return json(res, 202, await once.run(v.id, b.cid ?? null, async () => chat.message(v, { text: who.ctl && carry ? await carry.message(text, v.id) : text, images, files, when, via: who.ctl ? null : 'typed', ...(who.ctl ? { src: 'chat' } : {}), ...(b.cid ? { cid: b.cid } : {}) }))); // the message box (another chat's send_message: no via, it has its own header)
		}), { where }],
		// a file for the next message, as the raw request body (lib/uploads.mjs, issue #169): streamed to disk, so it may be gigabytes; the
		// page sends it with XHR for its progress and then names it in /messages' files as { upload }. ?name= and ?type= describe it
		['POST', '/api/sessions/:id/uploads', withView(async ({ req, res, url, v }) => {
			const q = url.searchParams;
			return json(res, 201, await streamUpload(req, { dataDir: chat.dataDir, sessionId: v.id, name: q.get('name') || '', mediaType: q.get('type') || '', max: UPLOAD_MAX_BYTES, safeName }));
		}), { where }],
		// send with reply: true (tools/build-mcp.mjs): the message goes out like /messages with a marker in its first line; read the reply with GET /reply
		['POST', '/api/sessions/:id/ask/**', postOnly(async ({ req, res, who, v, b }) => {
			if (!who.ctl) throw new HttpError(403, 'only on the control socket');
			const text = typeof b.text === 'string' ? b.text : '';
			if (!text.trim()) throw new HttpError(400, 'empty message');
			if (text.length > 200_000) throw new HttpError(413, 'That message is too long (200,000 characters at most).');
			const from = UUID.test(b.from || '') ? b.from : '';
			if (from && from === v.id) throw new HttpError(400, 'that is the calling chat itself');
			const ask = newAskId();
			// By default into the running turn like /messages (Ben, 2026-11-19): the reply is what the chat writes after it up to the
			// end of the turn that took it (replyAfter). `queue: true` waits behind the turn, `when: "interrupt", cut: true` cuts it.
			// background (Ben, 2026-11-18): the tool returns at once and build posts the reply into the calling chat when it is ready
			if (b.background === true && !from) throw new HttpError(400, 'background needs from (the calling chat)');
			if (b.background === true && !chat.views.get(from)?.live) throw new HttpError(400, 'background works only from a chat build is running (the reply is posted into it)');
			// `job`: a cjob job waking this chat (cjob's wake jobs); the header names the job instead of a chat
			const job = !from && typeof b.job === 'string' && JOB_NAME.test(b.job) ? b.job : '';
			const r = await chat.message(v, { text: carry ? await carry.message(askText(ask, text, from, job), v.id) : askText(ask, text, from, job), when: ctlWhen(b), src: job ? 'job' : 'chat' });
			if (b.background === true) bgReplies.add({ target: v.id, ask, from, title: store.session(v.id)?.title || null });
			return json(res, 202, { id: v.id, ask, ...r, ...(b.background === true ? { background: true } : {}) });
		}), { where }],
		// get_reply {background: true}: stop waiting in the tool and have the reply posted into the calling chat instead
		['POST', '/api/sessions/:id/watch/**', postOnly(async ({ req, res, who, v, b }) => {
			if (!who.ctl) throw new HttpError(403, 'only on the control socket');
			const ask = typeof b.ask === 'string' ? b.ask : '';
			if (!ASK_ID.test(ask)) throw new HttpError(400, 'bad ask id');
			const from = UUID.test(b.from || '') ? b.from : '';
			if (!from) throw new HttpError(400, 'from (the calling chat) is needed');
			if (from === v.id) throw new HttpError(400, 'that is the calling chat itself');
			if (!chat.views.get(from)?.live) throw new HttpError(400, 'background works only from a chat build is running (the reply is posted into it)');
			const st = askState(v, ask, store.session(v.id) || {});
			if (st.status === 'unknown') throw new HttpError(404, 'no such ask in that chat');
			bgReplies.add({ target: v.id, ask, from, title: store.session(v.id)?.title || null });
			return json(res, 202, { id: v.id, ask, background: true, status: st.status });
		}), { where }],
		// this chat's public link: {on: true} makes one (or keeps it), {on: true, fresh: true} replaces it, {on: false} removes it
		['POST', '/api/sessions/:id/share/**', postOnly(async ({ req, res, who, v, b }) => {
			// desktops on the link (lib/share-desk.mjs): Show desktops, Pause, and his confirmation of one tunnel machine or RDP/VNC session
			if (typeof b.desk === 'boolean' || typeof b.paused === 'boolean' || typeof b.deskOk === 'string') {
				// showing more is Ben's own act (review, 2026-12-03): a chat may hide or pause, never show, resume or confirm a machine
				if (who.ctl && (b.desk === true || b.paused === false || (typeof b.deskOk === 'string' && b.on === true))) throw new HttpError(403, `Only ${USER_NAME} can show desktops on a public link, from their page.`);
				if (!shares.of(v.id)) throw new HttpError(409, 'Make a public link first.');
				if (typeof b.desk === 'boolean') shares.setDesk(v.id, b.desk);
				if (typeof b.paused === 'boolean') shares.setPaused(v.id, b.paused);
				if (typeof b.deskOk === 'string') { if (typeof b.on !== 'boolean' || !shares.okDesk(v.id, b.deskOk, b.on)) throw new HttpError(400, 'deskOk needs on: true or false'); }
				console.log(`[share] ${v.id} desktops ${JSON.stringify({ desk: b.desk, paused: b.paused, deskOk: b.deskOk, on: b.on })} (${whoTag(who)})`);
			} else if (typeof b.suggest === 'boolean') { if (who.ctl && b.suggest) throw new HttpError(403, `Only ${USER_NAME} can allow suggestions, from their page.`); if (!shares.setSuggest(v.id, b.suggest)) throw new HttpError(409, 'Make a public link first.'); console.log(`[share] ${v.id} suggestions ${b.suggest ? 'on' : 'off'} (${whoTag(who)})`); }
			else if (b.on === false) { shares.unshare(v.id); console.log(`[share] ${v.id} unshared (${whoTag(who)})`); }
			else { if (who.ctl) throw new HttpError(403, `Only ${USER_NAME} can make a public link, from their page.`); /* a chat may stop sharing, never start (2026-12-10) */ shares.share(v.id, { fresh: Boolean(b.fresh) }); console.log(`[share] ${v.id} shared${b.fresh ? ' (new link)' : ''} (${whoTag(who)})`); }
			return json(res, 200, shareOf(v.id));
		}), { where }],
		// suggestions sent from this chat's public link: {id, action: send|dismiss, text?}; send = his own message, as he left it
		['POST', '/api/sessions/:id/suggestions/**', postOnly(async ({ req, res, who, v, b }) => {
			if (b.action === 'dismiss-all') { let n = 0; for (const y of suggestions.pending(v.id)) if (y.state === 'pending') { suggestions.settle(v.id, y.id, 'dismissed'); n++; } suggestPing(v); return json(res, 200, { ok: true, dismissed: n }); }
			const x = suggestions.get(v.id, String(b.id || ''));
			if (!x) throw new HttpError(404, 'No such suggestion.');
			if (b.action === 'send') {
				const text = typeof b.text === 'string' && b.text.trim() ? b.text.trim() : x.text;
				// a stranger's "/command" would run as his: only text he typed himself (an edit) may start with a slash
				if (/^\s*\//.test(text) && text === x.text) throw new HttpError(409, 'It starts with "/", which would run a command. Edit it first if you mean it.');
				suggestions.claim(v.id, x.id);
				let r; try { r = await chat.message(v, { text, via: 'typed' }); } catch (e) { suggestions.release(v.id, x.id); throw e; }
				suggestions.settle(v.id, x.id, 'sent', text);
				console.log(`[share] ${v.id} suggestion ${x.id.slice(0, 6)} sent (${whoTag(who)})`);
				suggestPing(v);
				return json(res, 200, { ok: true, ...r });
			}
			if (b.action === 'dismiss') { suggestions.settle(v.id, x.id, 'dismissed'); suggestPing(v); return json(res, 200, { ok: true }); }
			throw new HttpError(400, 'action: send or dismiss');
		}), { where }],
		// Compact now (lib/compaction.mjs): /compact queued behind the running turn, never into it; note: keep a handoff summary note
		['POST', '/api/sessions/:id/compact/**', postOnly(async ({ res, v, b }) => json(res, 202, await compactNow(chat, v, { note: Boolean(b.note), extra: typeof b.extra === 'string' ? b.extra : '' }))), { where }],
		['POST', '/api/sessions/:id/interrupt/**', postOnly(async ({ res, v, b }) => {
			await v.live?.interrupt(); return json(res, 200, { ok: true });
		}), { where }],
		['POST', '/api/sessions/:id/takeover/**', postOnly(async ({ res, v, b }) => {
			return json(res, 200, { ok: true, out: await chat.takeover(v) });
		}), { where }],
		['POST', '/api/sessions/:id/push/**', postOnly(async ({ res, v, b }) => {
			return json(res, 200, await chat.push(v, typeof b.id === 'string' ? b.id : null));
		}), { where }],
		['POST', '/api/sessions/:id/jump/**', postOnly(async ({ res, v, b }) => {
			return json(res, 200, await chat.jump(v, String(b.id || '')));
		}), { where }],
		['POST', '/api/sessions/:id/unqueue/**', postOnly(async ({ res, v, b }) => {
			chat.unqueue(v, String(b.id), Boolean(b.send), Boolean(b.anyway)); return json(res, 200, { ok: true });
		}), { where }],
		['POST', '/api/sessions/:id/seen/**', postOnly(async ({ res, v, b }) => {
			if (store.session(v.id)) store.upsertSession(v.id, { seenAt: Date.now() }); chat.pingFeed(); return json(res, 200, { ok: true });
		}), { where }],
		['POST', '/api/sessions/:id/stop-task/**', postOnly(async ({ res, v, b }) => {
			await v.live?.q.stopTask(String(b.taskId)); return json(res, 200, { ok: true });
		}), { where }],
		['POST', '/api/sessions/:id/task-output/**', postOnly(async ({ res, v, b }) => {
			const id = String(b.taskId), file = v.live?.taskOutputs.get(id); if (!file) throw new HttpError(404, 'No output file is known for that task.'); const t = await readTail(file).catch(() => ({ text: '', bytes: 0 })); return json(res, 200, { text: t.text, bytes: t.bytes, running: Boolean(v.live?.tasks?.has(id)) });
		}), { where }],
		// a small model's read of a background command's status, beside its raw output (Ben, 2026-12-16; lib/task-summary.mjs)
		['POST', '/api/sessions/:id/task-summary/**', postOnly(async ({ res, v, b }) => {
			const r = await taskSummary(v.id, v.live, String(b.taskId)); if (!r) throw new HttpError(404, 'No output file is known for that task.'); return json(res, 200, r);
		}), { where }],
		// a subagent's own conversation, read-only (Ben, 2026-11-16: tap it in the activity panel)
		['POST', '/api/sessions/:id/subagent/**', postOnly(async ({ res, v, b }) => {
			const agentId = String(b.agentId || ''); if (!/^[a-z0-9]{6,40}$/.test(agentId)) throw new HttpError(400, 'bad agent id'); let run = null; if (b.run != null) { run = String(b.run); if (!/^wf_[a-z0-9-]{6,40}$/.test(run)) throw new HttpError(400, 'bad run id'); } return json(res, 200, await chat.subagent(v, agentId, run));
		}), { where }],
		['POST', '/api/sessions/:id/fork/**', postOnly(async ({ res, v, b }) => {
			return json(res, 201, await chat.fork(v, { userUuid: UUID.test(b.userUuid || '') ? b.userUuid : undefined }));
		}), { where }],
		['POST', '/api/sessions/:id/rewind/**', postOnly(async ({ res, v, b }) => {
			if (!UUID.test(b.userUuid || '')) throw new HttpError(400, 'userUuid required'); return json(res, 200, b.branch === false ? await chat.rewind(v, { userUuid: b.userUuid, files: Boolean(b.files) }) : await chat.branch(v, { userUuid: b.userUuid, files: Boolean(b.files) }));
		}), { where }],
		// a new claude process on the same conversation (lib/restart-chat.mjs): now, or when what it is doing is over
		['POST', '/api/sessions/:id/restart/**', postOnly(async ({ res, v }) => json(res, 200, await chat.restartClaude(v))), { where }],
		['POST', '/api/sessions/:id/sleep/**', postOnly(async ({ res, v, b }) => {
			await chat.sleepIdle(v); return json(res, 200, { ok: true });
		}), { where }],
		['POST', '/api/sessions/:id/move/**', postOnly(async ({ res, who, v, b }) => {
			// any folder (lib/folders.mjs: a bare name is a workspace folder); `create` makes a missing one, so a chat can found a new project
			const far = v.machine && v.machine !== 'local', home = far && /^~([\\/]|$)/.test(String(b.cwd || '')) ? await chat.machineProjects?.home(v.machine) : null; // a paired machine's chat: a path there, as given (~ = its home)
			const dest = b.cwd === undefined || b.cancel ? null : far ? { cwd: home ? home + String(b.cwd).slice(1) : String(b.cwd).trim() } : await moveFolder(b.cwd, { ...moveRoots, create: b.create === true });
			const to = { cwd: dest?.cwd, account: typeof b.account === 'string' && !b.cancel ? b.account : undefined, prepare: dest?.make || null }; // the folder is made only once the move passed its checks
			// every route queues (Ben, 2026-12-02): a busy chat, the caller itself included, moves when its work ends; `pending: true` says it was queued
			const by = who.ctl && b.soon ? (b.from === v.id ? 'self' : 'chat') : 'user';
			const r = await chat.moveSoon(v, { ...to, cancel: Boolean(b.cancel), by });
			return json(res, 200, { ...r, project: projectName(r.cwd), ...(dest?.created ? { created: true } : {}) });
		}), { where }],
		// anything else on a known session: 405 for a method other than POST, else the body is read (415/400) and the action is unknown
		['*', '/api/sessions/:id/**', withView(async ({ M, req }) => {
			if (M !== 'POST') throw new HttpError(405, 'method not allowed');
			await body(req);
			throw new HttpError(404, 'no such action');
		}), { where }],
	];
}
