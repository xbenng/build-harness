/* Meeting mode panel (lib/meeting.mjs has the why). Embedded in the chat as /meeting/?session=<id>: a side pane when the chat is
   wide, else a one-line strip above the composer (newest line, sources, grow) that grows into a taller panel. The parent page
   picks the layout and tells us through window.meetingLayout(); ✕ asks it to switch meeting mode off (meeting-off).
   Two sources, each with its own Silero speech detector (the voice page's vad-web): the microphone ("Me") and the audio of a
   shared tab or screen ("Them", getDisplayMedia; desktop Chrome/Edge). Each utterance goes to POST /api/meeting/<id>/audio as
   a 16 kHz WAV; the transcript (everyone's lines, from any page or source) comes back on GET /api/meeting/<id>/events.
   Lines with a voice-grouped speaker (`spk`) get that speaker's colour; tapping the name renames the speaker (another
   speaker's name merges the two). `relabel` events move lines to their regrouped speaker. "Summarize" ends the meeting.
   Cards (lib/meeting-watch.mjs): the watcher's `card` events show above the transcript (in the strip, under it: the parent grows
   the strip by `meeting-cards`). Ask sends the card's `message` (a fixed wording around what the card shows, built by the server) as a message in the chat (`meeting-ask` to the parent), ✎ puts it in
   the message box instead, ✕ drops it. Sparse (Ben, 2026-11-18): only "asked you" / "action for you" cards show by themselves,
   one at a time; the rest arrive `held` and wait in the Ideas tray (the header's bulb, with a count), where Suggest one asks the
   watcher for a fresh idea (POST /api/meeting/<id>/suggest). A shown card moves to the tray when a newer one shows
   (`card-held`) or after CARD_MS; a held one goes after HELD_MS. */
(() => {
	const qs = new URLSearchParams(location.search), id = qs.get('session') || '';
	const HOST = qs.get('host') === '1'; // a meeting with no chat (js/meeting-live.js): no hide/size buttons, a New chat button, End posts no summary request
	const $ = (x) => document.getElementById(x);
	if (HOST) { document.documentElement.dataset.host = ''; $('newchat').hidden = false; $('end').title = 'End the meeting: speakers are regrouped and the minutes are written'; $('end').textContent = 'End'; }
	const log = $('log'), state = $('state'), last = $('last'), peek = $('peek');
	const post = (t) => { try { parent.postMessage({ t }, location.origin); } catch {} };
	// the app's colours and font, so the panel looks like part of the chat (both themes, his accent colour)
	function theme() {
		try {
			const cs = parent.getComputedStyle(parent.document.documentElement), root = document.documentElement.style;
			for (const v of ['--bg', '--surface', '--fg', '--muted', '--line', '--accent', '--accent-soft', '--accent-fg']) { const x = cs.getPropertyValue(v).trim(); if (x) root.setProperty(v, x); }
			const f = parent.getComputedStyle(parent.document.body).fontFamily; if (f) root.setProperty('--ui', f);
			const scheme = cs.colorScheme || 'dark'; document.documentElement.style.colorScheme = scheme;
			// speaker names: pastel on a dark panel, deeper on a light one (Classic in light mode)
			const light = lum(cs.getPropertyValue('--bg')) > 0.5;
			root.setProperty('--spk-l', light ? '38%' : '72%'); root.setProperty('--them', light ? '#a65a14' : '#e0a46a');
		} catch {}
	}
	function lum(c) { const m = /^#?([0-9a-f]{6})$/i.exec(String(c).trim()); if (!m) return 0; const n = parseInt(m[1], 16); return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255; }
	// the app's theme, accent or font can change while the panel is open (App Settings, another chat's accent)
	let themeSig = '';
	try {
		// the parent's <html> style also carries layout variables that change often: copy only when the theme values changed
		const mo = new MutationObserver(() => { try { const cs = parent.getComputedStyle(parent.document.documentElement), sig = ['--bg', '--accent', '--fg'].map((v) => cs.getPropertyValue(v)).join() + cs.colorScheme + parent.getComputedStyle(parent.document.body).fontFamily; if (sig !== themeSig) { themeSig = sig; theme(); } } catch {} });
		mo.observe(parent.document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
		addEventListener('pagehide', () => mo.disconnect());
	} catch {}
	window.meetingLayout = (mode, wide) => { const d = document.documentElement, was = d.dataset.layout, stuck = near(); d.dataset.layout = mode; d.toggleAttribute('data-wide', Boolean(wide)); theme(); peek.title = mode === 'strip' ? 'Show the transcript' : ''; if (mode !== 'strip' && (mode !== was || stuck)) log.scrollTop = log.scrollHeight; }; // only when the mode changed or the log was at the end (architecture review, 2026-11-25)
	const SRC = { mic: { btn: $('mic') }, tab: { btn: $('tab') } };
	let ctx = null, pending = 0;

	// ---- watcher cards ----
	const cardsBox = $('cards'), heldBox = $('held'), tray = $('tray'), CARD_MS = 6 * 60_000, HELD_MS = 20 * 60_000, HELD_MAX = 12, INS_MAX = 40, KIND = { asked: 'Asked you', check: 'Check this', action: 'Action for you', ask: 'Could ask', insight: 'Insight' };
	const cards = new Map(), held = new Map(); // id -> card: shown by themselves / waiting in the Ideas tray
	function showCard(c) {
		const age = Date.now() - c.at;
		if (c.state !== 'open' || cards.has(c.id) || held.has(c.id) || (age > HELD_MS && c.kind !== 'insight')) return; // insights never expire (own list)
		if (c.held || age > CARD_MS) return holdCard(c);
		cards.set(c.id, c);
		cardsBox.prepend(cardEl(c));
		paintCards();
	}
	function holdCard(c) {
		if (cards.has(c.id)) { cards.delete(c.id); cardsBox.querySelector(`.card[data-id="${c.id}"]`)?.remove(); }
		if (held.has(c.id)) return;
		held.set(c.id, c);
		const el = cardEl(c); el.classList.add('kept');
		(c.kind === 'insight' ? $('heldins') : $('heldidea')).prepend(el); // two groups in the tray: Insights, Ideas
		// the newest HELD_MAX ideas and INS_MAX insights, as the server's backlog sends after a reload
		for (const ins of [true, false]) for (const o of [...held.values()].filter((x) => (x.kind === 'insight') === ins).sort((a, b) => a.at - b.at || a.id - b.id).slice(0, Math.max(0, [...held.values()].filter((x) => (x.kind === 'insight') === ins).length - (ins ? INS_MAX : HELD_MAX)))) { held.delete(o.id); heldBox.querySelector(`.card[data-id="${o.id}"]`)?.remove(); }
		paintCards();
	}
	function cardEl(c) {
		const el = document.createElement('div'); el.className = `card ${c.kind}`; el.dataset.id = c.id;
		const k = document.createElement('span'); k.className = 'kind'; k.textContent = KIND[c.kind] || c.kind;
		const t = document.createElement('button'); t.type = 'button'; t.className = 'ctext'; t.textContent = c.text;
		t.title = c.quote ? `From: ${c.quote}` : '';
		t.addEventListener('click', () => jump(c.line));
		const act = document.createElement('span'); act.className = 'cact';
		const ask = document.createElement('button'); ask.type = 'button'; ask.className = 'cask'; ask.textContent = 'Ask Claude'; ask.title = 'Send this to Claude in the chat';
		const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'ib cedit'; edit.title = 'Put it in the message box to edit first'; edit.setAttribute('aria-label', edit.title);
		edit.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
		const x = document.createElement('button'); x.type = 'button'; x.className = 'ib cx'; x.title = 'Dismiss'; x.setAttribute('aria-label', 'Dismiss');
		x.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
		ask.addEventListener('click', () => cardAct(c, 'ask', true));
		edit.addEventListener('click', () => cardAct(c, 'ask', false));
		x.addEventListener('click', () => cardAct(c, 'dismiss'));
		act.append(ask, edit, x);
		if (c.kind === 'insight') { // the question, the answer (at most 3 lines) and a chip for the source
			t.title = c.confidence ? `Confidence: ${c.confidence}` : '';
			const a = document.createElement('div'); a.className = 'cans'; a.textContent = c.answer || '';
			const src = c.source && document.createElement('button');
			if (src) { src.type = 'button'; src.className = 'csrc'; src.textContent = c.source.label || c.source.ref; src.title = c.source.kind === 'web' ? c.source.ref : `Open ${c.source.label || 'the source'}`; src.dataset.kind = c.source.kind; src.addEventListener('click', () => openSource(c)); }
			el.append(k, t, ...(src ? [a, src] : [a]), act);
			return el;
		}
		el.append(k, t, act);
		return el;
	}
	// the source chip: a web page in a new tab, a file or minutes through the chat page's viewer (the page checks the path)
	const nativeOpen = (url, name, features) => { try { if (parent !== window && /^(mac|windows)$/.test(parent.buildNative?.platform || '')) { parent.postMessage({ t: 'frame-open', url: String(url), name, features }, location.origin); return true; } } catch {} return window.open(url, name, features); }; // in the Mac/Windows apps a frame may not open windows itself: build's page opens them (js/frame-open.js)
	function openSource(c) {
		const s = c.source;
		if (s.kind === 'web') { try { const u = new URL(s.ref); if (/^https?:$/.test(u.protocol)) nativeOpen(u.href, '_blank', 'noopener,noreferrer'); } catch {} return; }
		try { parent.postMessage({ t: 'meeting-open-source', card: c.id }, location.origin); } catch {}
	}
	function dropCard(id) { cards.delete(Number(id)); held.delete(Number(id)); document.querySelectorAll(`.card[data-id="${id}"]`).forEach((x) => x.remove()); paintCards(); }
	function paintCards() {
		cardsBox.hidden = cards.size === 0;
		const nIns = [...held.values()].filter((x) => x.kind === 'insight').length; for (const [g, n] of [['ins', nIns], ['idea', held.size - nIns]]) $(`held${g}`).hidden = n === 0; $('heldhd1').hidden = nIns === 0; $('heldhd2').hidden = held.size - nIns === 0;
		const n = $('ideasn'); n.hidden = held.size === 0; n.textContent = held.size > 9 ? '9+' : String(held.size);
		$('ideas').title = held.size ? `Ideas: ${held.size} kept quietly; Suggest one for a fresh one` : 'Ideas: Suggest one now';
		if (!held.size && !tray.hidden) $('traynote').textContent ||= 'Nothing kept yet.';
		else if (held.size && $('traynote').textContent === 'Nothing kept yet.') $('traynote').textContent = '';
		// the parent sizes the strip (and badges the Meeting pill while the panel is hidden) by how many cards show
		try { parent.postMessage({ t: 'meeting-cards', n: cards.size }, location.origin); } catch {}
	}
	async function cardAct(c, action, send) {
		dropCard(c.id);
		if (action === 'ask') { try { parent.postMessage({ t: 'meeting-ask', text: c.message || c.text, send }, location.origin); } catch {} }
		try {
			const r = await fetch(`/api/meeting/${id}/card`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: c.id, action }) });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
		} catch (e) { err(`Could not update the card: ${e.message}`); }
	}
	function jump(n) {
		const ln = n == null ? null : log.querySelector(`.ln[data-n="${n}"]`);
		if (!ln || document.documentElement.dataset.layout === 'strip') return;
		ln.scrollIntoView({ block: 'center', behavior: 'smooth' });
		ln.classList.remove('flash'); void ln.offsetWidth; ln.classList.add('flash');
	}
	setInterval(() => {
		for (const c of [...cards.values()]) if (Date.now() - c.at > CARD_MS) holdCard(c);
		for (const c of [...held.values()]) if (c.kind !== 'insight' && Date.now() - c.at > HELD_MS) dropCard(c.id);
	}, 30_000);
	// the Ideas tray: what was kept quietly, newest first, and Suggest one (a fresh idea from the last few minutes, shown as a card)
	function openTray(on) {
		tray.hidden = !on; $('ideas').setAttribute('aria-expanded', String(on)); $('ideas').classList.toggle('on', on);
		document.documentElement.toggleAttribute('data-tray', on);
		if (on) { $('traynote').textContent = held.size ? '' : 'Nothing kept yet.'; if (document.documentElement.dataset.layout === 'strip') post('meeting-size'); }
	}
	async function suggest() {
		const b = $('suggest'), note = $('traynote');
		if (!id || b.disabled) return;
		b.disabled = true; b.textContent = 'Thinking…'; note.textContent = '';
		try {
			const r = await fetch(`/api/meeting/${id}/suggest`, { method: 'POST' });
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
			if (j.card) { showCard(j.card); openTray(false); } // it is on the stream too; whichever comes first shows it
			else note.textContent = 'Nothing new to suggest right now.';
		} catch (e) { note.textContent = `Could not get one: ${e.message}`; }
		finally { b.disabled = false; b.textContent = 'Suggest one'; }
	}
	// Known voices: everyone he has named, recognised in later meetings; Forget drops a voice (kept on this machine only)
	const vtray = $('vtray');
	// "maybe the same person" (lib/voices.mjs dups()): the Voices button carries their count
	function dupBadge(n) {
		const b = $('vdupn'); b.hidden = !n; b.textContent = n || '';
		$('voices').title = n ? `Known voices: ${n} pair${n === 1 ? '' : 's'} that may be the same person` : 'Known voices: people you named, recognised by voice in later meetings';
	}
	async function checkDups() { try { const r = await fetch('/api/voices'); if (r.ok) dupBadge((await r.json()).dups?.length || 0); } catch {} }
	async function voiceAct(path, bodyObj) {
		const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(bodyObj) });
		if (!r.ok) { err(`Could not update the known voices: HTTP ${r.status}`); return; }
		openVoices(true);
	}
	function dupRow(d) {
		const row = document.createElement('div'); row.className = 'vdup';
		const t = document.createElement('div'); t.className = 'vduptxt';
		const a = document.createElement('b'), b = document.createElement('b');
		a.textContent = d.a.name; b.textContent = d.b.name;
		t.append(a, ' and ', b, ` may be the same person (voices ${Math.round(d.score * 100)} % alike)`);
		const acts = document.createElement('div'); acts.className = 'vdupacts';
		const btn = (label, title, f) => { const x = document.createElement('button'); x.type = 'button'; x.className = 'vforget'; x.textContent = label; x.title = title; x.addEventListener('click', f); return x; };
		acts.append(
			btn(`Keep ${d.a.name}`, `One person: keep the name ${d.a.name}; ${d.b.name}'s voice joins it`, () => voiceAct('/api/voices/merge', { keep: d.a.name, drop: d.b.name })),
			btn(`Keep ${d.b.name}`, `One person: keep the name ${d.b.name}; ${d.a.name}'s voice joins it`, () => voiceAct('/api/voices/merge', { keep: d.b.name, drop: d.a.name })),
			btn('Different people', 'Two people: never suggest this pair again', () => voiceAct('/api/voices/different', { a: d.a.name, b: d.b.name })));
		row.append(t, acts);
		return row;
	}
	async function openVoices(on) {
		vtray.hidden = !on; $('voices').setAttribute('aria-expanded', String(on));
		if (!on) return;
		const list = $('vlist'), note = $('vnote');
		note.textContent = 'Loading…'; list.replaceChildren();
		try {
			const r = await fetch('/api/voices'); const j = await r.json();
			if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
			dupBadge(j.dups?.length || 0);
			for (const d of j.dups || []) list.append(dupRow(d));
			note.textContent = j.voices.length ? 'Named in earlier meetings, recognised in later ones. Kept on this machine only.' : 'None yet: name a speaker and their voice is recognised in later meetings.';
			for (const v of j.voices) {
				const row = document.createElement('div'); row.className = 'vrow';
				const n = document.createElement('span'); n.className = 'vname'; n.textContent = v.name;
				const m = document.createElement('span'); m.className = 'vmeta'; m.textContent = `${v.meetings} meeting${v.meetings === 1 ? '' : 's'} · ${Math.round(v.secs / 60) || '<1'} min`;
				const x = document.createElement('button'); x.type = 'button'; x.className = 'vforget'; x.textContent = 'Forget';
				x.title = `Forget ${v.name}'s voice: no meeting matches it any more (a name you give again starts it afresh)`;
				x.addEventListener('click', async () => {
					if (!confirm(`Forget ${v.name}'s voice?`)) return;
					const d = await fetch(`/api/voices/${encodeURIComponent(v.name)}`, { method: 'DELETE' });
					if (!d.ok) { err(`Could not forget: HTTP ${d.status}`); return; }
					openVoices(true);
				});
				row.append(n, m, x); list.append(row);
			}
		} catch (e) { note.textContent = `Could not load: ${e.message}`; }
	}
	$('voices').addEventListener('click', () => openVoices(vtray.hidden));
	$('vtrayx').addEventListener('click', () => openVoices(false));
	$('ideas').addEventListener('click', () => openTray(tray.hidden));
	$('trayx').addEventListener('click', () => openTray(false));
	$('suggest').addEventListener('click', suggest);

	const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	const near = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
	function add(line) {
		if (log.querySelector(`.ln[data-n="${line.n}"]`)) return;
		$('hint')?.remove();
		const stick = near();
		const el = document.createElement('p'); el.className = `ln ${line.src}`; el.dataset.n = line.n; el.dataset.at = line.at;
		const t = document.createElement('time'); t.textContent = clock(line.at);
		const b = document.createElement('b'); label(b, line);
		el.dataset.text = line.img ? 'Screenshot' : line.text;
		const ovl = line.ovl ? Object.assign(document.createElement('span'), { className: 'ovl', textContent: 'overlapping', title: 'Spoken over someone else: some of their words may be missing' }) : null;
		if (line.img) {
			// a screenshot of a shared screen: the picture itself (a tap opens it full size in a new tab)
			const a = document.createElement('a'); a.href = `/api/meeting/${id}/shot/${encodeURIComponent(line.img)}`; a.target = '_blank'; a.rel = 'noopener';
			const img = document.createElement('img'); img.className = 'shot'; img.loading = 'lazy'; img.alt = `Screenshot of ${line.who}`; img.src = a.href;
			img.addEventListener('load', () => { if (near()) log.scrollTop = log.scrollHeight; });
			a.append(img); el.append(t, b, a);
		} else el.append(t, b, ...(ovl ? [ovl] : []), document.createTextNode(line.text));
		// two sources are transcribed side by side, so a line can land after a later one: keep them in spoken order
		let after = null;
		for (const x of [...log.querySelectorAll('.ln')].reverse()) if (Number(x.dataset.at) <= line.at) { after = x; break; }
		if (after) after.after(el); else log.prepend(el);
		if (stick) log.scrollTop = log.scrollHeight;
		newest(); paint();
	}
	// the strip shows the newest line in spoken order
	function newest() {
		const ln = [...log.querySelectorAll('.ln')].pop();
		peek.classList.toggle('has', Boolean(ln));
		if (!ln) { last.replaceChildren(); return; }
		const b = ln.querySelector('b'), w = document.createElement('b');
		w.textContent = b.textContent; w.style.color = b.style.color;
		last.replaceChildren(w, document.createTextNode(ln.dataset.text || ''));
	}
	// one hue per speaker number, spread round the wheel; a speaker keeps its colour across renames
	const hue = (spk) => (spk * 137.5 + 230) % 360;
	// speakers named by a known voice (lib/voices.mjs), from the speaker lists in backlog/relabel: spk -> {guess, suggested, score}
	const GUESS = new Map();
	const NAMES = new Map(); // spk -> its label now, for an Unclear line's best guess
	const guesses = (list) => { if (!list) return; GUESS.clear(); NAMES.clear(); for (const x of list) { NAMES.set(x.spk, x.name); if (x.guess) GUESS.set(x.spk, x); } };
	function label(b, line) {
		b.textContent = line.who;
		b.removeAttribute('data-spk'); b.removeAttribute('data-guess'); b.removeAttribute('tabindex'); b.style.color = ''; b.className = ''; b.title = '';
		if (line.unsure) { // the voice matched no speaker well enough (2026-12-07): no name rather than a wrong one
			const g = line.guess ? NAMES.get(Number(line.guess)) || `Speaker ${line.guess}` : '';
			b.className = 'unsure'; if (line.guess) b.dataset.guess = line.guess; b.title = `The voice matched no speaker well enough${g ? ` (best guess: ${g})` : ''}. Fix it on the Meetings page after the meeting.`;
		}
		if (line.spk) {
			const g = GUESS.get(Number(line.spk));
			b.dataset.spk = line.spk; b.style.color = `hsl(${hue(line.spk)} 70% var(--spk-l, 72%))`;
			b.className = g ? `who guess ${g.guess}` : 'who'; b.tabIndex = 0;
			b.title = g ? `Recognised by voice from an earlier meeting (${g.guess === 'sure' ? 'close' : 'likely'} match): tap to confirm or correct` : 'Rename this speaker (another speaker\'s name merges them)';
		}
	}
	function relabel(changes) {
		for (const c of changes) {
			const b = log.querySelector(`.ln[data-n="${c.n}"] b`);
			if (b) label(b, c);
		}
		newest(); paint();
	}
	async function rename(spk, cur) {
		const g = GUESS.get(Number(spk));
		const name = g
			? prompt(`${cur} was recognised by voice from an earlier meeting (${g.guess === 'sure' ? 'a close' : 'a likely'} match).\nOK keeps ${g.suggested} and confirms it; or type the right name (empty: not ${g.suggested}).`, g.suggested)
			: prompt(`Name for ${cur}:\n(type another speaker's name to merge the two)`, cur.startsWith('Speaker ') ? '' : cur);
		if (name === null) return;
		const r = await fetch(`/api/meeting/${id}/speaker`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ spk: Number(spk), name }) });
		if (!r.ok) err(`Could not rename: HTTP ${r.status}`);
	}
	// how many people are in the meeting (2026-12-07, optional; blank = let the voices decide): the regroup aims for that many speakers
	const hc = $('hc');
	function headcount(n) { if (hc && document.activeElement !== hc) hc.value = n > 0 ? String(n) : ''; }
	hc?.addEventListener('change', async () => {
		const v = hc.value.trim(), n = v === '' ? 0 : Math.floor(Number(v));
		if (!Number.isFinite(n) || n < 0 || n > 50) { err('People: a number from 1 to 50, or empty'); return; }
		const r = await fetch(`/api/meeting/${id}/headcount`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ n }) }).catch(() => null);
		if (!r?.ok) err(`Could not set the number of people${r ? `: HTTP ${r.status}` : ''}`);
	});
	log.addEventListener('click', (e) => { const b = e.target.closest('b.who'); if (b) rename(b.dataset.spk, b.textContent); });
	log.addEventListener('keydown', (e) => { const b = e.target.closest('b.who'); if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); rename(b.dataset.spk, b.textContent); } });
	/* Shared screens (Ben, 2026-11-18: "take screenshots from shared screens. may share multiple screens"): each share (the
	   Screen button, as many as he likes; and the picture of the Call share) is watched every 2 s off a worker's tick. A 64x36
	   colour thumbnail is compared with the last one sent: when more than SHOT_DIFF of its cells changed clearly (a channel by
	   over 24 levels; a dark blue slide becoming a dark red one is a change, a moving cursor is not) and the picture then held
	   still for one tick (under SHOT_STILL changed: a slide, not a video playing), a full shot (at most 1600 px wide, JPEG) goes to
	   POST /api/meeting/<id>/shot and becomes a transcript line Claude can Read. At most one auto shot per SHOT_GAP_MS a screen;
	   the camera button takes one of every screen now. */
	const SCR = [], SHOT_DIFF = 0.03, SHOT_STILL = 0.01, SHOT_GAP_MS = 12_000, TW = 64, TH = 36;
	let ticker = null, thumbC = null;
	function addScreen(track, label, kind = 'screen') {
		let k = 1; while (!label && SCR.some((x) => x.label === `Screen ${k}`)) k++; // the first free number, so two shares never share a name
		const s = { track, label: label || `Screen ${k}`, kind, shots: 0, lastAt: 0, prev: null, kept: null, busy: false, video: null, cap: null };
		try { if (typeof ImageCapture === 'function') s.cap = new ImageCapture(track); } catch {}
		track.addEventListener('ended', () => dropScreen(s));
		SCR.push(s);
		ticker ||= Object.assign(new Worker('/meeting/tick.js'), { onmessage: () => SCR.forEach((x) => look(x, false)) });
		setTimeout(() => look(s, true), 1500); // the first picture once the share has settled
		paint();
		return s;
	}
	function dropScreen(s) {
		const i = SCR.indexOf(s); if (i < 0) return;
		SCR.splice(i, 1);
		if (s.kind === 'screen') { try { s.track.stop(); } catch {} }
		if (s.video) { s.video.srcObject = null; s.video = null; }
		if (!SCR.length && ticker) { ticker.terminate(); ticker = null; }
		paint();
	}
	async function shareScreen() {
		if (!id) return err('No chat named (open this from a chat).');
		try {
			// with no call audio yet, a screen or window share also offers its sound (Chrome: "Share system audio"); if it brings some,
			// the share becomes the Call source ("Them"), so sharing a Mac screen in a Zoom or Teams call transcribes the call. A TAB
			// shared here stays a plain screen: Chrome switches tab audio on by default, and a tab shared for its slides or a video
			// should not start transcribing (the Call button is the way to transcribe a tab).
			const want = DISPLAY_AUDIO && !SRC.tab.on && !SRC.tab.starting;
			if (!SRC.tab.on) { try { ctx ||= new AudioContext(); ctx.resume().catch(() => {}); } catch {} } // inside the tap: the call's sound may start after the picker
			const st = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: want ? CALL_AUDIO : false, ...(want ? CALL_OPTS : {}), selfBrowserSurface: 'exclude', surfaceSwitching: 'include' });
			const v = st.getVideoTracks()[0]; if (!v) { st.getTracks().forEach((t) => t.stop()); return; }
			if (!Object.values(SRC).some((x) => x.on) && !SCR.length) claim();
			const tab = v.getSettings?.().displaySurface === 'browser';
			if (st.getAudioTracks().length && !tab && !SRC.tab.on && !SRC.tab.starting) return void start('tab', st);
			st.getAudioTracks().forEach((t) => t.stop());
			addScreen(v);
			// Chrome's "Share system audio" starts OFF for a screen or window (only tab audio starts on): say so once
			if (want && !tab && !SRC.tab.on && !SRC.tab.starting && !shareScreen.hinted) { shareScreen.hinted = true; err('This screen was shared without sound. For the call\'s audio, share again with "Share system audio" switched on (Chrome starts it off for screens and windows), or tap Call.'); }
			// Safari never shares sound: a loopback device (BlackHole) already visible to the page is the call's sound instead
			if (!DISPLAY_AUDIO && !SRC.tab.on && !SRC.tab.starting && await loopDevice(false)) start('tab');
		} catch (e) { if (e?.name !== 'NotAllowedError') err(e?.message || String(e)); }
	}
	async function frameOf(s) {
		// grabFrame() waits for the next frame, and a still screen may send none for a long time: give up after 1.5 s and use the <video>
		if (s.cap && !s.noCap) { const g = s.cap.grabFrame(); try { const t = new Promise((_, no) => setTimeout(() => no(new Error('slow')), 1500)); return await Promise.race([g, t]); } catch { s.noCap = true; g.then((b) => b.close?.(), () => {}); } } // a late picture is released
		if (!s.video) { s.video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: new MediaStream([s.track]) }); s.video.play().catch(() => {}); }
		return s.video.readyState >= 2 ? s.video : null;
	}
	function thumb(f) {
		thumbC ||= document.createElement('canvas'); thumbC.width = TW; thumbC.height = TH;
		const g = thumbC.getContext('2d', { willReadFrequently: true }); g.drawImage(f, 0, 0, TW, TH);
		return g.getImageData(0, 0, TW, TH).data.slice();
	}
	// the share of cells whose colour changed clearly (1 = no earlier picture)
	const diff = (a, b) => { if (!a || !b) return 1; let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24) n++; return n / (a.length / 4); };
	async function look(s, now) {
		if (s.track.readyState === 'ended') return dropScreen(s); // stopped without an ended event (track.stop() fires none)
		if (s.busy || !SCR.includes(s)) return;
		s.busy = true; let f = null;
		try {
			f = await frameOf(s); if (!f || !SCR.includes(s)) return;
			const w = f.width || f.videoWidth, hgt = f.height || f.videoHeight; if (!w || !hgt) return;
			const t = thumb(f), still = diff(t, s.prev) < SHOT_STILL; s.prev = t;
			if (!now && !(still && diff(t, s.kept) > SHOT_DIFF && Date.now() - s.lastAt > SHOT_GAP_MS)) return;
			s.kept = t; s.lastAt = Date.now();
			const k = Math.min(1, 1600 / w), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(hgt * k);
			c.getContext('2d').drawImage(f, 0, 0, c.width, c.height);
			const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82)); if (!blob) return;
			pending++; paint();
			try {
				const r = await fetch(`/api/meeting/${id}/shot?label=${encodeURIComponent(s.label)}&at=${Date.now()}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob });
				const j = await r.json().catch(() => ({}));
				if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
				s.shots++; if (j.line) add(j.line);
			} finally { pending--; paint(); }
		} catch (e) { err(`Could not take a screenshot of ${s.label}: ${e.message}`); } finally { s.busy = false; try { f?.close?.(); } catch {} }
	}
	function paintScreens() {
		const box = $('screens'); if (!box) return;
		$('snap').hidden = !SCR.length;
		const n = SCR.length; $('scrn').hidden = !n; $('scrn').textContent = String(n);
		box.hidden = !n;
		// only when something on the chips changed: paint() runs on every bit of speech, and a rebuilt button loses the click under way
		const sig = SCR.map((s) => `${s.label}:${s.shots}`).join('|'); if (box.dataset.sig === sig) return; box.dataset.sig = sig;
		box.replaceChildren(...SCR.map((s) => {
			const c = document.createElement('span'); c.className = 'schip';
			const dot = document.createElement('span'); dot.className = 'sd';
			const name = document.createElement('span'); name.textContent = s.label;
			const small = document.createElement('small'); small.textContent = s.shots ? `${s.shots} shot${s.shots === 1 ? '' : 's'}` : 'watching';
			const shot = document.createElement('button'); shot.type = 'button'; shot.title = `Screenshot of ${s.label} now`; shot.setAttribute('aria-label', shot.title); shot.textContent = '📷'; shot.addEventListener('click', () => look(s, true));
			const x = document.createElement('button'); x.type = 'button'; x.title = s.kind === 'tab' ? 'Stop sharing the call (audio too)' : `Stop sharing ${s.label}`; x.setAttribute('aria-label', x.title); x.textContent = '✕';
			x.addEventListener('click', () => (s.kind === 'tab' ? stop('tab') : dropScreen(s)));
			c.append(dot, name, small, shot, x); return c;
		}));
	}
	async function end() {
		if (!confirm(HOST ? 'End the meeting? Listening stops, speakers are regrouped once more, and the minutes are written.' : 'End the meeting? Listening stops, speakers are regrouped once more, and Claude writes the summary in this chat.')) return;
		$('end').disabled = true;
		await Promise.all(Object.keys(SRC).map(stop)); [...SCR].forEach(dropScreen); // destroy() flushes the clip in progress after an await: wait for it before counting pending
		const wait = () => new Promise((r) => { const t0 = Date.now(); const k = () => (!pending || Date.now() - t0 > 30000 ? r() : setTimeout(k, 200)); k(); });
		await wait(); // the last utterances still being transcribed
		try {
			const r = await fetch(`/api/meeting/${id}/end`, { method: 'POST' });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			try { const j = await r.json(); parent.postMessage({ t: 'meeting-ended', mid: j.mid || null, host: Boolean(j.host), writing: Boolean(j.writing) }, location.origin); } catch {}
		} catch (e) { err(`Could not end the meeting: ${e.message}`); $('end').disabled = false; }
	}
	function err(msg) {
		const p = document.createElement('p'); p.className = 'err'; p.textContent = msg; log.append(p);
		log.scrollTop = log.scrollHeight; setTimeout(() => p.remove(), 15000);
		// the strip hides the transcript: show it there too
		$('perr').textContent = msg; peek.classList.add('err'); peek.title = msg; paint();
		clearTimeout(err.t); err.t = setTimeout(() => { peek.classList.remove('err'); peek.title = document.documentElement.dataset.layout === 'strip' ? 'Show the transcript' : ''; paint(); }, 15000);
	}
	function paint() {
		wakeSync();
		const on = Object.entries(SRC).filter(([, s]) => s.on).map(([k]) => (k === 'mic' ? 'mic' : 'call audio'));
		for (const s of Object.values(SRC)) { s.btn.classList.toggle('on', Boolean(s.on)); s.btn.classList.toggle('talk', Boolean(s.talking)); s.btn.setAttribute('aria-pressed', String(Boolean(s.on))); }
		const away = otherMics();
		state.textContent = (on.length ? `Listening: ${on.join(' + ')}` : away.length ? 'Not listening here' : 'Not listening') + (away.length ? ` · ${on.length ? 'also ' : ''}${away.map(micWords).join(', ')}` : '') + (pending ? ` · transcribing ${pending}` : '');
		paintMics(); report();
		const rec = $('rec'), talk = Object.values(SRC).some((s) => s.talking); rec.classList.toggle('on', on.length > 0 || SCR.length > 0); rec.classList.toggle('talk', talk);
		paintScreens();
		// the chat's Meeting pill shows the same dot, so a hidden transcript still says whether it is listening
		try { parent.postMessage({ t: 'meeting-state', on: on.length > 0, talk, screens: SCR.length, err: peek.classList.contains('err') ? $('perr').textContent : '' }, location.origin); } catch {}
		const lines = log.querySelectorAll('.ln:not(.screen)'), spk = new Set([...log.querySelectorAll('.ln:not(.screen) b')].map((b) => b.textContent));
		$('count').textContent = lines.length ? `${lines.length} line${lines.length === 1 ? '' : 's'} · ${spk.size} speaker${spk.size === 1 ? '' : 's'}${pending ? ` · transcribing ${pending}` : ''}` : (pending ? `transcribing ${pending}` : '');
	}

	// An EventSource that survives what the browser's own retry does not (a 502 while build restarts leaves it CLOSED for good): reopen with a
	// capped backoff on error, reopen when nothing (the server's 15 s beat included) arrived for 40 s, and at once when the network returns.
	// (architecture review, 2026-11-25)
	function liveStream(url, onEvent) {
		let es = null, dead = false, last = Date.now(), delay = 1000, timer = 0;
		const open = () => {
			clearTimeout(timer); try { es?.close(); } catch {}
			if (dead) return;
			last = Date.now(); es = new EventSource(url);
			es.onmessage = (m) => { last = Date.now(); delay = 1000; let ev; try { ev = JSON.parse(m.data); } catch { return; } onEvent(ev); };
			es.onerror = () => { if (dead) return; try { es.close(); } catch {} clearTimeout(timer); timer = setTimeout(open, delay); delay = Math.min(delay * 2, 15000); };
		};
		const dog = setInterval(() => { if (!dead && Date.now() - last > 40000) open(); }, 10000), online = () => { delay = 1000; open(); };
		addEventListener('online', online); open();
		return { close() { dead = true; clearInterval(dog); clearTimeout(timer); removeEventListener('online', online); try { es?.close(); } catch {} } };
	}
	function connect() {
		liveStream(`/api/meeting/${id}/events`, onEvent);
	}
	function onEvent(ev) {
		if (ev.t === 'meeting' || ev.t === 'minutes' || ev.t === 'audio') { (window.mmState ||= {})[ev.t] = ev; window.dispatchEvent(new CustomEvent('meeting-event', { detail: ev })); return; } // the Transcript | Minutes tabs (tabs.js)
		if (ev.t === 'mics') { MICS = (ev.mics || []).filter((m) => m.kind === 'meeting'); paint(); return; }
		if (ev.t === 'backlog') { headcount(ev.headcount); guesses(ev.speakers); checkDups(); log.querySelectorAll('.ln').forEach((x) => x.remove()); ev.lines.forEach(add); log.scrollTop = log.scrollHeight; newest(); paint(); cards.clear(); held.clear(); cardsBox.replaceChildren(); $('heldins').replaceChildren(); $('heldidea').replaceChildren(); (ev.cards || []).forEach(showCard); paintCards(); }
		else if (ev.t === 'card') showCard(ev.card);
		else if (ev.t === 'card-held') (ev.ids || []).forEach((n) => { const c = cards.get(n); if (c) holdCard({ ...c, held: true }); });
		else if (ev.t === 'card-state') dropCard(ev.id);
		else if (ev.t === 'line') add(ev.line);
		else if (ev.t === 'reword') for (const c of ev.changes) { const p = log.querySelector(`.ln[data-n="${c.n}"]`); const t = p && [...p.childNodes].find((x) => x.nodeType === 3); if (t) t.textContent = c.text; } // re-transcribed from kept audio
		else if (ev.t === 'relabel') { guesses(ev.speakers); relabel(ev.changes); }
		else if (ev.t === 'headcount') headcount(ev.n);
		else if (ev.t === 'speakers') { guesses(ev.speakers); checkDups(); log.querySelectorAll('.ln b[data-spk]').forEach((b) => label(b, { who: b.textContent, spk: b.dataset.spk })); log.querySelectorAll('.ln b.unsure').forEach((b) => label(b, { who: b.textContent, unsure: true, guess: b.dataset.guess })); }
		else if (ev.t === 'snap') SCR.forEach((s) => look(s, true)); // Meeting.snap(): a fresh shot of every screen this panel shares (none: nothing)
	}

	/* The call's audio ("Them"). Chromium browsers share it with a tab, a window or the whole screen (on a Mac: Chrome 141+, macOS
	   14.2+, also from the native Zoom/Teams apps). Safari and Firefox never put sound in a screen share (Ben, 2026-12-02: "make the
	   meeting audio capture work from screenshare on mac"), so there the call's sound comes from a loopback input device instead:
	   BlackHole (or Loopback, Soundflower...) with the Mac's output sent through it (a Multi-Output Device), read like a microphone.
	   `pre`: a screen share that already brought sound (shareScreen). */
	const DISPLAY_AUDIO = Boolean(navigator.userAgentData); // Chromium only (Safari and Firefox have no userAgentData)
	const CALL_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false };
	const CALL_OPTS = { systemAudio: 'include', windowAudio: 'system' };
	const LOOP = /blackhole|loopback|soundflower|background music|soundsiphon|vb-?cable|ishowu/i;
	const MONITOR = /^monitor of/i; // PulseAudio's output monitor (Firefox on Linux): always there, so only the Call button uses it, never a Screen tap
	async function loopDevice(ask) {
		const md = navigator.mediaDevices; if (!md?.enumerateDevices) return null;
		const ins = async () => (await md.enumerateDevices()).filter((d) => d.kind === 'audioinput');
		let list = await ins();
		if (ask && !list.some((d) => d.label)) { // device names show only once the page may use a microphone
			const t = await md.getUserMedia({ audio: true }); t.getTracks().forEach((x) => x.stop());
			list = await ins();
		}
		return list.find((d) => LOOP.test(d.label)) || (ask ? list.find((d) => MONITOR.test(d.label)) : null) || null;
	}
	async function callAudio(pre) {
		if (!pre && !DISPLAY_AUDIO) {
			let d = null;
			try { d = await loopDevice(true); } catch (e) { if (e?.name === 'NotAllowedError') throw new Error('Call audio here reads a loopback device (BlackHole) like a microphone: allow the microphone for this page.'); throw e; }
			if (!d) throw new Error('This browser cannot share a call\'s sound (Safari never does). Open build in Chrome for Call audio, or install BlackHole 2ch and send the Mac\'s sound through it.');
			return navigator.mediaDevices.getUserMedia({ audio: { ...CALL_AUDIO, deviceId: { exact: d.deviceId }, channelCount: 1 } });
		}
		if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('This browser cannot share call audio (desktop Chrome or Edge can). Use Mic here.');
		const st = pre || await navigator.mediaDevices.getDisplayMedia({ video: true, audio: CALL_AUDIO, ...CALL_OPTS, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' });
		if (!st.getAudioTracks().length) { st.getTracks().forEach((t) => t.stop()); throw new Error('No audio was shared. Pick the call\'s tab, its window or Entire screen, and switch on "Share audio" (Chrome starts it off for screens and windows).'); }
		// the call's picture is watched like any shared screen (slides shown in the call become screenshots for Claude)
		const v = st.getVideoTracks()[0]; if (v) { v.applyConstraints({ frameRate: 5 }).catch(() => {}); addScreen(v, 'Call', 'tab'); }
		return st;
	}
	const micAudio = () => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });

	// one window captures a meeting: two pages on the same chat would transcribe everything twice. Starting a source here tells
	// the other pages of this browser (BroadcastChannel) to stop theirs and say so. (Another device is not covered.)
	const me = Math.random().toString(36).slice(2);
	let bc = null; try { bc = new BroadcastChannel('build-meeting'); } catch {}
	if (bc) bc.onmessage = (e) => {
		if (e.data?.id !== id || e.data.from === me || e.data.t !== 'claim') return;
		const had = Object.values(SRC).some((s) => s.on) || SCR.length;
		Object.keys(SRC).forEach(stop); [...SCR].forEach(dropScreen);
		if (had) err('Listening moved to another window of this chat.');
	};
	const claim = () => { try { bc?.postMessage({ t: 'claim', id, from: me }); } catch {} };

	/* Microphones on, on any device (Ben, 2026-11-18: "show which mics are connected"; lib/mics.mjs). This panel reports its own
	   sources (POST /api/mics, again every 15 s while one is on, and a last "none" when the page goes) and hears everyone's on
	   the transcript stream. Another device's mic is listed beside this one: the phone in the room and this browser can both
	   listen at once (only windows of the SAME browser hand listening over to each other, above). */
	let MICS = [], sentSig = '', beat = 0;
	const otherMics = () => MICS.filter((m) => m.client !== me && (m.mic || m.call));
	const micWords = (m) => `${m.mic && m.call ? 'mic and call audio' : m.mic ? 'mic' : 'call audio'} on ${m.device}`;
	function paintMics() {
		const away = otherMics(), box = $('mics'), n = away.filter((m) => m.mic).length;
		$('micn').hidden = !n; $('micn').textContent = String(n);
		SRC.mic.btn.title = 'Transcribe your microphone (Me)' + (away.length ? ` · also listening: ${away.map(micWords).join(', ')}` : '');
		const mine = { client: me, device: 'This window', mic: Boolean(SRC.mic.on), call: Boolean(SRC.tab.on) };
		const rows = away.length ? [...(mine.mic || mine.call ? [mine] : []), ...away] : [];
		const sig = JSON.stringify(rows.map((m) => [m.client, m.device, m.mic, m.call])); if (box.dataset.sig === sig) return; box.dataset.sig = sig;
		box.hidden = !rows.length;
		const lb = document.createElement('span'); lb.className = 'mlb'; lb.textContent = 'Listening:';
		box.replaceChildren(lb, ...rows.map((m) => {
			const c = document.createElement('span'); c.className = 'mchip' + (m.client === me ? ' self' : '');
			const dot = document.createElement('span'); dot.className = 'sd';
			const name = document.createElement('span'); name.textContent = m.device;
			const small = document.createElement('small'); small.textContent = m.mic && m.call ? 'mic + call' : m.mic ? 'mic' : 'call';
			c.append(dot, name, small); return c;
		}));
	}
	function report(force) {
		if (!id) return;
		const mic = Boolean(SRC.mic.on), call = Boolean(SRC.tab.on), sig = `${mic}${call}`;
		if (!force && sig === sentSig) return;
		sentSig = sig;
		clearInterval(beat); beat = mic || call ? setInterval(() => report(true), 15_000) : 0;
		if (!mic && !call && !force && sig === 'falsefalse' && !MICS.some((m) => m.client === me)) return; // nothing to take back
		fetch('/api/mics', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: id, kind: 'meeting', client: me, mic, call }) })
			.catch(() => {}); // the list comes back on the transcript stream: a reply could land after a newer event there
	}
	addEventListener('pagehide', () => { if (sentSig && sentSig !== 'falsefalse') { try { navigator.sendBeacon('/api/mics', new Blob([JSON.stringify({ session: id, kind: 'meeting', client: me, mic: false, call: false })], { type: 'application/json' })); } catch {} } });
	/* One capture pipeline per source (2026-11-19 bug: "every utterance appears 3-4 times with the same timestamp"): getting the
	   microphone and loading the speech detector takes seconds, and `on` is only set at the end, so every tap meanwhile started
	   ANOTHER detector and overwrote the handle; the old ones could never be stopped and each posted every utterance. Now:
	   - a start in progress (`starting`) is the only one; start() returns while it runs;
	   - a tap during it flips `cancel` (on, off, on = on); stop() during it (another window's claim, the track ending, the meeting
	     ending) cancels it for good (`forced`: a tap can't undo that);
	   - the start checks `cancel` after each slow step (the stream, the detector, the detector's start) and tears down what it built;
	   - teardown() is the one place a source is taken apart; `starting` clears only when the start has fully finished. */
	const CANCELLED = () => Object.assign(new Error('cancelled'), { name: 'Cancelled' });
	function cancelStart(k, forced) {
		const s = SRC[k];
		s.forced ||= forced;
		s.cancel = s.forced || !s.cancel;
		s.btn.classList.toggle('cancelling', s.cancel);
	}
	async function start(k, pre) {
		const s = SRC[k];
		if (!id) return err('No chat named (open this from a chat).');
		if (s.on || s.starting) { pre?.getTracks().forEach((t) => t.stop()); return; }
		s.starting = true; s.cancel = false; s.forced = false;
		try {
			ctx ||= new AudioContext(); ctx.resume().catch(() => {}); // inside the tap, so the browser lets it run
			s.btn.classList.add('busy');
			if (s.d || s.stream) await teardown(k); // anything left from before
			const stream = s.stream = k === 'mic' ? await micAudio() : await callAudio(pre);
			if (s.cancel) throw CANCELLED();
			claim(); // only once this window really has the source: a refused prompt here leaves the other window listening
			stream.getTracks().forEach((t) => t.addEventListener('ended', () => lost(k, stream)));
			if (!ctx.onstatechange) ctx.onstatechange = () => { if (ctx.state === 'suspended' || ctx.state === 'interrupted') ctx.resume().catch(() => err('Audio was paused by the browser: tap the source to listen again.')); };
			const audioOnly = new MediaStream(stream.getAudioTracks());
			s.d = await vad.MicVAD.new({
				model: 'v5', baseAssetPath: '/vendor/', onnxWASMBasePath: '/vendor/', audioContext: ctx, startOnLoad: false,
				ortConfig: (ort) => { ort.env.logLevel = 'error'; ort.env.wasm.numThreads = 1; },
				submitUserSpeechOnPause: true, // the clip in progress is kept when a source stops or the meeting ends (architecture review, 2026-11-25)
				positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 250, preSpeechPadMs: 300, redemptionMs: 700,
				getStream: async () => audioOnly, pauseStream: async () => {}, resumeStream: async () => audioOnly,
				onSpeechStart: () => { s.talking = true; paint(); },
				onFrameProcessed: (probs) => cutLong(k, probs),
				onVADMisfire: () => { s.talking = false; paint(); },
				onSpeechEnd: (audio) => { s.talking = false; paint(); send(k, audio, Date.now() - audio.length / 16); }
			});
			if (s.cancel) throw CANCELLED();
			await s.d.start();
			if (s.cancel) throw CANCELLED();
			s.on = true;
		} catch (e) {
			if (e?.name !== 'Cancelled' && (e?.name !== 'NotAllowedError' || k === 'mic')) err(e?.name === 'NotAllowedError' ? 'The microphone is blocked for this page.' : (e?.message || String(e)));
			// a screen share that brought the call's sound (shareScreen) stays shared as a plain screen when the call audio could not
			// start or a tap cancelled it; not when the start was stopped for good (another window took over, the meeting ended)
			const keep = pre && !s.forced ? pre.getVideoTracks().find((t) => t.readyState === 'live') : null;
			if (keep) pre.removeTrack(keep);
			if (pre && s.stream !== pre) pre.getTracks().forEach((t) => t.stop()); // failed before it became the source's stream
			await teardown(k);
			if (keep && keep.readyState === 'live') addScreen(keep);
		} finally { s.starting = false; s.cancel = s.forced = false; s.btn.classList.remove('busy', 'cancelling'); paint(); }
	}
	// take a source apart (the detector, the stream, the Call's screen share)
	async function teardown(k) {
		const s = SRC[k];
		const d = s.d, stream = s.stream; s.d = null; s.stream = null; s.on = s.talking = false;
		try { await d?.destroy(); } catch {}
		if (k === 'tab') SCR.filter((x) => x.kind === 'tab').forEach(dropScreen);
		stream?.getTracks().forEach((t) => t.stop());
		paint();
	}
	// A source's track ended on its own (unplugged, another app took the microphone, the OS revoked it): say so, and try the mic once more
	async function lost(k, stream) {
		const s = SRC[k];
		if (s.stream !== stream) return; // already stopped or replaced
		await stop(k);
		if (k !== 'mic') return; // a call share ended (often the browser's own Stop sharing): the source simply stops
		const now = Date.now();
		if (now - (s.retryAt || 0) < 10000) { err('The microphone stopped again: tap Mic to listen again.'); return; } // another app keeps taking it
		s.retryAt = now;
		err('The microphone stopped. Trying to start it again.');
		await start('mic');
		if (SRC.mic.on) clearErr(); else err('The microphone could not be restarted: tap Mic to listen again.');
	}
	function clearErr() {
		log.querySelectorAll('p.err').forEach((p) => p.remove());
		clearTimeout(err.t); peek.classList.remove('err'); peek.title = document.documentElement.dataset.layout === 'strip' ? 'Show the transcript' : ''; $('perr').textContent = ''; paint();
	}
	// keep the screen on while a source is listening (a locked phone suspends the page's audio)
	var wake = null;
	function wakeSync() {
		const any = Object.values(SRC).some((s) => s.on);
		if (any && !wake && navigator.wakeLock) { wake = true; navigator.wakeLock.request('screen').then((l) => { if (Object.values(SRC).some((x) => x.on)) { wake = l; l.addEventListener('release', () => { if (wake === l) wake = null; }); } else { wake = null; l.release().catch(() => {}); } }, () => { wake = null; }); }
		else if (!any && wake && wake !== true) { const l = wake; wake = null; l.release().catch(() => {}); }
	}
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wakeSync(); });
	async function stop(k) {
		if (SRC[k].starting) { cancelStart(k, true); return; } // the start in progress tears down when it sees this
		await teardown(k);
	}

	// Long clips are cut (2026-11-20: the detector only ends a clip on a 0.7 s pause, which quick back-and-forth and room noise
	// rarely leave, so clips ran to 50-66 s: the line came a minute late and often held two people under one label). Past CUT_SOFT_MS
	// the clip ends at the first frame that is not clearly speech (a gap between words), and at CUT_HARD_MS whatever. The detector's
	// own endSegment() hands over what it holds as an ordinary speech end, then it starts afresh with the next speech frame, so no
	// audio is lost. Runs after the frame is in the buffer (microtask), never inside the detector's own step.
	const CUT_SOFT_MS = 12000, CUT_HARD_MS = 20000;
	function cutLong(k, probs) {
		const s = SRC[k], fp = s.d?.frameProcessor, h = s.d?.handleFrameProcessorEvent;
		if (!s.talking || s.cutting || typeof fp?.endSegment !== 'function' || typeof h !== 'function') return;
		const ms = ((fp.audioBuffer?.length || 0) + 1) * (fp.msPerFrame || 32);
		if (ms < CUT_SOFT_MS || (ms < CUT_HARD_MS && probs?.isSpeech >= 0.5)) return;
		s.cutting = true;
		queueMicrotask(() => { s.cutting = false; if (s.d?.frameProcessor === fp && fp.speaking) { try { fp.endSegment(h); } catch {} } });
	}

	// An upload that fails on the way (build restarting for a deploy, a network blip, the speech services busy) is tried again for
	// about two minutes before it is given up (2026-11-20: it used to be lost at once). The server forgets a failed clip, so a retry
	// is not taken for a duplicate of itself; a clip the server did take but whose answer was lost is dropped there as one.
	const RETRY_S = [1, 2, 4, 8, 15, 30, 30, 30];
	const again = (status) => !status || status === 408 || status === 429 || status >= 500;
	async function send(k, f32, at) {
		pending++; paint();
		const body = wav(f32), url = `/api/meeting/${id}/audio?src=${k}&at=${Math.round(at)}`;
		try {
			for (let i = 0; ; i++) {
				let r = null, msg = '';
				try {
					r = await fetch(url, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body });
					const j = await r.json().catch(() => ({}));
					if (r.ok) { if (j.line) add(j.line); return; }
					msg = j.error || `HTTP ${r.status}`;
				} catch (e) { msg = e.message; }
				if (!again(r?.status) || i >= RETRY_S.length) throw new Error(msg);
				await new Promise((ok) => setTimeout(ok, RETRY_S[i] * 1000));
			}
		} catch (e) { err(`Could not transcribe that: ${e.message}`); } finally { pending--; paint(); }
	}
	// 16 kHz mono samples from the detector → a WAV file
	function wav(f32) {
		const buf = new ArrayBuffer(44 + f32.length * 2), v = new DataView(buf), str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
		str(0, 'RIFF'); v.setUint32(4, 36 + f32.length * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
		v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, f32.length * 2, true);
		for (let i = 0; i < f32.length; i++) { const x = Math.max(-1, Math.min(1, f32[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
		return new Blob([buf], { type: 'audio/wav' });
	}

	// a tap while the source is still starting flips whether that start goes ahead (on, off, on = on), never starts another
	for (const k of Object.keys(SRC)) SRC[k].btn.addEventListener('click', () => { const s = SRC[k]; if (s.starting) cancelStart(k, false); else if (s.on) stop(k); else start(k); });
	$('end').addEventListener('click', end);
	$('big').addEventListener('click', () => post('meeting-size'));
	$('off').addEventListener('click', () => post('meeting-off'));
	$('newchat').addEventListener('click', () => post('meeting-newchat'));
	// handed over from the live view (it revealed this host as a chat, so the panel moved into the chat's frame): the microphone it had on starts again
	try { const k = `meeting-resume:${id}`, r = (sessionStorage.getItem(k) || '').split(':'); sessionStorage.removeItem(k); if (r[0] === 'mic' && Date.now() - Number(r[1]) < 15000) setTimeout(() => { if (!SRC.mic.on && !SRC.mic.starting) SRC.mic.btn.click(); }, 400); } catch {}
	$('hide').addEventListener('click', () => post('meeting-hide'));
	peek.addEventListener('click', () => { if (document.documentElement.dataset.layout === 'strip') post('meeting-size'); });
	window.meetingEnd = () => { Object.keys(SRC).forEach(stop); [...SCR].forEach((s) => dropScreen(s)); };
	$('scr').addEventListener('click', shareScreen);
	$('snap').addEventListener('click', () => SCR.forEach((s) => look(s, true)));
	if (!navigator.mediaDevices?.getDisplayMedia) { $('scr').hidden = true; } // iPhone/iPad: no screen sharing in a browser
	window.meetingDebug = { SRC, SCR, add, relabel, err, addScreen, look, onEvent, showCard, cards, held, openTray, openVoices, GUESS };
	theme(); connect(); paint();
})();
