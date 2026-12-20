/* Activity sounds for conversation mode (Ben, 2026-12-07, task board: "audio cues for conversation mode that match the agent activity
   animations audibly"). He auditioned four sets on a design prototype page and picked D, "Glass & air, tonal", with the
   percussion layer ("ok build it for d"). Spec and history: docs/features/voice-and-conversation.md, "Activity sounds".

   States (what the living sidebar mark shows → what plays):
     thinking    pattern breathes       soft airy chords breathing, a faint glass note now and then; a soft tom and shaker
     reading     blue Read/Grep cells   quick glass glides up and down and a tiny glass tick; quick rim clicks
     tool        call cells, comet      two low glass notes in a heartbeat rhythm; kick, shaker and woodblock
     question    red ask cell           E up to A on glass, left open; repeats at most 3 times, softer each time
     background  subagent dots          a glide down hands off, then a warm open chord every ~6 s; a far tom; stops after 60 s
     finished    mark settles           a C major chord on warm keys over a soft low thump, a short swell under it (before the reply is spoken)
     error       red cells              a soft falling glide over a low glass note; two muffled toms
   Rules: a short turn plays only the start cue and the end cue (state changes in the first 3 s are silent); after 3 s the current
   state's loop plays, its pulses spreading out and softening over a minute; state cues at least 1.2 s apart (flickering tool calls only
   change the loop); a new state fades the old one out (~80 ms), talking over Claude fades everything (~50 ms); the reply waits for the
   finished cue's notes (clearAt) and speechStart() fades any tail at the moment the first sentence starts.
   Everything stays in C major pentatonic, so nothing clashes; plan progress moves loop notes up the same scale.
   Resource axes (the living mark's, from /api/pulse while a turn runs): cpu → pulses up to 25 % closer, a faint high twinkle and a
   quicker shimmer; memory → a soft low floor under each pulse, a thicker, darker chorus and heavier low drums; plan progress → loop
   notes up one or two scale steps and a brighter filter; subagents → a second chorus voice. Sustained tones (airy chords, glides) go
   through a modulation stage (two slow chorus voices with their pitch bend capped at 0.25 %, a gentle tremolo, a drifting lowpass);
   glass hits and drums stay dry, so attacks stay crisp.
   All Web Audio, no sample files. Levels measured from recordings: state cues about -24 to -29 dBFS peak at volume 40 (today's chime
   was about -26). Settings (this browser): localStorage.voiceCueVol 0-100 (50; App Settings → Conversation sounds, with a live preview), voiceCuePerc 0-100 (50, 0 = no drums); the "Sound
   cues" switch (voiceThink) turns all of it off. test/voice-think-vad.mjs renders every state through the real speech detector. */
(() => {
'use strict';
const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }, PENT_PC = [0, 2, 4, 7, 9];
const midiOf = (n) => { const m = /^([A-G])(#|b)?(-?\d)$/.exec(n); return 12 * (+m[3] + 1) + NOTE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0); };
// move a note up the C major pentatonic by whole degrees (a note off the scale snaps down first)
function stepUp(midi, steps) { while (!PENT_PC.includes(((midi % 12) + 12) % 12)) midi--; let i = PENT_PC.indexOf(((midi % 12) + 12) % 12) + steps; const oct = Math.floor(midi / 12) + Math.floor(i / 5); i = ((i % 5) + 5) % 5; return oct * 12 + PENT_PC[i]; }
const pick = (arr, avoid) => { const a = arr.length > 1 ? arr.filter((x) => x !== avoid) : arr; return a[Math.floor(Math.random() * a.length)]; };
const jit = (x, r) => x * (1 + (Math.random() * 2 - 1) * r);

// every voice, bound to one AudioContext (the page's live one, or an OfflineAudioContext in the test)
function kit(c) {
	let step = 0, noiseBuf = null, soft = false; // soft: the thinking loop's and stream's voices (attacks no shorter than 6 ms, no sharp pitch-drop transients, a lowpassed shaker)
	const N = (n) => { const m = midiOf(n); return 440 * 2 ** (((step ? stepUp(m, step) : m) - 69) / 12); };
	const noise = () => { if (!noiseBuf) { noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; } return noiseBuf; };
	const env = (g, t, a, peak, decay) => { if (soft) a = Math.max(a, 0.006); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(Math.max(peak, 0.0002), t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + decay); };
	const tone = (dest, type, f, t, a, peak, decay, detune = 0) => { const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); o.detune.value = detune; env(g, t, a, peak, decay); o.connect(g); g.connect(dest); o.start(t); o.stop(t + a + decay + 0.05); };
	// glass: FM, bright at the strike then mellow
	function glass(dest, t, n, peak, decay = 1, det = 0) {
		const f = N(n), car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), g = c.createGain();
		car.frequency.value = f; car.detune.value = det; mod.frequency.value = f * 2;
		mg.gain.setValueAtTime(f * 1.1, t); mg.gain.exponentialRampToValueAtTime(f * 0.02, t + 0.25);
		mod.connect(mg); mg.connect(car.frequency); env(g, t, 0.005, peak, decay); car.connect(g); g.connect(dest);
		car.start(t); mod.start(t); car.stop(t + decay + 0.1); mod.stop(t + decay + 0.1);
	}
	// tonal air: a soft swell of slightly detuned sines with a slow vibrato and a faint octave; sustained, so through the modulation stage
	function airPad(dest, t, dur, notes, peak, fc = 2200) {
		dest = dest._pad || dest;
		const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = fc; lp.connect(dest);
		const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + dur * 0.45); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); g.connect(lp);
		const vib = c.createOscillator(), vg = c.createGain(); vib.frequency.value = 4.5; vg.gain.value = 7; vib.connect(vg); vib.start(t); vib.stop(t + dur + 0.05);
		for (const n of notes) for (const [d, a] of [[-5, 1], [5, 1], [1200, 0.12]]) {
			const o = c.createOscillator(), og = c.createGain(); o.type = 'sine'; o.frequency.value = N(n); o.detune.value = d; vg.connect(o.detune); og.gain.value = a;
			o.connect(og); og.connect(g); o.start(t); o.stop(t + dur + 0.05);
		}
	}
	// tonal swish: a quick soft glissando between two scale notes with a glassy fifth above
	function glint(dest, t, n1, n2, dur, peak) {
		dest = dest._pad || dest; const f1 = N(n1), f2 = N(n2);
		for (const [m, a] of [[1, 1], [1.5, 0.3]]) {
			const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(f1 * m, t); o.frequency.exponentialRampToValueAtTime(f2 * m, t + dur);
			g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak * a, t + dur * 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.05);
		}
	}
	function glide(dest, t, f1, f2, dur, peak) {
		const o = c.createOscillator(), g = c.createGain(), lfo = c.createOscillator(), lg = c.createGain(), lp = c.createBiquadFilter();
		lp.type = 'lowpass'; lp.frequency.value = 1500; o.type = 'triangle'; o.frequency.setValueAtTime(f1, t); o.frequency.exponentialRampToValueAtTime(f2, t + dur);
		lfo.frequency.value = 6; lg.gain.value = 9; lfo.connect(lg); lg.connect(o.frequency);
		env(g, t, 0.02, peak, dur + 0.15); o.connect(lp); lp.connect(g); g.connect(dest); o.start(t); lfo.start(t); o.stop(t + dur + 0.3); lfo.stop(t + dur + 0.3);
	}
	// percussion, pitched drums on C and G so they never clash
	function softTick(dest, t, peak, fc = 5200, dur = 0.035) {
		const s = c.createBufferSource(), bp = c.createBiquadFilter(), lp = c.createBiquadFilter(), g = c.createGain(), a = 0.006;
		s.buffer = noise(); bp.type = 'bandpass'; bp.frequency.value = fc; bp.Q.value = 0.8; lp.type = 'lowpass'; lp.frequency.value = 9000; lp.Q.value = 0.5;
		g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(Math.max(peak, 0.0002), t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + dur);
		s.connect(bp); bp.connect(lp); lp.connect(g); g.connect(dest); s.start(t, Math.random() * 0.9); s.stop(t + a + dur + 0.03);
	}
	function hat(dest, t, peak, dur = 0.035) {
		if (soft) return softTick(dest, t, peak * 0.8, 5200, dur);
		const s = c.createBufferSource(), hp = c.createBiquadFilter(), g = c.createGain(); s.buffer = noise(); hp.type = 'highpass'; hp.frequency.value = 6500;
		g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); s.connect(hp); hp.connect(g); g.connect(dest); s.start(t, Math.random() * 0.9); s.stop(t + dur + 0.02);
	}
	const rim = (dest, t, peak) => { if (soft) { tone(dest, 'sine', 1500, t, 0.006, peak * 0.8, 0.035); return; } tone(dest, 'triangle', 1900, t, 0.001, peak, 0.028); tone(dest, 'sine', 3800, t, 0.001, peak * 0.3, 0.012); };
	const pitchDrop = (dest, t, f, from, drop, peak, decay) => { const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(f * from, t); o.frequency.exponentialRampToValueAtTime(f, t + drop); env(g, t, 0.002, peak, decay); o.connect(g); g.connect(dest); o.start(t); o.stop(t + decay + 0.08); };
	const block = (dest, t, n, peak) => pitchDrop(dest, t, N(n), soft ? 1 : 1.08, 0.012, peak, 0.075);
	const tom = (dest, t, n, peak) => pitchDrop(dest, t, N(n), soft ? 1.1 : 1.5, 0.07, peak, 0.22);
	const kick = (dest, t, peak) => { pitchDrop(dest, t, 130, soft ? 170 / 130 : 2, 0.06, peak, 0.16); rim(dest, t, peak * 0.12); };
	// warm keys: a sine with a quickly fading 2nd and 3rd harmonic, rounded attack (an electric-piano feel, no strike); the finished chord
	const keys = (dest, t, n, peak, decay, a = 0.01) => { const f = N(n); tone(dest, 'sine', f, t, a, peak, decay); tone(dest, 'sine', f * 2, t, a, peak * 0.35, decay * 0.35); tone(dest, 'sine', f * 3, t, a, peak * 0.08, decay * 0.15); };
	// a soft low thump: a sine sliding down to the note, 6 ms attack, no click (the finished chord's weight)
	const thump = (dest, t, n, peak) => { const f = N(n), o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(f * 1.4, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.08); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(Math.max(peak, 0.0002), t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.206); o.connect(g); g.connect(dest); o.start(t); o.stop(t + 0.26); };
	const softly = (fn) => { const was = soft; soft = true; try { return fn(); } finally { soft = was; } };
	return { c, N, setStep: (s) => { step = s; }, softly, tone, glass, airPad, glint, glide, hat, rim, block, tom, kick, keys, thump };
}

// set D, one entry per state: onset(V, dest, t, k) → seconds its notes last; pulse(V, dest, t, n, k, mem) for the loop
const STATES = {
	thinking: { every: 3.2, trim: -2,
		onset: (V, d, t, k) => { V.airPad(d, t, 0.8, ['C5', 'G5'], 0.03 * k); V.glass(d, t + 0.3, 'E6', 0.022 * k, 0.7); return 0.45; },
		pulse: (V, d, t, n, k, m) => { m.p = pick([['C5', 'G5'], ['D5', 'A5'], ['A4', 'E5'], ['G4', 'D5']], m.p); V.airPad(d, t, 1.5, m.p, 0.026 * k); if (n % 2 === 0) { m.g = pick(['E6', 'G6', 'C7', 'D6'], m.g); V.glass(d, t + 0.9, m.g, 0.02 * k, 0.8); } } },
	reading: { every: 2.2, trim: 2,
		onset: (V, d, t, k) => { V.glint(d, t, 'A5', 'A6', 0.2, 0.035 * k); V.glass(d, t + 0.13, 'G6', 0.018 * k, 0.6); return 0.3; },
		pulse: (V, d, t, n, k) => { const up = n % 2 === 0; V.glint(d, t, up ? 'C6' : 'G6', up ? 'G6' : 'C6', 0.17, 0.022 * k); if (Math.random() < 0.5) V.glass(d, t + 0.15, pick(['D6', 'E6', 'G6', 'A6']), 0.013 * k, 0.5); } },
	tool: { every: 1.5, trim: 2,
		// the upper octave (G5, A5) is what a phone speaker can play: it barely plays below 500 Hz
		onset: (V, d, t, k) => { V.glass(d, t, 'G4', 0.06 * k, 0.45); V.glass(d, t, 'G5', 0.024 * k, 0.4); V.glass(d, t + 0.05, 'D5', 0.02 * k, 0.4); return 0.25; },
		pulse: (V, d, t, n, k) => { const pr = [['G4', 'D5'], ['A4', 'E5'], ['G4', 'C5']][Math.floor(n / 4) % 3]; V.glass(d, t, pr[0], 0.05 * k, 0.35); V.glass(d, t, pr[0].replace(/\d$/, (o) => +o + 1), 0.02 * k, 0.3); V.glass(d, t + 0.22, pr[1], 0.03 * k, 0.3); } },
	question: { every: 8, max: 3, trim: 2,
		onset: (V, d, t, k) => { V.glass(d, t, 'E5', 0.05 * k, 0.6); V.glass(d, t + 0.25, 'A5', 0.045 * k, 1); V.glass(d, t + 0.25, 'A5', 0.02 * k, 1, 3); return 0.5; },
		pulse: (V, d, t, n, k) => { const q = 0.7 ** n; V.glass(d, t, 'E5', 0.045 * k * q, 0.6); V.glass(d, t + 0.25, 'A5', 0.04 * k * q, 1); V.glass(d, t + 0.25, 'A5', 0.018 * k * q, 1, 3); } },
	background: { every: 6, life: 60, trim: 3,
		onset: (V, d, t, k) => { V.glint(d, t, 'E6', 'E5', 0.32, 0.03 * k); return 0.32; },
		pulse: (V, d, t, n, k) => { V.airPad(d, t, 1.6, n % 2 ? ['A3', 'E4'] : ['C4', 'G4'], 0.028 * k, 1400); } },
	// "S12 Chord + low tom" (Ben, 2026-12-20, from a design prototype page: the glass roll with a kick and rim click was
	// "an aggressive xylophone"; softer sines were "not distinct enough", "it should have more impact, closer to the original"): the C chord
	// all at once on warm keys over a soft low thump on C3 (ACCENT), a short swell under it. Same level as before, no hard strike.
	finished: { trim: 0,
		onset: (V, d, t, k) => { ['C5', 'E5', 'G5', 'C6'].forEach((n) => V.keys(d, t, n, 0.024 * k, 0.7)); V.airPad(d, t + 0.02, 0.55, ['C5', 'G5'], 0.01 * k, 2000); return 0.25; } },
	error: { trim: 6.5,
		onset: (V, d, t, k) => { V.glide(d, t, 520, 360, 0.35, 0.04 * k); V.glass(d, t, 'A4', 0.022 * k, 0.8); V.glass(d, t, 'A5', 0.01 * k, 0.6); return 0.45; } },
};
// percussion: [where 0..1 across the gap to the next pulse (at most 2 s), drum, level, note, optional (plays with a chance equal to cpu)]
const GROOVE = {
	reading: [[0, 'rim', 1], [0.08, 'rim', 0.6], [0.16, 'rim', 0.45], [0.5, 'hat', 0.45, null, 1], [0.62, 'rim', 0.4, null, 1]],
	tool: [[0, 'kick', 1], [0.25, 'hat', 0.55], [0.5, 'block', 0.8, 'G5'], [0.75, 'hat', 0.55], [0.625, 'hat', 0.3, null, 1], [0.875, 'block', 0.45, 'C6', 1]],
	background: [[0, 'tom', 0.8, 'G3'], [0.5, 'hat', 0.3, null, 1]],
};
const ACCENT = { thinking: [[0, 'tom', 0.7, 'C4']], reading: [[0, 'rim', 0.8]], tool: [[0, 'kick', 0.8], [0.17, 'block', 0.5, 'G5']], question: [[0, 'rim', 0.6]], background: [[0, 'tom', 0.6, 'G3']], finished: [[0, 'thump', 1, 'C3']], error: [[0, 'tom', 0.8, 'E3'], [0.2, 'tom', 0.7, 'C3']] };
const DRUM_PEAK = { hat: 0.02, rim: 0.03, kick: 0.075, tom: 0.06, block: 0.045, thump: 0.061 };
function drums(V, ax, list, dest, t, span, lvl) {
	if (!dest || !(lvl > 0) || !list) return;
	for (const [at, d, l, n, opt] of list) {
		if (opt && Math.random() >= ax.cpu) continue;
		const p = DRUM_PEAK[d] * l * lvl * (d === 'kick' || d === 'tom' || d === 'thump' ? 0.7 + 0.6 * ax.ram : 1), tt = t + at * span + (at ? jit(0.004, 1) : 0);
		if (d === 'tom' || d === 'block' || d === 'thump') V[d](dest, tt, n, p); else V[d](dest, tt, p);
	}
}
// the thinking stream's voices (variant I of the audition): glass through a gentle 3.6 kHz lowpass (one per bus), a soft tom on C4 and a soft shaker
const I_TOP = ['C6', 'D6', 'E6', 'G6', 'A6', 'C7', 'D7', 'E7', 'G7', 'A7'];
// [slot of 8, drum, chance, optional (only when thinking is fast)]
// [slot of 8, drum, probability, optional]: the tom on the pulse and the shaker halfway are the loop's own (as in set D's original groove,
// they play with or without a thinking stream: Ben, "we got rid of too much of the tom and shaker"); optional shaker ticks need the stream
const I_PATS = [[[0, 'tom', 0.96], [4, 'shk', 0.9], [6, 'shk', 0.3, 1]], [[0, 'tom', 0.96], [4, 'shk', 0.9], [2, 'shk', 0.3, 1]], [[0, 'tom', 0.96], [4, 'shk', 0.9], [2, 'shk', 0.3, 1], [7, 'shk', 0.3, 1]]];
function glassLp(V, bus) { if (!bus._glass) { const lp = V.c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3600; lp.Q.value = 0.4; lp.connect(bus); bus._glass = lp; } return bus._glass; }
const sparkle = (V, bus, t, note, peak, decay) => V.softly(() => V.glass(glassLp(V, bus), t, note, peak, decay));
// memory (ram) makes the drums heavier as before, normalised so that at rest the level is the audition's
const thinkHit = (V, ax, bus, kind, t, k, pl) => V.softly(() => { if (kind === 'tom') V.tom(bus._perc, t, 'C4', DRUM_PEAK.tom * pl * k * 0.8 * (0.7 + 0.6 * ax.ram) / 0.82); else V.hat(bus._perc, t, DRUM_PEAK.hat * pl * k * 0.8 * 0.5); });
const trimK = (id) => 10 ** ((STATES[id]?.trim || 0) / 20);
// one loop pulse with the axes: notes up the scale with progress, then a twinkle (cpu) and a low floor (memory) on the C chord, then drums
function pulse(V, ax, id, bus, t, n, k, mem, span, fade, percLvl) {
	if (id === 'thinking') return V.softly(() => pulseBody(V, ax, id, bus, t, n, k * 0.8, mem, span, fade, percLvl)); // soft attacks; the stream's hits are the loop's own (thinkHit)
	pulseBody(V, ax, id, bus, t, n, k, mem, span, fade, percLvl);
}
function pulseBody(V, ax, id, bus, t, n, k, mem, span, fade, percLvl) {
	V.setStep([0, 1, 2][Math.min(2, Math.floor(ax.prog * 3))]);
	try { STATES[id].pulse(V, bus, t, n, k, mem); } finally { V.setStep(0); }
	if (Math.random() < ax.cpu * 0.55) V.glass(bus, t + jit(0.45, 0.3), pick(['C6', 'E6', 'G6', 'C7']), 0.03 * k, 0.4);
	if (ax.ram > 0.05) { const lp = V.c.createBiquadFilter(), f = V.N(n % 2 ? 'G3' : 'C4'); lp.type = 'lowpass'; lp.frequency.value = 700; lp.connect(bus); V.tone(lp, 'sine', f, t, 0.04, 0.03 * k * ax.ram, 0.8); V.tone(lp, 'sine', f * 2, t, 0.04, 0.012 * k * ax.ram, 0.6); }
	drums(V, ax, GROOVE[id], bus._perc, t, Math.min(span, 2), percLvl * fade);
}
// a bus per state: hits in at the bus (or bus._dry for cues), sustained tones at bus._pad through the modulation stage, drums at
// bus._perc; cutting fades bus._out, everything included
function newBus(c, master, ax) {
	const b = c.createGain(), out = c.createGain(), padIn = c.createGain(), perc = c.createGain();
	const fxDry = c.createGain(), sum = c.createGain(), trem = c.createGain(), mlp = c.createBiquadFilter(), lfos = [];
	const lfo = (rate, target) => { const l = c.createOscillator(), g = c.createGain(); l.frequency.value = rate; g.gain.value = 0; l.connect(g); g.connect(target); l.start(); lfos.push(l); return { l, g }; };
	const voices = [0.016, 0.024].map((base, i) => { const d = c.createDelay(0.1), w = c.createGain(); d.delayTime.value = base; w.gain.value = 0; padIn.connect(d); d.connect(w); w.connect(sum); return { w, ...lfo(0.37 * (i ? 1.43 : 1), d.delayTime) }; });
	mlp.type = 'lowpass'; mlp.Q.value = 0.5;
	const tr = lfo(0.4, trem.gain), fl = lfo(0.17, mlp.frequency);
	b.connect(out); padIn.connect(fxDry); fxDry.connect(sum); sum.connect(trem); trem.connect(mlp); mlp.connect(out); perc.connect(out); out.connect(master);
	b._dry = b; b._pad = padIn; b._perc = perc; b._out = out; b._mod = { fxDry, sum, voices, trem, tr, mlp, fl, lfos };
	applyMod(c, b, ax, true); return b;
}
function applyMod(c, b, ax, init) {
	const m = b._mod, sm = 0.4 + ax.soft, t = c.currentTime, s = (p, v) => init ? p.setValueAtTime(v, t) : p.setTargetAtTime(v, t, 0.25);
	const rate = 0.25 + 0.95 * ax.cpu, w = [(0.28 + 0.2 * ax.ram) * sm, Math.min(0.55, 0.1 + 0.14 * ax.subs)];
	// a modulated delay bends pitch by 2π·rate·depth: kept under 0.25 % (about 4 cents) so the chorus softens without going out of tune
	m.voices.forEach((v, i) => { const r = rate * (i ? 1.43 : 1); s(v.l.frequency, r); s(v.g.gain, Math.min((0.0012 + 0.0045 * ax.ram) * sm, 0.0025 / (2 * Math.PI * r))); s(v.w.gain, w[i]); });
	s(m.fxDry.gain, 0.8); s(m.sum.gain, 1 / (0.8 + (w[0] + w[1]) * 0.6));
	const td = Math.min(0.25, (0.05 + 0.1 * ax.cpu) * sm); s(m.trem.gain, 1 - td); s(m.tr.g.gain, td); s(m.tr.l.frequency, 0.4 + 2.2 * ax.cpu);
	const fc = Math.min(9000, Math.max(1100, 5500 * 2 ** (ax.prog * 0.8 - ax.ram * 1.2) * (1.15 - 0.35 * ax.soft)));
	s(m.mlp.frequency, fc); s(m.fl.g.gain, fc * 0.18 * sm);
}
function cutBus(c, b, tau, at) {
	if (!b) return; const g = b._out.gain, when = Math.max(c.currentTime, at || 0);
	try { g.cancelScheduledValues(when); g.setValueAtTime(g.value, when); g.setTargetAtTime(0, when, tau); } catch {}
	setTimeout(() => { try { b._out.disconnect(); b._mod.lfos.forEach((l) => l.stop()); } catch {} }, (when - c.currentTime + tau * 8) * 1000 + 100);
}

const LONG_AFTER = 3, MIN_CUE_GAP = 1.2, MIN_PULSE_GAP = 0.9, TERMINAL = new Set(['finished', 'error', 'question']);
const AX_REST = { cpu: 0.25, ram: 0.2, prog: 0, subs: 0, soft: 0.35 };
const num = (k, d) => { const v = Number(localStorage[k]); return Number.isFinite(v) && localStorage[k] !== '' && localStorage[k] != null ? v : d; };
const gainOf = (v) => (Math.max(0, Math.min(100, v)) / 40) ** 2 * 1.0; // ×1.0 since 2026-12-08 (was ×0.5, 40 ≈ the old chime): on a phone "just a small blip" (Ben), the cues sat 5-8 dB under the old chime
const DEFAULT_VOL = 50; // Ben, 2026-12-08: "around 50 percent" (was 40)
const volGain = () => gainOf(num('voiceCueVol', DEFAULT_VOL));
const percLvl = () => Math.max(0, Math.min(100, num('voiceCuePerc', 50))) / 50;

/* create({ getCtx, enabled, log }) → the engine. getCtx() gives the page's AudioContext (null until unlocked); enabled() says whether
   sound cues may play now. All calls are cheap no-ops while disabled or before the context runs. */
function create({ getCtx, enabled, log = () => {} }) {
	let c = null, V = null, master = null;
	const ax = { ...AX_REST };
	const E = { state: null, bus: null, timer: null, longTimer: null, t0: 0, inTurn: false, sounded: false, ringUntil: 0, lastSound: -9, lastCue: -9, onsetDone: false, n: 0, mem: {}, loopT0: 0, clearAt: 0 };
	const ready = () => {
		const cx = getCtx(); if (!cx || cx.state !== 'running' || !enabled()) return false;
		if (cx !== c) { c = cx; V = kit(c); master = masterOut(c); E.bus = null; E.state = null; }
		master.gain.value = volGain(); return true;
	};
	const now = () => c.currentTime, turnAge = () => E.inTurn ? now() - E.t0 : 99; // inTurn, not t0: a fresh context's clock starts at 0
	const stopLoop = () => { clearTimeout(E.timer); E.timer = null; };
	const bus = () => (E.bus ||= newBus(c, master, ax)); // built only when something is about to play (a silent short-turn change builds none)
	function playOnset(id) { const b = bus(), t = now() + 0.02, len = STATES[id].onset(V, b, t, trimK(id)); drums(V, ax, ACCENT[id], b._perc, t, 1, percLvl()); E.lastSound = E.lastCue = t; E.onsetDone = true; return len; }
	function startLoop(id, first = STATES[id].every) {
		const v = STATES[id]; if (!v.every) return;
		if (id === 'thinking') return startThinkLoop(first);
		stopLoop(); E.n = 0; E.mem = {}; E.loopT0 = now();
		const step = () => {
			if (E.state !== id || !ready()) return;
			const age = now() - E.loopT0; if ((v.max && E.n >= v.max) || (v.life && age > v.life)) return;
			const fade = Math.max(0.55, 1 - age / 90), gap = jit(v.every * Math.min(1.6, 1 + 0.04 * (E.n + 1)) * (1.2 - 0.45 * ax.cpu), 0.12);
			try { pulse(V, ax, id, bus(), now() + 0.03, E.n, fade * trimK(id), E.mem, gap, fade, percLvl()); } catch (e) { log('pulse failed: ' + e.message); }
			E.n++; E.lastSound = now(); E.timer = setTimeout(step, gap * 1000);
		};
		E.timer = setTimeout(step, Math.max(first, E.lastSound + MIN_PULSE_GAP - now()) * 1000); // never closer than 0.9 s to the last sound
	}
	// set(state): a new state fades the old one out and starts its own sound; returns how long its cue's notes last (s)
	function set(id) {
		if (!STATES[id] || id === E.state || !ready()) return 0;
		stopLoop(); cutBus(c, E.bus, 0.02); E.bus = null; E.state = id; E.onsetDone = false;
		let len = 0;
		if (TERMINAL.has(id)) { clearTimeout(E.longTimer); len = playOnset(id); startLoop(id); return len; }
		if (turnAge() < LONG_AFTER && !(id === 'thinking' && turnAge() < 0.1) && id !== 'background') return 0; // a short turn so far: silent
		if (now() - E.lastCue >= MIN_CUE_GAP || turnAge() < 0.1) len = playOnset(id);
		if (turnAge() >= LONG_AFTER || id === 'background') startLoop(id, E.onsetDone ? STATES[id].every : Math.min(STATES[id].every, 1.2));
		return len;
	}
	function turnStart() {
		if (!ready()) return;
		stopLoop(); clearTimeout(E.longTimer); resetStream(); cutBus(c, E.bus, 0.012); E.bus = null; E.state = null; E.t0 = now(); E.inTurn = true; E.sounded = true; E.lastCue = -9;
		E.longTimer = setTimeout(() => { const id = E.state; if (!id || TERMINAL.has(id) || !ready()) return; if (!E.onsetDone && now() - E.lastCue >= MIN_CUE_GAP) playOnset(id); startLoop(id, 0.6); }, LONG_AFTER * 1000);
		set('thinking');
	}
	// finish('finished' | 'error'): the end cue; the reply should not start before clearAt()
	function finish(kind = 'finished') { if (!ready()) return 0; E.sounded = false; const len = set(kind); E.inTurn = false; clearTimeout(E.longTimer); if (len) { E.clearAt = now() + len + 0.06; E.ringUntil = now() + len + 1.2; } return len; }
	/* The thinking sound (Ben, 2026-12-08: first "a subtle cue based on thinking as it streams based on rate and ramping volume", then a
	   percussive, rhythmic, less crowded, more random sound; he auditioned variants and picked I, "Original loop, refined", by ear; port of
	   its engine, audition page build-audio-cues 4b). Layers, all on the state's own bus (a state change or barge-in cuts them):
	   - the loop (startThinkLoop): the old set D thinking loop on a pulse grid of 8 slots (the pulse every ~3.2 s as before): chord pair
	     at slot 0 (a faint glass every other pulse), soft tom on the pulse, shaker halfway, optional ticks when thinking is fast. The
	     stream's pace only picks a density per pulse (0 none = just the tom and shaker, 1 slow, 2 and 3 faster); at most 3 hits a pulse, ~1 pulse in 8
	     chord only, never the same pattern twice in a row, +-12 ms and +-17 % level on each hit, never closer than 140 ms.
	   - word sparkles: soft glass notes high up (C6 to A7, through a 3.6 kHz lowpass) on streamed WORD chunks (thinking text, found
	     by the engine: about one per 2-3 words, never closer than 150 ms), silent in pauses; with no text, one per ~25 tokens of the
	     pace (1.2-3 a second) as a fallback; the first within ~100 ms.
	   - a sentence start (the first word after . ! ? and the very first chunk): a clean glass ping (G6 or C7, ~0.4 s) and the next
	     tom/shaker slot a fuller hit.
	   - subagent sparkle: only a character count comes (lib/chat.mjs sub_think), so just pace: quieter (about 7 dB under), the upper
	     notes only, no drums, denser by one step per thinking subagent (up to 3); only while the main agent's own thinking is quiet.
	   Level: from 20 % to full over 2 s of a stretch of thinking, out over the last second of the 1.5 s after the stream goes quiet
	   (Claude Code's estimate comes about once a second); the pace follows with an EMA of 0.3 old / 0.7 new.
	   thinkStream({ tokens, chars, text, sub, subCount }): tokens = Claude Code's running estimate (preferred for the pace), text = a
	   chunk of the main agent's thinking text, chars = its length alone (old callers; ~4 a token when no estimate comes), sub = a
	   subagent's thinking (number or true; chars = its pace), subCount = how many subagents think. */
	const TS = { since: 0, at: 0, atEst: 0, tokens: 0, est: false, rate: 0, lastText: 0, ss: 2, lastWT: -9, gtimer: null, gn: null, ap: null, sparkles: 0, ticks: 0, accents: 0, subs: 0, subAt: 0, subSince: 0, subTimer: null, subSparkles: 0, sn: null, bh: 0, lastHit: -9, lastTom: -9, full: false, tier: 0, empty: false, pat: -1, k: 0, slot: 0.4 };
	const quietK = (t, at) => Math.max(0, Math.min(1, 1.5 - (t - at))); // fades out over the last second of the 1.5 s grace
	const lvl = (t) => (TS.since ? (0.2 + 0.8 * Math.min(1, (t - TS.since) / 2)) * quietK(t, TS.at) : 0);
	const mainAlive = (t) => Boolean(TS.since) && t - TS.at <= 1.5;
	const wordsMode = (t) => TS.lastText > 0 && t - TS.lastText < 2;
	const ema = (r) => { TS.rate = TS.rate ? TS.rate * 0.3 + r * 0.7 : r; };
	function resetStream() { clearTimeout(TS.gtimer); clearTimeout(TS.subTimer); Object.assign(TS, { gtimer: null, subTimer: null, since: 0, rate: 0, lastText: 0, subs: 0, subRecent: [], subSince: 0, full: false }); }
	function sparkleMain(t, l) { TS.gn = pick(I_TOP, TS.gn); sparkle(V, bus(), t, TS.gn, 0.0095 * l, 0.45); TS.sparkles++; }
	function iHit(kind, t, l, lv = 1) {
		let tt = t + (Math.random() - 0.5) * 0.024; tt = Math.max(tt, TS.lastHit + 0.14, now() + 0.006);
		if (tt - t > 0.25 || TS.bh >= 3) return false;
		const k = l * Math.min(1.3, lv * (1 + (Math.random() * 2 - 1) * 0.17) * (TS.full ? 1.25 : 1)); TS.full = false; // clamped: the accent, the fuller next hit and the jitter never stack past 1.3x // clamped: the accent, the fuller next hit and the jitter never stack past 1.3x (the VAD test caught it)
		thinkHit(V, ax, bus(), kind, tt, k, percLvl()); if (kind === 'tom') TS.lastTom = tt;
		TS.lastHit = tt; TS.bh++; TS.ticks++; return true;
	}
	function accent(t, l) { // a sentence start, landing at once: a clear glass ping, and the next hit is fuller too
		TS.ap = pick(['G6', 'C7'], TS.ap); sparkle(V, bus(), t + 0.008, TS.ap, 0.02 * l, 0.38); TS.accents++;
		TS.bh = Math.min(TS.bh, 2); if (!iHit(t - TS.lastTom > 0.8 ? 'tom' : 'shk', t + 0.01, l, 1.3)) return; TS.full = true;
	}
	// a chunk of the main agent's thinking text: words and sentence starts
	function words(t, text) {
		TS.lastText = t;
		if (TS.ss === 1 && /^\s/.test(text)) TS.ss = 2; // "word." then " next": the sentence ended
		const n = (text.match(/\S+/g) || []).length; if (!n) { if (TS.ss === 1 && /^\s+$/.test(text)) TS.ss = 2; return; }
		const flat = text.replace(/\b(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|cf|approx)\./gi, (m) => m.slice(0, -1) + ',').replace(/(^|\s)(\d+)\.(?=\s)/g, '$1$2,'); // "e.g.", "Mr." and a list number "1." are not sentence ends
		const start = TS.ss === 2 || /[.!?]["')\]]*\s+\S/.test(flat);
		TS.ss = /[.!?]["')\]]*\s+$/.test(flat) ? 2 : /[.!?]["')\]]*$/.test(flat) ? 1 : 0;
		const l = lvl(t); if (l < 0.04) return;
		if (start) { accent(t, l); TS.lastWT = t; }
		else if (t - TS.lastWT >= 0.15 && Math.random() < Math.min(0.8, n / 2.5)) { sparkleMain(t + 0.008, l); TS.lastWT = t; }
	}
	// the rate fallback: one sparkle per ~25 tokens of the pace (1.2 to 3 a second) while no text arrives; the first within ~100 ms
	function startGlass(first) {
		if (TS.gtimer) return;
		const step = () => {
			TS.gtimer = null; const t = now();
			if (E.state !== 'thinking' || !ready() || !mainAlive(t)) { TS.since = 0; TS.rate = 0; return; }
			const l = lvl(t); if (!wordsMode(t) && l > 0.04 && (TS.rate >= 5 || first)) sparkleMain(t + 0.01, l);
			first = false; TS.gtimer = setTimeout(step, Math.max(90, jit(1000 / Math.max(1.2, Math.min(3, TS.rate / 25)), 0.35)));
		};
		TS.gtimer = setTimeout(step, first ? 80 : 20);
	}
	function thinkStream({ tokens, chars, text, sub, subCount } = {}) {
		if (!ready()) return;
		const t = now();
		if (sub || subCount) { subFrame(t, sub, subCount); return; }
		if (E.state !== 'thinking') return;
		const isEst = typeof tokens === 'number', hasText = typeof text === 'string' && text !== '', n = hasText ? text.length : (chars || 0);
		const fresh = !TS.since || t - TS.at > 1.5; // a new stretch: the level starts from its floor
		if (fresh) { Object.assign(TS, { since: t, rate: 0, est: isEst, tokens: isEst ? tokens : 0, atEst: t, lastText: 0, ss: 2, lastWT: -9 }); if (!isEst && n) ema(n / 4 / 0.15); }
		else if (isEst && !TS.est) { TS.est = true; TS.tokens = tokens; TS.atEst = t; } // the estimate arrived: from now on it alone sets the pace
		else if (isEst) { const dt = t - TS.atEst; if (dt < 0.05) return; TS.atEst = t; if (tokens < TS.tokens) TS.tokens = tokens; else { const r = (tokens - TS.tokens) / dt; TS.tokens = tokens; ema(r); } } // dt: since the previous ESTIMATE (text frames also move TS.at, which only says the stream is alive) // a new block restarts the estimate lower: rebase, no rate change
		else if (!TS.est && n) ema(n / 4 / Math.max(t - TS.at, 0.05));
		TS.at = t; if (hasText) words(t, text);
		startGlass(fresh);
	}
	function subFrame(t, sub, subCount) {
		if (!E.state || TERMINAL.has(E.state)) return;
		const n = Math.max(1, Math.min(3, Math.round(subCount ?? (typeof sub === 'number' ? sub : 1))));
		if (!TS.subSince || t - TS.subAt > 1.5) TS.subSince = t;
		(TS.subRecent ||= []).push([t, n]); TS.subRecent = TS.subRecent.filter((x) => t - x[0] < 2);
		TS.subAt = t; TS.subs = Math.max(...TS.subRecent.map((x) => x[1])); if (!TS.subTimer) TS.subTimer = setTimeout(subStep, 50); // the most subagents seen thinking together in the last 2 s
	}
	function subStep() { // distant: ~7 dB under the main sparkles, upper notes only, denser with more subagents; the main agent thinking takes over
		TS.subTimer = null; const t = now();
		if (!ready() || !E.state || TERMINAL.has(E.state) || t - TS.subAt > 1.5) { TS.subSince = 0; TS.subs = 0; return; }
		const l = (0.2 + 0.8 * Math.min(1, (t - TS.subSince) / 2)) * quietK(t, TS.subAt);
		if (!mainAlive(t) && l > 0.04) { TS.sn = pick(I_TOP.slice(3), TS.sn); sparkle(V, bus(), t + 0.01, TS.sn, 0.0095 * 0.45 * l, 0.5); TS.subSparkles++; }
		TS.subTimer = setTimeout(subStep, Math.max(250, jit(1500 / (1 + 0.45 * (TS.subs - 1)), 0.35)));
	}
	// the loop: 8 slots a pulse
	function startThinkLoop(first) {
		stopLoop(); E.n = 0; E.mem = {}; E.loopT0 = now(); TS.k = 0;
		const step = () => {
			if (E.state !== 'thinking' || !ready()) return;
			const tn = now(), t = tn + 0.03, l = lvl(tn) || 1, s = TS.k % 8;
			if (s === 0) {
				const age = tn - E.loopT0, fade = Math.max(0.55, 1 - age / 90), gap = jit(STATES.thinking.every * Math.min(1.6, 1 + 0.04 * (E.n + 1)) * (1.2 - 0.45 * ax.cpu), 0.12);
				const rate = TS.rate, idle = !mainAlive(tn) ? 9 : wordsMode(tn) ? tn - TS.lastText : rate < 8 ? 9 : 0;
				TS.slot = gap / 8; TS.bh = 0; TS.tier = idle > 1.5 || rate <= 0 ? 0 : rate < 40 ? 1 : rate < 90 ? 2 : 3;
				try { pulse(V, ax, 'thinking', bus(), t, E.n, fade * trimK('thinking'), E.mem, gap, fade, percLvl()); } catch (e) { log('pulse failed: ' + e.message); }
				E.n++; E.lastSound = tn;
				TS.empty = !TS.empty && Math.random() < 0.12; // ~1 pulse in 8 is chord only, never two in a row
				const pool = (TS.tier < 2 ? [0, 1] : [0, 1, 2]).filter((i) => i !== TS.pat); TS.pat = pick(pool.length ? pool : [0]);
			}
			if (!TS.empty) for (const [sl, kind, pr, opt] of I_PATS[TS.pat]) if (sl === s && !(opt && TS.tier < 1) && Math.random() < pr) iHit(kind, t, l, opt ? 0.8 : 1); // tier 0 (no stream): the tom and shaker only
			TS.k++; E.timer = setTimeout(step, TS.slot * 1000);
		};
		E.timer = setTimeout(step, Math.max(first, E.lastSound + MIN_PULSE_GAP - now()) * 1000); // never closer than 0.9 s to the last sound
	}
	function hardCut(tau = 0.012, at) { stopLoop(); clearTimeout(E.longTimer); resetStream(); if (c) cutBus(c, E.bus, tau, at); E.bus = null; E.state = null; }
	return {
		turnStart, set, finish, thinkStream,
		streamDebug: () => ({ grains: TS.sparkles, rate: Math.round(TS.rate), ramp: TS.since ? Math.min(1, (now() - TS.since) / 2) : 0, ticks: TS.ticks, accents: TS.accents, subs: TS.subSparkles }), // tests' read-only view
		active: () => E.inTurn && Boolean(E.state) && !TERMINAL.has(E.state),
		state: () => E.state,
		// a turn's start cue played and no end cue, speech or barge-in has come since (what a silent turn's end cue keys on; hush() keeps it)
		sounded: () => Boolean(E.sounded),
		// a finished/error cue is still sounding (its notes or tail): words are coming, do not start a new turn over it
		ringing: () => (E.state === 'finished' || E.state === 'error') && Boolean(E.bus) && now() < E.ringUntil, // its notes and ~1.2 s of tail, not forever
		clearAt: () => (c && E.clearAt > now() ? E.clearAt : 0),
		// the first sentence starts at `at` (context time): every cue fades from that moment
		speechStart(at) { if (c) hardCut(0.03, at); E.inTurn = false; E.sounded = false; }, // always: a silent short-turn state has no bus but an armed 3 s timer
		// he talked over Claude, or the conversation stopped: everything fades in ~50 ms
		bargeIn() { if (c) hardCut(); E.inTurn = false; E.sounded = false; },
		// nobody is busy: a loop stops, a finished/error/question cue already ringing is left alone
		hush() { if (E.state && !TERMINAL.has(E.state)) hardCut(0.05); else { stopLoop(); E.state = null; } }, // a ringing cue keeps its bus (barge-in still cuts it), but the same state can play again later
		axes(o) { Object.assign(ax, o); if (E.bus && c) try { applyMod(c, E.bus, ax); } catch {} },
		restAxes() { Object.assign(ax, AX_REST); },
	};
}
// a gain into a gentle limiter into the destination (the engine's and the preview's output)
function masterOut(c) {
	const lim = c.createDynamicsCompressor(); lim.threshold.value = -8; lim.knee.value = 6; lim.ratio.value = 12; lim.attack.value = 0.002; lim.release.value = 0.15;
	const m = c.createGain(); m.connect(lim); lim.connect(c.destination); return m;
}
/* preview(ctx, { volume, perc }): a short sample at that level for App Settings' volume slider (js/cue-settings.js): the thinking start
   cue, then a tool pulse with its drums 0.55 s later, about 1.2 s in all; a new preview fades the one before (~80 ms). */
const PREV = new WeakMap(); // context → { V, master, bus }
function preview(c, { volume = DEFAULT_VOL, perc = 50 } = {}) {
	if (!c || c.state === 'closed') return;
	if (c.state !== 'running') { c.resume().then(() => { if (c.state === 'running') preview(c, { volume, perc }); }, () => {}); return; } // iOS: plays once a tap has unlocked it
	let p = PREV.get(c); if (!p) PREV.set(c, p = { V: kit(c), master: masterOut(c), bus: null });
	if (p.bus) cutBus(c, p.bus, 0.02);
	p.bus = null; p.master.gain.setValueAtTime(gainOf(volume), c.currentTime);
	if (!(volume > 0)) return;
	const ax = { ...AX_REST }, b = newBus(c, p.master, ax), t = c.currentTime + 0.03, pl = Math.max(0, Math.min(100, perc)) / 50;
	STATES.thinking.onset(p.V, b, t, trimK('thinking')); drums(p.V, ax, ACCENT.thinking, b._perc, t, 1, pl);
	pulse(p.V, ax, 'tool', b, t + 0.55, 0, trimK('tool'), {}, 1.5, 1, pl);
	p.bus = b; const mine = b; setTimeout(() => { if (p.bus === mine) { cutBus(c, mine, 0.05); p.bus = null; } }, 2600); // let its tail ring, then free its nodes
}
// render every state offline (test/voice-think-vad.mjs): each state's cue then a few loop pulses, with the axes busy (twinkles, floor, chorus)
function renderAll(oc, dest, { scale = 1, from = 0, gap = 6, axes = { cpu: 1, ram: 1, prog: 0.7, subs: 2, soft: 0.35 }, only = null, parts = { loop: 1, sparkles: 1, accent: 1, sub: 1 } } = {}) {
	const V = kit(oc), ax = { ...AX_REST, ...axes }, master = oc.createGain(); master.gain.value = gainOf(40) * scale; master.connect(dest); // scale 1 = volume 40
	(only || Object.keys(STATES)).forEach((id, i) => {
		const b = newBus(oc, master, ax), t = from + i * gap, v = STATES[id];
		v.onset(V, b, t, trimK(id)); drums(V, ax, ACCENT[id], b._perc, t, 1, 1);
		if (v.every) for (let n = 0, tt = t + Math.min(v.every, 2); tt < t + gap - 0.8 && n < 3; n++, tt += Math.min(v.every, 2)) pulse(V, ax, id, b, tt, n, trimK(id), {}, Math.min(v.every, 2), 1, 1);
		if (id === 'thinking') { // the thinking sound at its busiest: loop pulses with tom + shaker + all optional ticks, word sparkles at 7 a second, a sentence accent and a subagent sparkle
			if (parts.loop) { const span = 2; for (let tt = t + span; tt < t + gap - 0.8 && tt < t + 5; tt += span) for (const [sl, kind] of I_PATS[2]) if ((!parts.notom || kind !== 'tom') && Math.random() < 0.85) thinkHit(V, ax, b, kind, tt + sl * span / 8 + (Math.random() - 0.5) * 0.024, 1.17 * (0.85 + 0.3 * Math.random()), 1); } // as in play: hits drop out, humanised
			if (parts.sparkles) for (let tt = t + 0.6, i = 0; tt < t + gap - 0.6; tt += (1 / 7) * (0.6 + 0.8 * Math.random()), i++) if (Math.random() < 0.8) sparkle(V, b, tt, I_TOP[(i * 3) % 10], 0.0095, 0.45); // up to 7 a second but irregular (words, not a metronome: an even 7 Hz is syllable-rate)
			if (parts.accent) { sparkle(V, b, t + 3, 'C7', 0.02, 0.38); thinkHit(V, ax, b, 'tom', t + 3.01, 1.3 * 1.25, 1); }
			if (parts.sub) for (let tt = t + 1, i = 0; tt < t + gap - 0.6; tt += 0.4, i++) sparkle(V, b, tt, I_TOP[3 + (i % 7)], 0.0095 * 0.45, 0.5);
		}
	});
	return from + Object.keys(STATES).length * gap;
}
window.ActivityCues = { create, renderAll, preview, defaultVolume: DEFAULT_VOL, states: Object.keys(STATES) };
})();
