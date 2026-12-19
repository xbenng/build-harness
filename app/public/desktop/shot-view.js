// A machine desktop with no VNC server there (lib/machine-desk.mjs, vnc: false): shown as screenshots refreshed about twice a
// second instead of a live stream (docs/dev/remote-machines.md, "Desktops on machines"). With control taken (the same switch as
// the live view), a click, a scroll or a key on the picture is sent as a desktop_act action; coordinates are mapped from the picture
// on screen to the desktop's own. Nothing here runs at load.
const REFRESH_MS = 500;
const SPECIAL = { Enter: 'Return', Backspace: 'BackSpace', Tab: 'Tab', Escape: 'Escape', Delete: 'Delete', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Home: 'Home', End: 'End', PageUp: 'Page_Up', PageDown: 'Page_Down', ' ': 'space' };

// id, d: the desktop (its list row: width, height in its own coordinates); el: #screen; api(method, url, body); control(): input
// allowed; note(text, ms): the page's status line. Returns { stop() }.
export function shotView({ id, d, el, api, control, note, rdp = null }) { // rdp(): open it over Windows' Remote Desktop instead (remote.js connect)
	const img = document.createElement('img');
	img.className = 'shotview'; img.alt = `${d.display || id}, refreshed a few times a second`; img.tabIndex = 0; img.draggable = false;
	el.append(img);
	const btn = rdp ? Object.assign(document.createElement('button'), { type: 'button', className: 'btn shotview-rdp', textContent: 'Open over RDP', title: 'A smooth view with full control through Windows\' Remote Desktop. The PC\'s own screen locks while you are connected.', onclick: () => rdp() }) : null;
	if (btn) el.append(btn);
	note(rdp ? 'Showing screenshots (a few a second). Open over RDP for a smooth view; the PC\'s own screen locks meanwhile.' : 'No VNC server on that machine: showing screenshots (a few a second).', 6000);
	let live = true, timer = null, url = null, said = '';
	const tick = async () => {
		if (!live) return;
		if (document.visibilityState === 'visible') {
			try {
				const w = Math.min(1600, Math.round((img.clientWidth || el.clientWidth || 1280) * (window.devicePixelRatio || 1)));
				const r = await fetch(`/api/desktop/${encodeURIComponent(id)}/shot?w=${w}&t=${Date.now()}`, { credentials: 'same-origin' });
				if (r.ok && live) { const u = URL.createObjectURL(await r.blob()); img.src = u; if (url) URL.revokeObjectURL(url); url = u; said = ''; }
				else if (!r.ok && live) { const why = await r.json().then((j) => j.error, () => '') || `no picture (${r.status})`; if (why !== said) { said = why; note(why, 8000); } } // once per reason, not every tick
			} catch { /* the next tick tries again */ }
		}
		if (live) timer = setTimeout(tick, REFRESH_MS);
	};
	const at = (e) => { const b = img.getBoundingClientRect(), W = d.width || img.naturalWidth, H = d.height || img.naturalHeight; return [Math.round(((e.clientX - b.left) / b.width) * W), Math.round(((e.clientY - b.top) / b.height) * H)]; };
	const act = (actions) => { if (control()) api('POST', `/api/desktop/${encodeURIComponent(id)}/act`, { actions }).catch((err) => note(err.message, 5000)); };
	img.addEventListener('click', (e) => { img.focus(); act([{ click: at(e) }]); });
	img.addEventListener('dblclick', (e) => act([{ click: at(e), double: true }]));
	img.addEventListener('contextmenu', (e) => { e.preventDefault(); act([{ click: at(e), button: 'right' }]); });
	img.addEventListener('wheel', (e) => { e.preventDefault(); act([{ scroll: e.deltaY > 0 ? 'down' : e.deltaY < 0 ? 'up' : e.deltaX > 0 ? 'right' : 'left', at: at(e), amount: 3 }]); }, { passive: false });
	img.addEventListener('keydown', (e) => {
		if (!control()) return;
		const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.metaKey && 'super'].filter(Boolean);
		if (SPECIAL[e.key] && (mods.length || e.key !== ' ')) { e.preventDefault(); act([{ key: [...mods, ...(e.shiftKey && mods.length ? ['shift'] : []), SPECIAL[e.key]].join('+') }]); }
		else if (e.key.length === 1) { e.preventDefault(); act([mods.length ? { key: [...mods, /^[A-Za-z0-9]$/.test(e.key) ? e.key.toLowerCase() : e.key].join('+') } : { type: e.key }]); }
	});
	tick();
	return { stop() { live = false; clearTimeout(timer); img.remove(); btn?.remove(); if (url) URL.revokeObjectURL(url); } };
}
