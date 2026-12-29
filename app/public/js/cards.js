// The chat's cards: permission (with its independent analysis box), plan, question (the carousel form, the dock at the end of the chat, the
// bar that stands in for an out-of-view card, the "Claude is waiting" / "carrying on" lines) and secret cards. Moved verbatim out of app.js
// (Stage 5 of the architecture roadmap, 2026-11-26) like board.js and settings.js: pure helpers come from core.js, the app-level pieces
// they need are handed in by app.js (ctx), and initCards() hands back what the renderer (the event switch) and the status paint call.
// R (the open chat's render state) and stuck (the reader is at the end) are `let`s that app.js reassigns, and sheetOwner is the sheet
// framework's (js/sheets.js, SH.owner), so they are read and written through `app` (accessors defined in app.js; named `app` because `st`
// is the status parameter of several moved functions), never copied.
import { h, $, api, fail, smooth, trunc, announce } from '/js/core.js'; import { letter, kl, isMac } from '/js/keys.js'; import { snapRest } from '/js/track-rest.js';
export function initCards(ctx) {
const { st: app, S, $log, $input, fine, WA, md, describe, hlLangOf, hlPre, diffEl, dockOf, append, closeLive, closeGroup, scrollDown, closeSheet, jumpTo, cardDraft, cardDraftSet } = ctx;
// screen readers: a new card in the open chat is said (core.js announce), never a replay or a settled one
const asking = (text) => { if (!app.R.catching) announce(trunc(text, 220)); };
const forms = new Map(); // '<chat>:<card>' -> the newest drawing of that open question card (its ._apply takes a draft)
function permissionCard(ev) {
	closeLive(); // the tool group stays open and spinning: that step has not run yet
	const d = describe(ev.tool, ev.input); { const o = typeof d.obj === 'string' ? d.obj : d.obj?.code || ''; asking(`Claude is asking for approval: ${d.run}${o ? ` ${trunc(o, 100)}` : ''}`); }
	const what = ev.tool === 'Bash' ? ev.input.command : ev.tool === 'Write' || ev.tool === 'Edit' ? ev.input.file_path : JSON.stringify(ev.input, null, 2);
	const flang = hlLangOf(ev.input.file_path);
	const change = ev.tool === 'Edit' ? diffEl(ev.input.old_string || '', ev.input.new_string || '', flang) : ev.tool === 'Write' ? diffEl('', ev.input.content || '', flang) : null;
	const row = h('div', { class: 'row' }), vault = Boolean(ev.danger?.vault), stage2 = Boolean(ev.danger?.stage2), faceId = stage2 || (Boolean(ev.danger) && (!vault || ev.danger.high)); // a secret-use approval (lib/vaulttools.mjs) only needs Face ID for a high-sensitivity secret, unless the vault itself wants a signature (stage 2: every vault approval and sudo; the challenge is the vault's, routes/vault.mjs approve-options)
	const ana = ev.analysis ? anaBox() : null; if (ana) app.R.anas.set(ev.reqId, ana);
	const answer = async (decision, always) => {
		for (const b of row.querySelectorAll('button')) b.disabled = true;
		try {
			let assertion;
			if (decision === 'allow' && (stage2 || (faceId && S.hasPasskeys))) assertion = await WA.startAuthentication({ optionsJSON: stage2 ? await api('POST', `/api/sessions/${S.current}/vault/approve-options`, { reqId: ev.reqId }) : await api('POST', '/api/auth/login/options', { purpose: 'approve', reqId: ev.reqId }) }); // stage 2: the vault's own challenge
			await api('POST', `/api/sessions/${S.current}/respond`, { reqId: ev.reqId, decision, always, assertion });
		} catch (e) { if (/needs Face ID/.test(e.message)) S.hasPasskeys = true; fail(e.name === 'NotAllowedError' ? new Error('Face ID was cancelled. Nothing was approved.') : e); for (const b of row.querySelectorAll('button')) b.disabled = false; }
	};
	row.append(...[h('button', { class: 'btn no', type: 'button', onclick: () => answer('deny') }, 'Deny'), ev.canAlways ? h('button', { class: 'btn', type: 'button', onclick: () => answer('allow', true) }, 'Always allow') : null, h('button', { class: 'btn go', type: 'button', onclick: () => answer('allow') }, faceId && (stage2 || S.hasPasskeys) ? 'Approve with Face ID' : 'Approve')].filter(Boolean));
	const card = h('div', { class: 'card pcard' + (ev.danger ? ' danger' : '') },
		h('div', { class: 'ct' }, ev.danger?.sudo ? 'A chat wants to run a command as root' : vault ? 'A chat wants to use a secret' : ev.danger ? 'On your danger list. Needs your OK' : 'Claude is asking permission'),
		h('div', { class: 'why' + (vault ? ' vault' : '') }, ev.danger ? ev.danger.reason : [d.run, ' ', d.obj?.code ? h('code', null, d.obj.code) : d.obj || '']),
		hlPre(what, ev.tool === 'Bash' ? 'bash' : ev.tool === 'Write' || ev.tool === 'Edit' ? '' : 'json', null), change, ana, row);
	card.dataset.req = ev.reqId; // the "asking permission" chip above the message box finds it by this (js/session.js)
	app.R.cards.set(ev.reqId, (res) => { row.replaceWith(h('div', { class: 'done' }, res.cancelled ? 'No longer needed.' : res.decision === 'allow' ? 'You approved this.' : 'You denied this.')); if (ana?._pending) ana._body.textContent = 'No analysis yet when you answered.'; });
	append(card);
}

// The independent analysis on an approval card (Ben, 2026-11-25; lib/permcheck.mjs): a small model's own read of the action,
// filled in when its `permission_analysis` event arrives. The buttons never wait for it.
function anaBox() {
	const badge = h('span', { class: 'ana-risk', hidden: true }), body = h('div', { class: 'ana-b pending' }, 'Checking…');
	const el = h('div', { class: 'ana', role: 'group', 'aria-label': 'Independent analysis' }, h('div', { class: 'ana-h' }, h('span', null, 'Independent analysis'), badge), body);
	return Object.assign(el, { _badge: badge, _body: body, _pending: true });
}
function permAnalysis(ev) {
	const el = app.R.anas.get(ev.reqId); if (!el) return;
	el._pending = false;
	const a = ev.analysis;
	if (!a) { el._body.className = 'ana-b pending'; el._body.textContent = ev.error || 'Analysis unavailable'; return; }
	if (a.risk) { el._badge.hidden = false; el._badge.className = `ana-risk r-${a.risk}`; el._badge.textContent = `${a.risk[0].toUpperCase()}${a.risk.slice(1)} risk`; }
	el.classList.toggle('high', a.risk === 'high');
	const row = (k, v) => (v ? h('div', { class: 'ana-row' }, h('b', null, k), ' ', v) : null);
	el._body.className = 'ana-b';
	el._body.replaceChildren(...[a.summary ? h('div', { class: 'ana-sum' }, a.summary) : null, row('Does:', a.does), row('Risks:', a.risks), row('Reversible:', a.reversible), h('div', { class: 'ana-foot' }, 'A second opinion from Haiku. It can be wrong.')].filter(Boolean));
}

// Plan mode ends with Claude presenting a plan. Approve starts the work (and returns the session
// to the mode it had before planning); the other button sends it back with what should change.
function planCard(ev) {
	closeLive(); asking('Claude is asking you to approve its plan.');
	const note = h('textarea', { class: 'qother no-resize', rows: '2', placeholder: 'What should change? (optional)' });
	const row = h('div', { class: 'row' });
	const answer = async (decision) => { for (const b of row.querySelectorAll('button')) b.disabled = true; try { await api('POST', `/api/sessions/${S.current}/respond`, { reqId: ev.reqId, decision, feedback: note.value.trim() }); } catch (e) { fail(e); for (const b of row.querySelectorAll('button')) b.disabled = false; } };
	row.append(h('button', { class: 'btn', type: 'button', onclick: () => answer('deny') }, 'Keep planning'), h('button', { class: 'btn go', type: 'button', onclick: () => answer('allow') }, 'Approve and start'));
	const body = ev.plan ? md(ev.plan) : h('div', { class: 'why' }, 'Claude has finished planning and is ready to start. The plan is in its last message above.');
	const card = h('div', { class: 'card pcard plan' }, h('div', { class: 'ct' }, 'Claude\'s plan'), body, note, row);
	card.dataset.req = ev.reqId;
	app.R.cards.set(ev.reqId, (res) => { note.remove(); row.replaceWith(h('div', { class: 'done' }, res.cancelled ? 'No longer needed.' : res.decision === 'allow' ? 'You approved this plan.' : res.feedback ? `You asked for changes: ${res.feedback}` : 'You asked Claude to keep planning.')); });
	append(card);
}

// Questions as a card carousel (Ben, 2026-11-19: "less vertical scrolling, make it a card carousel"): one question per card,
// side by side in a track that snaps (swipe on a phone, the arrows, the dots, ←→ by keyboard); the track is as tall as the
// card on screen. A pick in a single-choice question slides on to the next one; Send stays under the cards the whole time.
function questionForm(ev, onSent) {
	const n = ev.questions.length, multi = n > 1;
	const picks = ev.questions.map(() => ({ sel: new Set(), other: '', note: '' }));
	// a partly answered card comes back as he left it, after a chat switch, a reload or on another device (Ben, 2026-12-03): picks, typed
	// answers, notes and the question on screen (the draft store is composer.js cardDraft; cleared once sent, declined, dismissed or settled)
	const dkey = S.current && ev.reqId ? `${S.current}:${ev.reqId}` : null, saved = dkey ? cardDraft(dkey) : null;
	let quiet = false, gone = false, mine = saved, base = saved; // quiet: putting a draft in is not his change; gone: sent; mine/base: last sent, last from the server
	const isDone = (p) => !!(p.sel.size || p.other.trim());
	const sendBtn = h('button', { class: 'btn go qsend', type: 'button', disabled: true, title: isMac() ? 'Send (⌘↵ or ⌃↵)' : 'Send (Ctrl+Enter)' }, multi ? 'Send answers' : 'Send answer');
	let cur = Math.min(n - 1, Math.max(0, saved?.cur || 0));
	// a pick in a single-choice question replaces "Something else", but what was typed there is kept: it moves into the answer's note
	const toNote = (qi) => { const b = blocks[qi], o = b.querySelector('input.qother'), nt = b.querySelector('.qnote'), t = o.value.trim(); o.value = ''; picks[qi].other = ''; if (!t) return; nt.value = nt.value.trim() ? `${nt.value.trim()}\n${t}` : t; picks[qi].note = nt.value; if (nt.hidden) { nt.hidden = false; b.querySelector('.qmore .linkish')?.remove(); } fit(); };
	const blocks = ev.questions.map((q, qi) => {
		const opts = h('div', { class: 'qopts' });
		(q.options || []).forEach((o, oi) => {
			const b = h('button', { class: 'qopt', type: 'button', onclick: () => { const p = picks[qi]; if (q.multiSelect) { p.sel.has(o.label) ? p.sel.delete(o.label) : p.sel.add(o.label); } else { p.sel.clear(); p.sel.add(o.label); toNote(qi); } for (const x of opts.children) x.classList.toggle('on', p.sel.has(x.dataset.l)); ready(); } },
				h('b', null, fine && oi < 9 ? h('i', { class: 'qkey', 'aria-hidden': 'true' }, String(oi + 1)) : null, o.label), o.description ? h('span', null, o.description) : null);
			b.dataset.l = o.label; opts.append(b);
		});
		const other = h('input', { class: 'qother', type: 'text', placeholder: 'Something else', autocomplete: 'off', oninput: () => { const p = picks[qi]; p.other = other.value; if (other.value && !q.multiSelect) { p.sel.clear(); for (const x of opts.children) x.classList.remove('on'); } ready(); } });
		// Sean, 2026-09-30: every answer can carry a note. One tap opens it, so a batch of questions stays short.
		const note = h('textarea', { class: 'qother qnote no-resize', rows: '2', placeholder: 'Note for this answer', hidden: true, oninput: () => { picks[qi].note = note.value; keep(); } });
		const addNote = h('button', { class: 'linkish', type: 'button', onclick: () => { note.hidden = false; addNote.remove(); note.focus(); } }, 'Add a note');
		return h('div', { class: 'qblock', role: multi ? 'group' : null, 'aria-label': multi ? `Question ${qi + 1} of ${n}` : null },
			q.header || q.multiSelect ? h('div', { class: 'qtop' }, q.header ? h('span', { class: 'qhead' }, q.header) : null, q.multiSelect ? h('span', { class: 'qany' }, 'Pick any that apply') : null) : null,
			h('div', { class: 'qq' }, q.question), opts, h('div', { class: 'qmore' }, other, addNote), note);
	});
	const track = h('div', { class: 'qtrack' + (multi ? ' multi' : '') }, blocks);
	// the dots: one per question, filled once it has an answer, ringed for the one on screen
	const prev = h('button', { class: 'qarrow', type: 'button', 'aria-label': 'Previous question', onclick: () => go(cur - 1) }, '‹');
	const next = h('button', { class: 'qarrow', type: 'button', 'aria-label': 'Next question', onclick: () => go(cur + 1) }, '›');
	const dots = ev.questions.map((q, i) => h('button', { class: 'qdot', type: 'button', tabindex: '-1', title: q.header || `Question ${i + 1}`, 'aria-label': `Question ${i + 1}${q.header ? ': ' + q.header : ''}`, onclick: () => go(i) }));
	const count = h('span', { class: 'qcount' });
	const nav = multi ? h('div', { class: 'qnav' }, prev, h('div', { class: 'qdots' }, dots), count, next) : null;
	// and one note about the reply as a whole, a tap away so it costs no height until wanted
	const overall = h('textarea', { class: 'qother qoverall no-resize', rows: '2', hidden: true, placeholder: multi ? 'Anything to add about these answers? (optional)' : 'Anything to add? (optional)', 'aria-label': 'Note with your answers', oninput: () => keep() });
	const addOverall = h('button', { class: 'linkish', type: 'button', onclick: () => { overall.hidden = false; addOverall.remove(); overall.focus(); fit(); } }, multi ? 'Add a note to all' : 'Add a note');
	const left = h('span', { class: 'qleft' });
	let shown = 0, aim = -1; // shown: the card the dots point at (follows a swipe as it moves); aim: where go() is sliding to
	const paint = (at = cur) => {
		shown = at;
		dots.forEach((d, i) => { d.classList.toggle('done', isDone(picks[i])); d.classList.toggle('on', i === at); d.setAttribute('aria-current', i === at ? 'true' : 'false'); });
		if (!multi) return;
		prev.disabled = at === 0; next.disabled = at === n - 1; count.textContent = `${at + 1} / ${n}`;
		const todo = picks.filter((p) => !isDone(p)).length;
		left.textContent = todo ? `${todo} to answer` : '';
	};
	const ready = () => { sendBtn.disabled = !picks.every(isDone); paint(); keep(); };
	const draftNow = () => { const q = picks.map((p) => ({ s: [...p.sel], o: p.other, n: p.note })); return q.some((x) => x.s.length || x.o.trim() || x.n.trim()) || overall.value.trim() ? { q, all: overall.value, cur } : null; };
	const keep = (now) => { if (quiet || gone || !dkey) return; const d = draftNow(); mine = d; cardDraftSet(dkey, d, now); cardDraftIn(dkey, d, root); };
	const boxOf = (dr, el) => { if (!el) return null; if (el === overall) return dr?.all || ''; const qi = blocks.findIndex((b) => b.contains(el)); return qi < 0 ? null : el.matches('.qnote') ? dr?.q?.[qi]?.n || '' : el.matches('input.qother') ? dr?.q?.[qi]?.o || '' : null; };
	// a saved draft, another browser's change, or (local) the change of an older drawing of this card on this page, put into this card.
	// The text box he is typing in keeps what he typed (his next key sends it with the rest); only a local change moves the carousel.
	const apply = (d, local) => {
		quiet = true;
		const a = document.hasFocus() && root.contains(document.activeElement) ? document.activeElement : null, put = (el, v) => { if (el !== a) el.value = v; return el.value; };
		const bx = boxOf(d, a), ownBox = bx != null && (bx === boxOf(base, a) || bx === boxOf(mine, a)); // the other device left the box he is typing in alone
		picks.forEach((p, qi) => {
			const x = d?.q?.[qi] || {}, b = blocks[qi], labels = new Set((ev.questions[qi].options || []).map((o) => o.label));
			p.sel = new Set((x.s || []).filter((l) => labels.has(l))); p.other = put(b.querySelector('input.qother'), x.o || '');
			const nt = b.querySelector('.qnote'); p.note = put(nt, x.n || ''); if (p.note && nt.hidden) { nt.hidden = false; b.querySelector('.qmore .linkish')?.remove(); }
			for (const o of b.querySelectorAll('.qopt')) o.classList.toggle('on', p.sel.has(o.dataset.l));
		});
		if (put(overall, d?.all || '') && overall.hidden) { overall.hidden = false; addOverall.remove(); }
		if (local && Number.isInteger(d?.cur) && d.cur !== cur && d.cur < n) { wantX = true; settle(d.cur); }
		ready(); quiet = false;
		// the kept box makes this card differ from what came in: the merged card goes up, unless the other device changed that same box too (both typing
		// in it: nothing is pushed, his next key wins, so no ping-pong). The question on screen (cur) is each device's own.
		const now = !local && d ? draftNow() : null; if (local) mine = d; else { base = d; if (now && ownBox && JSON.stringify({ ...now, cur: 0 }) !== JSON.stringify({ ...d, cur: 0 })) keep(); }
	};
	// the track shows one card at a time and is as tall as that card; the others are inert (no Tab stops off screen)
	const PAD = 4; // the track's padding, room for focus rings (border-box, so it counts in the height)
	let wantX = cur > 0; // a restored card opens on the question he was on, once the track has a width
	const fit = () => { if (multi && blocks[cur].offsetHeight) track.style.height = blocks[cur].offsetHeight + 2 * PAD + 'px'; if (wantX && blocks[cur].offsetWidth) { wantX = false; track.scrollTo({ left: xOf(cur), behavior: 'instant' }); } };
	const xOf = (i) => blocks[i].offsetLeft - blocks[0].offsetLeft;
	const settle = (i) => { const moved = cur !== i; cur = i; blocks.forEach((b, j) => { b.inert = j !== i; }); fit(); paint(); if (moved) keep(); };
	const focusCard = (i) => { const b = blocks[i]; (b.querySelector('.qopt.on') || b.querySelector('.qopt') || b.querySelector('.qother'))?.focus({ preventScroll: true }); };
	const go = (i, focus) => {
		i = Math.max(0, Math.min(n - 1, i));
		const moved = i !== cur, had = root.contains(document.activeElement) && document.activeElement !== sendBtn; settle(i); if (moved) aim = i;
		track.scrollTo({ left: xOf(i), behavior: smooth() });
		if (focus || (moved && had)) focusCard(i);
	};
	if (multi) {
		// a swipe (or a trackpad's sideways scroll): the dots and counter follow the track as it moves (Ben, 2026-11-19: "the dots are
		// laggy on mobile"; they used to wait for the scroll to stop), and the card it lands on becomes current once it rests
		// It rests only when nothing moves it, and on a card (js/track-rest.js; Ben, 2026-12-18: "can often get stuck between cards")
		snapRest(track, { xOf, count: n, smooth, aim: () => aim,
			scroll: (near) => { const at = aim >= 0 ? aim : near; if (at !== shown) paint(at); },
			fix: (i) => { aim = i; paint(i); },
			touch: () => { if (aim >= 0 && Math.abs(track.scrollLeft - xOf(aim)) > 1) aim = -1; }, // a finger stops an arrow's slide: the dots follow it
			rest: (best) => { aim = -1; if (best == null) return; if (best === cur) return paint(); const had = blocks[cur].contains(document.activeElement); settle(best); if (had) focusCard(best); } });
		if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => fit()); for (const b of blocks) ro.observe(b); }
		requestAnimationFrame(() => { settle(cur); });
	}
	sendBtn.addEventListener('click', async () => {
		sendBtn.disabled = true;
		const answers = {}, notes = {};
		ev.questions.forEach((q, qi) => { const p = picks[qi]; answers[q.question] = [...p.sel, ...(p.other.trim() ? [p.other.trim()] : [])].join(', '); if (p.note.trim()) notes[q.question] = p.note.trim(); });
		try {
			await api('POST', `/api/sessions/${S.current}/respond`, { reqId: ev.reqId, answers, notes, note: overall.value.trim() }); done(); onSent?.();
			// answered: the keyboard goes back to the message box (Ben, 2026-11-16). It may still be disabled for a moment while the card resolves.
			if (fine) { let k = 0; const back = () => { if (!$('sheet').hidden) return; if (!$input.disabled) return $input.focus({ preventScroll: true }); if (++k < 20) setTimeout(back, 100); }; setTimeout(back, 50); }
		} catch (e) { fail(e); sendBtn.disabled = false; }
	});
	// declining to answer (Ben, 2026-11-19: "add a way to decline to answer a question card"): the card closes and Claude is told he
	// chose not to answer, with the note (if he wrote one) as his reason
	const decline = async () => { if (declineBtn.disabled) return; declineBtn.disabled = sendBtn.disabled = true; try { await api('POST', `/api/sessions/${S.current}/respond`, { reqId: ev.reqId, decline: true, note: overall.value.trim() }); done(); onSent?.(); if (fine) setTimeout(() => { if ($('sheet').hidden && !$input.disabled) $input.focus({ preventScroll: true }); }, 50); } catch (e) { fail(e); declineBtn.disabled = false; ready(); } };
	const declineBtn = h('button', { class: 'linkish qdecline', type: 'button', title: kl('Don\'t answer: Claude is told you chose not to (a note, if you add one, goes with it) (⌃D)'), onclick: decline }, 'Decline');
	// …and a card that does not hold the chat can also be put away silently, Claude not told (Ben kept both, 2026-11-19)
	const dismissBtn = ev.async ? h('button', { class: 'linkish qdismiss', type: 'button', title: 'Close this card without answering; Claude is not told', onclick: async () => { dismissBtn.disabled = true; try { await api('POST', `/api/sessions/${S.current}/respond`, { reqId: ev.reqId, dismiss: true }); done(); } catch (e) { fail(e); dismissBtn.disabled = false; } } }, 'Dismiss') : null;
	const root = h('div', { class: 'qform' + (multi ? ' multi' : '') }, nav, track, overall, h('div', { class: 'qfoot' }, addOverall, declineBtn, dismissBtn, left, sendBtn));
	root._decline = decline;
	const done = () => { gone = true; if (dkey) cardDraftSet(dkey, null, true); };
	root._apply = apply; if (dkey) forms.set(dkey, root);
	if (saved) apply(saved);
	paint();
	// The whole card by keyboard (Ben, 2026-11-16: "fully navigable by keyboard arrow keys and such"): ↑↓ walk the options, text
	// boxes and the Send button of the card on screen; ←→ (outside a text box) go to the previous / next question (with one
	// question they walk the options); Enter or Space picks the focused option; 1-9 picks that option of the question on screen;
	// a single-choice pick moves on to the next question; ⌘↵ sends; Esc goes back to the message box.
	const stops = () => [...blocks[cur].querySelectorAll('.qopt, .qother:not([hidden]), .linkish'), ...root.querySelectorAll('.qoverall:not([hidden]), .qfoot .linkish, .qsend')].filter((el) => !el.disabled && el.offsetParent);
	const isText = (el) => el.matches?.('input, textarea');
	if (!n) return root;
	root._focus = (scroll = true) => { focusCard(cur); if (scroll) blocks[cur].scrollIntoView({ block: 'nearest' }); };
	// select an option of a single-choice question without the slide a click makes
	const choose = (b) => { const qi = blocks.indexOf(b.closest('.qblock')), p = picks[qi]; if (qi < 0 || p.sel.has(b.dataset.l)) return; p.sel.clear(); p.sel.add(b.dataset.l); toNote(qi); for (const x of blocks[qi].querySelectorAll('.qopt')) x.classList.toggle('on', p.sel.has(x.dataset.l)); ready(); };
	const nextQuestion = () => {
		const after = picks.findIndex((p, i) => i > cur && !isDone(p)), any = picks.findIndex((p) => !isDone(p));
		if (multi && cur < n - 1) go(after >= 0 ? after : cur + 1, true);
		else if (any >= 0 && any !== cur) go(any, true);
		else (sendBtn.disabled ? (overall.hidden ? addOverall : overall) : sendBtn)?.focus?.();
	};
	root.addEventListener('keyup', (e) => { if (e.key === ' ' && e.target.matches?.('.qopt')) e.preventDefault(); });
	// 1-9 from the empty message box (Ben, 2026-11-19: "card keys from message box"): pick on the question on screen
	root._pick = (k) => { const opt = blocks[cur].querySelectorAll('.qopt')[k - 1]; if (!opt) return false; opt.focus({ preventScroll: true }); opt.click(); return true; };
	root.addEventListener('keydown', (e) => {
		if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && letter(e, 'D')) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) decline(); return; } // ⌃D declines
		if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
		const t = e.target, text = isText(t);
		const inCard = blocks[cur].contains(t);
		// Tab / ⇧Tab move between the questions (Ben, 2026-11-19: "Enter/Tab move on"); from the last one Tab goes on to Send
		if (multi && e.key === 'Tab' && inCard && (e.shiftKey ? cur > 0 : true)) {
			e.preventDefault(); e.stopPropagation();
			if (e.shiftKey) go(cur - 1, true);
			else if (cur < n - 1) go(cur + 1, true);
			else (sendBtn.disabled ? (overall.hidden ? addOverall : overall) : sendBtn)?.focus?.();
			return;
		}
		// Enter / Space on an option go on to the next question (Ben, 2026-11-19: "enter/space should advance to next question"),
		// picking the option first in a single-choice question; in a pick-any question Space toggles the option and Enter moves on
		if ((e.key === 'Enter' || e.key === ' ') && t.matches?.('.qopt') && !e.repeat) {
			e.preventDefault(); e.stopPropagation();
			const q = ev.questions[cur];
			if (q?.multiSelect && e.key === ' ') { t.click(); return; }
			if (!q?.multiSelect) choose(t);
			nextQuestion(); return;
		}
		// Backspace on an option clears that question's picks
		if (e.key === 'Backspace' && t.matches?.('.qopt')) { e.preventDefault(); e.stopPropagation(); picks[cur].sel.clear(); for (const x of blocks[cur].querySelectorAll('.qopt')) x.classList.remove('on'); ready(); return; }
		// type to answer (Ben, 2026-11-19): a letter on an option starts "Something else" with it; 0 just goes there
		if (!text && inCard && e.key.length === 1 && /\S/.test(e.key) && !/^[1-9]$/.test(e.key)) {
			const other = blocks[cur].querySelector('input.qother');
			if (other) {
				e.preventDefault(); e.stopPropagation(); other.focus({ preventScroll: true });
				if (e.key !== '0') { other.value += e.key; other.setSelectionRange(other.value.length, other.value.length); other.dispatchEvent(new Event('input', { bubbles: true })); }
				return;
			}
		}
		if (e.key === 'Escape' && !$input.disabled) { e.preventDefault(); e.stopPropagation(); $input.focus({ preventScroll: true }); return; }
		// every arrow walks the options (Ben, 2026-11-19: "arrows should navigate selections"; ←→ used to change question, which
		// fought the options laid side by side); questions move with Enter / Space, Tab / ⇧Tab and the ‹ › buttons
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (!text && (e.key === 'ArrowRight' || e.key === 'ArrowLeft'))) {
			const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight';
			// inside a note, the arrows move the caret until it is on the first / last line
			if (t.matches?.('textarea') && t.value && (fwd ? t.value.indexOf('\n', t.selectionEnd) >= 0 : t.value.lastIndexOf('\n', t.selectionStart - 1) >= 0)) return;
			const all = stops(), i = all.indexOf(t), to = all[i < 0 ? 0 : i + (fwd ? 1 : -1)];
			e.preventDefault(); e.stopPropagation();
			if (to) {
				to.focus({ preventScroll: true }); to.scrollIntoView({ block: 'nearest' });
				// in a single-choice question the selection follows the arrows, like radio buttons
				if (to.matches('.qopt') && blocks[cur].contains(to) && !ev.questions[cur]?.multiSelect) choose(to);
			}
		} else if (!text && /^[1-9]$/.test(e.key)) {
			const opt = blocks[cur].querySelectorAll('.qopt')[Number(e.key) - 1];
			if (opt) { e.preventDefault(); e.stopPropagation(); opt.focus({ preventScroll: true }); opt.click(); }
		} else if (e.key === 'Home' && !text) { e.preventDefault(); stops()[0]?.focus(); }
		else if (e.key === 'End' && !text) { e.preventDefault(); stops().at(-1)?.focus(); }
		else if (e.key === 'Enter' && t.matches?.('input.qother')) { e.preventDefault(); nextQuestion(); }
	});
	// a pick in a single-choice question slides on to the next question (by mouse and touch too: that is the carousel); only the
	// keyboard's focus follows to the Send button after the last one
	root.addEventListener('click', (e) => {
		const o = e.target.closest?.('.qopt'); if (!o) return;
		const qi = blocks.indexOf(o.closest('.qblock')); if (qi < 0 || ev.questions[qi]?.multiSelect) return;
		if (e.detail === 0) nextQuestion();
		else if (multi) { const after = picks.findIndex((p, i) => i > qi && !isDone(p)), any = picks.findIndex((p) => !isDone(p)); const to = after >= 0 ? after : any; clearTimeout(slideT); if (to >= 0 && to !== qi) slideT = setTimeout(() => { if (cur === qi) go(to); }, 260); }
	});
	// ...unless he goes on in that card: a click into its text boxes or notes keeps him there
	let slideT;
	for (const t of ['focusin', 'input']) root.addEventListener(t, (e) => { if (!e.target.closest?.('.qopt')) clearTimeout(slideT); }); root.addEventListener('focusout', (e) => { if (isText(e.target)) keep(true); }); // leaving a box sends what it holds (after both devices typed in it, his text was not sent)
	// it takes the keyboard when it appears, unless you are in the middle of typing something
	if (fine) requestAnimationFrame(() => { const a = document.activeElement; if (root.isConnected && (a === document.body || (a === $input && !$input.value.trim()) || !a)) focusCard(cur); });
	return root;
}
// Claude waiting on a card (wait_for_answer, Ben 2026-11-19: "optionally block on a timer or indefinitely"): the card says so,
// with the time left on a timer; status.asksHeld = [{id, until}]
let heldTick = 0;
function paintHeld(st) {
	const held = new Map((st?.asksHeld || []).map((x) => [x.id, x.until]));
	const draw = () => {
		let timed = false;
		for (const c of $log.querySelectorAll('.qcard')) {
			const line = c.querySelector('.qheld'); if (!line) continue;
			if (!held.has(c.dataset.req)) { if (!line.classList.contains('qgo')) line.hidden = true; continue; } // qgo: paintCarry's line
			const until = held.get(c.dataset.req), left = until ? Math.max(0, Math.round((until - Date.now()) / 1000)) : null;
			if (until) timed = true;
			line.hidden = false; line.classList.remove('qgo');
			line.textContent = left == null ? 'Claude is waiting for your answer before it goes on' : `Claude is waiting for your answer · ${left >= 3600 ? `${Math.floor(left / 3600)} h ${Math.floor((left % 3600) / 60)} min` : left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : `${left} s`} left`;
		}
		return timed;
	};
	clearInterval(heldTick); heldTick = 0; paintCarry(st);
	if (draw()) heldTick = setInterval(() => { if (!draw()) { clearInterval(heldTick); heldTick = 0; } }, 1000);
}
// Claude going on WITHOUT the answer (Ben, 2026-11-24: "when Claude keeps going without an answer to a question card, make that
// clear in the chat, so Ben can see it's continuing without a response"). A card of the chat's own Claude does not block (it was told
// "Question card posted" and carries on; only wait_for_answer holds it), so an open card it is not waiting on says so in the card's
// top line (muted, `.qheld.qgo`): while the chat works "Claude is carrying on without your answer", once the turn is over "Claude
// finished without your answer". The card's "Asked here" marker in the chat says "Claude carried on" once anything was drawn after
// it. A held card keeps paintHeld's "Claude is waiting" line. Subagents' cards and approvals do block, and are left alone.
let carryRaf = 0;
function carrySoon() { if (!carryRaf) carryRaf = requestAnimationFrame(() => { carryRaf = 0; paintCarry(); }); }
function paintCarry(st = S.status) {
	if (st && st.id && st.id !== S.current) return;
	const held = new Set((st?.asksHeld || []).map((x) => x.id)), state = st?.state;
	for (const c of $log.querySelectorAll('.qdock > .qcard')) {
		if (!c._async) continue;
		const line = c.querySelector('.qheld'), m = c._marker, mine = !held.has(c.dataset.req);
		let n = m?.isConnected ? m.nextElementSibling : null; while (n && (n === app.R?.workingEl || n.classList.contains('qdock') || n.classList.contains('qmark') || n.classList.contains('user'))) n = n.nextElementSibling; // his own message is not Claude carrying on
		const went = mine && !!n, go = m?.querySelector('.qmgo');
		m?.classList.toggle('carried', went); if (go) go.textContent = went ? 'Claude carried on · answer below ↓' : 'answer below ↓';
		if (!line || !mine) continue;
		const text = state === 'running' ? 'Claude is carrying on without your answer. It gets it whenever you send it.' : state === 'idle' || state === 'asleep' ? 'Claude finished without your answer. Answering starts a new turn.' : '';
		line.classList.toggle('qgo', !!text); line.hidden = !text; if (text && line.textContent !== text) line.textContent = text;
	}
}
// A secret form (lib/secrets.mjs; Ben, 2026-11-19: "the secret goes straight from the form to a mode-600 file and never into chat,
// logs, or model context"). The value lives in this one field until Save sends it in one request; the field is not a <form>, is
// never saved as a draft or in localStorage, is emptied and removed once saved, and nothing the page shows afterwards holds it.
// What is typed into an open secret form survives the form being drawn again (a chat switch, a fresh copy of the chat; Ben, 2026-12-03)
// without leaving a form field: the page remembers each open form's fields (the elements, never a value), a redraw copies what the
// newest one holds into the new fields and empties the old ones that are off the page, and typing in a copy still on screen (about to be
// replaced) follows into the newest. Save, Cancel and the form settling empty them all. A reload starts empty: nothing is stored anywhere.
const typedIn = new Map(); // '<chat>:<form>' -> [drawings, newest last], each the list of its fields
function keepTyped(id, fields) {
	const key = `${S.current}:${id}`, all = typedIn.get(key) || [], last = all.at(-1);
	if (last) fields.forEach((f, i) => { if (f && last[i]?.value) f.value = last[i].value; });
	for (const d of all) if (!d.some((f) => f?.isConnected)) for (const f of d) if (f) f.value = '';
	typedIn.set(key, [...all.filter((d) => d.some((f) => f?.isConnected)), fields]);
	fields.forEach((f, i) => f?.addEventListener('input', () => { const now = typedIn.get(key)?.at(-1); if (now && now !== fields && now[i]) now[i].value = f.value; }));
	return () => forgetTyped(key);
}
function forgetTyped(key) { for (const d of typedIn.get(key) || []) for (const f of d) if (f) f.value = ''; typedIn.delete(key); } // saved, cancelled or settled
function secretCard(ev) {
	closeLive(); closeGroup();
	const record = (st, res = {}) => h('div', { class: 'done' }, st === 'saved' && (res.vault || ev.vault) ? ['Saved to the vault as ', h('code', null, res.vault || ev.vault), `${res.replaced || ev.replaced ? ' (replaced the old one)' : ''}. Claude was told it is there, not what it is.`] : st === 'saved' ? ['Saved to ', h('code', null, res.path || ev.path), ` (mode 600${res.replaced || ev.replaced ? ', replaced the old file' : ''}). Claude was told it is there, not what it is.`]
		: st === 'withdrawn' ? (/^RAM-only form expired/.test(res.reason || ev.reason || '') ? `Expired: ${(res.reason || ev.reason).replace(/^RAM-only form expired \(([^)]*)\);?.*$/, '$1')}. It was RAM-only, so nothing was kept. Ask Claude for a new form.` : `Withdrawn${(res.by || ev.by) === 'build' ? '' : ' by Claude'}${res.reason || ev.reason ? `: ${res.reason || ev.reason}` : ''}. Nothing was saved.`) : 'Cancelled. Nothing was saved.'); // withdrawn: cancel_secret (lib/asktools.mjs); expired: a RAM-only form's folder went (lib/asks.mjs expireRamForms)
	// Passwords mode (request_secret passwords: true; Ben, 2026-11-27): a login-shaped form, the only shape iPhone Safari fills
	// from Apple Passwords via Other Passwords (spike on a pages site: a <form> with an EMPTY
	// username field and a current-password field filled; a password field alone, a pre-filled username and the masked text
	// field were offered Passwords but did not fill). Mac Safari offered nothing, so there it is copy and paste as before.
	const PW = Boolean(ev.passwords) && !ev.multiline;
	const head = [h('div', { class: 'ct' }, PW ? 'Claude needs a password from Apple Passwords' : 'Claude needs a secret'), h('div', { class: 'stitle' }, ev.label || 'a secret'),
		PW && ev.site ? h('div', { class: 'ssite' }, 'Login for ', h('b', null, ev.site)) : null, ev.note ? h('div', { class: 'why' }, ev.note) : null];
	if (Array.isArray(ev.fields)) { secretFields(ev, record); return; }
	if (ev.state && ev.state !== 'open') { forgetTyped(`${S.current}:${ev.reqId}`); append(h('div', { class: 'card scard' }, ...head, record(ev.state))); return; } asking(`Claude is asking for a secret: ${ev.label || 'a secret'}`); // settled while he was elsewhere: an older drawing's typing goes
	// Hidden by CSS (-webkit-text-security) on a plain text field, not type=password: a password field makes Safari offer a
	// generated password and Chrome/iCloud Keychain offer to save it (review 2026-11-19). A browser that cannot mask gets
	// type=password for one line; a multi-line field there shows its text, and says so.
	const MASK = typeof CSS !== 'undefined' && CSS.supports?.('-webkit-text-security', 'disc');
	const quiet = { placeholder: 'Paste or type it here', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', 'data-form-type': 'other', 'aria-label': ev.label || 'secret' };
	// the login name only helps Safari treat this as a login form; it is never sent, and starts empty (a filled one stopped the fill)
	const user = PW ? h('input', { class: 'qother sfield suser', type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', placeholder: 'Login name (optional, not saved)', 'aria-label': 'Login name, not saved' }) : null;
	const field = PW
		? h('input', { class: 'qother sfield', type: 'password', name: 'password', autocomplete: 'current-password', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', placeholder: 'Tap, then the key icon: Other Passwords', 'aria-label': 'Password' })
		: ev.multiline
		? h('textarea', { class: 'qother sfield' + (MASK ? ' masked' : ''), rows: '4', ...quiet })
		: h('input', { class: 'qother sfield' + (MASK ? ' masked' : ''), type: MASK ? 'text' : 'password', ...quiet });
	const show = h('button', { class: 'linkish sshow', type: 'button', 'aria-pressed': 'false', hidden: ev.multiline && !MASK, onclick: () => {
		const on = show.getAttribute('aria-pressed') !== 'true'; show.setAttribute('aria-pressed', String(on)); show.textContent = on ? 'Hide' : 'Show';
		if (MASK && !PW) field.classList.toggle('masked', !on); else field.type = on ? 'text' : 'password';
		field.focus({ preventScroll: true });
	} }, 'Show');
	const row = h('div', { class: 'row' });
	const busy = (on) => { for (const b of row.querySelectorAll('button')) b.disabled = on; field.disabled = on; if (user) user.disabled = on; };
	const wipe = () => { field.value = ''; if (user) user.value = ''; dropTyped?.(); };
	const save = async () => {
		if (!field.value.trim()) { field.focus(); return; }
		busy(true);
		try { await api('POST', `/api/sessions/${S.current}/secret`, { id: ev.reqId, value: field.value }); wipe(); }
		catch (e) { busy(false); fail(e); }
	};
	const cancel = async () => { busy(true); try { await api('POST', `/api/sessions/${S.current}/secret`, { id: ev.reqId, cancel: true }); wipe(); } catch (e) { busy(false); fail(e); } };
	const keys = (e) => {
		if (e.key === 'Enter' && !e.isComposing && (!ev.multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); save(); }
		else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $input.focus({ preventScroll: true }); }
	};
	field.addEventListener('keydown', keys); user?.addEventListener('keydown', keys);
	const dropTyped = keepTyped(ev.reqId, [field, user]);
	row.append(h('button', { class: 'btn no', type: 'button', onclick: cancel }, 'Cancel'), h('button', { class: 'btn go', type: 'button', onclick: save }, 'Save'));
	const body = h('div', { class: 'sbody' },
		h('div', { class: 'spath' }, 'Goes straight to ', ev.vault ? ['the vault as ', h('code', null, ev.vault), ev.replace ? ', replacing what is there' : '', '. No file is made.'] : [h('code', null, ev.path), ev.replace ? ', replacing the file there' : '', ', readable only by you (mode 600).']),
		PW
			// a real <form> so Safari sees a login; submitting never navigates (save() posts it like any form)
			? h('form', { class: 'sform', autocomplete: 'on', action: '#', onsubmit: (e) => { e.preventDefault(); save(); } }, user, h('div', { class: 'sfrow' }, field, show))
			: h('div', { class: 'sfrow' }, field, show),
		PW ? h('div', { class: 'sfine' }, `iPhone: tap the password field, then the key icon above the keyboard, Other Passwords, Face ID, and pick ${ev.site ? `the ${ev.site} login` : 'the login'}. Mac: copy it from the Passwords app and paste it here. Only the password is saved. `) : null,
		h('div', { class: 'sfine' }, 'Claude, this chat and the logs only learn that it was saved. ', ev.multiline && !MASK ? 'This browser cannot hide what is typed here. ' : '', ev.multiline ? '⌃↵ saves.' : 'Enter saves.'),
		row);
	const card = h('div', { class: 'card scard' }, ...head, body);
	app.R.cards.set(ev.reqId, (res) => { wipe(); body.replaceWith(record(res.secret === 'saved' || res.secret === 'withdrawn' ? res.secret : 'cancelled', res)); });
	append(card);
}

// A form with several fields (request_secret fields; Ben, 2026-12-03: "one form can hold n inputs … shown as one card with one
// Save"): a hidden field per entry, each with its label, hint and file, one Save that posts every value in ONE request
// ({id, values}), each to its own file. Same rules as one secret: masked text fields outside a <form>, never a draft or in
// localStorage, all emptied on save, cancel and resolve. Enter in a one-line field goes to the next empty one, then saves.
function secretFields(ev, record) {
	const n = ev.fields.length;
	const head = [h('div', { class: 'ct' }, n === 1 ? 'Claude needs a secret' : `Claude needs ${n} secrets`), h('div', { class: 'stitle' }, ev.label || 'secrets'), ev.note ? h('div', { class: 'why' }, ev.note) : null];
	const done = (st, res = {}) => st !== 'saved' ? record(st, res) : h('div', { class: 'done' }, ev.fields.every((x) => x.vault) ? (n === 1 ? 'Saved to the vault. ' : `Saved ${n} values to the vault. `) : n === 1 ? 'Saved to its own file (mode 600). ' : `Saved ${n} values, each to its own file (mode 600). `, 'Claude was told where, not what.',
		h('ul', { class: 'sdone' }, ...ev.fields.map((x, i) => h('li', null, `${x.label}: `, h('code', null, res.fields?.[i]?.vault || res.fields?.[i]?.path || x.vault || x.path), res.fields?.[i]?.replaced || x.replaced ? (x.vault ? ' (replaced the old one)' : ' (replaced the old file)') : ''))));
	if (ev.state && ev.state !== 'open') { forgetTyped(`${S.current}:${ev.reqId}`); append(h('div', { class: 'card scard' }, ...head, done(ev.state))); return; } asking(`Claude is asking for ${n === 1 ? 'a secret' : `${n} secrets`}: ${ev.label || 'secrets'}`);
	const MASK = typeof CSS !== 'undefined' && CSS.supports?.('-webkit-text-security', 'disc');
	const quiet = { autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', 'data-form-type': 'other' };
	const ins = ev.fields.map((x, i) => {
		const a = { ...quiet, id: `sf-${ev.reqId}-${i}`, placeholder: x.placeholder || 'Paste or type it here', 'aria-label': x.label };
		const field = x.multiline ? h('textarea', { class: 'qother sfield' + (MASK ? ' masked' : ''), rows: '3', ...a }) : h('input', { class: 'qother sfield' + (MASK ? ' masked' : ''), type: MASK ? 'text' : 'password', ...a });
		const show = h('button', { class: 'linkish sshow', type: 'button', 'aria-pressed': 'false', 'aria-label': `Show ${x.label}`, hidden: x.multiline && !MASK, onclick: () => {
			const on = show.getAttribute('aria-pressed') !== 'true'; show.setAttribute('aria-pressed', String(on)); show.textContent = on ? 'Hide' : 'Show';
			if (MASK) field.classList.toggle('masked', !on); else field.type = on ? 'text' : 'password';
			field.focus({ preventScroll: true });
		} }, 'Show');
		const block = h('div', { class: 'sfld' }, h('label', { class: 'sflabel', for: a.id }, x.label), x.note ? h('div', { class: 'sfnote' }, x.note) : null,
			h('div', { class: 'sfrow' }, field, show), h('div', { class: 'spath' }, x.vault ? 'Goes to the vault as ' : 'Goes to ', h('code', null, x.vault || x.path), x.replace ? (x.vault ? ', replacing what is there' : ', replacing the file there') : ''));
		return { x, field, block };
	});
	const dropTyped = keepTyped(ev.reqId, ins.map((f) => f.field));
	const row = h('div', { class: 'row' });
	const busy = (on) => { for (const b of row.querySelectorAll('button')) b.disabled = on; for (const f of ins) f.field.disabled = on; };
	const wipe = () => { for (const f of ins) f.field.value = ''; dropTyped?.(); };
	const empty = () => ins.find((f) => !f.field.value.trim());
	const save = async () => {
		const e = empty(); if (e) { e.field.focus(); return; }
		busy(true);
		try { await api('POST', `/api/sessions/${S.current}/secret`, { id: ev.reqId, values: ins.map((f) => f.field.value) }); wipe(); }
		catch (err) { busy(false); fail(err); }
	};
	const cancel = async () => { busy(true); try { await api('POST', `/api/sessions/${S.current}/secret`, { id: ev.reqId, cancel: true }); wipe(); } catch (e) { busy(false); fail(e); } };
	for (const f of ins) f.field.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' && !e.isComposing && (e.metaKey || e.ctrlKey || !f.x.multiline)) {
			e.preventDefault(); e.stopPropagation();
			const next = !(e.metaKey || e.ctrlKey) && (ins.slice(ins.indexOf(f) + 1).find((g) => !g.field.value.trim()) || empty());
			if (next && next !== f) next.field.focus(); else save();
		} else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $input.focus({ preventScroll: true }); }
	});
	row.append(h('button', { class: 'btn no', type: 'button', onclick: cancel }, 'Cancel'), h('button', { class: 'btn go', type: 'button', onclick: save }, 'Save'));
	const body = h('div', { class: 'sbody' }, ...ins.map((f) => f.block),
		h('div', { class: 'sfine' }, 'Each value goes straight to its own file, readable only by you (mode 600). Claude, this chat and the logs only learn that they were saved. ',
			!MASK && ev.fields.some((x) => x.multiline) ? 'This browser cannot hide what is typed in a multi-line field. ' : '', n > 1 ? 'Enter goes to the next field; ⌃↵ saves.' : 'Enter saves.'),
		row);
	app.R.cards.set(ev.reqId, (res) => { wipe(); body.replaceWith(done(res.secret === 'saved' || res.secret === 'withdrawn' ? res.secret : 'cancelled', res)); });
	append(h('div', { class: 'card scard' }, ...head, body));
}

function questionCard(ev) {
	closeLive(); closeGroup();
	// already settled: its answer was drawn first (a newer stretch of the history comes in before an older one)
	const early = qres().get(ev.reqId);
	if (early) { app.R.thoughts = []; dropDraft(ev.reqId); append(answeredQuestion(ev.questions, early)); return; }
	// Claude often asks right after thinking, with the answer and its reasons only in that thought (Sean, 2026-10-24: "commit
	// and push it?" with nothing said about what "it" was; 11 of 11 Fable cards in a probe came that way). The thoughts since its
	// last action or words sit on the card, so it reads with its context: the first lines, the rest a tap away.
	let why = null;
	if (app.R.thoughts.length) {
		const th = h('div', { class: 'think qclamp' }, h('div', null, app.R.thoughts.join('\n\n').trim()));
		const more = h('button', { class: 'linkish qwmore', type: 'button', hidden: true, onclick: () => { const open = th.classList.toggle('qclamp'); more.textContent = open ? 'Show all' : 'Show less'; } }, 'Show all');
		why = h('div', { class: 'qwhy' }, h('div', { class: 'qwl' }, 'What Claude was thinking'), th, more);
		// decided once the box is on screen and laid out (a card built off screen, or under the board, measures 0)
		const decide = () => { if (!th.clientHeight) return false; if (th.scrollHeight > th.clientHeight + 2) more.hidden = false; else th.classList.remove('qclamp'); return true; };
		if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => { if (decide()) ro.disconnect(); }); ro.observe(th); } else requestAnimationFrame(decide);
	}
	app.R.thoughts = []; { const n = ev.questions?.length || 0, q = ev.questions?.[0]; asking(`Claude is asking: ${q?.question || q?.header || 'a question'}${n > 1 ? ` (1 of ${n} questions)` : ''}`); }
	const qf = questionForm(ev), card = h('div', { class: 'card qcard' }, why, h('div', { class: 'qheld', hidden: true }), qf);
	card.dataset.req = ev.reqId; card._async = !!ev.async;
	// An open card waits at the bottom of the chat, under the newest messages (Ben, 2026-11-19: "question cards should stick to the
	// bottom of the chat, and also show the spot in the chat where each one was added"): the card goes in the dock, and a marker
	// stays where it was asked. Once settled, the marker becomes the folded record and the card leaves the dock.
	const q0 = ev.questions[0]?.question || 'A question', n = ev.questions.length;
	const marker = h('button', { class: 'qmark', type: 'button', title: 'Go to the question card', onclick: () => qShowCard(card) },
		h('span', { class: 'qmi' }, '?'), h('span', { class: 'qmt' }, n > 1 ? `Asked ${n} questions here` : `Asked here: ${q0}`), h('span', { class: 'qmgo' }, 'answer below ↓'));
	marker.dataset.req = ev.reqId;
	card._marker = marker;
	card._born = performance.now();
	card._settle = (res) => { if (card._settled) return; card._settled = true; dropDraft(ev.reqId, qf); if (app.sheetOwner === ev.reqId) closeSheet(); const rec = answeredQuestion(ev.questions, res); if (marker.parentNode) marker.replaceWith(rec); card.remove(); qDockTidy(); };
	app.R.cards.set(ev.reqId, card._settle);
	append(marker);
	qDock().append(card);
	if (!app.R.catching && !app.R.target) scrollDown();
	qBarSoon(); carrySoon();
	if (S.status?.asksHeld?.length) paintHeld(S.status);
}
// the dock: the last thing in the chat (after the working line), holding the open question cards, oldest first. An older stretch
// of history being drawn (R.older) puts its cards in the chat's own dock, not in the stretch.
// a settled card's draft goes (nothing is pushed when it had none); its drawing is let go of
function dropDraft(id, root) { const key = S.current && `${S.current}:${id}`; if (!key) return; if (!root || forms.get(key) === root) forms.delete(key); cardDraftSet(key, null, true); }
// a draft changed by another browser (composer.js cardIn), or by another drawing of the same card on this page (a fresh copy of the chat
// built while the old one is still on screen): the newest drawing takes it (apply() leaves alone the text box he is typing in)
function cardDraftIn(key, d, from) { const f = forms.get(key); if (f && f !== from) f._apply(d, !!from); }
function qDock() {
	const box = app.R.older ? $log : (app.R.target || $log);
	let d = dockOf(box);
	if (!d) { d = h('div', { class: 'qdock' }); box.append(d); }
	return d;
}
// Cards that are no longer waiting must not pile up in the dock (Ben, 2026-11-19: "question cards are piling up at the bottom of the
// chat. Answered, declined, cancelled, and stale ones should clear out of the view"). Three ways one used to stay:
//   1. its answer was drawn before it: the history comes in newest stretch first, so an answer in a newer stretch than its card
//      found no card, and the card then came in open. Every answer is now remembered per chat (qres) and a card drawn after its
//      answer is drawn folded;
//   2. an older stretch's cards were dropped with that stretch's renderer, so a later live answer found nothing (now merged);
//   3. a card whose turn was cut off (Stop, a crash, a restart) has no answer in the transcript at all. The server is the judge:
//      status.askIds (open cards that do not hold the chat) plus status.pending (cards a running claude waits on). A docked card in
//      neither, once a status newer than the card has come, folds as "No longer waiting" (qReconcile).
function qres(reset) { if (reset || S.qresFor !== S.current) { S.qresFor = S.current; S.qresMap = new Map(); } return S.qresMap; }
function qResolved(ev) { qres().set(ev.reqId, ev); (app.R.cards.get(ev.reqId) || [...$log.querySelectorAll('.qdock > .qcard')].find((c) => c.dataset.req === ev.reqId)?._settle)?.(ev); }
function qReconcile(st, force) {
	if (!st || !Array.isArray(st.askIds) || st.id !== S.current) return; // an older server sends no askIds: leave the cards alone
	const open = new Set([...st.askIds, ...(st.pending || [])]);
	for (const c of [...$log.querySelectorAll('.qdock > .qcard')]) if (!open.has(c.dataset.req) && (force || (c._born || 0) < (S.statusAt || 0))) c._settle?.({ cancelled: true, stale: true });
}
// The record goes where the marker is, wherever that is (Ben, 2026-11-19, a screenshot of answered records piled under the newest
// reply): it used to check marker.isConnected and otherwise put the record in the CARD's place, the dock; but a marker is off the
// page whenever history is built out of view (an older stretch filling in, the fresh copy built behind a cached chat), so every card
// answered earlier in the history ended up at the bottom as a record. A record never goes in the dock.
function qDockTidy() { for (const d of document.querySelectorAll('.qdock')) if (!d.children.length) d.remove(); qBarSoon(); }
// While the open card is scrolled out of view, a one-line bar above the message box stands in for it (Ben, 2026-11-19: "shrink to a
// bar"): the question, how many more wait, Answer. A tap (or Enter) brings the card up at the bottom of the chat; at the bottom, or
// once the card is on screen, the bar goes.
let qbarRaf = 0;
function qBarSoon() { if (!qbarRaf) qbarRaf = requestAnimationFrame(() => { qbarRaf = 0; paintQBar(); }); }
function qCardInView(c, lr = $log.getBoundingClientRect()) {
	// where a docked card is going, not where its glide draws it this frame (2026-11-27): a card sliding up into view counted as away,
	// and the bar flashed up for half a second, which resized the chat and moved the end
	const d = c.closest('.qdock'), ty = d ? new DOMMatrixReadOnly(getComputedStyle(d).transform).m42 || 0 : 0;
	const r = c.getBoundingClientRect(), seen = Math.min(r.bottom - ty, lr.bottom) - Math.max(r.top - ty, lr.top);
	return seen >= Math.min(160, r.height * 0.5);
}
let qbarHold = 0, qbarHoldT = 0; // until then the bar stays away: hiding it mid-scroll resizes the chat and cuts a smooth scroll short
function qShowCard(c) {
	qbarHold = Date.now() + 1200; const bar = $('qbar'); if (bar && !bar.hidden) { bar.hidden = true; bar.replaceChildren(); }
	const lr = $log.getBoundingClientRect(), r = c.getBoundingClientRect(), max = $log.scrollHeight - $log.clientHeight;
	// a docked card goes all the way to the end, following again, when everything from its top to the end fits on screen (2026-11-27:
	// aiming 16 px past its bottom stopped short of the end, so following stayed off and the chat's next message pushed the card back
	// out of view). Following then keeps it on screen whatever comes in above the dock. A card with more below it than that keeps its spot.
	const tall = c.offsetHeight > $log.clientHeight - 24, toEnd = $log.scrollHeight - ($log.scrollTop + r.top - lr.top);
	const top = Math.min(max, Math.max(0, tall ? $log.scrollTop + r.top - lr.top - 12 : c.closest('.qdock') && toEnd <= $log.clientHeight - 12 ? max : $log.scrollTop + r.bottom - lr.bottom + 16));
	if (top >= max - 2) { app.stuck = true; $log.scrollTo({ top, behavior: smooth() }); } // the dock is the end of the chat: back at the bottom, following again
	else jumpTo(c, top); // short of the end: let go of it, and keep the card there while messages go in above the dock (the jump anchor, js/session.js)
	const qf = c.querySelector('.qform'); if (fine && qf?._focus) qf._focus(false); // focus without a scroll of its own: that would cut the smooth one short
}
function paintQBar() {
	const bar = $('qbar'); if (!bar) return;
	const cards = $log.isConnected && !$log.closest('[hidden]') ? [...$log.querySelectorAll('.qdock > .qcard')] : [];
	const lr = $log.getBoundingClientRect(), away = cards.filter((c) => !qCardInView(c, lr));
	if (!away.length || Date.now() < qbarHold || away.length < cards.length && cards.some((c) => qCardInView(c, lr))) { if (Date.now() < qbarHold && !qbarHoldT) qbarHoldT = setTimeout(() => { qbarHoldT = 0; qBarSoon(); }, qbarHold - Date.now() + 20); if (!bar.hidden) { bar.hidden = true; bar.replaceChildren(); } return; }
	const c = away[0], qs = c.querySelectorAll('.qblock .qq'), q = qs[0]?.textContent || 'A question', more = away.length - 1;
	const held = !c.querySelector('.qheld')?.hidden;
	bar.replaceChildren(h('button', { class: 'qbar', type: 'button', title: 'Show the question card', onclick: () => qShowCard(c) },
		h('span', { class: 'qmi' }, '?'),
		h('span', { class: 'qbt' }, (held ? 'Claude is waiting: ' : '') + q + (qs.length > 1 ? ` (+${qs.length - 1} on this card)` : '')),
		more ? h('span', { class: 'qbn' }, `+${more} more`) : null,
		h('span', { class: 'qbgo' }, 'Answer ↓')));
	bar.hidden = false;
}

// Once answered or dismissed, a question folds into one line like a step group, and opens to the questions as they were
// asked, with what was picked marked (Sean, 2026-10-23: the card used to keep only the answers, a dismissed one nothing at all).
function answeredQuestion(questions, res) {
	const n = questions.length, ans = res.answers || {}, q0 = questions[0]?.question || '';
	const how = res.withdrawn ? (res.by === 'build' ? 'withdrawn' : 'withdrawn by Claude') : res.declined ? 'declined' : res.stale ? 'no longer waiting' : 'dismissed';
	const sum = res.cancelled ? (n > 1 ? `${n} questions, ${how}` : `${how[0].toUpperCase() + how.slice(1)}: ${q0}`)
		: (n > 1 ? `Answered ${n} questions` : `${q0} → ${ans[q0] || 'no option picked'}`) + (res.note || Object.values(res.notes || {}).some(Boolean) ? ' · with a note' : ''); // folded, the note is otherwise out of sight
	const body = h('div', { class: 'steps qrecord' + (n > 1 ? ' multi' : ''), hidden: true }, questions.map((q) => {
		const a = ans[q.question];
		// the answer as the CLI recorded it: picked labels joined with ", ", plus whatever was typed under "Something else"
		const picked = new Set((q.options || []).map((o) => o.label).filter((l) => a != null && (a === l || a.split(', ').includes(l))));
		const typed = a && !picked.has(a) ? a.split(', ').filter((x) => !picked.has(x)).join(', ') : '';
		return h('div', { class: 'qr' }, q.header ? h('div', { class: 'qhead' }, q.header) : null, h('div', { class: 'qq' }, q.question),
			h('div', { class: 'qopts' }, (q.options || []).map((o) => h('div', { class: 'qopt' + (picked.has(o.label) ? ' on' : '') }, h('b', null, (picked.has(o.label) ? '✓ ' : '') + o.label), o.description ? h('span', null, o.description) : null))),
			typed ? h('div', { class: 'qtyped' }, h('div', { class: 'lbl' }, 'You wrote'), h('div', null, typed)) : null,
			res.notes?.[q.question] ? h('div', { class: 'qanote' }, `Note: ${res.notes[q.question]}`) : null,
			!res.cancelled && !a && !res.notes?.[q.question] ? h('div', { class: 'qanote' }, 'No option picked') : null);
	}), res.note ? h('div', { class: 'qr' }, h('div', { class: 'lbl' }, res.declined ? 'Why you declined' : 'Your note'), h('div', { class: 'qanote c-inherit' }, res.note)) : null,
	res.withdrawn ? h('div', { class: 'qr' }, h('div', { class: 'lbl' }, res.by === 'build' ? 'Withdrawn' : 'Withdrawn by Claude'), res.reason ? h('div', { class: 'qanote c-inherit' }, res.reason) : null) : null);
	const el = h('div', { class: 'group qdone' + (res.cancelled ? ' dismissed' : ' done') + (res.declined ? ' declined' : '') + (res.withdrawn ? ' withdrawn' : '') });
	const chip = h('button', { class: 'gchip', type: 'button', 'aria-expanded': 'false', onclick: () => { const open = body.hidden; body.hidden = !open; el.classList.toggle('open', open); chip.setAttribute('aria-expanded', String(open)); } }, h('span', { class: 'gi' }), h('span', { class: 'gsum' }, sum), h('span', { class: 'chev' }, '›'));
	el.append(chip, body);
	return el;
}

return { permissionCard, permAnalysis, planCard, paintHeld, carrySoon, secretCard, questionCard, qres, qResolved, qReconcile, qBarSoon, qShowCard, cardDraftIn };
}
