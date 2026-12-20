/* Times in chat notes, in the viewer's time zone (2026-12-19). The server formats a note's text in ITS zone ("Usage limit reached for the
   5-hour window, resets 4:30 AM" on a host in UTC, for David in Los Angeles at 8:30 PM; his workaround was TZ=America/Los_Angeles in .env).
   The text stays as it is for everything that reads it without a page (voice, notifications, get_reply), and the event carries
   times: [{ ms, style, s }], where s is exactly the piece of text the server wrote for ms; the page (js/core.js localTimes) swaps each s
   for ms formatted the same way in its own zone. Styles (the server's three ways of writing a reset time, kept as they were):
   - near: the clock time when it is today, else "Sat, Dec 19, 4:30 AM"
   - wday: "Sat 4:30 AM"
   - full: "Sat, Dec 19, 4:30 AM" (en-US, as Spares' messages always were) */
export function fmtAt(ms, style = 'near', { now = Date.now(), timeZone } = {}) {
	const d = new Date(ms), tz = timeZone ? { timeZone } : {};
	if (style === 'wday') return d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit', ...tz });
	if (style === 'full') return d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...tz });
	const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...tz });
	const day = (x) => new Date(x).toLocaleDateString('en-CA', tz);
	return day(ms) === day(now) ? t : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...tz })}, ${t}`;
}

// a note event with the times found in its text: list = [[ms, style], ...] (falsy ms skipped); -> { t: 'note', text, times? , ...extra }
export function noteWithTimes(text, list = [], extra = {}) {
	const times = [];
	for (const [ms, style] of list) {
		if (!(ms > 0)) continue;
		const s = fmtAt(ms, style);
		if (text.includes(s) && !times.some((x) => x.s === s)) times.push({ ms, style, s });
	}
	times.sort((a, b) => b.s.length - a.s.length); // longest first: a clock time can sit inside a longer date-and-time
	return { t: 'note', text, ...extra, ...(times.length ? { times } : {}) };
}
