// File names in text that build carries from one chat to another: a status update to the concierge, a reply, a message sent on. A path means
// something only in the chat that wrote it (its folder, its computer), so where the text crosses over, each file that exists is written
// out in full: `docs/audit.md` becomes /srv/app/docs/audit.md for a chat on the same computer, and <machine id>:/Users/me/app/docs/audit.md
// (`local:` for this server) for one elsewhere, the form the viewer opens from any chat. The receiving Claude passes it on as it stands and
// can tell the file is not on its own computer. (2026-12-21: a link the concierge repeated from a chat on a laptop opened nothing.)
// What does not exist where the sender wrote it, cannot be reached in time or is no path stays as it was written: only a file in the
// sender's folder (or an absolute path) counts, never a guess at a file of that name elsewhere (2026-12-23). A relative name that also
// names a file in the receiver's folder, on the same computer, stays as written too: it means something there, and the sender may have
// meant that one (the concierge asking a project chat to update `README.md`).
import { splitLine } from './files.mjs';

const MAX = 40, WAIT_MS = 4000;
const EXT = /\.(?:[A-Za-z][A-Za-z0-9]{0,7}|3mf)$/, HOSTED = /^[^/\\\s]{2,}:/, ABS = /^(?:[/~]|[A-Za-z]:[\\/])/;
// could `s` be a file or folder? A bare name or relative path needs an extension (`npm run/x`, `and/or` do not count)
export function pathLike(s) {
	if (!s || s.length > 1000 || /[\n\0<>|*?"]/.test(s) || HOSTED.test(s)) return false;
	const p = splitLine(s).p; return ABS.test(p) ? /[\\/].*\w/.test(p) && !/^\/[\w-]*$/.test(p) : EXT.test(p) && !/\s/.test(p) && !/^[\w-]+(?:\.[\w-]+)+\//.test(p.replace(/^\.{1,2}\//, './')); // not /help, not example.com/a.html
}
const LINKS_AS_CODE = /^(?:[A-Za-z0-9._@-]{2,}:(?:[/~]|[A-Za-z]:[\\/])|\/(?:home|mnt|tmp|Users)\/|~\/|[A-Za-z]:[\\/])[\w@+.\-/\\() ]*(?::\d+(?:-\d+)?)?$/; // what the page links inside backticks (public/js/viewer.js)
// `code` spans and [text](target) links outside fenced blocks: [{ at, len, path, put(ref) -> the text in its place }]
export function mentions(text) {
	const out = []; let fence = null, at = 0;
	for (const line of String(text).split('\n')) {
		const f = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (f) { if (!fence) fence = f; else if (f[0] === fence[0] && f.length >= fence.length) fence = null; }
		else if (!fence) for (const m of line.matchAll(/(?<!`)`([^`]+)`(?!`)|\]\((?:<([^<>]+)>|([^()\s]+))\)/g)) {
			const code = m[1] !== undefined, p = (m[1] ?? m[2] ?? m[3]).trim(); let q = p; if (!code) try { q = decodeURIComponent(p); } catch {}
			if (pathLike(q)) out.push({ at: at + m.index, len: m[0].length, path: q, put: (ref) => (!code ? `](<${ref}>)` : LINKS_AS_CODE.test(ref) ? `\`${ref}\`` : `[${p}](<${ref}>)`) });
		}
		at += line.length + 1;
	}
	return out;
}
// told to the receiving Claude once, inside the bracketed line of a message that has such a path (the page does not show those lines)
export const FAR = 'A path written <machine>:<path> is a file on that computer, not in your folder (local: is the server build runs on); when you name it, write it exactly so, and it is a link that opens.';
export const inHead = (text) => text.replace(/\]\n/, ` ${FAR}]\n`);

export class FileCarry {
	// ref(path, view) -> its absolute path on that chat's computer, or null; view(id) -> { cwd, machine } or null
	constructor({ ref, view, waitMs = WAIT_MS }) { this.ref = ref; this.view = view; this.waitMs = waitMs; }
	// texts of chat `from` as chat `to` should read them (to null: someone on this server) -> { texts, far: a path names another computer }
	async all(texts, from, to = null) {
		const as = { texts, far: false }, found = texts.map((t) => (typeof t === 'string' ? mentions(t) : [])), want = [...new Set(found.flat().map((x) => x.path))].slice(0, MAX);
		if (!want.length || !from || from === to) return as;
		const refs = new Map(); let timer;
		try {
			const work = (async () => {
				const src = await this.view(from), dst = to ? await this.view(to) : null; if (!src) return;
				const here = src.machine || 'local', far = here !== (dst?.machine || 'local');
				const look = (p, v) => Promise.resolve(this.ref(p, v)).catch(() => null);
				await Promise.all(want.map(async (p) => {
					const sp = splitLine(p), theirs = !far && dst?.cwd && !ABS.test(sp.p), [abs, own] = await Promise.all([look(sp.p, src), theirs ? look(sp.p, dst) : null]);
					if (abs && !own) refs.set(p, `${far ? `${here}:` : ''}${abs}${p.slice(sp.p.length)}`);
				}));
				as.far = far;
			})();
			await Promise.race([work, new Promise((r) => { timer = setTimeout(r, this.waitMs); timer.unref?.(); })]); // a slow machine must not hold a message up
		} catch (e) { console.error('[carry]', e.message); } finally { clearTimeout(timer); }
		const done = new Map(refs); // what came in time
		const out = texts.map((t, i) => { for (const m of found[i].toReversed()) if (done.has(m.path)) t = t.slice(0, m.at) + m.put(done.get(m.path)) + t.slice(m.at + m.len); return t; });
		return { texts: out, far: as.far && done.size > 0 };
	}
	// one text, its paths written out (what a tool returns)
	async text(t, from, to = null) { return (await this.all([t], from, to)).texts[0]; }
	// a message whose first line says which chat sent it (tools/build-mcp.mjs send, lib/askreply.mjs askText)
	async message(t, to) {
		const from = /^\[Message sent from another build chat ([0-9a-f-]{36}) via build tools[^\n]*\]\n/.exec(t)?.[1]; if (!from) return t;
		const r = await this.all([t], from, to); return r.far ? inHead(r.texts[0]) : r.texts[0];
	}
	// status rows ({ chat, answer, result, ask }): copies with their paths written out, `far` when one names another computer
	async rows(rows, to = null) {
		return Promise.all(rows.map(async (r) => { if (!r.chat) return r; const k = ['answer', 'result', 'ask'].filter((x) => typeof r[x] === 'string'), { texts, far } = await this.all(k.map((x) => r[x]), r.chat, to); return { ...r, ...Object.fromEntries(k.map((x, i) => [x, texts[i]])), ...(far ? { far: true } : {}) }; }));
	}
	// what a chat answered another (lib/askreply.mjs askState), once it is over
	async state(st, from, to) {
		if (!['replied', 'failed'].includes(st?.status)) return st;
		const k = ['final', 'narration', 'reply'].filter((x) => typeof st[x] === 'string'), { texts, far } = await this.all(k.map((x) => st[x]), from, to);
		return { ...st, ...Object.fromEntries(k.map((x, i) => [x, texts[i]])), ...(far ? { far: true } : {}) };
	}
}
