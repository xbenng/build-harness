/* Screen readers (design guide §12, 2026-12-23): what arrives in the open chat that a sighted reader would notice is said through one hidden
   polite region (#sr-say in index.html): a finished reply with its first sentence, a question or approval card. Loaded by core.js announce()
   the first time something is said, so the page's boot carries none of it. say(x): x is the words, or { reply } for a finished turn
   ("Claude replied: <first sentence>", "Claude finished." when it said nothing). The region is emptied first, so the same words twice are
   said twice; what arrives within 60 ms is said together, none lost. Pure but for #sr-say: nothing at load (test/sr-announce.test.mjs). */
const Q = { list: [], t: null };
export function say(x) {
	const text = typeof x === 'string' ? x : x?.reply ? `Claude replied: ${firstSentence(x.reply)}` : x ? 'Claude finished.' : '';
	const r = text && globalThis.document?.getElementById('sr-say'); if (!r) return;
	Q.list.push(text); if (Q.t) return;
	r.textContent = ''; Q.t = setTimeout(() => { Q.t = null; r.textContent = Q.list.join(' '); Q.list = []; }, 60);
}
/* firstSentence(md): a reply's opening words as plain text (code, link targets and Markdown marks dropped), 160 characters at most; only the
   first 1500 characters are read, so a huge one-line reply costs nothing */
export function firstSentence(src) {
	const s = String(src ?? '').slice(0, 1500).replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`([^`\n]*)`/g, '$1').replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/<\/?[A-Za-z][^>\n]*>/g, ' ')
		.replace(/^[ \t]*(?:(?:#{1,6}|[-*+]|\d+[.)]|>)[ \t]+|\|[ \t]*)/gm, '').replace(/(\*\*|__|~~|\*)(\S(?:.*?\S)?)\1/g, '$2').replace(/\s+/g, ' ').trim();
	const one = /^.*?[.!?](?=\s|$)/.exec(s)?.[0] || s;
	return one.length > 160 ? `${one.slice(0, 157).trimEnd()}…` : one;
}
