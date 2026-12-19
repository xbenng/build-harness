// The parts of a sidebar row that hold the pin, the time with the archive button, and the profile/folder chip (sessionRow in sidebar.js).
/* Row cleanup (task board, 2026-12-01: "the hover pin isn't in the same spot as the pinned icon", "the colored project/profile pills are
   noisy, but I still want to see them", "make the row heights more consistent"; Ben picked B, "one chip", from the prototype at
   a design prototype page). The pin has ONE place on every row, just left of the time on the title line: a pinned
   row shows it in the accent, hovering any other row (mouse) shows it there too. On hover the time gives way to the archive ✕ in its
   own place (timeSlot), so the tag line has no buttons. On a phone there is no hover: only a pinned row shows the pin. */
/* Taller rows (Ben, 2026-12-04: "2 rows of text ... remove the pin icon and the x to archive. make swipe right archive on desktop as
   well. move time to under identicon"): no pin on any row (Pinned is its own section; ⌃P and the row menu pin), no archive ✕ (swipe
   right archives, the mouse and the trackpad too: sidebar.js row gestures, js/row-wheel.js). The time sits under the mark (app.css
   "Taller rows"); a row in the Archived fold keeps its ↩ there on hover. */
import { h, ago } from '/js/core.js'; import { iconSvg } from '/js/icons.js';
export function rowParts({ S, fine, acctTag, unarchive }) {
	function timeSlot(s) {
		const btn = fine && s.archivedRow ? h('span', { class: 'row-archive row-unarchive', role: 'button', tabindex: '0', 'aria-label': 'Unarchive this chat', title: 'Unarchive (back in the list)', onclick: (e) => { e.stopPropagation(); unarchive(s); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); unarchive(s); } } }, '↩') : null;
		return h('span', { class: 'tslot' }, h('span', { class: 'when' }, ago(s.last)), btn);
	}
	// the profile and the folder as ONE quiet chip, "personal / build-harness", each word in its own colour (the tags keep their classes and styles)
	function whereTag(s, fc) { const a = foreignTag(s) || (S.accounts.length > 1 && s.account ? acctTag(s.account) : null); if (a && !s.foreignAccount) a.title = `Profile: ${s.account}`; return tagPair(a, s.project || 'Home', fc); } // the profile shows as a dot here (app.css), so its name is the tooltip
	return { timeSlot, whereTag };
}
// A chat on a machine signed in to a Claude account none of build's profiles uses (docs/dev/remote-machines.md, "Usage limits and
// accounts"): its own account in place of a profile, on every install (with one profile too), since its limits and spares are not that
// profile's. s: a chat row or a chat's status ({ foreignAccount, machineName }); null for any other chat.
export function foreignTag(s) {
	if (!s?.foreignAccount) return null;
	return h('span', { class: 'tag foreigntag', title: `Claude account on ${s.machineName || 'its machine'}: ${s.foreignAccount}, not one of build's profiles (its usage limits are its own, with no spare logins)` }, s.foreignAccount);
}
// The machine a chat runs on, in its row; null for a chat on this computer. Offline it leads with a struck-out screen and ends in the
// word, which never gives way to a long name (app.css "Remote machines"); sessionRow also greys the row (.moff).
export function machineTag(s) {
	if (!s?.machine) return null;
	const name = s.machineName || s.machine;
	if (!s.offline) return h('span', { class: 'tag machtag', title: `Runs on ${name}` }, name);
	return h('span', { class: 'tag machtag off', title: `Runs on ${name}, which is offline now` }, h('span', { class: 'mi', html: iconSvg('desktopOff', 12) }), h('span', { class: 'mn' }, name), h('b', null, 'offline'));
}
// what machineTag and foreignTag draw from, for the row cache's signature (rowFor): without it a row kept its old state until something else in it changed
export const machineSig = (s) => [s.machine || '', s.machineName || '', s.offline ? 1 : 0, s.foreignAccount || ''].join('/');
// the chip itself: a profile tag (or null) and the folder name in its colour; the chat header uses it too (session.js, Ben 2026-12-01: "make the top bar use the same pill style")
export function tagPair(acct, project, fc) {
	return h('span', { class: 'tagpair' }, acct, acct && project ? h('i', { class: 'tsep', 'aria-hidden': 'true' }, '/') : null, project ? h('span', fc ? { class: 'tag projtag', style: '--fc:' + fc } : { class: 'tag' }, project) : null);
}
