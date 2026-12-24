// Usage: node app/test/safari-composer-scroll.mjs <base as Safari sees it> <instance base from here> <scratch dir> <mac|ios>
// The message box's scrollbars in REAL Safari (Ben, 2026-12-07: desktop Safari drew a horizontal and a vertical scrollbar on an EMPTY
// busy box). Chromium (composer-scroll-stub.mjs) does not draw Safari's stray bars, so this runs the throwaway instance's page in Safari
// on the Mac through safaridriver: mac = desktop Safari, ios = Mobile Safari in the iOS Simulator (setup as in
// ios-sim-convo-start.mjs; desktop needs `sudo safaridriver --enable` once and safaridriver -p 4444 running). It measures the box empty
// with the busy placeholder, short, three lines, past the cap and emptied, once with the old rule (overflow:auto forced, what master
// had) and once as shipped, in both themes and at page zoom 100/110/125% (CSS zoom on <html>, standing in for Safari's ⌘+). Found
// 2026-12-07: at 110% and 125% the old rule's EMPTY box overflowed 1 px both ways (scroll 487x40 in a 486x39 box), which is what Safari
// drew as two scrollbars; at 100% it did not. (safaridriver screenshots of desktop Safari came out black, so this measures, no pictures.)
const [sBase, base, scratch, plat = 'mac'] = process.argv.slice(2);
const WD = 'http://127.0.0.1:4444';
const wd = async (m, p, body) => { const r = await fetch(WD + p, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value?.error) throw new Error(`${p}: ${j.value.error} ${j.value.message}`); return j.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (m, p, body) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: sBase }, body: body && JSON.stringify(body) }).then((r) => r.json());
const caps = plat === 'ios' ? { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } : { browserName: 'safari' };
const sid = (await wd('POST', '/session', { capabilities: { alwaysMatch: caps } })).sessionId;
const S = `/session/${sid}`;
const js = (script, args = []) => wd('POST', `${S}/execute/sync`, { script, args });
const PROBE = `
	const [text, old, theme, zoom] = arguments, t = document.getElementById('input'); document.documentElement.dataset.theme = theme; document.documentElement.style.zoom = zoom;
	let st = document.getElementById('old-rule'); if (old && !st) { st = document.createElement('style'); st.id = 'old-rule'; st.textContent = '#input{overflow:auto!important}'; document.head.append(st); } if (!old && st) st.remove();
	t.placeholder = 'Add a message'; t.value = text; t.dispatchEvent(new Event('input')); t.placeholder = 'Add a message';
	const cs = getComputedStyle(t);
	return { ox: cs.overflowX, oy: cs.overflowY, h: Math.round(t.getBoundingClientRect().height * 10) / 10, sh: t.scrollHeight, ch: t.clientHeight, sw: t.scrollWidth, cw: t.clientWidth, ow: t.offsetWidth, oh: t.offsetHeight };`;
const CASES = [['empty', ''], ['short', 'one short line'], ['three lines', 'line one\nline two\nline three'], ['past the cap', Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a long draft`).join('\n')], ['emptied', '']];
let bad = 0, repro = 0;
try {
	const { id } = await api('POST', '/api/sessions', { cwd: scratch });
	await wd('POST', `${S}/url`, { url: `${sBase}/#/s/${id}` });
	for (let i = 0; i < 100 && !(await js("const t = document.getElementById('input'); return Boolean(t && t.offsetHeight && !t.disabled);")); i++) await sleep(100);
	await sleep(800);
	for (const theme of ['obsidian', 'classic']) for (const zoom of [1, 1.1, 1.25]) for (const old of [true, false]) {
		console.log(`\n# ${plat === 'ios' ? 'Mobile Safari (simulator)' : 'desktop Safari'}, ${theme}, zoom ${Math.round(zoom * 100)}%, ${old ? 'old rule (overflow:auto, as on master)' : 'as shipped'}`);
		for (const [label, text] of CASES) {
			const m = await js(PROBE, [text, old, theme, zoom]); await sleep(100);
			// a scrollbar can show when an axis is scrollable (auto) and has something to scroll, or its bar takes room (offset > client)
			const barY = m.oy !== 'hidden' && (m.sh > m.ch || m.ow - m.cw > 2 && m.ox !== 'hidden'), barX = m.ox !== 'hidden' && (m.sw > m.cw || m.oh - m.ch > 2);
			const want = label === 'past the cap' ? barY && !barX && m.oy === 'auto' : !barY && !barX;
			if (!old && !want) bad++; if (old && !want) repro++;
			console.log(`${old ? '     ' : want ? 'ok   ' : 'FAIL '} ${label.padEnd(13)} overflow ${m.ox}/${m.oy}  scroll ${m.sw}x${m.sh}  client ${m.cw}x${m.ch}  offset ${m.ow}x${m.oh}${barX ? '  [h-bar possible]' : ''}${barY ? '  [v-bar possible]' : ''}`);
		}
	}
} finally { await wd('DELETE', S).catch(() => {}); }
console.log(`\nold rule: ${repro} case(s) with a stray scrollbar possible`);
console.log(bad ? `${bad} FAILED` : 'all passed');
process.exitCode = bad ? 1 : 0;
