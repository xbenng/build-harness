// hand_off (lib/turntools.mjs): a NEW chat that carries on this chat's work, with Claude's own written summary as its first message.
// For work that should go on on another machine, or a long chat where a clean start beats compaction. Borrowed from the Claude desktop
// app (Thomas, 2026-12-19). The two chats point at each other in the store: the old one's `handedTo`, the new one's `handedFrom`
// ({ id, title, at }); the new chat's header links back (js/turn-cards.js handChip), the old one shows a card with the link.
// The new chat keeps this chat's folder, machine, account, model, effort and permission mode unless told otherwise: a hand-off never
// gives the work more permission than it had.
import { findMachineProject } from '../tools/build-mcp.mjs';
import { projectName } from './transcripts.mjs';
import { isRemote, LOCAL } from './machine.mjs';

export const SUMMARY_MAX = 60_000;
const fail = (m) => { throw new Error(m); };
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// where the work goes: { cwd, machine }. Nothing named = exactly where this chat is. Otherwise a project as in the picker, on the machine
// named (else this chat's); a machine alone = the project of this chat's name there.
export function whereTo(mgr, v, { project, machine } = {}) {
	const here = isRemote(v.machine) ? v.machine : LOCAL, named = String(machine || '').trim();
	if (!project && !named) return { cwd: v.cwd, machine: here };
	const mp = mgr.machineProjects, all = { projects: mgr.pickerProjects?.() || [], machines: mp?.machines() || [], machineProjects: mp?.list() || [] };
	const at = named ? mp?.resolve(named) : undefined; // null = this computer, undefined = not named, or unknown (findMachineProject then says which there are)
	if (!project && at !== undefined && (at?.id || LOCAL) === here) return { cwd: v.cwd, machine: here };
	const want = named || here, name = project || projectName(v.cwd);
	const p = findMachineProject(all, name, want);
	return { cwd: p.path, machine: p.machine };
}

export async function handOff(live, { summary, title, project, machine, account, model } = {}) {
	const v = live.view, mgr = live.mgr, meta = mgr.store.session(v.id) || {}, text = String(summary || '').trim();
	if (!text) fail('summary is empty: the new chat knows only what it says.');
	if (text.length > SUMMARY_MAX) fail(`summary is ${text.length} characters; keep it under ${SUMMARY_MAX}.`);
	if (live.handing) fail('This chat is already being handed off.');
	live.handing = true;
	try {
		const to = whereTo(mgr, v, { project, machine }), from = clip(v.status().title || 'a chat', 120), name = clip(title, 120) || from;
		await mgr.machineOf({ machine: to.machine }).checkCwd(to.cwd); // an offline machine or a missing folder: said here, before a chat exists
		const nv = await mgr.create({ cwd: to.cwd, machine: to.machine, account: account || v.account, meta: {
			title: name, titleByUser: true, titleAuto: true, handedFrom: { id: v.id, title: from, at: Date.now() },
			...(model ? { model: /^default$/i.test(model) ? null : String(model) } : meta.model ? { model: meta.model } : {}), ...(meta.effort && !model ? { effort: meta.effort } : {}), mode: live.mode || meta.mode || 'bypassPermissions' } });
		// the lead every view knows as another chat's message (public/js/injected.js), never drawn as the user's own words
		await mgr.message(nv, { text: `[Message sent from another build chat ${v.id} via build tools: "${from.replace(/["\]]/g, "'")}" handed its work off to you; carry on from this summary]\n${text}`, src: 'chat' });
		const out = { id: nv.id, title: name };
		mgr.store.upsertSession(v.id, { handedTo: { ...out, at: Date.now() } }); v.pushStatus();
		return out;
	} finally { live.handing = false; }
}
// for Claude, and between the tags for the page's card (first, so a clipped result still has it)
export const handResult = (r) => `<handoff>${JSON.stringify(r)}</handoff>\nHanded off: the new chat has your summary and is carrying on. Tell the user in one line, then end your turn and do no more of this work here.`;
