// Usage: node app/test/ios-sim-convo-start.mjs <base as the simulator sees it> <instance base from here> <scratch dir> [runs]
// The conversation button's tap-to-feedback time in real Mobile Safari: the iPhone Simulator on the Mac, driven by safaridriver
// (task board, 2026-12-05; e2e-convo-start.mjs is the Chromium version with the slow and refused microphone cases).
// Setup (once per boot of the simulator, on the Mac):
//   xcrun simctl spawn booted defaults write com.apple.mobilesafari RemoteAutomationEnabled -bool YES
//   sudo safaridriver --enable; nohup safaridriver -p 4444 &
// and from the maintainer's server (SIM_MAC = the Mac's ssh address) a tunnel that makes the throwaway instance the simulator's localhost (a secure context, so the microphone is allowed;
// start the instance with ORIGINS=http://localhost:3999):
//   ssh -N -R 3999:127.0.0.1:$PORT -L 4444:127.0.0.1:4444 $SIM_MAC &
// then: node app/test/ios-sim-convo-start.mjs http://localhost:3999 "$BASE" "$D/scratch"
// Prints btn / bar / listening times (ms from the tap) and the words the bar showed, for a first and a second start in the same page.
const [simBase, base, scratch, runs = '3'] = process.argv.slice(2);
const WD = 'http://127.0.0.1:4444';
const wd = async (m, path, body) => { const r = await fetch(WD + path, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value?.error) throw new Error(`${path}: ${j.value.error} ${j.value.message}`); return j.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: simBase }, body: body && JSON.stringify(body) }).then((r) => r.json()); // the instance only trusts the simulator's origin
// the same probe as e2e-convo-start.mjs (WATCH)
const WATCH = `
	const W = window.__w = { t0: 0, btn: 0, bar: 0, live: 0, texts: [] };
	const btn = document.getElementById('convo-btn'), box = document.getElementById('convo');
	const barText = () => {
		if (box.hidden || !box.offsetHeight) return '';
		const fr = box.querySelector('iframe'), d = fr && fr.contentDocument;
		const own = [...box.children].filter((e) => e !== fr && e.offsetHeight).map((e) => e.textContent.trim()).join(' ');
		const inner = d && fr.offsetHeight && getComputedStyle(fr).visibility !== 'hidden' ? ((d.getElementById('status') || {}).textContent || '').trim() : '';
		return (own || inner).replace(/\\s+/g, ' ');
	};
	const tick = () => {
		if (W.t0) {
			const t = Math.round(performance.now() - W.t0), s = barText();
			if (!W.btn && (btn.classList.contains('on') || btn.classList.contains('pending'))) W.btn = t;
			if (!W.bar && s) W.bar = t;
			if (!W.live && /^(Listening|Tap to resume audio)/.test(s)) W.live = t; // the second: on, but iOS wants a touch of the bar's own for sound (the click here is not a real tap)
			if (s !== ((W.texts[W.texts.length - 1] || {}).s ?? '')) W.texts.push({ t, s });
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);`;

const sid = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } } })).sessionId ?? null;
const S = `/session/${sid}`;
const js = (script, args = []) => wd('POST', `${S}/execute/sync`, { script, args });
const results = [];
try {
	for (let k = 0; k < Number(runs); k++) {
		const { id } = await api('POST', '/api/sessions', { cwd: scratch });
		await wd('POST', `${S}/url`, { url: `${simBase}/#/s/${id}` });
		for (let i = 0; i < 100 && !(await js("const b = document.getElementById('convo-btn'); return Boolean(b && !b.hidden);")); i++) await sleep(100);
		await sleep(1000);
		// safaridriver's taps in the simulator deliver only touchstart/pointerdown, never the click (checked on a plain test button too),
		// so the click is fired from the page; timing starts there, which is when a real tap's click lands
		const tap = () => js("window.__w && (window.__w.t0 = performance.now()); document.getElementById('convo-btn').click();");
		for (const label of ['first start', 'second start']) {
			await js(WATCH);
			await tap();
			for (let i = 0; i < 150 && !(await js('return window.__w.live')); i++) await sleep(100);
			await sleep(300);
			const w = await js('return window.__w');
			console.log(`\n# Mobile Safari (simulator) ${label}: btn ${w.btn || '-'} ms · bar ${w.bar || '-'} ms · listening ${w.live || '-'} ms`);
			for (const x of w.texts) console.log(`   ${String(x.t).padStart(5)} ms  ${x.s || '(nothing)'}`);
			results.push({ label, ...w });
			await tap(); // off again
			for (let i = 0; i < 50 && !(await js("return document.getElementById('convo').hidden")); i++) await sleep(100);
			await sleep(800);
		}
	}
} finally { await wd('DELETE', S).catch(() => {}); }
const med = (xs) => { const v = xs.filter(Boolean).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : '-'; };
for (const label of ['first start', 'second start']) {
	const r = results.filter((x) => x.label === label);
	console.log(`median ${label} (${r.length} runs): btn ${med(r.map((x) => x.btn))} ms · bar ${med(r.map((x) => x.bar))} ms · listening ${med(r.map((x) => x.live))} ms`);
}
