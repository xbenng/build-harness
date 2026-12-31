// Stashed messages (Ben, 2026-11-30: "From the message box, allow for stashing. Add to a stack with Ctrl-S and pop from the stack with
// Ctrl-Shift-S. Show stashed messages like the queued messages, and add a button for sending them."; then "on mobile, holding the send
// button should stash the message too" and "any stashed message should be sendable by tapping its own send button, not only the top").
// One stack per chat, kept in this browser (localStorage `stash:<session id>`, a JSON list, oldest first; text only: attachments stay
// in the box). ⌃S pushes the box's text and empties it; ⌃⇧S pops the newest back into the box (after any text already there, so
// nothing is lost); a phone holds ↑ for half a second to push. The stack shows as chips under the queued messages, the newest at the
// bottom (nearest the box): ↑ sends that one now (as tapping ↑ with it in the box would), a tap on its text puts it back in the box,
// ⑂ asks it as a /btw side chat (js/btw.js), ✕ drops it (Undo in the toast). A stashed /command goes back to the box instead (submit() runs commands). At most 50 per chat. Wired from composer.js (initComposer calls initStash); nothing runs at load.
import { h, $, toast, lsGet, lsSet } from '/js/core.js'; import { letter, kl } from '/js/keys.js';
import { icon } from '/js/icons.js';
const MAX = 50, HOLD_MS = 450, SLOP = 10, SHRINK_MS = 120;
export function initStash({ S, $input, $send, sendText, sideAsk, paintComposer, grow, saveDraft, paintSlash, stick, checkVersion }) {
	const key = (id) => `stash:${id}`;
	const load = (id = S.current) => { if (!id) return []; try { const v = JSON.parse(lsGet(key(id)) || '[]'); return Array.isArray(v) ? v.filter((x) => x && typeof x.text === 'string') : []; } catch { return []; } };
	// writes the list; false when the browser would not keep it (private tab, full storage), so a caller never empties the box for nothing
	const store = (list, id = S.current) => { if (!id) return false; const v = list.length ? JSON.stringify(list) : ''; lsSet(key(id), v); const ok = (lsGet(key(id)) || '') === v; if (id === S.current) paint(); return ok; };
	const boxChanged = () => { paintComposer(); grow(); paintSlash(); saveDraft(); };
	function push() {
		if (!S.current || $input.disabled) return false;
		const text = $input.value; if (!text.trim()) { toast(S.files?.length ? 'Only text can be stashed; the attachments stay in the box.' : 'Nothing to stash.'); return false; }
		const list = load(); if (list.length >= MAX) { toast(`The stash holds ${MAX} messages. Send or remove some first.`); return false; }
		list.push({ text, at: Math.max(Date.now(), (list.at(-1)?.at || 0) + 1) }); // `at` names the item (send, put back, remove): unique per chat
		if (!store(list)) { toast('This browser would not save the stash (private window or full storage). The text stays in the box.'); return false; }
		$input.value = ''; boxChanged();
		toast(`Stashed${list.length > 1 ? ` (${list.length} in the stash)` : ''}. ${S.files?.length ? 'The attachments stay in the box. ' : ''}${kl('⌃⇧S')} brings it back.`);
		return true;
	}
	// put an item (default: the newest) back in the box, after what is there; by its `at`, so a list painted a moment ago still picks the right one
	function restore(at) {
		const list = load(); if (!list.length) { toast('The stash is empty.'); return; }
		const i = at == null ? list.length - 1 : list.findIndex((x) => x.at === at); if (i < 0) return paint();
		const [it] = list.splice(i, 1);
		const cur = $input.value; $input.value = cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${it.text}` : it.text;
		store(list); boxChanged();
		$input.focus(); $input.setSelectionRange($input.value.length, $input.value.length);
	}
	const sending = new Set(); // `at` of items on their way out: a second tap does not send one twice
	async function send(it) {
		// a stashed /command (/clear, /model, /rename …) runs from the box, where submit() knows it: it goes back there to be sent with Enter
		if (/^\s*\//.test(it.text)) { if ($input.value.trim()) { toast('That one is a /command: it runs from the box. Empty the box first.'); return; } restore(it.at); toast('Commands go back in the box: send it from there.'); return; }
		if (sending.has(it.at)) return;
		const id = S.current; if (!load(id).some((x) => x.at === it.at)) return paint(); // already sent or put back (another tab of this chat)
		sending.add(it.at); stick();
		try { if (!(await sendText(it.text, 'now'))) return; } finally { sending.delete(it.at); }
		store(load(id).filter((x) => x.at !== it.at), id);
		checkVersion();
	}
	// the side chat button: ask it as a /btw side chat (js/btw.js) instead of sending it to the chat; it leaves the stash once the
	// side chat took it
	async function side(it) {
		if (/^\s*\//.test(it.text)) { toast('A /command cannot be a side question.'); return; }
		if (sending.has(it.at)) return;
		const id = S.current; if (!load(id).some((x) => x.at === it.at)) return paint();
		sending.add(it.at);
		try { if (!(await sideAsk(it.text.trim(), id))) return; } finally { sending.delete(it.at); }
		store(load(id).filter((x) => x.at !== it.at), id);
	}
	function drop(it) {
		const id = S.current, list = load(id), i = list.findIndex((x) => x.at === it.at); if (i < 0) return paint();
		list.splice(i, 1); store(list, id);
		toast('Stashed message removed.', { label: 'Undo', run: () => { const l = load(id); l.splice(Math.min(i, l.length), 0, it); store(l, id); } });
	}
	function paint() {
		const box = $('stash'); if (!box) return;
		const list = S.current ? load() : [];
		box.replaceChildren(...list.map((it, i) => h('div', { class: 'qitem stashed', title: i === list.length - 1 ? kl('⌃⇧S puts this one back in the message box') : null },
			h('span', { role: 'button', tabindex: '0', class: 'stext', title: 'Put it back in the message box', onclick: () => restore(it.at), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); restore(it.at); } } }, 'Stashed: ' + it.text.replace(/\s+/g, ' ').trim()),
			h('button', { type: 'button', class: 'sside', 'aria-label': 'Ask this as a side chat', title: 'Ask as a side chat (/btw): answered beside the chat', onclick: () => side(it) }, icon('sideChat', 18)),
			h('button', { type: 'button', class: 'ssend', 'aria-label': 'Send this stashed message now', title: 'Send now', onclick: () => send(it) }, icon('up', 18)),
			h('button', { type: 'button', 'aria-label': 'Remove from the stash', title: 'Remove', onclick: () => drop(it) }, icon('close', 18)))));
	}
	// another tab or pop-out of this browser changed this chat's stash: show it as it is now
	addEventListener('storage', (e) => { if (S.current && e.key === key(S.current)) paint(); });
	// ⌃S / ⌃⇧S while the chat is on screen (the message box in view, no sheet open), from the box or from nowhere in particular.
	// Control on a Mac too (⌘S stays the browser's); elsewhere it replaces the browser's Save page.
	addEventListener('keydown', (e) => {
		if (!letter(e, 'S') || !e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
		const a = document.activeElement;
		if (a && a !== $input && a !== document.body && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.closest?.('#term, .xterm'))) return;
		if (!S.current || !$('sheet').hidden || !$('composer').getClientRects().length) return;
		e.preventDefault(); e.stopPropagation();
		if (e.repeat) return;
		if (e.shiftKey) restore(); else push();
	}, true);
	// phone: hold ↑ to stash (touch only; a swipe up still sends: it moves before the hold is up). ↑ shrinks once the touch has
	// rested a moment (not on a quick tap). After a hold that stashed, the click the lift brings is swallowed however long the hold
	// was: with Claude working the emptied box's button is Stop by then.
	let hold = null, fired = false, swallowUntil = 0;
	const cancel = () => { if (hold) { clearTimeout(hold.t); clearTimeout(hold.shrink); hold = null; } $send.classList.remove('holding'); };
	$send.addEventListener('touchstart', (e) => {
		cancel(); fired = false; if (e.touches.length !== 1 || $send.disabled || !$input.value.trim()) return;
		const t = e.touches[0];
		hold = { x: t.clientX, y: t.clientY, shrink: setTimeout(() => $send.classList.add('holding'), SHRINK_MS),
			t: setTimeout(() => { cancel(); if (!$input.value.trim()) return; fired = true; if (push()) navigator.vibrate?.(15); }, HOLD_MS) };
	}, { passive: true });
	$send.addEventListener('touchmove', (e) => { const t = e.touches[0]; if (hold && t && Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > SLOP) cancel(); }, { passive: true });
	$send.addEventListener('touchend', () => { cancel(); if (fired) { fired = false; swallowUntil = performance.now() + 400; } }, { passive: true });
	$send.addEventListener('touchcancel', () => { cancel(); fired = false; }, { passive: true });
	$send.addEventListener('contextmenu', (e) => { if (fired || hold || performance.now() < swallowUntil) e.preventDefault(); });
	$('composer').addEventListener('click', (e) => { if ((fired || performance.now() < swallowUntil) && e.target.closest?.('#send')) { e.preventDefault(); e.stopPropagation(); } }, true); // on the bar, capturing: runs before ↑'s own click
	return { paintStash: paint };
}
