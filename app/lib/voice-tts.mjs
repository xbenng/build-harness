// Speaking one sentence (moved out of lib/voice.mjs, 2026-12-05). Two ways:
//   - whole: voice-svc POST /tts → one mp3 per sentence, one audio event (as before; every listener that did not ask for streaming).
//   - streamed (Ben, 2026-12-05: "lets do the tts streaming first"): voice-svc POST /tts/stream sends raw 16-bit PCM as Pocket makes
//     it (first bytes ~75-90 ms instead of 0.5-1.1 s for the whole sentence). It is cut into pieces (FIRST_MS, then PART_MS) and each goes
//     out as its own audio event { n, part, pcm: <sample rate>, data: base64 PCM } as soon as it exists; the page plays the parts of a
//     sentence back to back. Only for a listener that asked (?stream=1) and only when nothing else is waiting to be sent (the first
//     sentence of a reply, or one after a quiet spell), where the wait is audible; later sentences are made ahead anyway.
//     A stream that fails before its first piece falls back to the whole sentence; a cut (epoch change) aborts it.
//   - paced (2026-12-18, a Windows PC's Docker install: "tts hitches on first sentence, then catches up on second sentence and is
//     seamless"): on a smaller CPU Pocket makes speech at only 1-3x real time, and the next sentences, synthesized alongside the
//     streamed one, took half of it: measured on 4 cores, 2.8x alone fell to 0.9x with one more sentence beside it, so the 200 ms
//     head start ran dry and the sentence stuttered (sentence two, made whole meanwhile, played smoothly). Two fixes, both off for a
//     Chatterbox voice (its own scheduler paces a reply's sentences on the GPU):
//       1. sentences are made one at a time, in order (speakOne `solo`), so a stream has the CPU to itself; a later sentence streams
//          too unless the service proved fast (FAST_PACE), so a slow host plays one continuous stream instead of waiting for files;
//       2. the first piece waits until enough audio is in hand that the rest, arriving at the pace measured so far (with MARGIN),
//          can never run dry: leadMs(). On a host faster than MARGIN x real time (the maker's own server: 3-7x) it adds nothing; on a slower one the
//          wait grows towards the whole sentence (late but smooth, as the whole mp3 is). The sentence's length is estimated from
//          its text (estimateMs; Pocket measured 45-52 ms a character plus a fixed tail, rounded up so the wait errs long).
export const FIRST_MS = 200, PART_MS = 300;
export const MARGIN = 1.3, PROBE_MS = 150, PROBE_DT = 25, BASE_MS = 500, MS_PER_CHAR = 55, CUSHION_MS = 300;
export const estimateMs = (text, speed = 1) => (BASE_MS + MS_PER_CHAR * String(text || '').length) / Math.max(Number(speed) || 1, 0.5);
// audio (ms) to have in hand before playback starts, for a sentence of estMs arriving at `pace` x real time: B >= T (1 - p), plus
// CUSHION_MS below 2 MARGIN: the pace is measured on the first 2-3 chunks only, and a busy small CPU makes them unevenly (on a
// 2-core copy, 85 ms of silence right after the first piece without it)
export const leadMs = (estMs, pace) => { const p = pace / MARGIN; return (p >= 1 ? 0 : estMs * (1 - p)) + (p < 2 ? CUSHION_MS : 0); };

const down = () => Object.assign(new Error('The speech service is not running (voice-svc).'), { status: 503 }); // 503 like stt()

export async function ttsMp3(svc, { text, voice, speed, knobs }, tr) {
	let r; try { r = await fetch(`${svc}/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 1900), voice: voice || undefined, speed, format: 'mp3', ...(knobs && { knobs }) }), signal: AbortSignal.timeout(60_000) }); } catch { throw down(); }
	if (!r.ok) throw Object.assign(new Error(`The speech service could not speak that (${r.status}).`), { status: 502 });
	if (tr) tr.head = Date.now();
	const out = Buffer.from(await r.arrayBuffer());
	if (tr) tr.done = Date.now();
	return out;
}

// stats (an option, or null): given, .pace is set to the measured pace (x real time) of a stream that completed.
// onPiece(pcm Buffer, sampleRate, index) → false to stop (the fetch is aborted, voice-svc stops at its next chunk). Resolves with the
// number of pieces; throws when voice-svc cannot stream (down, old version: 404) before any piece.
// alive(): checked on every network chunk, so a cut stops the stream within tens of ms, not at the next piece (review).
// estMs: the sentence's estimated length; given, the first piece waits for leadMs() (pace measured from the first network chunk on,
// over at least PROBE_MS of audio). 0 = no pacing (the first piece goes at firstMs). ahead(): ms of audio still queued at the page before
// this sentence (a later sentence of a reply); what arrives while that plays counts towards the lead.
let noStreamUntil = 0; // an old voice-svc without /tts/stream (404): not asked again for 10 min (review)
export async function ttsPieces(svc, { text, voice, speed, knobs }, onPiece, { firstMs = FIRST_MS, partMs = PART_MS, alive = () => true, estMs = 0, stats = null, ahead = () => 0 } = {}) {
	if (Date.now() < noStreamUntil) throw Object.assign(new Error('The speech service cannot stream.'), { status: 502 });
	const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60_000);
	try {
		let r; try { r = await fetch(`${svc}/tts/stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 1900), voice: voice || undefined, speed, ...(knobs && { knobs }) }), signal: ctl.signal }); } catch { throw down(); }
		if (r.status === 404) noStreamUntil = Date.now() + 600_000;
		if (!r.ok || !r.body) throw Object.assign(new Error(`The speech service could not stream that (${r.status}).`), { status: 502 });
		const rate = Number(r.headers.get('x-sample-rate')) || 24000, bytes = (ms) => Math.round((rate * ms) / 1000) * 2;
		let held = Buffer.alloc(0), i = 0, stopped = false; // stopped: we ended it on purpose (a cut), not a failure
		const stop = () => { stopped = true; ctl.abort(); };
		const emit = (b) => { if (onPiece(b, rate, i++) === false) { stop(); return false; } return true; };
		const drain = () => { // every whole piece held; false = told to stop
			for (let need = bytes(i ? partMs : firstMs); held.length >= need; need = bytes(i ? partMs : firstMs)) {
				const piece = held.subarray(0, need); held = held.subarray(need);
				if (!emit(piece)) return false;
			}
			return true;
		};
		const ms = (n) => (n / 2 / rate) * 1000;
		let got = 0, t1 = 0, got1 = 0; // bytes so far; when the first network chunk came and how much it held
		const paced = () => { // may the first piece go? (pacing, see the top of this file)
			const extra = ms(got - got1);
			const dt = performance.now() - t1;
			if (extra < PROBE_MS || dt < PROBE_DT) return false; // too little to measure a pace yet (chunks that came together say nothing; review)
			const pace = extra / dt;
			return ms(got) + Math.max(0, ahead()) * Math.min(pace / MARGIN, 1) >= leadMs(estMs, pace);
		};
		try {
			for await (const chunk of r.body) {
				if (!alive()) { stop(); return i; }
				held = held.length ? Buffer.concat([held, chunk]) : Buffer.from(chunk);
				got += chunk.length; if (!t1) { t1 = performance.now(); got1 = got; }
				if (!i && estMs > 0 && !paced()) continue;
				if (!drain()) return i;
			}
		} catch {
			if (stopped || i) return i; // stopped on purpose, or cut off midway: what was sent stands
			if (drain()) { const r = held.length & ~1; if (r) emit(held.subarray(0, r)); } // cut off while the first piece was held: what came is spoken, not made again (review)
			if (!i && !stopped) throw down(); // a byte or so: nothing to speak, the caller makes it whole
			return i;
		}
		if (!drain()) return i; // a first piece still held for pacing goes now, the stream is complete
		const all = ms(got - got1), dt = performance.now() - t1;
		if (stats && all >= PROBE_MS && dt > 0) stats.pace = all / dt; // the service's pace on this sentence (speakOne's choice for the next)
		const rest = held.length & ~1; if (rest) emit(held.subarray(0, rest));
		if (!i) throw Object.assign(new Error('The speech service sent no audio.'), { status: 502 }); // e.g. Pocket failed before its first chunk: the caller falls back to the whole mp3 (review)
		return i;
	} finally { clearTimeout(t); }
}

// One sentence of listen()'s say(): synthesized now (gate: a few at a time) and sent strictly in order after the ones before it
// (sp.chain). Returns the new chain. `pieces` (or null): (alive, onPiece, stats, ahead) => ttsPieces(...) for a streaming listener.
// solo (paced engines on a streaming listener, see the top of this file): one sentence at a time, each made only once the one before is made and sent, so it
// has the speech service to itself. The first of a reply streams; a later one streams too unless the stream measured the service
// fast enough (sp.pace >= FAST_PACE) that the whole sentence is ready before the one before has played (a long one after a short
// one streams). Without solo (a Chatterbox voice): the first streams, the rest are made a few at a time alongside it, as before.
export const FAST_PACE = 3;
export function speakOne({ sp, e, n, text, force, tr, send, gate, mp3, pieces, solo = false, speed = 1 }) {
	const extra = { ...(force && { force: true }), ...(tr && { trace: tr }) }, live = () => e === sp.epoch;
	const idle = !sp.pending; sp.pending = (sp.pending || 0) + 1;
	const done = () => { sp.pending--; };
	const fail = (err) => { if (live()) send({ t: 'note', text: err.message, bad: true }); return null; };
	// when the page will have played what was sent (its clock as build sees it; a cut starts it again): ahead() for paced streams
	const queue = (ms, first) => {
		if (sp.playEpoch !== e) { sp.playEpoch = e; sp.playEnd = 0; }
		sp.playEnd = Math.max(Date.now() + 30, (sp.playEnd || 0) + (first ? 100 : 0)) + ms;
	};
	const ahead = () => (sp.playEpoch === e ? (sp.playEnd || 0) - Date.now() : 0);
	const whole = (buf) => { if (buf && live()) { if (tr) tr.send = Date.now(); queue(estimateMs(text, speed) * 0.6, true); send({ t: 'audio', epoch: e, n, text, data: buf.toString('base64'), ...extra }); } }; // an mp3's length is not known here: a low guess
	const stream = async () => {
		if (tr) tr.gate = Date.now();
		if (!live()) return;
		let sent = 0; const stats = {};
		try {
			await pieces(live, (pcm, rate, part) => {
				if (!live()) return false;
				if (tr && !part) tr.send = Date.now();
				queue((pcm.length / 2 / rate) * 1000, !part);
				send({ t: 'audio', epoch: e, n, ...(part ? {} : { text }), data: pcm.toString('base64'), pcm: rate, part, ...extra }); sent++;
				return true;
			}, stats, ahead);
		} catch { if (!sent && live()) whole(await mp3().catch(fail)); } // not after a cut (review)
		if (stats.pace) sp.pace = stats.pace;
	};
	if (solo) {
		const est = estimateMs(text, speed), before = idle ? 0 : sp.lastEst || 0; sp.lastEst = est;
		if (idle) sp.pace = undefined; // a new reply measures again (its first sentence streams)
		return sp.chain.then(() => gate(async () => {
			const fast = sp.pace >= FAST_PACE && (est / sp.pace) * MARGIN < 0.8 * before;
			if (pieces && (idle || !fast)) return stream();
			if (tr) tr.gate = Date.now();
			if (live()) whole(await mp3().catch(fail));
		})).finally(done);
	}
	if (pieces && idle) return sp.chain.then(() => gate(stream)).finally(done);
	const made = gate(() => { if (tr) tr.gate = Date.now(); return live() ? mp3() : null; }).then((b) => b, fail);
	return sp.chain.then(async () => whole(await made)).finally(done);
}
