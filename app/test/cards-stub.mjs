// Stubbed-page check of the chat's cards, no server: node test/cards-stub.mjs
// One of each card kind is drawn from a scripted event stream and answered, and the requests sent are recorded: a question card (two
// questions, one multi-choice; answered, declined, an async one dismissed, one settled by `resolved`), a permission card with its
// independent analysis (Deny, Always allow, Allow; a danger card), a plan card (keep planning with a note, approve) and a secret card
// (save, cancel, an already-saved one). Written on the single-file app.js and kept as the characterisation test while the cards move
// out of it into public/js/cards.js.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', since: null, activity: null };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const Q = (question, header, labels, multiSelect = false) => ({ question, header, multiSelect, options: labels.map((label) => ({ label, description: `about ${label}` })) });
const RESP = `/api/sessions/${A}/respond`, SECRET = `/api/sessions/${A}/secret`;
const EV = `/api/sessions/${A}/events`;

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, {
			api: { 'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, [`POST /api/sessions/${A}/vault/approve-options`]: { challenge: 'Y2hhbDE', rpId: 'build.example.test', allowCredentials: [{ id: 'Y3JlZDE', type: 'public-key' }], userVerification: 'required', timeout: 120000 } },
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [HELLO, { t: 'caughtup' }] },
		});
		// a passkey for the page: navigator.credentials.get answers with an assertion-shaped credential and records the options it got (stage 2 vault cards)
		await page.addInitScript(() => {
			window.__gets = [];
			if (typeof window.PublicKeyCredential !== 'function') window.PublicKeyCredential = function PublicKeyCredential() {};
			if (!navigator.credentials) Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true });
			const buf = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0))).buffer;
			navigator.credentials.get = async (o) => { window.__gets.push({ challenge: new TextDecoder().decode(o.publicKey.challenge), rpId: o.publicKey.rpId, uv: o.publicKey.userVerification }); return { id: 'cred1', rawId: buf('cred1'), type: 'public-key', response: { clientDataJSON: buf('cdj'), authenticatorData: buf('ad'), signature: buf('sig'), userHandle: null }, getClientExtensionResults: () => ({}), authenticatorAttachment: 'platform' }; };
		});
		const push = (ev) => stub.push(EV, ev);
		// a card's draft going to prefs (picks kept until sent; e2e-card-drafts tests them) is not what these checks are about
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET' && !(c.path === '/api/prefs' && /"card":/.test(c.body || ''))).map((c) => `${c.method} ${c.path} ${c.body || ''}`.trim());
		const mark = () => stub.calls.length;
		const n = (sel) => page.locator(sel).count();
		const text = (sel) => page.locator(sel).first().innerText().catch(() => '');
		const same = (name, from, want) => { const got = sent(from); check(`${kind}: ${name} sends ${JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got)); };
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 1));
		await sleep(300);

		// ---- a question card: two questions, answered
		await push({ t: 'question', reqId: 'q1', questions: [Q('Which database?', 'Database', ['Postgres', 'SQLite']), Q('Which features?', 'Features', ['Auth', 'Search', 'Export'], true)] });
		check(`${kind}: a question card is docked with a marker in the chat`, Boolean(await waitFor(() => n('.qdock > .qcard[data-req=q1]').then((c) => c === 1))) && (await n('.qmark[data-req=q1]')) === 1);
		check(`${kind}: the marker says how many were asked`, /Asked 2 questions here/.test(await text('.qmark[data-req=q1]')));
		check(`${kind}: Send is disabled until every question has an answer`, await page.locator('.qcard .qsend').isDisabled());
		await page.locator('.qcard .qblock').nth(0).locator('.qopt', { hasText: 'SQLite' }).click(); await sleep(400);
		await page.locator('.qcard .qblock').nth(1).locator('.qopt', { hasText: 'Auth' }).click();
		await page.locator('.qcard .qblock').nth(1).locator('.qopt', { hasText: 'Export' }).click(); await sleep(150);
		check(`${kind}: Send is enabled once both are answered`, await page.locator('.qcard .qsend').isEnabled());
		let m = mark(); await page.locator('.qcard .qsend').click(); await sleep(300);
		same('answering a question card', m, [`POST ${RESP} {"reqId":"q1","answers":{"Which database?":"SQLite","Which features?":"Auth, Export"},"notes":{},"note":""}`]);
		await push({ t: 'resolved', reqId: 'q1', answers: { 'Which database?': 'SQLite', 'Which features?': 'Auth, Export' } });
		check(`${kind}: once resolved the card leaves the dock and the marker becomes the folded record`, Boolean(await waitFor(() => n('.qdock > .qcard').then((c) => c === 0))) && (await n('.qdone.done')) === 1 && /Answered 2 questions/.test(await text('.qdone')));

		// ---- declined
		await push({ t: 'question', reqId: 'q2', questions: [Q('Merge it?', 'Merge', ['Yes', 'No'])] });
		await waitFor(() => n('.qdock > .qcard[data-req=q2]').then((c) => c === 1));
		m = mark(); await page.locator('.qcard[data-req=q2] .qdecline, .qcard[data-req=q2] button:has-text("Decline")').first().click(); await sleep(300);
		same('declining a question card', m, [`POST ${RESP} {"reqId":"q2","decline":true,"note":""}`]);
		await push({ t: 'resolved', reqId: 'q2', cancelled: true, declined: true });
		check(`${kind}: a declined card folds as declined`, Boolean(await waitFor(() => n('.qdone.declined').then((c) => c === 1))));

		// ---- an async card: dismissed, and one that arrives already answered
		await push({ t: 'question', reqId: 'q3', async: true, questions: [Q('Later?', 'Later', ['Yes', 'No'])] });
		await waitFor(() => n('.qdock > .qcard[data-req=q3]').then((c) => c === 1));
		m = mark(); await page.locator('.qcard[data-req=q3] .qdismiss').click(); await sleep(300);
		same('dismissing an async card', m, [`POST ${RESP} {"reqId":"q3","dismiss":true}`]);
		await push({ t: 'resolved', reqId: 'q3', cancelled: true });
		await waitFor(() => n('.qdock > .qcard').then((c) => c === 0));
		check(`${kind}: the dock is removed when its last card leaves`, (await n('.qdock')) === 0);
		await push({ t: 'resolved', reqId: 'q4', answers: { 'Early?': 'Yes' } });
		await push({ t: 'question', reqId: 'q4', questions: [Q('Early?', 'Early', ['Yes', 'No'])] });
		await sleep(200);
		check(`${kind}: a card drawn after its answer is drawn folded, not docked`, (await n('.qdock > .qcard')) === 0 && /Early\? → Yes/.test(await page.locator('.qdone').last().innerText()));

		// ---- permission cards with the independent analysis
		const bash = (id, extra = {}) => ({ t: 'permission', reqId: id, tool: 'Bash', input: { command: 'rm -rf /tmp/x' }, canAlways: true, ...extra });
		await push(bash('p1', { analysis: true }));
		check(`${kind}: a permission card is drawn with a pending analysis box`, Boolean(await waitFor(() => n('.card:has(.ana)').then((c) => c === 1))) && /Claude is asking permission/.test(await text('.card:has(.ana) .ct')));
		check(`${kind}: the card shows the command`, /rm -rf \/tmp\/x/.test(await text('.card:has(.ana)')));
		await push({ t: 'permission_analysis', reqId: 'p1', analysis: { risk: 'high', summary: 'Deletes a folder', does: 'removes /tmp/x', risks: 'data loss', reversible: 'no' } });
		check(`${kind}: the analysis fills in with a risk badge`, Boolean(await waitFor(() => n('.ana.high .ana-risk.r-high').then((c) => c === 1))) && /Deletes a folder/.test(await text('.ana .ana-sum')) && /Reversible:/.test(await text('.ana')));
		m = mark(); await page.locator('.card:has(.ana) .btn', { hasText: 'Always allow' }).click(); await sleep(300);
		same('Always allow', m, [`POST ${RESP} {"reqId":"p1","decision":"allow","always":true}`]);
		await push({ t: 'resolved', reqId: 'p1', decision: 'allow' });
		check(`${kind}: the buttons become "You approved this."`, Boolean(await waitFor(() => text('.card .done').then((t) => /You approved this/.test(t)))));
		await push(bash('p2'));
		await waitFor(() => page.locator('.card .row .btn.no').count().then((c) => c === 1));
		m = mark(); await page.locator('.card .row .btn.no').click(); await sleep(300);
		same('Deny', m, [`POST ${RESP} {"reqId":"p2","decision":"deny"}`]);
		await push({ t: 'resolved', reqId: 'p2', decision: 'deny' });
		check(`${kind}: the buttons become "You denied this."`, Boolean(await waitFor(() => page.locator('.card .done', { hasText: 'You denied this.' }).count().then((c) => c === 1))));
		await push({ t: 'permission', reqId: 'p3', tool: 'Edit', input: { file_path: '/tmp/a.js', old_string: 'a', new_string: 'b' }, danger: { reason: 'Edits a watched file' } });
		check(`${kind}: a danger card shows its reason and the change`, Boolean(await waitFor(() => n('.card.danger').then((c) => c === 1))) && /Needs your OK/.test(await text('.card.danger .ct')) && /Edits a watched file/.test(await text('.card.danger .why')));
		m = mark(); await page.locator('.card.danger .btn.go').click(); await sleep(300);
		same('Allow on a danger card', m, [`POST ${RESP} {"reqId":"p3","decision":"allow"}`]);
		await push({ t: 'resolved', reqId: 'p3', cancelled: true });
		check(`${kind}: a cancelled card says it is no longer needed`, Boolean(await waitFor(() => page.locator('.card .done', { hasText: 'No longer needed.' }).count().then((c) => c === 1))));

		// ---- stage 2 vault cards: Face ID over the vault's challenge (build asks the vault, the page signs, /respond carries the assertion)
		await push({ t: 'permission', reqId: 'v1', tool: 'mcp__build__vault_run', input: { name: 'openai/api_key', command: 'echo hi' }, canAlways: false, danger: { reason: 'Ben, a chat wants to use a secret.\nSecret: OpenAI (openai/api_key)', vault: true, stage2: true } });
		check(`${kind}: a stage 2 vault card asks for Face ID even with no passkey registered in build`, Boolean(await waitFor(() => page.locator('.card[data-req=v1] .btn.go', { hasText: 'Approve with Face ID' }).count().then((c) => c === 1))) && /use a secret/.test(await text('.card[data-req=v1] .ct')));
		m = mark(); await page.locator('.card[data-req=v1] .btn.go').click(); await sleep(400);
		const v1 = stub.calls.slice(m).filter((c) => c.method === 'POST').map((c) => ({ path: c.path, body: JSON.parse(c.body || '{}') })), g1 = await page.evaluate(() => window.__gets);
		check(`${kind}: it asks build for the vault's options for that card, runs Face ID on them and sends the assertion with Approve`, v1.length === 2 && v1[0].path === `/api/sessions/${A}/vault/approve-options` && v1[0].body.reqId === 'v1' && g1.length === 1 && g1[0].challenge === 'chal1' && g1[0].rpId === 'build.example.test' && g1[0].uv === 'required' && v1[1].path === RESP && v1[1].body.decision === 'allow' && v1[1].body.assertion?.id === 'cred1' && v1[1].body.assertion.response.authenticatorData === 'YWQ', JSON.stringify({ v1, g1 }));
		await push({ t: 'resolved', reqId: 'v1', decision: 'allow' });
		await push({ t: 'permission', reqId: 'v2', tool: 'Bash', input: { command: 'systemctl restart nginx', description: 'as root, in /etc' }, canAlways: false, danger: { reason: 'Ben, a chat wants to run a command as root.\nRun as root: systemctl restart nginx\nIn: /etc\nExpires in 118 s.', vault: true, sudo: true, stage2: true } });
		check(`${kind}: a sudo card says run as root, shows the command, folder and time left`, Boolean(await waitFor(() => page.locator('.card[data-req=v2] .ct', { hasText: 'run a command as root' }).count().then((c) => c === 1))) && /systemctl restart nginx/.test(await text('.card[data-req=v2] .why')) && /Expires in 118 s/.test(await text('.card[data-req=v2] .why')));
		m = mark(); await page.locator('.card[data-req=v2] .btn.no').click(); await sleep(300);
		same('Deny on a sudo card (no Face ID)', m, [`POST ${RESP} {"reqId":"v2","decision":"deny"}`]);
		await push({ t: 'resolved', reqId: 'v2', decision: 'deny' });

		// ---- plan cards
		await push({ t: 'plan', reqId: 'pl1', plan: '## The plan\n\n1. Do it' });
		check(`${kind}: a plan card renders the plan`, Boolean(await waitFor(() => n('.card.plan').then((c) => c === 1))) && /The plan/.test(await text('.card.plan h2')));
		await page.locator('.card.plan textarea').fill('smaller steps');
		m = mark(); await page.locator('.card.plan .btn', { hasText: 'Keep planning' }).click(); await sleep(300);
		same('Keep planning with a note', m, [`POST ${RESP} {"reqId":"pl1","decision":"deny","feedback":"smaller steps"}`]);
		await push({ t: 'resolved', reqId: 'pl1', decision: 'deny', feedback: 'smaller steps' });
		check(`${kind}: the plan card records the change request`, Boolean(await waitFor(() => page.locator('.card.plan .done', { hasText: 'You asked for changes: smaller steps' }).count().then((c) => c === 1))));
		await push({ t: 'plan', reqId: 'pl2' });
		await waitFor(() => n('.card.plan').then((c) => c === 2));
		m = mark(); await page.locator('.card.plan').nth(1).locator('.btn.go').click(); await sleep(300);
		same('Approve and start', m, [`POST ${RESP} {"reqId":"pl2","decision":"allow","feedback":""}`]);
		await push({ t: 'resolved', reqId: 'pl2', decision: 'allow' });
		check(`${kind}: the plan card records the approval`, Boolean(await waitFor(() => page.locator('.card.plan .done', { hasText: 'You approved this plan.' }).count().then((c) => c === 1))));

		// ---- secret cards
		await push({ t: 'secret', reqId: 's1', label: 'Test key', path: '/tmp/key', note: 'from the dashboard' });
		check(`${kind}: a secret card draws a masked field and the destination`, Boolean(await waitFor(() => n('.scard .sfield').then((c) => c === 1))) && /Test key/.test(await text('.scard .stitle')) && /\/tmp\/key/.test(await text('.scard .spath')));
		await page.locator('.scard .sfield').fill('hunter2');
		m = mark(); await page.locator('.scard .btn.go').click(); await sleep(300);
		same('Save a secret', m, [`POST ${SECRET} {"id":"s1","value":"hunter2"}`]);
		check(`${kind}: the field is emptied once saved`, (await page.locator('.scard .sfield').inputValue()) === '');
		await push({ t: 'resolved', reqId: 's1', secret: 'saved', path: '/tmp/key' });
		check(`${kind}: the form is replaced by the saved record`, Boolean(await waitFor(() => page.locator('.scard .done', { hasText: 'Saved to' }).count().then((c) => c === 1))) && (await n('.scard .sfield')) === 0);
		await push({ t: 'secret', reqId: 's2', label: 'Other', path: '/tmp/k2' });
		await waitFor(() => n('.scard .sfield').then((c) => c === 1));
		m = mark(); await page.locator('.scard .btn.no').click(); await sleep(300);
		same('Cancel a secret', m, [`POST ${SECRET} {"id":"s2","cancel":true}`]);
		await push({ t: 'resolved', reqId: 's2', secret: 'cancelled' });
		check(`${kind}: a cancelled secret says nothing was saved`, Boolean(await waitFor(() => page.locator('.scard .done', { hasText: 'Nothing was saved' }).count().then((c) => c === 1))));
		await push({ t: 'secret', reqId: 's3', label: 'Legacy', path: '/tmp/k3', state: 'saved' });
		check(`${kind}: an already-saved secret is drawn as a record with no field`, Boolean(await waitFor(() => page.locator('.scard', { hasText: 'Legacy' }).locator('.done').count().then((c) => c === 1))));
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await page.context().close();
	}
	// ---- an async card while Claude is running, and a chat reopened from its history cache (both once broke when the cards moved)
	{
		const BOARD = { 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} } };
		const asyncQ = (extra = {}) => ({ t: 'question', reqId: 'qa', async: true, questions: [Q('Later?', 'Later', ['Yes', 'No'])], ...extra });
		// (1) running: Claude's working row follows the marker, and that row is not Claude carrying on
		{
			const run = { ...status, state: 'running' };
			const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block' })).newPage();
			const stub = await installStub(page, {
				api: { 'GET /api/sessions': { sessions: [{ ...row(A, 'Smoke chat', now), state: 'running' }] }, [`/api/sessions/${A}`]: { status: run }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, ...BOARD },
				streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [{ ...HELLO, status: run }, { t: 'caughtup' }] },
			});
			await page.goto(stub.url(`#/s/${A}`));
			await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 1));
			await sleep(400);
			check('running: Claude shows its working row', (await page.locator('#log .working').count()) === 1);
			await stub.push(EV, asyncQ());
			await waitFor(() => page.locator('.qdock > .qcard[data-req=qa]').count().then((c) => c === 1));
			await sleep(500);
			const carried = await page.locator('.qmark[data-req=qa]').evaluate((e) => e.classList.contains('carried')).catch(() => null);
			check('running: the async marker does not claim Claude carried on', carried === false, String(carried));
			check('running: the marker reads "answer below"', /^answer below/.test((await page.locator('.qmark[data-req=qa] .qmgo').innerText().catch(() => '')).trim()), await page.locator('.qmark[data-req=qa] .qmgo').innerText().catch(() => ''));
			check('running: no console or page errors', stub.errors.length === 0, stub.errors.join(' | '));
			await page.context().close();
		}
		// (2) reopened from the history cache while the server stream stays silent (S.status still null)
		{
			const B = '11111111-2222-4333-8444-bbbbbbbbbbbb', EVB = `/api/sessions/${B}/events`;
			const st = (id) => ({ ...status, id, askIds: ['qa'], title: 'Chat ' + id.slice(-1) });
			const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block' })).newPage();
			const stub = await installStub(page, {
				api: { 'GET /api/sessions': { sessions: [row(A, 'Chat a', now), row(B, 'Chat b', now - 1)] }, [`/api/sessions/${A}`]: { status: st(A) }, [`/api/sessions/${B}`]: { status: st(B) }, [/\/older$/]: { events: [], older: 0 }, ...BOARD },
				streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [], [EVB]: [{ ...HELLO, status: st(B) }, { t: 'caughtup' }] },
			});
			await page.goto(stub.url(`#/s/${A}`));
			await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 2));
			await sleep(300);
			await stub.push(EV, { ...HELLO, status: st(A) });
			await stub.push(EV, { t: 'user', uuid: 'u1', seq: 1, text: 'hi' });
			await stub.push(EV, asyncQ({ seq: 2 }));
			await stub.push(EV, { t: 'assistant', uuid: 'a1', seq: 3, blocks: [{ type: 'text', text: 'carrying on' }] });
			await stub.push(EV, { t: 'caughtup' });
			await waitFor(() => page.locator('.qdock > .qcard[data-req=qa]').count().then((c) => c === 1));
			await sleep(400);
			const before = stub.errors.length;
			await page.evaluate((b) => { location.hash = `#/s/${b}`; }, B); await sleep(800);
			await page.evaluate((a) => { location.hash = `#/s/${a}`; }, A); await sleep(1200);
			check('reopen: the cached chat draws its open async card again', (await page.locator('.qdock > .qcard[data-req=qa]').count()) === 1);
			check('reopen: no page error while the status is still unknown', stub.errors.length === before, stub.errors.slice(before).join(' | '));
			await page.context().close();
		}
	}
} finally { await browser.close(); }
summary();
