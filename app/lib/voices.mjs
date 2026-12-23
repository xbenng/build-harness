/* Known voices for meeting mode (Ben, 2026-11-19: "can meeting transcripts identify speakers by name instead of Speaker 1 and
   Speaker 2?"; he chose live meeting mode first, no calendar). When he names a speaker in a meeting, that speaker's average voice
   fingerprint (TitaNet-small, from meeting-svc) is kept here under the name, one profile per meeting it was named in. In later
   meetings an unnamed speaker whose average is close to a known voice is shown under that name: plainly when the match is sure,
   with a "?" when it is only likely (lib/meeting.mjs identify()).

   Only names he gives or confirms are learned, never a match the program made by itself, so one wrong match can't feed on
   itself. Kept on this machine only (DATA_DIR/voices.json), and only for people he chose to name; forget() drops a person,
   and a meeting that named them before the forget does not teach the voice back.

   Duplicates (Ben, 2026-11-19: "consolidating voices", he chose "spot duplicates"): two known people whose voices are alike
   (dups(): the closest pair of their profiles >= DUP) are offered in the panel's Known voices as "maybe the same person", unless
   both were named in one meeting (two different speakers there) or he said they are different (`distinct`). Merging keeps one
   name: the other's profiles move over and its name becomes an alias, so a meeting that still says "Ana Lee" teaches "Ana".

   File: { people: { <lowercased name>: { name, profiles: [{ meeting, v: [192 numbers], secs, at }] } }, forgot: { <key>: ms },
           alias: { <merged-away key>: <kept key> }, distinct: [[keyA, keyB] sorted] } */
import { writeFileSync, renameSync } from 'node:fs';
import { loadStateSync } from './store.mjs';

/* A name is shown only when three things hold (identify() in lib/meeting.mjs): the voice is close to that person's
   (cosine >= T), clearly closer than to any other known person (by GAP), and that person's voice is clearly closer to this
   speaker than to anyone else in this meeting (by ROOM). The last two matter on a narrow channel (a phone line, a muddy room):
   there every voice drifts towards every other, and a stranger can score 0.7 against a known voice, but rarely stands out.
   Calibrated 2026-11-19 on LibriSpeech test-clean (29 readers, profile from one session, 15 s probes from another, libraries of
   2 and 8, two others in the meeting; workspace/tools/meeting-transcribe/calibrate_voices.py and README "Known voices"):
   clean: sure 92 % / likely 97 % found, 0 strangers named; everyone on one phone-band + echo + noise channel: strangers named
   sure at most 2.8 %, likely 4.8 %; a phone-band probe against a clean profile is mostly not found (falls back to Speaker N). */
export const VOICE = {
	SURE: Number(process.env.MEETING_VOICE_SURE || 0.65), SURE_GAP: 0.25, SURE_ROOM: 0.2,       // shown as the name
	LIKELY: Number(process.env.MEETING_VOICE_LIKELY || 0.55), LIKELY_GAP: 0.2, LIKELY_ROOM: 0.15, // shown as "Name?"
	MATCH_S: 8,       // seconds of speech (utterances of 1.5 s and up) a speaker needs before it is compared with known voices
	LEARN_S: 8,       // seconds a named speaker needs before its voice is kept
	PROFILES: 6,      // newest profiles kept per person (different meetings, rooms and microphones)
	// two known people this alike may be one person. Profile vs profile from other sessions, LibriSpeech test-clean
	// (tools/meeting-transcribe/README.md "Duplicates"): same person flagged 79-86 % clean, 93-100 % on a shared channel;
	// different people never on clean or echo, 0-0.25 % on a shared phone band, 2-4 % with band + echo + noise.
	DUP: Number(process.env.MEETING_VOICE_DUP || 0.7),
};

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
export const keyOf = (name) => String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();

export class Voices {
	constructor(file) {
		this.file = file;
		this.ver = 0; // bumped on every save: caches of anything built from the library (the meeting glossary's speech prompt) compare it
		this.d = { people: {}, forgot: {}, alias: {}, distinct: [] };
		const r = loadStateSync(file, () => ({})), j = r.data; this.readOnly = !r.writable; // unreadable: left as it is, never saved over this run (lib/store.mjs)
		this.d = { people: j.people || {}, forgot: j.forgot || {}, alias: j.alias || {}, distinct: j.distinct || [] };
	}
	// the person a name stands for now (a merged-away name leads to the one kept)
	canon(key) { const seen = new Set(); while (this.d.alias[key] && !seen.has(key)) { seen.add(key); key = this.d.alias[key]; } return key; }
	save() { this.ver++; if (this.readOnly) return; const tmp = `${this.file}.tmp`; writeFileSync(tmp, JSON.stringify(this.d)); renameSync(tmp, this.file); }
	get size() { return Object.keys(this.d.people).length; }
	list() {
		return Object.values(this.d.people).map((p) => ({ name: p.name, meetings: p.profiles.length, secs: Math.round(p.profiles.reduce((s, x) => s + x.secs, 0)), at: Math.max(...p.profiles.map((x) => x.at)) }))
			.sort((a, b) => a.name.localeCompare(b.name));
	}
	// how close a fingerprint is to one person: the closest of their profiles
	scoreOf(key, v) { let best = -2; for (const x of this.d.people[key]?.profiles || []) best = Math.max(best, dot(v, x.v)); return best; }
	// best known people for one average fingerprint: [{key, name, score}], best first (score: the closest of their profiles)
	match(v) {
		const out = [];
		for (const [key, p] of Object.entries(this.d.people)) {
			let best = -2;
			for (const x of p.profiles) best = Math.max(best, dot(v, x.v));
			out.push({ key, name: p.name, score: best });
		}
		return out.sort((a, b) => b.score - a.score);
	}
	/* What one meeting has taught: `named` = { <key>: { name, v, secs, namedAt } } for every speaker it has a name for now. Each is
	   kept as that meeting's profile of the person (replacing an older one from the same meeting); a person this meeting had
	   taught before but no longer names loses that meeting's profile (renamed, or the name taken away). Returns whether
	   anything changed. */
	sync(meeting, given) {
		let changed = false;
		// names merged away count as the person kept; two names for one person in one meeting: the one with more speech
		const named = {};
		for (const [k, x] of Object.entries(given)) {
			const c = this.canon(k);
			if (!named[c] || x.secs > named[c].secs || (x.secs === named[c].secs && c === k)) named[c] = { ...x, alias: c !== k };
		}
		for (const [key, p] of Object.entries(this.d.people)) {
			if (named[key]) continue;
			const n = p.profiles.length;
			p.profiles = p.profiles.filter((x) => x.meeting !== meeting);
			if (p.profiles.length !== n) changed = true;
			if (!p.profiles.length) this.drop(key);
		}
		for (const [key, x] of Object.entries(named)) {
			if (!key) continue;
			if (x.secs < VOICE.LEARN_S || !x.v?.length) {
				// too little speech now (a regroup took some away): an older profile from this meeting may hold someone else
				const p = this.d.people[key];
				if (p?.profiles.some((y) => y.meeting === meeting)) {
					p.profiles = p.profiles.filter((y) => y.meeting !== meeting); changed = true;
					if (!p.profiles.length) this.drop(key);
				}
				continue;
			}
			if (this.d.forgot[key] && !(x.namedAt >= this.d.forgot[key])) continue; // named before he said forget
			const p = this.d.people[key] ||= { name: x.name, profiles: [] };
			if (!x.alias) p.name = x.name; // his spelling of the kept name; an alias never renames the person
			p.profiles = p.profiles.filter((y) => y.meeting !== meeting);
			p.profiles.push({ meeting, v: x.v.map((n) => Math.round(n * 1e5) / 1e5), secs: Math.round(x.secs * 10) / 10, at: Date.now() });
			p.profiles = p.profiles.slice(-VOICE.PROFILES);
			changed = true;
		}
		if (changed) this.save();
		return changed;
	}
	// a person no meeting teaches any more: gone, and so are the names merged into them (they would lead nowhere)
	drop(key) {
		delete this.d.people[key];
		for (const [a, b] of Object.entries(this.d.alias)) if (b === key) delete this.d.alias[a];
		this.d.distinct = this.d.distinct.filter((p) => !p.includes(key));
	}
	forget(name) {
		const key = this.canon(keyOf(name)), now = Date.now();
		const had = Boolean(this.d.people[key]);
		// every name this person went by counts as forgotten: a meeting that called them "Ana Lee" before the forget must not
		// teach the voice back under that name either. Named again afterwards, each starts afresh on its own.
		this.d.forgot[key] = now;
		for (const [a, b] of Object.entries(this.d.alias)) if (b === key) this.d.forgot[a] = now;
		this.drop(key);
		this.save();
		return had;
	}
	// pairs of known people who may be one person, most alike first: [{a: {key, name}, b: {key, name}, score}]
	dups() {
		const ps = Object.entries(this.d.people), out = [];
		const apart = new Set(this.d.distinct.map((p) => p.join('\n')));
		for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
			const [ka, a] = ps[i], [kb, b] = ps[j];
			if (apart.has([ka, kb].sort().join('\n'))) continue;
			const ma = new Set(a.profiles.map((x) => x.meeting));
			if (b.profiles.some((x) => ma.has(x.meeting))) continue; // both named in one meeting: two people
			let best = -2;
			for (const x of a.profiles) for (const y of b.profiles) best = Math.max(best, dot(x.v, y.v));
			if (best >= VOICE.DUP) out.push({ a: { key: ka, name: a.name }, b: { key: kb, name: b.name }, score: Math.round(best * 100) / 100 });
		}
		return out.sort((x, y) => y.score - x.score);
	}
	// one person under two names: `drop`'s voices move to `keep`, and `drop` becomes another name for `keep`
	merge(keepName, dropName) {
		const keep = this.canon(keyOf(keepName)), drop = this.canon(keyOf(dropName));
		const K = this.d.people[keep], D = this.d.people[drop];
		if (!K || !D || keep === drop) return false;
		K.profiles = [...K.profiles, ...D.profiles].sort((x, y) => x.at - y.at).slice(-VOICE.PROFILES);
		delete this.d.people[drop];
		this.d.alias[drop] = keep;
		for (const [a, b] of Object.entries(this.d.alias)) if (b === drop) this.d.alias[a] = keep;
		// "different from X" said about either name holds for the person kept
		const pairs = new Map();
		for (const p of this.d.distinct) {
			const q = p.map((k) => (k === drop ? keep : k)).sort();
			if (q[0] !== q[1]) pairs.set(q.join('\n'), q);
		}
		this.d.distinct = [...pairs.values()];
		this.save();
		return true;
	}
	// he says these two are different people: never offered as a duplicate again
	different(nameA, nameB) {
		const pair = [this.canon(keyOf(nameA)), this.canon(keyOf(nameB))].sort();
		if (pair[0] === pair[1] || !this.d.people[pair[0]] || !this.d.people[pair[1]]) return false;
		if (!this.d.distinct.some((p) => p[0] === pair[0] && p[1] === pair[1])) this.d.distinct.push(pair);
		this.save();
		return true;
	}
}
