// Address lists (moved out of server.mjs unchanged, 2026-12-15, so the remote listener's REMOTE_ALLOW uses the same check as ALLOW_IPS
// and DIRECT_ALLOW). An entry is an exact address (IPv4, or an IPv6 literal compared as written) or an IPv4 CIDR range (192.168.1.0/24,
// /0 to /32 in digits); IPv4-mapped IPv6 (::ffff:1.2.3.4) counts as IPv4.
// A malformed entry matches no one (public issue #113, 2026-12-23): before, an empty prefix ('192.0.2.0/') read as /0 (everyone), /33
// wrapped to /1, and an octet over 255 spilled into the next. server.mjs logs every bad entry once at boot (listWarnings) and keeps
// starting: a packaged copy that will not come back after an update is worse for its owner than one that says what it ignores, and
// ignoring an allow entry only ever lets fewer in. The entry stays in its list, so a REMOTE_ALLOW of nothing but typos admits nobody
// rather than reading as "no narrowing".
import { isIPv6 } from 'node:net';
export const ip4 = (s) => {
	const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(s); if (!m) return null;
	const o = m.slice(1).map(Number); return o.every((x) => x <= 255) ? ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0 : null;
};
const prefix = (bits) => (/^\d{1,2}$/.test(bits) && +bits <= 32 ? +bits : null);
export function allowed(addr, list) {
	const a = ip4(addr);
	return list.some((e) => {
		if (!e.includes('/')) return e === addr || (a !== null && ip4(e) === a);
		const [net, bits, extra] = e.split('/'); const n = ip4(net), b = prefix(bits); if (a === null || n === null || b === null || extra !== undefined) return false;
		const mask = b === 0 ? 0 : (~0 << (32 - b)) >>> 0;
		return ((a & mask) >>> 0) === ((n & mask) >>> 0);
	});
}
// why an entry is not one allowed() understands ('' = fine)
export function entryProblem(e) {
	if (typeof e !== 'string' || !e) return 'empty';
	if (/\s/.test(e)) return 'has a space in it';
	if (!e.includes('/')) return ip4(e) !== null || isIPv6(e) ? '' : 'is not an IPv4 or IPv6 address';
	const [net, bits, extra] = e.split('/');
	if (extra !== undefined) return 'has more than one /';
	if (ip4(net) === null) return isIPv6(net) ? 'is an IPv6 range, which is not supported (list the exact address, or use the IPv4 range)' : 'is not an IPv4 address before the /';
	return prefix(bits) === null ? 'needs a prefix length from /0 to /32 in digits' : '';
}
// one boot-log line per bad entry: { ALLOW_IPS: [...], DIRECT_ALLOW: [...] } → strings
export const listWarnings = (lists) => Object.entries(lists).flatMap(([name, list]) => (list || []).map((e) => [e, entryProblem(e)]).filter(([, p]) => p)
	.map(([e, p]) => `[allow-list] ${name} entry "${e}" ${p}: it is ignored (it matches no address). Fix it in the settings and restart.`));
export const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
