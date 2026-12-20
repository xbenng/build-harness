// Voice mode (Ben, 2026-11-14; hands-free and non-interrupting since 11-15).
// Tap once and talk. A speech detector in the page (Silero VAD) hears when you start and when you
// have stopped. What you said is posted to /api/voice/turn; everything Claude says in the
// conversation arrives on one standing stream (/api/voice/events) as words and as audio, sentence
// by sentence, including what it says on its own when a background job reports in.
// Talking over Claude quiets it but never stops its work: your words join the running turn.
// Saying just "stop" (or the Stop button) is what stops it. Server side: lib/voice.mjs.
(() => {
	'use strict';
	const $ = (id) => document.getElementById(id);
	const log = $('log'), statusEl = $('status'), talk = $('talk'), openLink = $('open'), stopBtn = $('stop');
	const FRESH_AFTER_MS = 30 * 60_000; // a conversation left this long starts over
	// Embedded (conversation mode in a chat, Ben 2026-11-16): /voice/?embed=1&session=<id>. A slim bar inside the chat page:
	// it speaks for THAT chat, shows no transcript (the chat does), and build's page starts it through window.voiceStart().
	const Q = new URLSearchParams(location.search), EMBED = Q.get('embed') === '1' && /^[0-9a-f-]{36}$/i.test(Q.get('session') || '');
	if (EMBED) document.documentElement.classList.add('embed');
	let hold = 0; // embedded: a problem is shown in the status line for a while, there being no log to put it in
	// embedded: tapping the mic mutes it (Ben, 2026-11-18: "the listening bar should show tap to mute, and indicate muted even when
	// thinking"). Muted lets go of the microphone (nothing is heard or sent) while Claude keeps working and speaking; another tap
	// opens it again. Ending conversation mode stays with the chat page's mic button, ⌃J or a swipe down on the bar.
	let muted = false;

	let phase = 'off'; // off | loading | on
	let session = EMBED ? Q.get('session') : Date.now() - Number(localStorage.voiceAt || 0) < FRESH_AFTER_MS ? localStorage.voiceSession || '' : '';
	let moves = 0, target = ''; // the chat page re-pointing this bar (retarget below): how many moves so far, and the chat it is moving to
	let es = null, working = false, bg = 0, tool = '', tools = new Map(), sending = 0, expecting = false; // expecting: Claude has said something whose audio is still being made
	let hearing = false, ignoring = false; // the detector is in the middle of an utterance / one we are not taking (talk-over is off)
	let deaf = false, minEpoch = 0; // audio that was on its way when he started talking is not played
	let ctx = null, nextAt = 0, endAt = 0, playing = new Set(), pendingAudio = 0, gen = 0, decoding = Promise.resolve();
	// what a start is waiting for (2026-12-05: a slow start says so instead of sitting on "Getting ready…"): connect | detector | mic, since stageAt
	let stage = '', stageAt = 0;
	const setStage = (st) => { if (phase === 'loading' && stage !== st) { stage = st; stageAt = Date.now(); render(); } };
	function loadingText() {
		const waited = Date.now() - stageAt;
		if (stage === 'mic') return waited > 5000 ? 'Waiting for the mic · allow it if asked' : waited > 1200 ? 'Waiting for the microphone…' : 'Getting ready…';
		if (stage === 'detector' && waited > 1500) return 'Loading the speech detector…';
		if (stage === 'connect' && waited > 2500) return 'Connecting to build…';
		return 'Getting ready…';
	}
	let detector = null, detectorPause = 0, starting = false, bubble = null, wake = null;
	let queued = [], lost = false, needTap = false, recovering = false, again = false, swallow = false; // queued: sentences not yet finished; lost: the audio route went away; needTap: iOS wants a touch before it will play again
	/* End-of-speech pause (Ben, 2026-12-08: "make the pause holds just longer altogether since we have the turn detector"): 2 s by
	   default (was 1 s); Smart Turn is asked several times in it (TURN_AT) and ends a finished sentence long before. Choices: PAUSES.
	   A saved 1 s was the old default, almost surely never picked on purpose: once (voicePauseV = '2') it is dropped so the new default
	   applies, and any other saved value is moved to the nearest choice (0.7 s -> 1 s, 2.2 s -> 2 s). */
	const PAUSES = [1000, 1500, 2000, 2500, 3000], PAUSE_DEFAULT = 2000;
	try {
		if (localStorage.voicePauseV !== '2') {
			const v = Number(localStorage.voicePause);
			if (!v || v === 1000) localStorage.removeItem('voicePause');
			else localStorage.voicePause = String(PAUSES.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)));
			localStorage.voicePauseV = '2';
		}
	} catch {}
	const pauseMs = () => Number(localStorage.voicePause || PAUSE_DEFAULT);
	// Microphone sensitivity (2026-11-19, task board: "set it in the settings panel, for the Mac too"): per browser, localStorage.voiceSens,
	// set in build's Settings (MIC_SENS in js/convo.js, the same five steps as the iPhone app's slider) or this page's sheet. It is the
	// speech detector's probability threshold: lower hears quieter speech, higher ignores more of the room. Applies at once.
	const SENS = { vhigh: 0.3, high: 0.4, normal: 0.5, low: 0.65, vlow: 0.8 };
	const sensKey = () => (Object.hasOwn(SENS, localStorage.voiceSens || '') ? localStorage.voiceSens : 'normal');
	const sensOpts = () => { const p = SENS[sensKey()]; return { positiveSpeechThreshold: p, negativeSpeechThreshold: Math.round((p - 0.15) * 100) / 100 }; };
	const applySens = () => { try { detector?.setOptions(sensOpts()); } catch {} };
	let paintSpeechVol = null; // the sheet's speech volume controls, set up with the sheet below
	addEventListener('storage', (e) => { if (e.key === 'voiceVol' || e.key === 'voiceMute') { applyOut(); if (paintSpeechVol) paintSpeechVol(); } if (e.key === 'voiceHeadset') headsetSync(); if (e.key === 'voiceSens') { applySens(); if ($('sens')) $('sens').value = sensKey(); } }); // changed in build's Settings (this page embedded, or another tab)
	// Echo handling (Ben, 2026-11-16: Claude's own voice from the phone speaker was heard as him talking). Three modes, localStorage.voiceEcho:
	//   auto       (default) the speaker may be in the room: while Claude is audible, a sound only counts as him talking when it is speech
	//              that does NOT follow the shape of what is being played, for about 0.65 s (see the echo guard below)
	//   headphones the old behaviour: 0.25 s of speech cuts Claude. Only for headphones (nothing to echo)
	//   speaker    half-duplex: the microphone is ignored while Claude is audible; only the Stop button interrupts
	// (the old checkbox voiceBarge = '0' is read as 'speaker')
	const echoMode = () => localStorage.voiceEcho || (localStorage.voiceBarge === '0' ? 'speaker' : 'auto');
	const bargeIn = () => echoMode() !== 'speaker';
	let ut = null; // the utterance the detector is in the middle of, while Claude was audible when it began: { own, heldBack, after, confirmed }
	let quietUntil = 0; // echo outlasts the sound by the room's tail and the device's latency
	let outside = false; // embedded: the chat page is reading a message aloud (speaker button); to the microphone that is Claude speaking
	const speaking = () => playing.size > 0 || pendingAudio > 0 || outside;
	const loud = () => speaking() || performance.now() < quietUntil; // can the microphone be hearing Claude?
	const jobs = () => (bg ? ` · ${bg} background job${bg > 1 ? 's' : ''} running` : '');
	/* Microphones on this conversation, on any device (Ben, 2026-11-18: "show which mics are connected. The mic may be the phone,
	   ... the web client should also be able to share its mic at the same time as the phone"; lib/mics.mjs). Every open
	   conversation stream is one (this page's own is CLIENT); the list comes with each status on the stream, and, embedded, from
	   the chat page (window.voiceMics) so a bar that is not listening yet can say the phone is and offer to join. Every device
	   listening plays Claude's replies (Ben chose "both devices"). */
	const CLIENT = Math.random().toString(36).slice(2, 12);
	let MICS = [];
	const micsEl = $('mics');
	const others = () => MICS.filter((m) => m.kind === 'convo' && m.client !== CLIENT);
	const micName = (m) => m.device + (m.muted ? ' (muted)' : '');
	function paintMics() {
		if (!micsEl) return;
		const o = others();
		micsEl.hidden = !(phase !== 'off' && o.length);
		const short = (m) => (m.device === 'iPhone app' ? 'iPhone' : m.device.split(' on ')[1] || m.device) + (m.muted ? ' (muted)' : ''); // "Chrome on Mac" → "Mac" on a phone's width
		micsEl.textContent = o.length ? '+ ' + o.map(innerWidth < 520 ? short : micName).join(', ') : '';
		micsEl.title = o.length ? `Also listening: ${o.map(micName).join(', ')}. Claude's replies play on every device that is listening.` : '';
	}

	/* The embedded bar's wave (Ben, 2026-11-18: "a more playful listening indicator"): five bars beside the mic button that sway
	   while listening, jump with his real loudness while he talks, hop as dots while Claude thinks and ripple with Claude's own
	   output level while it speaks. One rAF loop, only while the mode is on; Reduce Motion keeps the level but drops the sway. */
	const waveEl = $('wave'), bars = waveEl ? [...waveEl.children] : [];
	const calm = matchMedia('(prefers-reduced-motion: reduce)');
	let micLvl = 0, waveState = 'off', waveRaf = 0; const hNow = bars.map(() => 0.2), yNow = bars.map(() => 0);
	const dbLevel = (r) => Math.max(0, Math.min(1, (20 * Math.log10(r + 1e-9) + 58) / 38)); // about -58 dBFS silent .. -20 dBFS loud
	function wave(state) {
		waveState = state;
		if (!EMBED || !bars.length) return;
		waveEl.dataset.state = state;
		if (state === 'off' || state === 'loading' || state === 'tap') { cancelAnimationFrame(waveRaf); waveRaf = 0; bars.forEach((b) => { b.style.transform = ''; }); return; }
		if (!waveRaf) waveRaf = requestAnimationFrame(waveTick);
	}
	/* Real audio, read every frame (Ben, 2026-11-19: "a little more reactive to the actual audio"): the detector only reports the
	   microphone every 32 ms and the bars used to sway on timers, so they lagged and looked canned. Now an analyser sits on the
	   detector's own microphone source (re-hooked whenever it reopens the mic) and another on Claude's output; each frame gives the
	   loudness (RMS) and five frequency bands, low in the middle bar, higher towards the edges, so the bars take the shape of the
	   voice. Nothing is played: the microphone analyser feeds a silent gain only so Safari keeps it running. */
	let micAn = null, micSrc = null; const micT = new Float32Array(512), micF = new Float32Array(256), outF = new Float32Array(1024);
	const BANDS = [[90, 400], [400, 900], [900, 1800], [1800, 3500], [3500, 7500]], BAR_BAND = [3, 1, 0, 2, 4], TILT = 5; // dB per band up: speech falls off
	function micTap() {
		if (!ctx || !detector) return null;
		try {
			const src = detector.getAudioInstances().mediaStreamAudioSourceNode;
			if (src !== micSrc) {
				if (!micAn) { micAn = ctx.createAnalyser(); micAn.fftSize = 512; micAn.smoothingTimeConstant = 0.3; const z = ctx.createGain(); z.gain.value = 0; micAn.connect(z); z.connect(ctx.destination); }
				src.connect(micAn); micSrc = src;
			}
			return micAn;
		} catch { return null; } // paused or not open yet
	}
	// { loud 0..1, band[5] 0..1 relative to the strongest band } of what an analyser hears now
	function hearNow(an, t, fr) {
		an.getFloatTimeDomainData(t); const loud = dbLevel(rms(t));
		an.getFloatFrequencyData(fr); const hz = ctx.sampleRate / an.fftSize, p = BANDS.map(([a, b], k) => {
			let sum = 0, n = 0; for (let i = Math.max(1, Math.floor(a / hz)); i <= Math.min(fr.length - 1, Math.ceil(b / hz)); i++) { sum += 10 ** (fr[i] / 10); n++; }
			return 10 * Math.log10(sum / (n || 1) + 1e-12) + k * TILT;
		});
		const top = Math.max(...p); return { loud, band: p.map((x) => Math.max(0, 1 - (top - x) / 24)) };
	}
	function waveTick(now) {
		waveRaf = 0; const st = waveState; if (st === 'off' || st === 'loading' || st === 'tap') return;
		const t = now / 1000, still = calm.matches;
		const an = st === 'speaking' ? outAn : st === 'hearing' || st === 'listening' ? (muted ? null : micTap()) : null;
		const real = an ? (an === outAn ? hearNow(an, outBuf, outF) : hearNow(an, micT, micF)) : null;
		bars.forEach((b, i) => {
			let h, y = 0;
			const sway = still ? 0 : Math.sin(t * 2.3 + i * 0.95), jig = still ? 0.8 : 0.55 + 0.45 * Math.sin(t * 9.5 + i * 1.7), mid = 1 - Math.abs(i - 2) * 0.18;
			const lv = real ? real.loud * (0.45 + 0.55 * real.band[BAR_BAND[i]]) : null; // this bar's share of the sound
			if (st === 'hearing') h = 0.24 + (lv ?? micLvl * jig * mid) * 0.76;
			else if (st === 'speaking') h = 0.2 + (lv ?? (still ? 0.45 : 0.35 + 0.25 * Math.sin(t * 5 - i)) * (still ? mid : 0.55 + 0.45 * Math.sin(t * 7 - i * 1.15))) * 0.8;
			else if (st === 'thinking') { h = 1; y = still ? 0 : -Math.max(0, Math.sin(t * 5.2 - i * 0.75)) * 7; }
			else h = 0.2 + 0.08 * sway * mid + (lv ?? micLvl * 0.6 * mid) * 0.6; // listening: idle sway, plus whatever the room or a first word brings
			h = Math.max(0.16, Math.min(1, h));
			const k = h > hNow[i] ? 0.6 : 0.24; hNow[i] += (h - hNow[i]) * k; yNow[i] += (y - yNow[i]) * 0.4;
			b.style.transform = `translateY(${yNow[i].toFixed(2)}px) scaleY(${hNow[i].toFixed(3)})`;
		});
		waveRaf = requestAnimationFrame(waveTick);
	}

	// what the button and the status line show follows from who is making sound and who is busy
	function render() {
		const state = phase === 'on' && needTap ? 'tap' : phase !== 'on' ? phase : hearing && !ignoring && !muted && !(ut && !ut.confirmed) ? 'hearing' : speaking() ? 'speaking' : working || sending || expecting ? 'thinking' : 'listening';
		const mute = muted && phase === 'on';
		document.body.dataset.state = state;
		document.body.toggleAttribute('data-muted', mute);
		const o = others();
		const text = { off: EMBED ? (o.length ? `Tap the mic to join · ${o.map(micName).join(', ')} listening` : 'Tap the mic to talk') : o.length ? `${o.map(micName).join(', ')} listening` : ' ', loading: phase === 'loading' ? loadingText() : 'Getting ready…', hearing: 'Listening…', speaking: bargeIn() && !mute ? 'Speaking… you can talk over me' : 'Speaking…', tap: 'Tap to resume audio', thinking: tools.size && tool ? `Working… (${tool})` : 'Thinking…', listening: 'Listening…' + jobs() }[state];
		// embedded: the hint says what a tap does, and "Muted" stays in front whatever Claude is doing
		if (Date.now() > hold) statusEl.textContent = !EMBED || phase !== 'on' ? text
			: state === 'tap' ? (mute ? 'Muted · ' + text : text)
			: mute ? (state === 'listening' ? 'Muted · tap to unmute' + jobs() : 'Muted · ' + text)
			: state === 'listening' ? 'Listening · tap to mute' + jobs() : text;
		talk.setAttribute('aria-label', phase === 'off' ? 'Start talking' : EMBED ? (mute ? 'Unmute the microphone' : 'Mute the microphone') : 'End the conversation');
		if (EMBED) talk.setAttribute('aria-pressed', String(mute));
		if (state !== 'hearing' && state !== 'listening') talk.style.setProperty('--level', 0);
		stopBtn.hidden = !(phase === 'on' && (working || speaking()));
		activity(state);
		if (LISTEN_EVERY_TURN && state === 'listening' && lastState === 'speaking') cueListen();
		lastState = state;
		wave(state); paintMics();
	}
	function add(cls, text) {
		if (EMBED) { if (/\bbad\b/.test(cls)) { statusEl.textContent = text; hold = Date.now() + 7000; setTimeout(render, 7100); } return document.createElement('div'); }
		$('hint')?.remove();
		const el = document.createElement('div'); el.className = cls; el.textContent = text; log.append(el);
		log.scrollTop = log.scrollHeight; return el;
	}
	const note = (text, bad) => add('note' + (bad ? ' bad' : ''), text);
	const endBubble = () => { bubble?.classList.remove('live'); bubble = null; };
	let keepOn = false; // keep audio this page drops itself (see keepAudio); set by the server's hello and /turn answers
	const post = (path, body, type = 'application/json') => fetch(path, { method: 'POST', headers: { 'content-type': type }, body: type === 'application/json' ? JSON.stringify(body) : body })
		.then(async (r) => { if (r.status === 401) { location.href = '/'; throw new Error('locked'); } const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `The server said ${r.status}.`); return j; });

	/* ---------- sound out ---------- */
	// One AudioContext, unlocked by the tap that starts the conversation. Web Audio then plays sentence
	// after sentence with no further taps, which an <audio> element on iOS would ask for.
	function unlock() {
		if (!ctx) { ctx = new (window.AudioContext || window.webkitAudioContext)(); ctx.addEventListener('statechange', onState); outChain(); }
		if (ctx.state !== 'running') ctx.resume().catch(() => {});
	}
	// Everything Claude says goes through one gain node, with an analyser beside it: the echo guard compares the loudness of what is
	// being played with what the microphone hears.
	let outNode = null, outAn = null; const outBuf = new Float32Array(2048);
	// The gain is the spoken-replies volume and mute (task board, 2026-12-19; build's js/speech-vol.js has the rules: localStorage
	// voiceVol 0-100, default 100, squared; voiceMute '1'): set when made, glided over ~30 ms on a change (this page's sheet, or build's
	// Settings and keys through the storage event), also mid-sentence. Only the level moves: nothing that is scheduled changes. The analyser
	// sits after it on purpose, so the echo guard compares what the room really hears.
	const speechGain = () => { const n = Number(localStorage.voiceVol); return localStorage.voiceMute === '1' ? 0 : ((localStorage.voiceVol != null && localStorage.voiceVol !== '' && Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 100) / 100) ** 2; };
	function applyOut() { if (!outNode) return; try { outNode.gain.cancelScheduledValues(ctx.currentTime); outNode.gain.setTargetAtTime(speechGain(), ctx.currentTime, 0.01); } catch { outNode.gain.value = speechGain(); } }
	function outChain() { outNode = ctx.createGain(); outNode.gain.value = speechGain(); outAn = ctx.createAnalyser(); outAn.fftSize = 2048; outNode.connect(ctx.destination); outNode.connect(outAn); }
	// iOS: 'play-and-record' while the microphone is open, 'playback' (loud speaker, ignores the ringer switch) otherwise
	function audioMode(type) { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} }
	/* What he actually heard (lib/voice-heard.mjs, 2026-12-03): each sentence's number (`n` on its audio event), when it starts and how
	   long it is go to the server as it is scheduled (one small POST per sentence, never awaited, 2 s timeout so a stuck one cannot hold
	   up the rest); a cut (he talked over it, Stop, the mode ended) and a suspended audio route the same way. The next message Claude gets then says how far his ear got. */
	let heardQ = [], heardTimer = 0, heardP = Promise.resolve();
	function heardSend(extra) {
		clearTimeout(heardTimer); heardTimer = 0;
		const b = { plays: heardQ.splice(0), ...extra }, sid = session; if (!b.plays.length && !extra) return heardP; // sid: the chat they were played in, even if the bar moves to another before the POST goes
		const go = () => fetch(`/api/voice/heard?session=${sid}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b), keepalive: true, signal: AbortSignal.timeout?.(2000) }).catch(() => {});
		return (heardP = heardP.then(go)); // in order: a cut must not overtake the plays before it
	}
	function heardPlay(item, at) {
		if (!item.n || ctx.state !== 'running') return;
		heardQ.push({ n: item.n, in: Math.round((at - ctx.currentTime) * 1000), dur: Math.round(item.buf.duration * 1000), ...(item.pcm && { part: item.part }) });
		heardTimer ||= setTimeout(() => heardSend(), 0); // the same tick: sentences scheduled together share a POST
	}
	const heardCut = (cut) => { if (session && (playing.size || queued.length || pendingAudio || heardQ.length)) heardSend({ cut }); };
	/* Streamed speech (2026-12-05, lib/voice-tts.mjs): `pcm` = the sample rate of raw 16-bit little-endian mono samples (no file to
	   decode: the buffer is filled directly), `part` = the piece of sentence n (0, 1, 2…). Parts after the first start exactly where the
	   one before ends (endAt), without the 0.1 s breath between sentences; an mp3 sentence is decoded as before. Same queue, same order. */
	const PLAYS = []; // what play() scheduled, for voiceDebug.plays() (tests)
	function pcmBuffer(bytes, rate) {
		const s = new Int16Array(bytes.buffer, 0, bytes.length >> 1), buf = ctx.createBuffer(1, s.length, rate), d = buf.getChannelData(0);
		for (let i = 0; i < s.length; i++) d[i] = s[i] / 32768;
		return buf;
	}
	function enqueue(b64, trace, n, pcm, part, text) {
		const tRecv = performance.now(), mine = gen, bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
		pendingAudio++;
		decoding = decoding.then(() => (pcm > 0 ? pcmBuffer(bytes, pcm) : ctx.decodeAudioData(bytes.buffer))).then((buf) => {
			if (mine !== gen) return;
			const item = { buf, n, part: part || 0, pcm: pcm > 0, text }; queued.push(item); play(item);
			if (trace) { const dec = performance.now(), at = Math.max(ctx.currentTime + 0.03, nextAt - item.buf.duration - 0.1); console.log('[voice-trace]', JSON.stringify({ n: trace.n, decodeMs: Math.round(dec - tRecv), startsInMs: Math.round((at - ctx.currentTime) * 1000), serverSendToNowMs: Date.now() - trace.send, sentenceMs: Math.round(item.buf.duration * 1000), kb: Math.round(bytes.length / 1024) })); }
		}).catch(() => {}).finally(() => { pendingAudio--; render(); });
	}
	// a sentence stays in `queued` until it has played to its end, so it can be played again after the route changes
	function play(item) {
		const src = ctx.createBufferSource(); src.buffer = item.buf; src.connect(outNode);
		// a first sentence waits for the finished cue's notes (sounds.clearAt())
		const at = Math.max(ctx.currentTime + 0.03, item.part ? endAt : Math.max(nextAt, sounds.clearAt())); endAt = at + item.buf.duration; nextAt = endAt + 0.1; heardPlay(item, at);
		PLAYS.push({ n: item.n, part: item.part, at, dur: item.buf.duration, pcm: item.pcm, t: performance.now() }); if (PLAYS.length > 60) PLAYS.shift(); if (EMBED && item.text && !item.part) { const g = gen; setTimeout(() => { if (g === gen) toParent({ t: 'voice-say', text: item.text }); }, Math.max(0, (at - ctx.currentTime) * 1000)); } // the chat page marks the sentence being spoken (js/spoken-view.js)
		playing.add(src); src.onended = () => { playing.delete(src); quietUntil = performance.now() + TAIL_MS; queued = queued.filter((q) => q !== item); if (EMBED && !playing.size && !queued.length) toParent({ t: 'voice-say', text: null }); render(); };
		if (!playing.size) sounds.speechStart(at); // any cue still ringing fades as the sentence starts
		src.start(at);
	}
	const TAIL_MS = 450;
	function replay() {
		for (const s of playing) { s.onended = null; try { s.stop(); } catch {} }
		playing.clear(); nextAt = endAt = 0;
		for (const item of queued) play(item); // same order; the cut semantics are unchanged because silence() empties `queued`
		render();
	}
	// kind: why the rest will not be heard ('barge' he talked over it, 'stop', 'end' the conversation ended or moved), for the playback report
	function silence(kind) { if (EMBED) toParent({ t: 'voice-say', text: null }); if (kind) heardCut(kind); if (playing.size) quietUntil = performance.now() + TAIL_MS; gen++; expecting = false; queued = []; for (const s of playing) { s.onended = null; try { s.stop(); } catch {} } playing.clear(); nextAt = endAt = 0; render(); }

	/* ---------- activity sounds (Ben, 2026-12-07: "audio cues for conversation mode that match the agent activity animations";
	   he picked set D, "Glass & air, tonal", with the percussion layer, on the audition page a design prototype page) ----------
	   The engine and the sounds live in /voice/cues.js (window.ActivityCues; its header lists the states, the rules and the levels).
	   Here: which state the conversation is in, from the events. They replace the bell-pair thinking chime (2026-11-16) and the
	   tool tick-tock (2026-11-19); the listen and interrupt cues below stay. One switch, Settings "Sound cues" (localStorage.voiceThink);
	   the volume and the percussion level are the two sliders under it. test/voice-think-vad.mjs runs every state through the detector. */
	const thinkEnabled = () => localStorage.voiceThink !== '0';
	const PAIRS = [[523.25, 783.99], [587.33, 880]]; // C5-G5, D5-A5 (the short cues' voice)
	function chimeAt(c, dest, t0, kind = 0, peak = 0.05, notes = PAIRS[kind % 2], gap = 0.32, decay = 1.1) {
		notes.forEach((f, i) => {
			const o = c.createOscillator(), g = c.createGain(), t = t0 + i * gap;
			o.type = 'sine'; o.frequency.value = f;
			g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + Math.min(0.06, decay / 4)); g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
			o.connect(g); g.connect(dest); o.start(t); o.stop(t + decay + 0.1);
		});
	}
	const sounds = window.ActivityCues.create({ getCtx: () => ctx, enabled: () => thinkEnabled() && phase === 'on' });
	let waiting = false, lastBad = 0, endCueTimer = 0; // endCueTimer: a silent turn's end cue, 250 ms after turnend; waiting: the chat waits on him (a question card, a permission); lastBad: when an error note came
	const READ_TOOL = /^(Read|NotebookRead|Grep|Glob|LS|ToolSearch)$/, ASK_TOOL = /^(AskUserQuestion|ExitPlanMode)$/, AGENT_TOOL = /^(Agent|Task|Workflow|SendMessage)$/;
	function activityKind() { // the open tool calls, as the living mark colours them
		const names = [...tools.values()], last = names[names.length - 1];
		if (names.some((n) => ASK_TOOL.test(n))) return 'question';
		return !last ? 'thinking' : AGENT_TOOL.test(last) ? 'background' : READ_TOOL.test(last) ? 'reading' : 'tool';
	}
	// called by render(): thinking → the turn's sounds; speaking → loops stop (the finished cue rings until the first sentence starts:
	// play() calls speechStart(at)); he talks or it stops → everything fades; idle but waiting on him or with background tasks → their sound
	// Claude's words arriving (expecting) leave the finished cue ringing; a turn's start cue comes only from send (said) or a turn that
	// starts on its own (no words yet this turn), so going back to work after a spoken message goes straight to that state's sound
	function activity(state) {
		// only while the finished cue rings: `expecting` stays true until the turn's last sentence ('spoken'), so after a spoken message
		// mid-turn the loops come back (Ben, 2026-12-08: "after the spoken section, i dont hear the sounds anymore")
		if (state === 'thinking' && expecting && sounds.ringing()) { pulseWatch(false); return; }
		if (state === 'thinking') { if (!sounds.active() && !wordsSince && !sounds.ringing() && sounds.state() !== 'question') { sounds.restAxes(); sounds.turnStart(); } sounds.set(activityKind()); pulseWatch(true); return; }
		pulseWatch(false);
		if (state === 'hearing' || state === 'off' || state === 'tap' || state === 'loading') { clearTimeout(endCueTimer); sounds.bargeIn(); }
		else if (state === 'listening' && waiting) sounds.set('question');
		else if (state === 'listening' && bg) sounds.set('background');
		else sounds.hush();
	}
	// the living mark's axes for this chat while a turn runs (GET /api/pulse, the sidebar's own feed, every 2 s, only while thinking with sound on)
	let pulseTimer = 0;
	function pulseWatch(on) {
		if (!on || !thinkEnabled()) { clearTimeout(pulseTimer); pulseTimer = 0; return; }
		if (pulseTimer) return;
		const tick = async () => {
			try {
				const r = await fetch('/api/pulse', { signal: AbortSignal.timeout?.(1500) });
				const p = r.ok ? (await r.json()).chats?.find((x) => x.id === session) : null;
				if (p) sounds.axes({ cpu: Math.min(1, (p.cpu || 0) / 100), ram: Math.max(0, Math.min(1, ((p.ram || 0) / 1048576 - 150) / 1850)), prog: p.prog ?? (p.plan ? p.plan[0] / Math.max(1, p.plan[1]) : 0), subs: Math.min(4, p.subs || 0) });
			} catch {}
			if (pulseTimer) pulseTimer = setTimeout(tick, 2000);
		};
		pulseTimer = setTimeout(tick, 300);
	}
	/* Short cues (Ben, 2026-11-19: "a prompt when a new message comes in, when listening starts, and when he interrupts; subtle and
	   private, on his device only"). All made here in the page on this device's own AudioContext: nothing is sent, nothing is
	   pushed, nothing reaches another device or the chat. Each has its own shape so they are not confused with each other
	   (heard, silentEnd and message were here until 2026-12-07: the activity sounds' start and finished cues took their place):
	     listen     quick soft rising C5 → E5 → G5              listening is armed: the microphone is live and Claude will hear him.
	                Played when a conversation starts and when he unmutes; since 2026-12-20, if the audio is not running yet at that
	                moment (started without a touch of its own, iOS), it waits and plays the moment the audio runs, while the conversation
	                is still on, unmuted and Claude is not speaking. Ben auditioned 12 alternatives that day (a design prototype page
	                build-voice-cues-2/, R1-R12) and kept this one "for now".
	     interrupt  very short falling A5 → E5                 he talked over Claude (or tapped Stop) and Claude went quiet
	   All 26-32 dB under speech. One switch with the wait sounds: Settings "Sound cues" (localStorage.voiceThink), and since 2026-12-20
	   they follow the conversation-sounds volume (voiceCueVol, the activity sounds' curve, scaled so the default 50 % keeps their level). */
	const CUES = {
		listen: { notes: [523.25, 659.25, 783.99], peak: 0.022, gap: 0.07, decay: 0.5 },
		interrupt: { notes: [880, 659.25], peak: 0.025, gap: 0.06, decay: 0.22 },
		mute: { notes: [523.25, 392], peak: 0.03, gap: 0.12, decay: 0.3 }, // the microphone is muted (tap or AirPods press); unmuting plays listen
	};
	const cueAt = (c, dest, t0, name, scale = 1) => { const k = CUES[name]; chimeAt(c, dest, t0, 0, k.peak * scale, k.notes, k.gap, k.decay); };
	// the conversation-sounds volume, on the activity sounds' curve, relative to its default (so 50 % plays the levels above)
	const cueVolK = () => { const v = Number(localStorage.voiceCueVol), d = window.ActivityCues.defaultVolume; return (Math.max(0, Math.min(100, localStorage.voiceCueVol != null && localStorage.voiceCueVol !== '' && Number.isFinite(v) ? v : d)) / d) ** 2; };
	// Listening cue on every hand-back (speaking → listening) too, not only at start and unmute
	const LISTEN_EVERY_TURN = false;
	let lastState = '', lastMessageCue = 0, wordsSince = false; // wordsSince: Claude's words have arrived this turn (their audio may still be on its way)
	let listenWaits = false; // the ready cue was due while the audio was not running yet: it plays once it runs
	function cue(name) {
		if (!thinkEnabled() || phase !== 'on' || !ctx) return;
		if (ctx.state !== 'running') { if (name === 'listen') listenWaits = true; return; }
		if (name === 'listen') listenWaits = false;
		try { const k = cueVolK(); if (k > 0) cueAt(ctx, ctx.destination, ctx.currentTime + 0.02, name, k); } catch {} // localStorage can throw (storage off)
	}
	function listenLate() { if (!listenWaits || !ctx || ctx.state !== 'running') return; listenWaits = false; if (phase === 'on' && !muted && !speaking()) cue('listen'); } // once the audio runs it is now or never: a later interruption must not bring back a stale ready cue
	function cueMessage() { const now = performance.now(); if (now - lastMessageCue < 3000) return; lastMessageCue = now; sounds.finish('finished'); } // Claude's words start arriving: the finished cue (its reply waits for it in play())
	const cueListen = () => cue('listen');
	const cueInterrupt = () => cue('interrupt');
	window.voiceDebug = { sound: () => sounds.state(), chimeAt, cueAt, cues: Object.keys(CUES), stats: () => ({ ...STATS, mode: echoMode() }), plays: () => PLAYS.slice(), quietMs: () => (hearing && spec ? spec.quiet * FRAME_MS : null), trace: () => TRACE, playing: () => playing.size, outGain: () => (outNode ? outNode.gain.value : null), meter: () => ({ mic: Boolean(micAn && micSrc) }), say: (b64) => { expecting = false; enqueue(b64); }, micSettings: () => { try { return detector.getAudioInstances().stream.getAudioTracks()[0].getSettings(); } catch { return null; } } }; // read-only peek for tests; changes nothing

	/* ---------- the audio route changes ---------- */
	// Bluetooth or headphones coming or going, the speaker taking over, a call or Siri: iOS suspends (or 'interrupts')
	// the AudioContext and the microphone stays bound to the old device. The conversation and the session carry on:
	// we resume the context, open the microphone again, restart the detector and play again what had not finished.
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	async function resumeAudio() {
		for (let i = 0; i < 4 && ctx.state !== 'running'; i++) {
			await Promise.race([ctx.resume().catch(() => {}), sleep(1200)]); // an interrupted context can leave resume() pending
			if (ctx.state !== 'running') await sleep(400 * (i + 1));
		}
		const wasWaiting = needTap; needTap = ctx.state !== 'running';
		if (needTap && !wasWaiting) note('Audio was interrupted. Tap anywhere to resume.', true);
		render();
	}
	async function reopenMic() {
		hearing = ignoring = false; audioMode('play-and-record');
		try { await detector?.destroy(); } catch {}
		detector = null;
		try { detector = await makeDetector(); await detector.start(); watchMic(); if (muted || phase === 'off') await letGo(detector); } // muted meanwhile: do not keep it open
		catch (e) { detector = null; lost = true; note('Lost the microphone: ' + (e.message || e) + '. Tap to try again.', true); needTap = true; }
		render();
	}
	// the microphone track ending (or coming back from a mute) means the device it was bound to is gone
	function watchMic() {
		try {
			const mine = detector;
			for (const t of detector.getAudioInstances().stream.getAudioTracks()) for (const ev of ['ended', 'unmute']) t.addEventListener(ev, () => { if (detector === mine && phase === 'on') recover(true); });
		} catch {}
	}
	async function recover(mic) {
		if (phase !== 'on') return;
		if (recovering) { again ||= mic; return; }
		recovering = true;
		try {
			if (ctx.state === 'closed') { ctx = null; unlock(); detector = null; mic = true; } // the page's context was taken away: start a new one
			await resumeAudio();
			if (phase !== 'on') return;
			if (!needTap && lost) { mic = true; lost = false; }
			if ((mic || !detector) && !muted) await reopenMic();
			if (!needTap && ctx.state === 'running') replay();
			headsetSync(); // an interruption may have paused the silent element that keeps the AirPods press coming here
		} finally {
			recovering = false;
			if (again && phase === 'on') { again = false; recover(true); } else again = false;
		}
	}
	function onState() {
		if (phase !== 'on') return;
		if (ctx.state !== 'running') { lost = true; if (playing.size || queued.length) heardSend({ paused: true }); recover(false); } // replay() reports the plays again
		else { if (lost && !recovering) recover(true); listenLate(); }
	}
	let routeTimer = 0;
	navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (phase === 'on') { clearTimeout(routeTimer); routeTimer = setTimeout(() => recover(true), 500); } });
	// when iOS will not resume by itself, the next touch (a user gesture) does
	function onTouch() {
		if (!needTap || phase !== 'on') return;
		swallow = true; setTimeout(() => (swallow = false), 700); // the tap that wakes the audio is not a tap on the button
		ctx.resume().catch(() => {}); needTap = false; render(); recover(true);
	}
	for (const ev of ['touchend', 'pointerup', 'click']) document.addEventListener(ev, onTouch, true);

	/* ---------- the conversation's stream ---------- */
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
	async function connect(fresh) {
		const asked = session, mv = moves, { id } = await post('/api/voice/session', EMBED ? { id: session, attach: true } : { id: session, new: Boolean(fresh) });
		if (session !== asked || moves !== mv) return; // the bar was moved to another chat meanwhile (voiceRetarget), which connects itself
		session = id; if (!EMBED) { localStorage.voiceSession = id; localStorage.voiceAt = Date.now(); openLink.href = `/#/s/${id}`; openLink.hidden = false; }
		es?.close(); working = false; bg = 0; tool = ''; tools.clear(); minEpoch = 0; deaf = false; expecting = false;
		es = liveStream(`/api/voice/events?session=${id}&client=${CLIENT}&heard=1${localStorage.voiceStream === '0' ? '' : '&stream=1'}${EMBED ? '&embed=1' : ''}`, handle); // stream=1: a reply's first sentence comes as raw PCM pieces (see enqueue); localStorage voiceStream = '0' asks for whole mp3s
	}
	function handle(ev) {
		if (ev.t === 'hello') { minEpoch = ev.epoch || 0; keepOn = ev.keep === true; if (EMBED && muted && phase === 'on') muteReport(true); } // every (re)connect, incl. EventSource's own after a build restart; a new stream's microphone entry starts unmuted, so a muted bar says so again
		else if (ev.t === 'status') { working = ev.working; waiting = Boolean(ev.waiting); bg = ev.bg; if (!working) { tool = ''; tools.clear(); } if (Array.isArray(ev.mics)) MICS = ev.mics; }
		else if (ev.t === 'user') { endBubble(); if (ev.from === 'build') add('note', `${ev.label || 'Build update'} (not from you): ${ev.summary || ''}`); else add('me', ev.text); } // from: build's own message (lib/voice.mjs), never shown as his words
		else if (ev.t === 'spoken') expecting = false;
		else if (ev.t === 'delta') { expecting = true; wordsSince = true; if (!bubble) cueMessage(); bubble ||= add('claude live', ''); bubble.textContent += ev.text; log.scrollTop = log.scrollHeight; }
		else if (ev.t === 'break' || ev.t === 'turnend') { endBubble(); if (ev.t === 'turnend') { localStorage.voiceAt = Date.now(); if (!wordsSince && sounds.sounded()) { clearTimeout(endCueTimer); endCueTimer = setTimeout(() => sounds.finish(performance.now() - lastBad < 1500 ? 'error' : 'finished'), 250); } /* a turn that said nothing: its end cue (error when an error note came with it) */ wordsSince = false; } }
		else if (ev.t === 'command') command(ev);
		else if (ev.t === 'tool') { tool = ev.name; if (ev.id) tools.set(ev.id, ev.name); }
		else if (ev.t === 'think') sounds.thinkStream(ev); // the thinking stream: pace, words, sentence starts, a subagent's pace (cues.js thinkStream)
		else if (ev.t === 'toolend') { tools.delete(ev.id); tool = [...tools.values()].pop() || ''; }
		else if (ev.t === 'audio') { if ((ev.force || (!deaf && ev.epoch >= minEpoch)) && phase === 'on') enqueue(ev.data, ev.trace, ev.n, ev.pcm, ev.part, ev.text); }
		else if (ev.t === 'note') { note(ev.text, ev.bad); if (ev.bad) lastBad = performance.now(); }
		render();
	}

	/* ---------- spoken commands (lib/voice.mjs COMMANDS) ---------- */
	// The server has understood a command, said so (audio first, then this event, in order) and decided the target. Let the
	// confirmation finish, then act. Embedded: the chat page owns navigation and conversation mode (it turns them on for the
	// target and off for the chat he left), so ask it; this frame is thrown away by the navigation, which is why we wait.
	const patch = (id, body) => fetch(`/api/sessions/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	let switching = false;
	// Stage 2 (2026-12-08): page actions and the chip. Embedded, the chat page carries them out (js/convo.js, 'voice-command' / 'voice-chip');
	// the standalone page can only show the chip's words. Mute waits for its confirmation to be said, as a switch does.
	const toParent = (m) => { try { parent.postMessage(m, location.origin); } catch {} };
	function pageAction(ev) {
		if (ev.action === 'chip') { if (EMBED) toParent({ t: 'voice-chip', text: ev.text, heard: ev.heard, decision: ev.decision, undo: ev.undo, ms: ev.ms, session }); return; }
		if (ev.action === 'mute') { const t0 = Date.now(); const go = () => (speaking() && Date.now() - t0 < 8000 ? setTimeout(go, 100) : EMBED ? setMuted(true) : end()); setTimeout(go, 150); return; }
		if (EMBED && (ev.action === 'show' || ev.action === 'search')) toParent({ t: 'voice-command', action: ev.action, what: ev.what, q: ev.q });
	}
	function command(ev) {
		if (ev.action !== 'open') return pageAction(ev);
		if (!/^[0-9a-f-]{36}$/i.test(ev.id || '') || switching) return;
		switching = true; note(`Switching to ${ev.title}.`);
		const t0 = Date.now();
		const go = () => {
			if (phase !== 'on') { switching = false; return; }
			if (speaking() && Date.now() - t0 < 12000) return setTimeout(go, 100);
			if (EMBED) { try { parent.postMessage({ t: 'voice-command', action: 'open', id: ev.id, from: ev.from, fromConvo: ev.fromConvo }, location.origin); } catch {} setTimeout(() => (switching = false), 5000); }
			else switchTo(ev).finally(() => (switching = false));
		};
		setTimeout(go, 150);
	}
	// standalone page: point it at the other chat. A plain chat needs conversation mode on to be voice-capable (voiceView); the one left goes off.
	async function switchTo(ev) {
		try {
			if (!ev.toConvo) await patch(ev.id, { convo: true });
			silence('end'); session = ev.id; endBubble(); log.replaceChildren(); note(`Switched to ${ev.title}.`);
			await connect(false);
			if (ev.fromConvo) patch(ev.from, { convo: false }).catch(() => {});
		} catch (e) { note(e.message, true); }
	}

	/* ---------- sound in: who has the floor ---------- */
	/* ---------- the echo guard (Ben, 2026-11-16) ----------
	   The speaker's sound comes back through the microphone. The browser's echo canceller (requested explicitly in micStream) removes most of
	   it, but what is left is still speech-shaped, and the detector used to take 0.25 s of it as him talking: Claude cut itself off and
	   its own words were posted as his. While Claude is audible (loud()), a detected utterance therefore has to prove it is him:
	   - the microphone's loudness envelope (one value per 32 ms detector frame, dB) is compared with the loudness of what the page is
	     playing (analyser on outNode), delayed by 0 to 380 ms for the device and the room. Echo is a delayed, scaled copy of the output,
	     so the two envelopes correlate (Pearson over the last 0.5 s, best lag). His own voice does not follow Claude's.
	   - a frame counts for him when the detector says speech and the correlation is under ECHO_R; it takes OWN_FRAMES of those (0.65 s;
	     an echo frame takes one back) to cut Claude. Not enough, but some: the utterance is held back, and a short "stop" still gets
	     through: the page posts it as `held`, and the server (Voice.hear) transcribes it, acts on STOP words and drops it when it is
	     just something Claude said a moment ago.
	   - an utterance that began while Claude was audible and never proved itself is dropped, unless Claude had finished and the speech
	     went on for 0.4 s more.
	   'headphones' skips all of this; 'speaker' (half-duplex) ignores the microphone while loud() and never cuts. */
	const FRAME_MS = 32, ECHO_R = 0.6, OWN_FRAMES = 20, OWN_FRAMES_OUTSIDE = 40, HELD_FRAMES = 6, AFTER_FRAMES = 13, WIN = 16, MAXLAG = 12, LVL = 12, LOUDER_DB = 6;
	let coupling = null; // dB the microphone sits above the output when it is only echo (learned while the correlation is clear)
	const envMic = [], envOut = [], STATS = { frames: 0, firstAt: 0, cuts: 0, held: 0, dropped: 0, echoDrops: 0, lastCorr: 0, specHit: 0, specMiss: 0, turnEarly: 0, turnWait: 0 };

	/* Pre-warm and speculative transcription (2026-11-19, task board: "pre-warm the voice pipeline so the next turn streams its reply
	   into voice sooner"; Ben kept the 1 s pause). Two things happen while he is still talking or pausing:
	   - warm(): POST /api/voice/warm when the conversation starts and when he starts talking (at most every 20 s), so an asleep chat's
	     claude process is started while he speaks instead of after his words arrive (ChatManager.prewarm on the server);
	   - spec: this page keeps its own copy of the utterance's frames (with the same 400 ms of lead-in the detector keeps); SPEC_AFTER_MS
	     into a pause it posts that snapshot to /api/voice/stt. When the detector then ends the utterance and he did not speak again
	     after the snapshot, the transcript (usually back by then) is posted to /turn as { text, spoken } instead of the recording, so
	     speech-to-text no longer waits behind the pause. Talking again throws the snapshot away; a failed one falls back to the recording.
   - end of turn (2026-12-05, Ben: "ok let's use smart turn"): 0.2 s into a pause (TURN_AT) the utterance so far goes to
     /api/voice/endcheck, where voice-svc's Smart Turn model says how likely it is that he has finished, from the sound of the speech
     (wording and intonation), not the silence alone (~35 ms). At TURN_DONE or more, while still quiet in that same pause, the snapshot
     is taken at once (if not yet) and the detector is told to end the utterance now (vad-web's endSegment, as meeting.js's cutLong
     does) instead of waiting out the rest of the pause. Anything less waits the pause as before, so a miss costs nothing. A sentence,
     a short pause and another sentence can now arrive as two messages (the second joins the running turn). localStorage
     voiceTurn = '0' turns it off, voiceTurnP sets the threshold (tests and tuning).
     Asked again (2026-12-08, with the 2 s pause): TURN_AT, 0.2, 0.7 and 1.2 s into the same pause, each time with the utterance so far
     (more silence at its end), and the first answer at TURN_DONE or more ends it. Every rule holds for each answer alike: a speech frame
     makes all pending answers stale, a transcript ending on a function word is never ended early (and a held pause asks no more). */
	const TURN_AT = [200, 700, 1200], TURN_FRAMES = Math.round(8500 / FRAME_MS) /* the model reads the last 8 s */, TURN_DONE = () => { const x = Number(localStorage.voiceTurnP); return x > 0 && x <= 1 ? x : 0.9; }, turnOn = () => localStorage.voiceTurn !== '0';
	const SPEC_AFTER_MS = 300, PAD_FRAMES = Math.round(400 / FRAME_MS), MAX_SPEC_FRAMES = Math.round(60_000 / FRAME_MS);
	const lead = []; let spec = null, warmAt = 0, lastLoudAt = -1e9;
	/* Cut off mid-sentence (2026-12-08, voice proposal stage 0): a thinking pause after "the" ended his turn ("Where do we stand with the",
	   then "or a mainstream product." started a chat nobody asked for). When the snapshot's transcript ends on one of these words, the
	   pause that ends the utterance is made HOLD_MS longer (the detector's redemptionMs, changed in place) and Smart Turn may not end it
	   early; talking again simply carries on the same utterance. The server keeps the same list (lib/voice-echo.mjs FUNCTION_WORDS) and
	   joins or marks a fragment that still arrives on its own. A question mark after a preposition means the sentence was finished.
	   NEAR_MS: an utterance that began while Claude was audible or this soon after is posted with near=1, so the server checks it for
	   Claude's own words (lib/voice-echo.mjs), not only the held ones. */
	const HOLD_MS = 1200, NEAR_MS = 2000, FN_TAIL = /\b(?:the|a|an|to|with|and|of|about|or|for|in|on|my|our|thee)[\s.,;:!?…"”)\]-]*$/i, NEVER_LAST = /\b(?:the|thee|a|an|my|our|and|or)[\s.,;:!?…"”)\]-]*$/i;
	const endsFn = (t) => typeof t === 'string' && (NEVER_LAST.test(t.trim()) || (FN_TAIL.test(t.trim()) && !/\?["”')\]]*\s*$/.test(t))); // a question mark after "for" ends it, after "the" it does not
	function holdTurn(s) { if (s.hold || spec !== s) return; s.hold = true; STATS.fnHold = (STATS.fnHold || 0) + 1; try { detector?.setOptions({ redemptionMs: pauseMs() + HOLD_MS }); } catch {} }
	function unhold(s) { if (!s?.hold) return; s.hold = false; try { detector?.setOptions({ redemptionMs: pauseMs() }); } catch {} }
	function warm(force) {
		if (!session || (!force && performance.now() - warmAt < 20_000)) return;
		warmAt = performance.now();
		post(`/api/voice/warm?session=${session}`, {}).catch(() => {});
	}
	function specFrame(p, frame) {
		if (!hearing || !spec) { lead.push(frame.slice()); if (lead.length > PAD_FRAMES) lead.shift(); return; }
		if (spec.frames.length < MAX_SPEC_FRAMES) spec.frames.push(frame.slice()); else spec.off = true;
		const o = sensOpts();
		if (p.isSpeech >= o.positiveSpeechThreshold) { unhold(spec); spec.quiet = 0; spec.pause = (spec.pause || 0) + 1; spec.tc = 0; if (spec.job) { spec.job = null; spec.at = 0; } return; } // he went on: the snapshot (and any end-of-turn answer, and a hold) is stale
		if (p.isSpeech < o.negativeSpeechThreshold) spec.quiet++;
		const ready = !spec.off && spec.frames.length - spec.quiet >= 8 && !(ut && !ut.confirmed) && !muted;
		if (ready && !spec.hold && turnOn() && (spec.tc || 0) < TURN_AT.length && spec.quiet * FRAME_MS >= TURN_AT[spec.tc || 0]) {
			const s = spec, pause = s.pause || 0;
			while ((s.tc || 0) < TURN_AT.length && s.quiet * FRAME_MS >= TURN_AT[s.tc || 0]) s.tc = (s.tc || 0) + 1; // one question for every point passed (not ready at 0.2 s: asked once later)
			post(`/api/voice/endcheck?session=${session}`, wav(specAudio(s, TURN_FRAMES)), 'audio/wav').then((j) => turnDone(s, pause, j.turn), () => {});
		}
		if (ready && !spec.job && spec.quiet * FRAME_MS >= SPEC_AFTER_MS) specSnap(spec);
	}
	function specAudio(s, max = Infinity) { const fr = s.frames.slice(-max), fl = fr[0].length, all = new Float32Array(fr.length * fl); fr.forEach((f, i) => all.set(f, i * fl)); return all; }
	function specSnap(s) {
		s.at = performance.now(); s.secs = s.frames.length * FRAME_MS / 1000; const pause = s.pause || 0;
		const job = s.job = post(`/api/voice/stt?session=${session}`, wav(specAudio(s)), 'audio/wav').then((j) => (typeof j.text === 'string' ? j.text : null), () => null);
		job.then((t) => { if (endsFn(t) && s.job === job && (s.pause || 0) === pause) holdTurn(s); }); // it stopped on "the": give him time to go on
	}
	// The end-of-turn answer is back. Sure he has finished, and still in that same pause of that same utterance: transcribe now (if the
	// snapshot was not taken yet) and end the utterance, so onSpeechEnd posts it with the snapshot's text without waiting out the pause.
	function turnDone(s, pause, p) {
		if (typeof p !== 'number') return; // no answer (no model, voice-svc down): the pause decides as before
		s.turn = p;
		if (p < TURN_DONE()) { STATS.turnWait++; return; }
		if (spec !== s || (s.pause || 0) !== pause || !hearing || muted || ending || phase !== 'on' || (ut && !ut.confirmed)) return;
		const fp = detector?.frameProcessor, h = detector?.handleFrameProcessorEvent;
		if (!fp?.speaking || typeof fp.endSegment !== 'function' || typeof h !== 'function') return;
		if (!s.job) specSnap(s);
		const job = s.job;
		job.then((t) => { // the transcript first (said() waits for it anyway): an utterance stopping on "the" is not ended early
			if (endsFn(t)) return;
			queueMicrotask(() => { // outside the detector's own step, like cutLong in meeting.js
				if (spec !== s || s.job !== job || (s.pause || 0) !== pause || detector?.frameProcessor !== fp || !fp.speaking) return;
				STATS.turnEarly++;
				try { fp.endSegment(h); } catch {}
			});
		});
	}
	const TRACE = localStorage.voiceTrace ? [] : null; // test only
	const db = (rms) => 20 * Math.log10(Math.max(rms, 1e-3));
	const rms = (a) => { let t = 0; for (let i = 0; i < a.length; i++) t += a[i] * a[i]; return Math.sqrt(t / a.length); };
	function pearson(a, b) {
		const n = a.length; let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
		let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
		return saa < 1 || sbb < 1 ? 0 : sab / Math.sqrt(saa * sbb); // a flat envelope (nothing playing) carries no echo
	}
	// best correlation between the last WIN microphone values and the output envelope, the output taken 0..MAXLAG frames earlier;
	// also how much louder (dB, averaged over LVL frames) the microphone is than the output at that lag
	function echoCorr() {
		const m = envMic.slice(-WIN); if (m.length < WIN || envOut.length < WIN + MAXLAG) return { r: 0 };
		let best = -1, at = 0; for (let lag = 0; lag <= MAXLAG; lag++) { const r = pearson(m, envOut.slice(envOut.length - WIN - lag, envOut.length - lag)); if (r > best) { best = r; at = lag; } }
		const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, o = mean(envOut.slice(envOut.length - LVL - at, envOut.length - at));
		return { r: best, out: o, gap: mean(envMic.slice(-LVL)) - o };
	}
	function frameIn(p, frame) {
		const mic = rms(frame); let out = 0; if (!STATS.frames++) STATS.firstAt = performance.now();
		if (outAn) { outAn.getFloatTimeDomainData(outBuf); out = rms(outBuf); }
		if (loud()) lastLoudAt = performance.now();
		envMic.push(db(mic)); envOut.push(db(out)); if (envMic.length > 64) { envMic.shift(); envOut.shift(); }
		if (!loud()) { if (ut && hearing) afterFrame(p); return; }
		const e = echoCorr(), r = e.r; STATS.lastCorr = r;
		if (r >= 0.85 && e.out > -45) coupling = coupling == null ? e.gap : 0.95 * coupling + 0.05 * e.gap; // plainly echo: learn how loud it is
		if (!ut || !hearing) return;
		if (TRACE) TRACE.push([Math.round(performance.now() - STATS.firstAt), +p.isSpeech.toFixed(2), +r.toFixed(2), Math.round(envMic[envMic.length - 1]), Math.round(envOut[envOut.length - 1]), coupling == null ? null : Math.round(e.gap - coupling), ut.own]);
		const speech = p.isSpeech >= 0.5;
		ut.after = 0;
		if (speech && echoMode() === 'auto') {
			// his own sound: it does not follow the output's shape, or it is clearly louder than the echo has been
			if ((r < ECHO_R || (coupling != null && e.gap - coupling > LOUDER_DB)) && envMic[envMic.length - 1] > -55) { ut.own++; ut.heldBack++; } else ut.own = Math.max(0, ut.own - 1);
			if (!ut.confirmed && ut.own >= (outside ? OWN_FRAMES_OUTSIDE : OWN_FRAMES)) confirm();
		}
	}
	// Claude has finished and he is still talking: that is him
	function afterFrame(p) { if (p.isSpeech >= 0.5 && ++ut.after >= AFTER_FRAMES && !ut.confirmed) { ut.confirmed = true; ignoring = false; render(); } }
	// he is talking over Claude for real
	function confirm() {
		ut.confirmed = true; STATS.cuts++; const was = speaking();
		if (outside) { try { parent.postMessage({ t: 'voice-read-stop' }, location.origin); } catch {} outside = false; }
		deaf = true; silence('barge'); render(); if (was) cueInterrupt();
	}

	// The microphone, with the browser's own echo canceller, noise suppression and gain control asked for by name (vad-web's default asks
	// for the same three; saying so here keeps it so if the library changes). Whether the browser really switched them on is in
	// voiceDebug.micSettings(); Safari reports little. Playback stays on Web Audio on purpose: moving it to an <audio> element would
	// need a touch for every start on iOS, and iOS Safari's echo cancellation covers the whole 'play-and-record' audio session anyway.
	const micStream = () => (setStage('mic'), navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then((st) => { setStage('opened'); return st; })); // opened: back to "Getting ready…" for the last steps
	async function makeDetector() {
		const made = await vad.MicVAD.new({
			model: 'v5', baseAssetPath: '/vendor/', onnxWASMBasePath: '/vendor/', audioContext: ctx, startOnLoad: false,
			ortConfig: (ort) => { ort.env.logLevel = 'error'; ort.env.wasm.numThreads = 1; },
			...sensOpts(), minSpeechMs: 250, preSpeechPadMs: 400, redemptionMs: pauseMs(),
			getStream: micStream, pauseStream: async (st) => st.getTracks().forEach((t) => t.stop()), resumeStream: micStream,
			onFrameProcessed: (p, frame) => { frameIn(p, frame); specFrame(p, frame); if (muted) return; micLvl = dbLevel(rms(frame)); if (phase === 'on' && !speaking()) talk.style.setProperty('--level', p.isSpeech.toFixed(2)); },
			onSpeechStart: () => {
				if (phase !== 'on' || muted) return; hearing = true; ut = null; ignoring = false; unhold(spec); spec = { t0: performance.now() - lead.length * FRAME_MS, frames: lead.splice(0), quiet: 0, job: null, at: 0, near: loud() || performance.now() - lastLoudAt <= NEAR_MS }; warm();
				const mode = echoMode();
				if (loud() && mode !== 'headphones') { ut = { own: 0, heldBack: 0, after: 0, confirmed: false }; ignoring = mode === 'speaker'; }
				render();
			},
			onVADMisfire: () => { hearing = ignoring = false; ut = null; unhold(spec); spec = null; render(); }, // a click or a cough, too short to be speech
			// enough speech to be sure he is talking: Claude goes quiet (its work carries on). With a speaker in the room confirm() decides.
			onSpeechRealStart: () => { if (phase !== 'on' || muted || ignoring || ut) return; const was = speaking(); if (outside) { try { parent.postMessage({ t: 'voice-read-stop' }, location.origin); } catch {} outside = false; } deaf = true; STATS.cuts++; silence('barge'); if (was) cueInterrupt(); },
			onSpeechEnd: (audio) => {
				if (ending) { const e = ending; ending = null; if (phase === 'on' && muted) { STATS.muteSends = (STATS.muteSends || 0) + 1; if (e.held) STATS.held++; said(wav(audio), 'audio/wav', e.held, e.sp, e.near, e.t0); } return; } // muted after he had finished: see setMuted
				const u = ut, ign = ignoring, skip = (ignoring && !u?.confirmed) || phase !== 'on' || muted || (u && !u.confirmed && u.heldBack < HELD_FRAMES);
				const sp = spec?.job ? spec : null, near = Boolean(spec?.near), t0 = spec?.t0; unhold(spec); spec = null;
				hearing = ignoring = false; ut = null;
				if (skip && u && phase === 'on') { STATS.dropped++; if (keepOn && !muted && !ign && u.own > 0) keepAudio(wav(audio), 'echo-guard'); } // some of it sounded like him: kept (speaker mode's own-voice drops are not)
				render();
				if (skip) return;
				const held = Boolean(u && !u.confirmed); if (held) STATS.held++;
				said(wav(audio), 'audio/wav', held, sp, near, t0);
			}
		});
		detectorPause = pauseMs();
		return made;
	}
	// 16 kHz mono samples from the detector → a WAV file
	function wav(f32) {
		const buf = new ArrayBuffer(44 + f32.length * 2), v = new DataView(buf), str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
		str(0, 'RIFF'); v.setUint32(4, 36 + f32.length * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
		v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, f32.length * 2, true);
		for (let i = 0; i < f32.length; i++) { const x = Math.max(-1, Math.min(1, f32[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
		return new Blob([buf], { type: 'audio/wav' });
	}
	// What is on screen, for the command model's context (build's lib/voice-context.mjs): embedded, the chat page's view (same origin).
	function screenNow() {
		if (!EMBED) return 'the voice page';
		try {
			const d = parent.document, h = parent.location.hash, bits = [/^#\/board/.test(h) ? 'the task board' : /^#\/desk/.test(h) ? 'the desktops page' : 'the chat'];
			const vt = d.querySelector('#viewer:not([hidden]) .vname, #viewer:not([hidden]) h2')?.textContent?.trim(); if (vt) bits.push(`viewer: ${vt}`);
			if (d.documentElement.classList.contains('files-on') || d.querySelector('#files.on')) bits.push('files pane open');
			if (d.querySelector('#deskpill.on, .dock:not([hidden])')) bits.push('desktop open');
			return bits.join('; ').slice(0, 280);
		} catch { return ''; }
	}
	// Keep his recording (Ben, 2026-12-08: "all my speech audio is retained"; build's lib/voice-audio.mjs). The server keeps what it got
	// (/turn's recording, or the /stt snapshot whose words went as text), so the only upload is an utterance this page dropped itself
	// as probable echo. 2 s later, so it never competes with a turn. Off when App Settings turned retention off (keepOn: hello, /turn).
	function keepAudio(blob, why) {
		if (!keepOn || !blob || blob.size < 1000) return;
		const sess = session; setTimeout(() => fetch(`/api/voice/keep?session=${sess}&why=${encodeURIComponent(why)}`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: blob }).catch(() => {}), 2000);
	}
	// Something he said (a recording, or { text } from the Stop button) goes to Claude. The reply comes on the stream.
	// t0: when the utterance began (performance.now()), sent as `ago` so build can line it up with what was playing (lib/voice-echo.mjs)
	async function said(body, type, held, sp, near, t0) {
		const sess = session; // the chat he was talking to when he finished, even if the bar moves on while this is posted (retarget)
		sending++; clearTimeout(endCueTimer); sounds.restAxes(); sounds.turnStart(); render(); // the start cue: he was heard
		try {
			// the snapshot's transcript (see spec above); null = it failed or is late (4 s plus STT's usual 0.15 s per second of speech): send the recording
			const text = sp ? await Promise.race([sp.job, new Promise((r) => setTimeout(() => r(null), 4000 + 150 * sp.secs))]) : null;
			if (sp) { if (text == null) STATS.specMiss++; else STATS.specHit++; }
			await Promise.race([heardP, sleep(1000)]); // the cut report (sent when he started talking, long done) lands before his words
			const r = await post(`/api/voice/turn?session=${sess}${held ? '&held=1' : ''}${near ? '&near=1' : ''}${t0 > 0 ? `&ago=${Math.round(performance.now() - t0)}` : ''}&caps=${EMBED ? 'page' : ''}&screen=${encodeURIComponent(screenNow())}`, text != null ? { text, spoken: true } : body, text != null ? 'application/json' : type);
			if (typeof r.keep === 'boolean') keepOn = r.keep;
			if (r.echo) STATS.echoDrops++; // it was Claude's own voice: dropped; if it had cut Claude off, build says the cut part again under r.epoch
			else if (held && !r.stopped) { deaf = true; silence('barge'); } // held back, but it was him after all
			minEpoch = Math.max(minEpoch, r.epoch || 0);
			if (r.stopped) { silence('stop'); endBubble(); note('Stopped.'); }
		} catch (e) { if (e.message !== 'locked') note(e.message === 'Load failed' || e.message === 'Failed to fetch' ? 'Lost the connection to build.' : e.message, true); }
		sending--; deaf = false; render();
	}

	async function start() {
		if (starting) return; starting = true;
		unlock(); audioMode('play-and-record'); phase = 'loading'; stage = 'connect'; stageAt = Date.now(); render();
		const ticker = setInterval(render, 500); // the words move on while it waits (loadingText)
		try {
			await connect(!session && !EMBED);
			setStage('detector');
			if (detector?.errored) { try { await detector.destroy(); } catch {} detector = null; } // a failed microphone start leaves it unusable (architecture review, 2026-11-25)
			if (detector && detectorPause !== pauseMs()) { await detector.destroy(); detector = null; } // the pause length was changed in settings
			detector ||= await makeDetector();
			await detector.start(); watchMic();
			phase = 'on'; hearing = ignoring = false; muted = false; ending = null;
			if (ctx.state !== 'running') needTap = true; // started without a touch of its own (embedded, some browsers): the next tap unlocks sound
			lead.length = 0; render(); stayAwake(); cueListen(); warm(true); headsetSync(); window.VoiceHeadset?.mic(true); // lead: nothing from before the detector stopped
		} catch (e) {
			audioMode('playback'); phase = 'off'; es?.close(); es = null; render();
			try { await detector?.destroy(); } catch {} detector = null; // else the next tap reuses a detector whose start() is a no-op: "Listening" with no microphone
			if (e.message !== 'locked') note(e.name === 'NotAllowedError' ? 'The microphone is blocked for this page. Allow it in Settings, Safari, Microphone (or the site settings), then try again.' : 'Could not start listening: ' + (e.message || e), true);
		}
		clearInterval(ticker); stage = '';
		starting = false;
	}
	// Leaving does not stop Claude: a job still running finishes, and its result goes to the phone as a notification
	async function end() {
		listenWaits = false;
		const busy = working || bg;
		phase = 'off'; hearing = ignoring = false; muted = false; ending = null; es?.close(); es = null; silence('end'); endBubble(); headsetSync();
		if (busy) note('Claude is still working. You will get a notification when it is done.');
		await letGo(detector); // lets go of the microphone
		audioMode('playback'); render();
	}

	/* ---------- buttons ---------- */
	talk.addEventListener('click', () => { if (swallow) return; if (phase === 'off') start(); else if (phase === 'on') (EMBED ? setMuted(!muted) : end()); });
	let muting = Promise.resolve();
	// Let go of the microphone. vad-web's pause() (and destroy()) do nothing once it thinks it is not listening, which is the case when
	// a pause landed while start() was still waiting for getUserMedia: the stream that then arrives would stay open, so stop its tracks.
	async function letGo(d) {
		if (!d) return;
		try {
			if (d.listening) await d.pause();
			else { const a = d.getAudioInstances(); a.stream?.getTracks().forEach((t) => t.stop()); a.mediaStreamAudioSourceNode?.disconnect(); }
		} catch {}
	}
	/* The AirPods press (Ben, 2026-12-08; headset.js): while conversation mode is on in a chat's bar, a single press on the AirPods (a
	   media play/pause) mutes or unmutes the microphone, as a tap on the bar does: the mute tone or the listening tone plays and the
	   status line says what happened for a moment. Embedded only (the standalone /voice/ page's button ends the conversation). Off in
	   this browser with Settings → AirPods press (localStorage.voiceHeadset '0'); nothing is held while conversation mode is off. */
	function headsetSync() { window.VoiceHeadset?.hold(EMBED && phase === 'on', headsetPress); }
	let hsUntil = 0, hsTimer = 0; // the press's words hold the status line until hsUntil (a problem's longer hold wins)
	function headsetPress() {
		if (phase !== 'on' || !EMBED) return;
		STATS.headset = (STATS.headset || 0) + 1;
		setMuted(!muted);
		if (hold > Date.now()) return; // a problem is being shown: the tone and the button say it
		hold = hsUntil = Date.now() + 2500; statusEl.textContent = muted ? 'Muted by AirPods · press again to unmute' : 'Listening · AirPods press mutes';
		document.body.toggleAttribute('data-flash', false); void document.body.offsetWidth; document.body.toggleAttribute('data-flash', true);
		clearTimeout(hsTimer); hsTimer = setTimeout(headsetUnhold, 2600);
	}
	// a tap (or the end) after a press: its words go at once, else they would say the old state
	function headsetUnhold() { clearTimeout(hsTimer); document.body.toggleAttribute('data-flash', false); if (hsUntil && hold === hsUntil) hold = 0; hsUntil = 0; render(); }
	/* A mute after he has stopped talking ends the utterance and sends it (Ben, 2026-12-01: "I often use mute to signal I am done
	   talking, but it cancels what I just sent"). The detector only ends an utterance after the pause (2 s by default since 2026-12-08, often cut short by Smart Turn), so a tap in
	   that pause used to throw it away. Now: DONE_AFTER_MS of quiet into the pause means he was done, and the detector is told to
	   hand over what it holds when the mute lets go of the microphone (vad-web's submitUserSpeechOnPause: pause() then ends the
	   segment through onSpeechEnd, which posts it as `ending` says). A mute while he is still talking cancels, as before. The echo
	   guard's rule is the same as at a natural end: an utterance it would drop is dropped. */
	const DONE_AFTER_MS = 200;
	let ending = null; // { held, sp }: the utterance the mute is ending, to be sent rather than dropped
	function finishedUtterance() {
		if (phase !== 'on' || !hearing || !spec || spec.quiet * FRAME_MS < DONE_AFTER_MS) return null; // not in an utterance, or still talking
		const u = ut; if ((ignoring && !u?.confirmed) || (u && !u.confirmed && u.heldBack < HELD_FRAMES)) return null;
		return { held: Boolean(u && !u.confirmed), sp: spec.job ? spec : null, near: Boolean(spec.near), t0: spec.t0 };
	}
	function muteReport(on) { fetch('/api/mics', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session, kind: 'convo', client: CLIENT, muted: on }) }).catch(() => {}); }
	function setMuted(on) {
		if (hsUntil) headsetUnhold();
		ending = on ? finishedUtterance() : null;
		muted = on;
		muteReport(on); // the other devices show it
		micLvl = 0; // hearing/ut/spec are cleared once the microphone is really let go (below): a quick unmute keeps the utterance going as it was
		talk.style.setProperty('--level', 0);
		render();
		if (!on) { lead.length = 0; cueListen(); warm(true); } else { listenWaits = false; cue('mute'); }
		headsetSync(); window.VoiceHeadset?.mic(!on);
		muting = muting.then(async () => {
			if (phase !== 'on' || muted !== on) return;
			if (on) {
				const d = detector, send = Boolean(ending);
				if (send) try { d?.setOptions({ submitUserSpeechOnPause: true }); } catch {}
				await letGo(d); // with submitUserSpeechOnPause, pause() hands the utterance to onSpeechEnd
				if (send) { try { d?.setOptions({ submitUserSpeechOnPause: false }); } catch {} ending = null; }
				hearing = ignoring = false; ut = null; unhold(spec); spec = null; // the detector dropped (or just sent) the utterance it was in
				if (!sending) deaf = false; // an utterance the mute cut short (or a misfire) is never posted, so nothing else would let Claude's audio through again (a post resets it itself); not at the tap: a quick unmute carries the utterance on
				audioMode('playback');
			}
			else {
				audioMode('play-and-record');
				try { if (!detector) await reopenMic(); else { await detector.start(); watchMic(); } } catch { await reopenMic(); }
				if (phase === 'off' || muted) await letGo(detector); // ended (or muted again) while the microphone was opening
			}
			render();
		});
	}
	stopBtn.addEventListener('click', () => { deaf = true; silence('stop'); cueInterrupt(); said({ text: 'stop' }); });
	document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !e.repeat && e.target === document.body) { e.preventDefault(); talk.click(); } });
	$('new').addEventListener('click', async () => {
		silence('end'); endBubble(); log.replaceChildren(); note('New conversation.');
		if (phase === 'on') { try { await connect(true); } catch (e) { note(e.message, true); } render(); }
		else { session = ''; delete localStorage.voiceSession; openLink.hidden = true; }
	});

	// keep the screen on during a conversation: iOS stops the page (and the microphone) when it locks
	async function stayAwake() { try { if (document.visibilityState === 'visible' && phase === 'on') wake = await navigator.wakeLock?.request('screen'); } catch {} }
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { stayAwake(); if (phase === 'on') recover(true); } else if (phase === 'on') end(); });

	/* ---------- settings sheet ---------- */
	const sheet = $('sheet');
	async function loadState() {
		const r = await fetch('/api/voice/state'); if (r.status === 401) { location.href = '/'; return; }
		const s = await r.json();
		$('engines').hidden = s.engines;
		const list = s.voices, cur = s.voice;
		const sel = $('voice');
		// Chatterbox presets, knobs and custom voices (js/chatterbox-voice.js, shared with App Settings): loaded only while the sheet is open (the boot call just checks the engines); without it (old service) the plain list
		const cb = sheet.hidden ? null : await import('/js/chatterbox-voice.js').then((m) => m.loadCatalog().then((cat) => ({ m, cat })), () => null);
		if (cb) cb.m.fillVoiceSelect(sel, list, cur, cb.cat); else sel.replaceChildren(...list.map((v) => { const o = document.createElement('option'); o.value = v; o.textContent = voiceName(v); o.selected = v === cur; return o; }));
		const host = $('cbx-host'), panel = cb?.cat ? cb.m.chatterboxPanel({ voice: cur, knobs: s.chatterboxKnobs, cat: cb.cat, save: (b) => post('/api/voice/settings', b), changed: () => loadState().catch(() => {}), ask: ({ title, body }) => Promise.resolve(confirm(`${title}\n\n${body}`)), say: (t, bad) => note(t, Boolean(bad)) }) : null;
		host.querySelector('#cbx-panel')?.dispose?.(); host.replaceChildren(...(panel ? [panel] : []));
		{ const el = $('speed'), sp = Number(s.speed || 1), xs = Array.from({ length: 26 }, (_, i) => Math.round((0.75 + i * 0.05) * 100) / 100); if (!xs.some((x) => Math.abs(x - sp) < 0.001)) xs.push(sp), xs.sort((a, b) => a - b); el.replaceChildren(...xs.map((x) => new Option(`${x}x`, String(x)))); el.value = String(sp); } // every 0.05 from 0.75 to 2 (Ben, 2026-12-08)
		$('ask-url').textContent = s.askUrl; $('more-url').textContent = s.askUrl.replace(/ask$/, 'more'); $('ask-auth').textContent = 'Bearer ' + s.token;
		return s;
	}
	// Kokoro names: af_heart = American female "Heart", bm_george = British male "George"
	const voiceName = (v) => /^[ab][fm]_/.test(v) ? `${v.slice(3, 4).toUpperCase()}${v.slice(4)} (${v[0] === 'a' ? 'US' : 'UK'}, ${v[1] === 'f' ? 'female' : 'male'})` : v.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
	$('setup').addEventListener('click', () => { sheet.hidden = false; loadState().catch(() => {}); });
	$('close').addEventListener('click', () => { sheet.hidden = true; });
	sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.hidden = true; });
	$('voice').addEventListener('change', (e) => post('/api/voice/settings', { voice: e.target.value }).then(() => loadState(), () => {}));
	$('speed').addEventListener('change', (e) => post('/api/voice/settings', { speed: Number(e.target.value) }).catch(() => {})); // applies from the next sentence
	$('pause').value = String(pauseMs());
	$('pause').addEventListener('change', (e) => { localStorage.voicePause = e.target.value; if (phase === 'on') note('The new pause length applies the next time you start a conversation.'); });
	if ($('sens')) { $('sens').value = sensKey(); $('sens').addEventListener('change', (e) => { localStorage.voiceSens = e.target.value; applySens(); }); }
	$('think').checked = thinkEnabled();
	$('think').addEventListener('change', (e) => { localStorage.voiceThink = e.target.checked ? '1' : '0'; render(); });
	// the two sliders preview what they set (Ben, 2026-12-08: "a live preview when he drags it"): at most one sample per 350 ms, the last position always plays
	let cuePrevAt = 0, cuePrevTimer = 0, cuePrevCtx = null;
	const cuePreview = () => {
		clearTimeout(cuePrevTimer); const wait = cuePrevAt + 350 - performance.now(); if (wait > 0) { cuePrevTimer = setTimeout(cuePreview, wait); return; }
		cuePrevAt = performance.now(); if (!thinkEnabled()) return;
		try { const c = ctx || (cuePrevCtx ||= new (window.AudioContext || window.webkitAudioContext)()); c.resume().catch(() => {}); window.ActivityCues.preview(c, { volume: Number(localStorage.voiceCueVol ?? window.ActivityCues.defaultVolume), perc: Number(localStorage.voiceCuePerc ?? 50) }); } catch {}
	};
	const cueUnlock = () => { try { (ctx || (cuePrevCtx ||= new (window.AudioContext || window.webkitAudioContext)())).resume().catch(() => {}); } catch {} }; // pointerdown: a real activation on iOS
	for (const [id, key, def] of [['cuevol', 'voiceCueVol', window.ActivityCues.defaultVolume], ['cueperc', 'voiceCuePerc', 50]]) { const el = $(id); if (!el) continue; el.value = localStorage[key] ?? def; el.addEventListener('pointerdown', cueUnlock); el.addEventListener('input', () => { try { localStorage[key] = el.value; } catch {} cuePreview(); }); }
	// spoken replies' volume and mute (this browser; the same keys as build's Settings → Voice & meetings → Spoken replies)
	paintSpeechVol = () => { const sv = $('speechvol'), sm = $('speechmute'); if (!sv || !sm) return; const n = Number(localStorage.voiceVol); sv.value = String(localStorage.voiceVol != null && localStorage.voiceVol !== '' && Number.isFinite(n) ? n : 100); sm.checked = localStorage.voiceMute === '1'; sv.disabled = sm.checked; };
	if ($('speechvol')) {
		paintSpeechVol();
		$('speechvol').addEventListener('input', (e) => { try { localStorage.voiceVol = e.target.value; } catch {} applyOut(); });
		$('speechmute').addEventListener('change', (e) => { try { localStorage.voiceMute = e.target.checked ? '1' : '0'; } catch {} applyOut(); paintSpeechVol(); });
	}
	$('echo').value = echoMode();
	$('echo').addEventListener('change', (e) => { localStorage.voiceEcho = e.target.value; render(); });
	$('new-token').addEventListener('click', async () => { if (!confirm('Replace the token? The Shortcut stops working until you paste the new one into it.')) return; await post('/api/voice/settings', { newToken: true }); loadState(); });
	sheet.addEventListener('click', async (e) => {
		const id = e.target.dataset?.copy; if (!id) return;
		try { await navigator.clipboard.writeText($(id).textContent); e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy'), 1500); } catch {}
	});

	if (session && !EMBED) { openLink.href = `/#/s/${session}`; openLink.hidden = false; }
	// embedded: a swipe down on the bar is reported to the chat page (Ben, 2026-11-16), which puts its keyboard away if it is up, else
	// switches conversation mode off (2026-11-28; the 'convo-swipe-down' listener in js/convo.js)
	if (EMBED) {
		let y0 = null, x0 = 0;
		document.addEventListener('touchstart', (e) => { y0 = e.touches.length === 1 ? e.touches[0].clientY : null; x0 = e.touches[0]?.clientX || 0; if (y0 != null) try { parent.postMessage({ t: 'convo-swipe-start' }, location.origin); } catch {} }, { passive: true });
		document.addEventListener('touchmove', (e) => { if (y0 == null) return; const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0); if (dy > 24 && dy > dx * 1.5) { y0 = null; swallow = true; setTimeout(() => (swallow = false), 500); try { parent.postMessage({ t: 'convo-swipe-down' }, location.origin); } catch {} } }, { passive: true });
		document.addEventListener('touchend', () => { y0 = null; }, { passive: true });
	}
	/* The chat page re-points a listening bar at the chat he opened (js/convo.js carry(), 2026-12-08: "allow listening mode to carry across
	   switching chats"). The microphone, the detector and the audio context stay as they are (muted stays muted); what the old chat was
	   saying stops here (reported as heard up to that point, cut 'end'), its stream closes, and once `ready` (the PATCH turning conversation
	   mode on for the new chat) settles true, the bar attaches to the new chat and listens to its stream. Speech that ends after that goes
	   to the new chat; an utterance already being posted goes to the old one. `ready` false: the switch was refused, the page ends the bar. */
	async function retarget(id, ready) {
		if (!/^[0-9a-f-]{36}$/i.test(id || '') || id === (target || session)) return; // A→B→A before B's switch settled: target is B, so A is a move too
		const mine = ++moves; target = id;
		silence('end'); endBubble(); switching = false; clearTimeout(endCueTimer);
		es?.close(); es = null; working = false; waiting = false; bg = 0; tool = ''; tools.clear(); MICS = []; render();
		const ok = await Promise.resolve(ready).catch(() => false);
		if (mine !== moves) return; // moved again meanwhile: that move connects
		target = '';
		if (!ok || phase === 'off') return;
		session = id; try { history.replaceState(null, '', `?embed=1&session=${id}`); } catch {} // a reload of the frame stays in the new chat
		try {
			await connect(false);
			if (mine === moves && !muted) warm(true); // muted: the stream's hello reports it, so the new chat's list shows it muted
		} catch (e) { note(e.message, true); }
		render();
	}
	if (EMBED) { window.voiceRetarget = retarget; window.voiceSession = () => session; window.voiceStart = () => { if (phase === 'off') start(); }; window.voiceEnd = () => { if (phase !== 'off') end(); }; window.voicePhase = () => phase; window.voiceMuted = () => muted; window.voiceOutside = (on) => { outside = Boolean(on); render(); }; window.voiceMics = (list) => { if (!Array.isArray(list)) return; const sig = JSON.stringify(list); if (sig === JSON.stringify(MICS)) return; MICS = list; render(); }; }
	render();
	if (!window.vad || !window.ort) note('The speech detector did not load. Reload the page.', true);
	loadState().then((s) => { if (s && !s.engines) note('The speech service (voice-svc) is not running on this machine.', true); }).catch(() => {});
})();
