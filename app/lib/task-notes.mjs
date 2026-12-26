// What build tells a chat it starts for someone else's purpose: the task board's note, its follow-up note, a scheduled job's note,
// and the extra instructions added to the meeting minutes and task routing prompts (issue #148: per-repo habits such as stacked draft
// pull requests or uncommitted work clashed with the fixed text). Each editable piece is a segment of lib/prompts.mjs (note: true), edited in Settings → System
// prompts beside the chat prompts, with the same save, edited mark and reset; this module holds their built-in texts and puts each
// note together. Locked, whatever is edited: the words a note starts with (lib/autoname.mjs matches them),
// and every status line the board parses (closes(), reviewNeeds(), closesReview() in lib/board.mjs). With nothing edited, the text
// sent is the same as before, word for word (test/task-notes.test.mjs).
import { USER_NAME, USER_S, cap } from './site.mjs';

export const ASK_WAIT = `${cap(USER_NAME)} may well be following this chat: when something is unclear or their input would change the result, ask with a question card instead of guessing, and do that part only after they answer. Start on what is clear meanwhile.`;
// the board sends the push when a card finishes (held and combined, see Board.notify()); a chat that also ran `notify` doubled it
const NO_NOTIFY = ` Do not run \`notify\` or notify ${USER_NAME} any other way: the board tells them when you finish.`;
const OUT = 'Do not push, deploy, send, post, publish, buy, book, pay for or delete anything outside this machine; if the thought asks for that, prepare it and ask them with a question card before that step.';
const OUT_ASK = /; if the thought asks for that, prepare it and ask them with a question card before that step\.$/;

// the locked parts, shown read-only beside the editable ones (view())
export const LOCKED = {
	head: `(From ${USER_S} task board.`,
	question: ' Last line: "Answered: <the answer in one line>".',
	merge: ' Last line: "Merged: <branch> into <main branch>" or "Not merged: <reason>".',
	nomerge: ' Last line: "Not merged: ready for review" or "Not merged: <reason>".',
	ship: ' Last line: "Merged and deployed: <branch> into <main branch>, live <commit>", "Merged, not deployed: <reason>" or "Not merged: <reason>".',
	other: ' Last line: "Done: <one line on what you did or produced>" or "Not done: <reason>".',
	end: `${NO_NOTIFY} End with a short summary of what you did; the very last line of your final message must be one of the status lines above, as plain text: the board moves the card by that line.)`,
	follow: `(From ${USER_S} task board, sent to this chat because it is on the same topic as the work earlier in it.`,
	job: (name) => `(Scheduled job "${name}" from build's Jobs panel;`,
};

export const NOTE_SEGMENTS = {
	'board-intro': { name: 'Task board: opening', text: 'Work in this folder only. Work out what they are asking for:' },
	'board-question': { name: 'Task board: a question', text: 'A question: answer it directly and briefly without changing any files or settings.' },
	'board-code': { name: 'Task board: a code change', text: 'A change to code in a git repository: work on a new branch or worktree, never on the checked-out branch;' },
	'board-merge': { name: 'Task board: code, merge on', text: 'when its tests or checks pass, merge your branch into the repository\'s main branch yourself (main or master, locally), then remove your worktree. Leave it unmerged if the checkout holding the main branch has uncommitted changes, if there are conflicts you cannot resolve with confidence, or if the checks fail. Never rewrite history, never force anything.' },
	'board-nomerge': { name: 'Task board: code, merge off', text: 'do not merge: stop when the work is ready for their review.' },
	'board-ship': { name: 'Task board: code, ships', text: `test your work properly. Once the tests pass, ${USER_NAME} has approved that you merge it into the main branch and deploy it yourself, without waiting for their review; if the tests fail or you could not test it, do not merge or deploy: stop and say why.` },
	'board-other': { name: 'Task board: anything else', text: 'Anything else (research, writing, planning, organising, admin): put the result in a file in this folder (or in your reply when it is short) and give its full path (absolute or ~/) in your final message, above the status line. If this folder is a git repository, never leave files in its checked-out branch: commit them on a branch or worktree of their own. Ask them with a question card before deleting, moving or overwriting any of their own files.' },
	'board-out': { name: 'Task board: outside this machine', text: OUT },
	'board-ask': { name: 'Task board: asking', text: ASK_WAIT },
	'board-follow': { name: 'Task board: follow-up', text: 'Where the note below says to work on a new branch: if this continues or corrects the change you made earlier and that branch or worktree is still there and not merged, carry on in it; if it is a separate change, or the earlier branch was merged or removed, start a fresh branch from the current main branch.' },
	job: { name: 'Scheduled job', text: 'nobody is watching this chat live. Do the task, then end with a one-line summary of the outcome.' },
	'minutes-extra': { name: 'Meeting minutes: extra instructions', text: '' },
	'router-extra': { name: 'Task routing: extra instructions', text: '' },
};
const builtin = (id) => NOTE_SEGMENTS[id].text;
const join = (...xs) => xs.map((x) => String(x || '').trim()).filter(Boolean).join(' ');

// Settings shows these, each a list of editable segments and locked text in the order they are sent
export const NOTES = [
	{ id: 'board', name: 'Task board', desc: 'Sent to every chat the task board starts or hands a thought to. Which code line is used: the project\'s merge and ships settings.',
		parts: [{ locked: LOCKED.head }, { seg: 'board-intro' }, { seg: 'board-question' }, { locked: LOCKED.question }, { seg: 'board-code' }, { seg: 'board-merge' }, { locked: LOCKED.merge }, { seg: 'board-nomerge' }, { locked: LOCKED.nomerge }, { seg: 'board-ship' }, { locked: LOCKED.ship },
			{ seg: 'board-other' }, { locked: LOCKED.other }, { locked: 'Then the project\'s own "Instructions for tasks here", when it has any (they win where the two differ).' }, { seg: 'board-out' }, { seg: 'board-ask' }, { locked: LOCKED.end },
			{ locked: 'Apart from this note: when the thought itself uses a risky word (delete, deploy, send, buy…), the board also tells its chat to ask before that step, unless you tapped Go ahead on its card.', aside: true }] },
	{ id: 'follow', name: 'Follow-up', desc: 'Added when the board hands a thought to a chat already on the same topic, before the task board note.', parts: [{ locked: LOCKED.follow }, { seg: 'board-follow' }, { locked: ')' }] },
	{ id: 'job', name: 'Scheduled jobs', desc: 'Before the prompt of a job that runs as a chat.', parts: [{ locked: LOCKED.job('<job name>') }, { seg: 'job' }, { locked: ')' }] },
	{ id: 'minutes', name: 'Meeting minutes', desc: 'Added after the built-in minutes prompt, live and final. The minutes\' sections and speaker tokens stay as they are.', parts: [{ seg: 'minutes-extra' }] },
	{ id: 'router', name: 'Task routing', desc: 'Added after the built-in prompt that picks the project and chat for a thought. Its JSON reply stays as it is.', parts: [{ seg: 'router-extra' }] },
];

/* The board's note. proj: the catalog row of where it runs ({merge, ship, instructions}); ok: they tapped Go ahead on a card held for
   a risky phrase, which approves what the thought itself explicitly asks for; seg(id): a segment's text now (edited or built-in). */
export function boardNote(proj = {}, { ok = false, seg = builtin } = {}) {
	const ship = proj?.ship, steps = typeof ship === 'string' && ship ? ` Project steps: ${ship}` : '';
	const code = ship ? join(seg('board-ship'), LOCKED.ship) + steps : proj?.merge === false ? join(seg('board-nomerge'), LOCKED.nomerge) : join(seg('board-merge'), LOCKED.merge);
	// the outside-this-machine rule: the built-in one is worded for a ship project and for a Go ahead; an edited one is sent as written
	let out = seg('board-out').trim();
	if (out === OUT) { if (ship) out = out.replace(/^Do/, 'Apart from deploying tested work as above, do'); if (ok) out = out.replace(OUT_ASK, ' beyond what the thought itself explicitly asks for, which they have approved.'); }
	else if (out && ok) out += ' What the thought itself explicitly asks for is approved.';
	const own = typeof proj?.instructions === 'string' ? proj.instructions.trim() : '';
	return [join(LOCKED.head, seg('board-intro')),
		`- ${join(seg('board-question'), LOCKED.question)}`,
		`- ${join(seg('board-code'), code)}`,
		`- ${join(seg('board-other'), LOCKED.other)}`,
		...(own ? [`Instructions for tasks in this project (where they differ from this note, they win): ${own}`] : []),
		(join(out, seg('board-ask')) + LOCKED.end).trim()].join('\n');
}
export const followNote = ({ seg = builtin } = {}) => `${join(LOCKED.follow, seg('board-follow'))})`;
export const jobNote = (name, { seg = builtin } = {}) => `${join(LOCKED.job(name), seg('job'))})`;
// an extra instructions box (minutes, routing): '' when empty, else a paragraph that cannot change the output format
export function extra(seg, id) {
	const t = String((seg || builtin)(id) || '').trim();
	return t ? `\n\nExtra instructions from ${USER_NAME} (they never change the output format above):\n${t}` : '';
}
