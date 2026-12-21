// Terminal (Ben, 2026-11-18: "add a terminal tunnel to build"): a shell on this machine in the page. lib/term.mjs
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import path from 'node:path';
import { json, body, HttpError } from '../lib/http.mjs';
import { NEW_MS } from '../lib/tunnel-desk.mjs';

// A tunnel machine's shell (Ben, 2026-12-01: "shells in build"): `tunnel shell <id>` in a terminal of its own; when it ends the
// terminal says so and waits for Enter, so a lost connection (exit 255) is not a tab that silently vanishes.
const TUNNEL_SHELL = 'tunnel="$1"; "$tunnel" shell "$2"; c=$?; printf \'\\n[%s: the tunnel shell ended (exit %s). Press Enter to close this terminal.]\' "$3" "$c"; read _';

export function termRoutes({ terms, chat, ACCOUNTS, UUID, RESTRICT, HOME, TERM_NAME, tunnel = null, desktops = null, remotes = () => null }) {
	const where = { name: TERM_NAME };
	return [
		['GET', '/api/term', async ({ res }) => json(res, 200, { ok: await terms.available(), terms: await terms.list() })],
		['POST', '/api/term', async ({ req, res }) => {
			const b = await body(req);
			let cwd = typeof b.cwd === 'string' ? b.cwd : null, account = typeof b.account === 'string' && ACCOUNTS.some((a) => a.name === b.account) ? b.account : null;
			let far = null; // a chat on another machine: its shell is there, never here (lib/remote-term.mjs)
			if (UUID.test(b.session || '')) { const v = await chat.view(b.session).catch(() => null); if (v) { cwd = v.cwd; account = v.account; if (v.machine && v.machine !== 'local') far = chat.machineOf(v); } }
			// a machine picked for a new terminal ({ machine: id }): its home folder, or `cwd` when that is a full path there
			else if (b.machine != null && b.machine !== 'local') {
				far = remotes()?.get(String(b.machine)) || null; if (!far) throw new HttpError(404, `no machine ${String(b.machine).slice(0, 60)}`);
				if (!far.online) throw new HttpError(409, `${far.label} is offline.`);
				if (/^win/.test(far.platform || '')) throw new HttpError(409, `A terminal on a Windows machine is not available yet (${far.label}).`);
				cwd = cwd && cwd.startsWith('/') ? cwd : '~';
			}
			if (far) {
				if (!far.termCommand) throw new HttpError(409, far.online === false ? 'That chat\'s machine is not paired with build any more.' : 'No terminal for that machine.');
				const command = await far.termCommand(cwd, { cols: Number(b.cols) || 100, rows: Number(b.rows) || 30 });
				const name = await terms.create({ cwd: RESTRICT || HOME, account, label: cwd === '~' ? far.label : `${far.label}: ${cwd}`, machine: far.id, cols: Number(b.cols) || 100, rows: Number(b.rows) || 30, command, env: {} });
				return json(res, 201, { name, terms: await terms.list() });
			}
			if (cwd) cwd = path.resolve(cwd.replace(/^~(?=\/|$)/, HOME));
			if (RESTRICT && cwd && !(cwd === RESTRICT || cwd.startsWith(RESTRICT + path.sep))) cwd = RESTRICT;
			let label = typeof b.label === 'string' ? b.label : null, command = null, env = {};
			if (b.tunnel != null) {
				const m = tunnel && !tunnel.off && tunnel.find(b.tunnel);
				if (!m) throw new HttpError(404, `no tunnel machine ${String(b.tunnel).slice(0, 60)}`);
				command = ['sh', '-c', TUNNEL_SHELL, 'sh', tunnel.bin, m.id, m.name]; label = `${m.name} (tunnel${Date.now() - (Date.parse(m.created) || 0) < NEW_MS ? ', new: joined today' : ''})`; if (tunnel.relay) env.TUNNEL_RELAY = tunnel.relay; cwd = RESTRICT || HOME; // "new": a copycat stands out here too
			} else if (b.desktop != null) {
				/* a shell on one of build's own desktops or an attached display (Ben, 2026-12-07: the same Shell button wherever it can work): the
				   login shell with DISPLAY (and XAUTHORITY, PULSE_SINK) pointing at it, so a GUI program started there opens on that desktop */
				if (!desktops || !desktops.has(String(b.desktop))) throw new HttpError(404, `no desktop ${String(b.desktop).slice(0, 60)}`);
				const d = desktops.pub(desktops.get(String(b.desktop)), true);
				if (!d.caps?.shell) throw new HttpError(400, `no shell for ${d.display} here`); // a tunnel machine's env() refuses (it has its own shell above)
				env = { ...env, ...desktops.env(d.id) }; label = `Shell on ${d.display}${d.label ? ` (${String(d.label).slice(0, 40)})` : ''}`;
			}
			const name = await terms.create({ cwd: cwd || (RESTRICT || HOME), account, label, cols: Number(b.cols) || 100, rows: Number(b.rows) || 30, command, env });
			return json(res, 201, { name, terms: await terms.list() });
		}],
		['DELETE', '/api/term/:name', async ({ res, params }) => { await terms.kill(params.name); return json(res, 200, { terms: await terms.list() }); }, { where }],
		// the old chain tested seg[3] only, so anything may follow stream / input / resize
		['GET', '/api/term/:name/stream/**', async ({ req, res, url, params }) => {
			const name = params.name;
			if (!(await terms.exists(name))) throw new HttpError(404, 'no such terminal');
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
			// output is coalesced for a few ms so a burst is one event, sent as base64 (escape sequences are not always valid UTF-8)
			let pend = [], timer = null, open = true;
			const flush = () => { timer = null; if (!pend.length || !open) return; const d = Buffer.concat(pend); pend = []; if (!res.write(`data: {"t":"o","d":"${d.toString('base64')}"}\n\n`)) { terms.pause(cid, true); res.once('drain', () => terms.pause(cid, false)); } };
			const cid = terms.attach(name, { cols: Number(url.searchParams.get('cols')) || 100, rows: Number(url.searchParams.get('rows')) || 30,
				onData: (d) => { pend.push(d); if (!timer) timer = setTimeout(flush, 6); },
				onExit: (code) => { flush(); if (open) { res.write(`data: ${JSON.stringify({ t: 'exit', code })}\n\n`); res.end(); } } });
			res.write(`data: ${JSON.stringify({ t: 'hello', cid })}\n\n`);
			const ka = setInterval(() => res.write(': ka\n\n'), 20000);
			req.on('close', () => { open = false; clearInterval(ka); clearTimeout(timer); terms.detach(cid); });
		}, { where }],
		['POST', '/api/term/:name/input/**', async ({ req, res, params }) => { const b = await body(req); terms.input(String(b.cid || ''), params.name, String(b.d ?? '').slice(0, 1 << 20)); return json(res, 200, { ok: true }); }, { where }],
		['POST', '/api/term/:name/resize/**', async ({ req, res, params }) => { const b = await body(req); terms.resize(String(b.cid || ''), params.name, b.cols, b.rows); return json(res, 200, { ok: true }); }, { where }],
	];
}
