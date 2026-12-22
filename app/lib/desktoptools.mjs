// Desktop tools for a chat's own Claude (lib/desktop.mjs), on build's in-process MCP server next to the wake and question tools:
// desktop_start, desktop_act, desktop_screenshot, desktop_list, desktop_stop. Ben (2026-11-28): "build harness should be able to
// use it as a tool/framework for creating a virtual desktop so i can watch when click ops are happening". Always allowed
// (DESK_TOOLS in allowedTools): they touch build's own desktops on this box, and Ben's tunnel machines (ids t-<name>,
// lib/tunnel-desk.mjs), which Claude may control by default with no approval card (Ben, 2026-11-30 decision 2).
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { USER_NAME, USER_S, cap } from './site.mjs';
import { z } from 'zod';
import { joinedAgo } from './tunnel-desk.mjs';
import { remoteTools, REMOTE_TOOLS, hasTunnels } from './remotetools.mjs';
import { deskShots, savedLine, withSaved } from './desk-shots.mjs';

export const DESK_TOOLS = ['mcp__build__desktop_start', 'mcp__build__desktop_act', 'mcp__build__desktop_screenshot', 'mcp__build__desktop_list', 'mcp__build__desktop_stop', ...REMOTE_TOOLS];
const text = (s, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: s }] });
const ACTION = z.object({
	click: z.array(z.number()).optional().describe('[x, y]: move there and click'),
	button: z.enum(['left', 'right', 'middle']).optional().describe('With click: which button (default left)'),
	double: z.boolean().optional().describe('With click: double-click'),
	move: z.array(z.number()).optional().describe('[x, y]: move the pointer only'),
	drag: z.array(z.number()).optional().describe('[x1, y1, x2, y2]: press at the first point, move, release at the second'),
	type: z.string().optional().describe('Text to type into whatever has focus'),
	key: z.union([z.string(), z.array(z.string())]).optional().describe('xdotool key names, combos joined with +: "Return", "ctrl+l", "alt+F4", or a list pressed in turn'),
	scroll: z.enum(['up', 'down', 'left', 'right']).optional().describe('Scroll the wheel'),
	amount: z.number().optional().describe('With scroll: how many notches (default 3)'),
	at: z.array(z.number()).optional().describe('With scroll: [x, y] to move to first'),
	wait: z.number().optional().describe('Pause this many ms (up to 10000), e.g. for a page to load')
}).describe('One action: exactly one of click, move, drag, type, key, scroll, wait');

// a desktop Claude uses in a chat docks beside that chat (Ben, 2026-12-01 for tunnel machines, his pick on the question card; every kind
// since 2026-12-07: "dock or open any desktop in any chat")
export const AUTO_DOCK = true;
const starting = new Map(); // chat id -> its desktop_start in progress, so two parallel calls share one desktop

export function desktopTools(live) {
	const tun = hasTunnels(live); // tunnel machines are mentioned only where that command is set up (issue #33)
	const v = live.view;
	const desks = () => live.mgr.desktops;
	const mine = () => desks().forChat(v.id);
	// the desktop a call means: the id given, else this chat's newest
	const pick = (id) => {
		if (id != null && String(id).replace(/^:/, '') !== '') return desks().get(String(id).replace(/^:/, ''));
		const m = mine(); if (!m.length) throw new Error('This chat has no desktop: start one with desktop_start (or give an id from desktop_list).');
		return desks().get(m.at(-1).id);
	};
	const how = (d) => {
		const env = desks().env(d.id);
		return [`Desktop ${d.display} is running${d.width ? ` (${d.width}x${d.height})` : ''}${d.label ? `: ${d.label}` : ''}.`,
			`${cap(USER_NAME)} can watch it live in build: the Desktop button in this chat's header, or Desk in the sidebar (it opens view-only for them until they tap Take control).`,
			`Run GUI programs on it with:  export ${Object.entries(env).map(([k, x]) => `${k}=${x}`).join(' ')}`,
			desks().systemd
				? `Programs started from this chat end when build restarts (a deploy). To keep one running across restarts, start it outside the chat:  systemd-run --user --quiet --collect --slice=build-desktop.slice ${Object.entries(env).map(([k, x]) => `--setenv=${k}=${x}`).join(' ')} -- <command>`
				: `Programs started from this chat run in the same container as build and end when it restarts or updates; start GUI programs in the background (&) so the shell comes back.`,
			`  e.g. firefox: \`${Object.entries(env).map(([k, x]) => `${k}=${x}`).join(' ')} ${desks().firefox} --new-instance --profile "$(mktemp -d)" URL &\`; Playwright: chromium.launch({ headless: false, env: { ...process.env, ${Object.entries(env).map(([k, x]) => `${k}: '${x}'`).join(', ')} } }).`,
			...(desks().audioOk?.() === false ? [] : [`Sound: programs started with that env play into this desktop's own audio sink (PULSE_SINK); ${USER_NAME} can listen with the speaker button.`]),
			`Then use desktop_act for clicks, typing and keys (${cap(USER_NAME)} sees each one happen) and desktop_screenshot to look. Coordinates are desktop pixels from the top left.`,
			`Stop it with desktop_stop when the work is done (an unwatched desktop with nothing happening stops by itself after 2 h).`].join('\n');
	};
	// every picture is also saved where Ben can open it (lib/desk-shots.mjs): the image block, and the text line naming the file
	const shots = () => live.mgr.deskShots || deskShots();
	const keep = async (d, jpg) => ({ block: img(jpg), line: savedLine(await shots().save(d.id, jpg)) });
	const shotContent = async (d, width) => keep(d, await desks().shot(d.id, { width: width || 0, quality: 4 }));
	const withLine = (s, line) => withSaved(s, line); // the saved file's line goes first (lib/desk-shots.mjs SHOT_RE)
	// one that belongs to no chat (a tunnel machine, Ben's own desktop, an attached display) is linked to this one (the chat's own id is a
	// UUID only for real chats: tests and the concierge's stand-ins have none to dock in; link() is a no-op for one already docked here).
	// Never another chat's own desktop: an old id from a transcript may name a reused display number (review, 2026-12-07); Claude can
	// still act on it by id, it just is not docked. Ben docks one with Open in a chat or the chat's Desktop sheet.
	const dockHere = (d) => { if (AUTO_DOCK && !d.session && /^[0-9a-f-]{36}$/.test(String(v.id))) { try { desks().link(d.id, v.id, true); } catch {} } };
	const img = (jpg) => ({ type: 'image', data: jpg.toString('base64'), mimeType: 'image/jpeg' });
	const name = (d) => (d.kind === 'tunnel' ? `${d.id} (tunnel machine ${d.machine?.name || d.display})` : d.kind === 'machine' ? `${d.id} (${d.display})` : `:${d.id}`); // a record or its pub()
	// a paired machine's desktop (lib/machine-desk.mjs): what it is, and how this chat uses it
	const howMachine = (d) => {
		const m = d.machine || {}, here = v.machine && v.machine === m.id;
		const lines = d.machine?.virtual
			? [`Virtual desktop ${d.display}${d.width ? ` (${d.width}x${d.height})` : ''} is running on ${m.name}.`,
				here ? `This chat runs on ${m.name}: start GUI programs on it from your shell with:  export ${Object.entries(desks().env(d.id)).map(([k, x]) => `${k}=${x}`).join(' ')}  (in the background, &)`
					: `This chat does not run on ${m.name}, so it cannot start programs there itself: drive the desktop with desktop_act and desktop_screenshot.`]
			: [`${m.name}'s real screen (${d.id})${d.width ? `, ${d.width}x${d.height}` : ''}. ${m.name} runs ${m.os === 'darwin' ? 'macOS' : m.os === 'win32' ? 'Windows' : m.os || 'an unknown system'}, which has no hidden virtual desktops: actions move the real pointer and type into whatever has focus there, so say what you are about to do.`,
				here ? `This chat runs on ${m.name}: programs you start there open on this screen.` : ''];
		return [...lines, `${cap(USER_NAME)} can watch it in build (the Desktop button in this chat's header)${d.vnc ? '' : `; ${m.name} has no VNC server for it, so build shows it as pictures refreshed a few times a second${m.hint ? ` (${m.hint})` : ''}`}.`,
			'Use desktop_act for clicks, typing and keys and desktop_screenshot to look. Coordinates are the desktop\'s own from the top left (the screenshot\'s, unless you shrank it with max_width).',
			d.machine?.virtual ? 'Stop it with desktop_stop when the work is done.' : ''].filter(Boolean).join('\n');
	};
	// desktop_start on a paired machine: a virtual desktop where it can have one (Linux), else its real screen, docked in this chat
	const rtools = remoteTools(live);
	// a Windows machine with Remote Desktop on: RDP through its agent first (Thomas, 2026-12-19: "RDP, VNC as fallback"), unless the
	// real screen was asked for (screen: true). null: not such a machine, so startOnMachine shows its real screen
	const rdpFirst = async (mid, a) => {
		const drv = desks().drivers?.machine; if (!drv || a.screen) return null;
		await drv.sync().catch(() => {});
		const r = desks().list().find((d) => d.kind === 'machine' && d.machine?.id === mid && !d.machine.virtual);
		if (!r?.machine?.rdp) return null;
		const out = await rtools.find((t) => t.name === 'remote_connect').handler({ host: mid, width: a.width || 1920, height: a.height || 1200 }, {});
		const note = `${r.machine.name} is Windows with Remote Desktop on, so this is an RDP session through its agent: smooth, with full control, but the PC's own screen locks while it is connected, and someone signed in there is signed out of the screen. For its real screen without RDP (screenshots, or VNC if one is installed), call desktop_start with screen: true.`;
		return { ...out, content: [{ type: 'text', text: note }, ...(out.content || [])] };
	};
	const startOnMachine = async (mid, a) => {
		const drv = desks().drivers?.machine, m = desks().paired?.()?.get(mid);
		if (!drv || !m) throw new Error('that machine is not paired');
		const caps = await m.call('desk.caps', {}).catch(() => null);
		if (!caps) throw new Error(`${m.label} is offline, or its agent is too old to have desktops (it updates itself when it connects)`);
		if (caps.virtual) {
			const have = mine().filter((d) => d.kind === 'machine' && d.machine?.id === mid && d.machine?.virtual && !d.docked);
			const d = have.length && !a.new ? have.at(-1) : desks().pub(await drv.start(mid, { label: a.label, session: v.id, width: a.width, height: a.height }));
			return (have.length && !a.new ? '(this chat\'s desktop there was already running)\n' : '') + howMachine(desks().pub(desks().get(d.id)));
		}
		if (!caps.screen) throw new Error(`${m.label} has no desktop build can use${caps.hint ? `: ${caps.hint}` : ''}`);
		await drv.sync(); const id = `m-${mid}`, r = desks().get(id);
		dockHere(desks().pub(r));
		return `${m.label} has no virtual desktops${caps.os === 'linux' ? ` (${caps.hint})` : ''}; using its real screen.\n` + howMachine(desks().pub(r));
	};
	// who a tunnel machine is: machines join with no approval, so the tools say when one is new and where it came from
	const who = (t) => [t.osVersion || t.os, t.user && `user ${t.user}`, t.hostname && `host ${t.hostname}`, t.addr && `from ${t.addr}`, t.ephemeral ? 'temporary' : 'installed',
		t.isNew ? `NEW: joined ${joinedAgo(t.joined)}, check it is the machine ${USER_NAME} means before typing anything secret` : null].filter(Boolean).join(', ');
	return [
		tool('desktop_start', `In a chat on a paired machine (or with machine), the desktop is on that machine: a virtual desktop on Linux, its real screen on macOS and Windows. Otherwise: start a virtual desktop (an X display on this machine with a window manager) that ${USER_NAME} can watch live from build, for GUI and browser work ("click ops"). Returns its DISPLAY and XAUTHORITY: start programs there yourself, then drive them with desktop_act and look with desktop_screenshot. Reuses this chat's running desktop unless new: true. At most ${desks()?.max ?? 16} desktops run at once on the box (when all are in use it says which; stop one first).`, {
			label: z.string().optional().describe(`What it is for, shown to ${USER_NAME} (e.g. "Kalshi login")`),
			width: z.number().optional().describe('Pixels (default 1280)'), height: z.number().optional().describe('Pixels (default 800)'),
			new: z.boolean().optional().describe('Start another one even if this chat already has one'),
			machine: z.string().optional().describe('A paired machine (its name), or "local" for the computer build runs on. Default: the machine this chat runs on. A Linux machine gets a virtual desktop; a Windows machine with Remote Desktop on gets an RDP session (its own screen locks meanwhile); macOS and other Windows machines offer their real screen'),
			screen: z.boolean().optional().describe('With a Windows machine: its real screen instead of an RDP session')
		}, async (a) => {
			if (!desks()) return text('Desktops are not available on this server.', true);
			try {
				const named = a.machine ? live.mgr.machineProjects?.resolve(a.machine) : undefined; // a machine, null = local, undefined = none named (or unknown)
				if (a.machine && named === undefined) return text(`No machine "${a.machine}". Machines: local${(live.mgr.machineProjects?.machines() || []).map((x) => `, ${x.name}`).join('')}`, true);
				const mid = a.machine ? named?.id : v.machine && v.machine !== 'local' ? v.machine : null;
				if (mid) return (await rdpFirst(mid, a)) || text(await startOnMachine(mid, a));
				if (!a.new && starting.has(v.id)) await starting.get(v.id).catch(() => {});
				const have = mine().filter((d) => d.kind === 'own' && !d.docked); // its own, not one docked here from another chat
				const reuse = have.length && !a.new;
				let d = reuse ? have.at(-1) : null;
				if (!d) {
					const p = desks().start({ label: a.label, session: v.id, by: 'tool', width: a.width, height: a.height });
					starting.set(v.id, p);
					try { d = await p; } finally { if (starting.get(v.id) === p) starting.delete(v.id); }
				}
				desks().touch(d.id, reuse ? 'reused' : 'started');
				return text((reuse ? '(this chat\'s desktop was already running)\n' : '') + how(desks().pub(desks().get(d.id))));
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('desktop_act', `Click, type, press keys, scroll or drag on a desktop (xdotool), so ${USER_NAME} sees the actions happen live. Actions run in order; set screenshot: true to get a picture of the result back. Default desktop: this chat's newest.${tun ? ` Also works on ${USER_S} tunnel machines (ids t-<name> in desktop_list; Windows PCs reached through their tunnel relay): there the machine's agent does the actions, typing is 30 ms a character, key names are the same xdotool names; using one docks it beside this chat, so ${USER_NAME} watches it there.` : ''}`, {
			actions: z.array(ACTION).describe('The actions, in order, e.g. [{"click":[640,400]},{"type":"hello"},{"key":"Return"},{"wait":800}]'),
			screenshot: z.boolean().optional().describe('Return a screenshot after the actions'),
			id: z.string().optional().describe(`Desktop id (the display number, e.g. "201"${tun ? ', or a tunnel machine\'s t-<name>' : ''}); default this chat's newest`)
		}, async (a) => {
			if (!desks()) return text('Desktops are not available on this server.', true);
			try {
				const d = pick(a.id);
				const done = await desks().act(d.id, a.actions, { shot: Boolean(a.screenshot) });
				dockHere(d);
				const said = `${name(d)}: ${done.join('; ')}`;
				if (!a.screenshot) return { content: [{ type: 'text', text: said }] };
				const p = done.picture ? await keep(d, done.picture) : await shotContent(d);
				return { content: [{ type: 'text', text: withLine(said, p.line) }, p.block] };
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('desktop_screenshot', `A picture of a desktop as it is now (JPEG). Coordinates in it are the desktop's own pixels unless you scale it with max_width. Default desktop: this chat's newest. Every picture the desktop tools take is also saved as a file (the reply's "Picture saved:" line), which ${USER_NAME} sees in the transcript; name that path in backticks to point them at one.`, {
			id: z.string().optional().describe(`Desktop id (e.g. "201"${tun ? ', or t-<name> for a tunnel machine' : ''}); default this chat's newest`),
			max_width: z.number().optional().describe('Scale down to at most this many pixels wide (coordinates then scale too)')
		}, async (a) => {
			if (!desks()) return text('Desktops are not available on this server.', true);
			try {
				const d = pick(a.id);
				if (d.kind === 'tunnel') { // one round trip: the picture brings the size
					const pic = await shotContent(d, a.max_width), t = desks().pub(desks().get(d.id));
					dockHere(d);
					return { content: [{ type: 'text', text: withLine(`${name(d)}${t.width ? ` is ${t.width}x${t.height}` : ''}${a.max_width && t.width && a.max_width < t.width ? `, picture scaled to ${Math.round(a.max_width)} wide` : ''}`, pic.line) }, pic.block] };
				}
				const sz = await desks().size(d.id).catch(() => null);
				const pic = await shotContent(d, a.max_width);
				dockHere(d);
				return { content: [{ type: 'text', text: withLine(`:${d.id}${sz ? ` is ${sz.width}x${sz.height}` : ''}${a.max_width && sz && a.max_width < sz.width ? `, picture scaled to ${Math.round(a.max_width)} wide` : ''}`, pic.line) }, pic.block] };
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('desktop_list', `List build's desktops (id, size, which chat owns it, viewers), ${tun ? `${USER_S} tunnel machines with a desktop (ids t-<name>), ` : ''}and other X displays on this machine ${USER_NAME} can watch.`, {}, async () => {
			if (!desks()) return text('Desktops are not available on this server.', true);
			const ds = desks().list(), xs = desks().displays().filter((x) => !x.attached);
			const row = (d) => d.kind === 'tunnel' ? `${d.id}: tunnel machine "${d.display}" (${who(d.tunnel)})${d.width ? `, ${d.width}x${d.height}` : ''}${d.viewers ? `, ${d.viewers} watching` : ''}${d.chats?.includes(v.id) ? ' [docked in this chat]' : ''}` : `${d.kind === 'machine' ? `${d.id}: ` : ''}${d.display} ${d.kind === 'attach' ? '(existing display, shown on demand)' : `${d.width}x${d.height}`}${d.kind === 'machine' && !d.machine?.virtual ? `, ${d.machine?.os || 'machine'}${d.machine?.rdp ? ', Remote Desktop on (desktop_start opens RDP; it locks that screen)' : d.vnc ? ', live view by VNC' : ', screenshots'}` : ''}${d.label ? ` "${d.label}"` : ''}${d.session === v.id ? ' [this chat]' : d.chats?.includes(v.id) ? ' [docked in this chat]' : d.session ? ` [chat ${d.session.slice(0, 8)}]` : ''}${d.viewers ? `, ${d.viewers} watching` : ''}`;
			const u = desks().usage();
			return text([`${u.running} of ${u.max} of build's own desktops in use.`, ds.length ? `Desktops:\n${ds.map(row).join('\n')}` : 'No desktops are running.', xs.length ? `Other X displays: ${xs.map((x) => `${x.display} (${x.server})`).join(', ')}` : ''].filter(Boolean).join('\n'));
		}, { alwaysLoad: true }),
		tool('desktop_stop', 'Stop a desktop (it and every window on it end; on one remote_connect opened, that ends the RDP/VNC session). Default: this chat\'s newest.', {
			id: z.string().optional().describe('Desktop id (e.g. "201")')
		}, async (a) => {
			if (!desks()) return text('Desktops are not available on this server.', true);
			try {
				const d = pick(a.id), stop = desks().caps(d).stop; // 'end' (build's own), 'detach' (an attached display: no longer watched), false
				if (!stop) return text(`${name(d)} is ${USER_S}: it is not build's to stop.`, true);
				await desks().stop(d.id, 'stopped by Claude');
				return text(stop === 'detach' ? `Stopped watching :${d.id} (the display itself keeps running).` : `Desktop :${d.id} stopped.`);
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		...rtools // remote_connect, remote_hosts (lib/remotetools.mjs)
	];
}
