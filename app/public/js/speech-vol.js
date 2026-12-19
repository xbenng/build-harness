// How loud build speaks (task board, 2026-12-19: "a volume control for build's text-to-speech playback ... a slider and a mute toggle in
// the voice settings, applied to the playback gain in the client ... remember it per device", keyboard shortcuts where natural).
// One level and one mute for everything this page speaks: conversation mode and the voice page (public/voice/voice.js: its output gain
// node `outNode`, which reads the same two keys at start and again on the storage event, so a change applies mid-sentence), Read aloud
// and Settings' Try it (js/transcript.js: RD.out, a gain node in front of Read aloud's AudioContext destination).
// Per device: localStorage.voiceVol (0-100, default 100) and localStorage.voiceMute ('1' = muted). The level is squared like the
// activity sounds' (voice/cues.js gainOf), so 50 % is about -12 dB and the low end stays usable. A change is a 30 ms glide of the gain,
// never a step (no click) and never a change to what is scheduled when (the queue, the first-sentence hold and the pacing are untouched).
// The activity sounds keep their own volume (js/cue-settings.js).
// In the iPhone/Android app conversation mode is the app's own player: the same values also go over the bridge
// ({t: 'prefs', speechVolume, speechMute}); an app whose state push carries NV.speechVolume takes them, an older one ignores them.
// Keys (js/shortcuts.js, app.js), beside ⌃. Read aloud: ⌃⇧, quieter (⌃<), ⌃⇧. louder (⌃>), ⌃⌥. mute / unmute (⌃, is App Settings).
// Nothing runs at load, and nothing loads it at boot: Read aloud, Try it, the Settings block and the keys import it on first use.
export const VOL_DEFAULT = 100, VOL_STEP = 10;
const KEYS = ['voiceVol', 'voiceMute'];
const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));
const lsGet = (k) => { try { return localStorage[k]; } catch { return undefined; } };
const lsPut = (k, v) => { try { localStorage[k] = v; } catch {} }; // old private-mode Safari throws

export function speechVol() {
	const raw = lsGet('voiceVol'), n = Number(raw);
	const vol = raw != null && raw !== '' && Number.isFinite(n) ? clamp(n) : VOL_DEFAULT;
	return { vol, muted: lsGet('voiceMute') === '1' };
}
export const gainOf = ({ vol, muted }) => (muted ? 0 : (clamp(vol) / 100) ** 2);
// glide a gain node to the saved level (made fresh: set at once, nothing is playing through it yet)
export function applySpeechGain(node, ctx, fresh) {
	if (!node) return;
	const g = gainOf(speechVol());
	try { if (fresh) node.gain.value = g; else { node.gain.cancelScheduledValues(ctx.currentTime); node.gain.setTargetAtTime(g, ctx.currentTime, 0.01); } } catch { node.gain.value = g; }
}

// The gain node every reading and Settings' Try it play through, on Read aloud's AudioContext (rd = transcript.js RD; they make the
// context in the tap that unlocks audio, then load this module and call this before the first sentence is decoded), kept at the saved level
export function speechOut(rd) {
	rd.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
	if (!rd.out) { rd.out = rd.ctx.createGain(); rd.out.connect(rd.ctx.destination); applySpeechGain(rd.out, rd.ctx, true); onSpeechVol(() => applySpeechGain(rd.out, rd.ctx)); }
	rd.ctx.resume().catch(() => {});
	return rd.ctx;
}

// save, tell this page (the storage event reaches only the other pages and frames, the conversation bar among them) and the app
export function setSpeechVol(next, nat) {
	const cur = speechVol(), v = { vol: clamp(next.vol ?? cur.vol), muted: next.muted ?? cur.muted };
	lsPut('voiceVol', String(v.vol)); lsPut('voiceMute', v.muted ? '1' : '0');
	if (nat?.NATIVE) { nat.NV.speechVolume = v.vol; nat.NV.speechMute = v.muted; nat.nativePost?.({ t: 'prefs', speechVolume: v.vol, speechMute: v.muted }); }
	dispatchEvent(new CustomEvent('build-speech-vol', { detail: v }));
	return v;
}
export function onSpeechVol(fn) {
	addEventListener('storage', (e) => { if (KEYS.includes(e.key)) fn(); });
	addEventListener('build-speech-vol', () => fn());
}
export const speechVolWords = ({ vol, muted }) => (muted ? 'Spoken replies muted' : `Spoken replies at ${vol} %`);

// the keys: 'mute' | 'down' | 'up'; returns the words for a toast. Turning it up or down unmutes.
export function speechVolKey(kind, nat) {
	const cur = speechVol();
	const v = kind === 'mute' ? setSpeechVol({ muted: !cur.muted }, nat)
		: setSpeechVol({ muted: false, vol: cur.muted ? cur.vol : cur.vol + (kind === 'up' ? VOL_STEP : -VOL_STEP) }, nat);
	return speechVolWords(v);
}

let mounted = null, subscribed = false; // the newest Settings block's repaint (only that one is held), and whether the page listens yet
// App Settings → Voice & meetings → "Spoken replies": the slider and the mute box. Built when the sheet opens.
export function speechVolPref({ h, NATIVE, NV, nativePost, ctrl = '⌃' }) {
	const nat = { NATIVE, NV, nativePost };
	const out = h('output', { class: 'range-val', 'aria-hidden': 'true' });
	const range = h('input', { type: 'range', min: '0', max: '100', step: '5', class: 'speech-vol range-in', 'aria-label': 'Spoken replies volume' });
	const box = h('input', { type: 'checkbox', class: 'speech-mute' });
	const paint = () => { const v = speechVol(); range.value = String(v.vol); out.textContent = `${v.vol} %`; range.setAttribute('aria-valuetext', `${v.vol} percent`); box.checked = v.muted; range.disabled = v.muted; };
	range.addEventListener('input', () => { setSpeechVol({ vol: Number(range.value) }, nat); paint(); });
	box.addEventListener('change', () => { setSpeechVol({ muted: box.checked }, nat); paint(); });
	mounted = () => { if (range.isConnected) paint(); }; if (!subscribed) { subscribed = true; onSpeechVol(() => mounted?.()); } // one listener for the page: the keys, the voice page's sheet (storage), whichever block is open
	paint();
	const app = window.buildNative?.platform === 'android' ? 'Android app' : 'iPhone app', where = NATIVE ? `this ${app}` : 'this browser';
	const appKnows = !NATIVE || typeof NV?.speechVolume === 'number';
	return [h('h3', null, `Spoken replies (${where})`),
		h('label', { class: 'row gap-2 ai-c mt-2 mb-2' }, box, h('span', null, 'Mute Claude\u2019s voice')),
		h('div', { class: 'row cue-vol-row gap-3 ai-c mt-2 mb-2' }, h('span', null, 'Volume'), range, out),
		h('div', { class: 'sub' }, `How loud Claude speaks: conversation mode, the voice page, Read aloud and Try it. Applies at once, also mid-sentence; each device has its own. The sounds while Claude works have their own volume below. Keys: ${ctrl}\u21e7, and ${ctrl}\u21e7. turn it down and up, ${ctrl}\u2325. mutes and unmutes.`),
		NATIVE && !appKnows ? h('div', { class: 'sub mt-2' }, `This version of the ${app} plays conversation mode itself and does not take this yet (Read aloud does): use the phone\u2019s volume, or install the latest app.`) : null].filter(Boolean);
}
