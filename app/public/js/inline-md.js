/* A chat's row in the sidebar: bold and italic in the title (inlineMd, DOM nodes made with core.js's h, never HTML) and the preview
   line as plain text (plainLine). No imports: the server reads LINK and TAG from here (lib/transcripts.mjs). */
// a marker counts only at a word edge with no space inside it, and not next to / . \ : snake_case, *.js globs, paths like
// my_dir/__init__.py and "2 * 3" stay as written; in plainLine nothing inside `code` is a marker
const INLINE_MD = /(^|[^\w*/.\\])(\*{1,3}|_{1,3})(?=\S)([\s\S]*?\S)\2(?![\w*/\\]|\.\w)/;
const MARKS = new RegExp(INLINE_MD.source, 'g');
const CODE = /(`+)([^`]+)\1(?!`)/g, HELD = /\uE000(\d+)\uE001/g;
// [label](target), ![alt](target): a target in <…>, or one with spaces or one level of (…) in it; never right after a word, so
// list[0](x) stays. The last form is a target the length cut off (stored before cutLine), which has no space unless it is in <…>.
export const LINK = /(?<![A-Za-z0-9])!?\[((?:[^[\]]|\[[^[\]]*\])*)\](?:\((?:<[^<>]*>[^()]*|(?:[^()]|\([^()]*\))*)\)|\((?:<[^<>]*|[^()\s]*)$)/g;

// by name and lowercase, so <dir> and Box<S> stay; the group: tags that leave no space
export const TAG = /<!--.*?(?:-->|$)|<\/?(?:(a|b|i|u|s|em|strong|code|kbd|sub|sup|span|mark|del|ins|small)|br|hr|p|div|details|summary|[uo]l|li|table|t[rdh]|thead|tbody|h[1-6]|img|pre|blockquote)(?=[\s/>])[^<>]*>/g;

const labels = (s) => s.replace(LINK, (all, label) => label.trim() || (all[0] === '!' ? 'image' : 'link'));
function unmark(s) { return s.replace(MARKS, (all, before, mark, inner) => before + unmark(inner)); }

export function plainLine(text) {
	const held = [], s = String(text ?? '').replace(CODE, (all, ticks, inner) => `\uE000${held.push(inner) - 1}\uE001`);
	return unmark(labels(s.replace(TAG, (all, tight) => (tight ? '' : ' ')).trim())).replace(/~~(?=\S)([^~]*[^~\s])~~/g, '$1').replace(/`/g, '').replace(HELD, (all, i) => held[i] ?? all);
}
export function inlineMd(text, h) {
	const out = []; let rest = String(text ?? '');
	for (let m; (m = INLINE_MD.exec(rest));) {
		const at = m.index + m[1].length, n = m[2].length, inner = inlineMd(m[3], h);
		if (at) out.push(rest.slice(0, at));
		out.push(n === 3 ? h('strong', null, h('em', null, inner)) : h(n === 2 ? 'strong' : 'em', null, inner));
		rest = rest.slice(m.index + m[0].length);
	}
	if (rest) out.push(rest);
	return out;
}
