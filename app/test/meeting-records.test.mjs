// Meeting records (lib/meeting-records.mjs, Ben 2026-11-30): boundaries, generated files, speaker tokens, migration, move/rename.
// Real Meeting on a temp dir; a "2 h gap" is a small gapMs (Meeting.add clamps a line's time to within 10 minutes of now).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';
import { MeetingRecords, checkProject, projectFor, slug, nameTable, applyTokens, openActionsOf, MARKER } from '../lib/meeting-records.mjs';

const tmp = () => mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'mrec-'));
const SID = '11111111-2222-4333-8444-555555555555', SID2 = '99999999-2222-4333-8444-555555555555';
const base = Date.now() - 400_000;
const rd = (...p) => readFileSync(path.join(...p), 'utf8');
const waitFor = async (f, ms = 5000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting'); await new Promise((r) => setImmediate(r)); } };
async function setup(extra = {}) {
	const dir = tmp(), meeting = new Meeting({ dir });
	const info = extra.info || (() => ({ title: 'Acme sync', project: 'quartz-engine' }));
	const records = new MeetingRecords({ dir, meeting, info, gapMs: 10_000, renderMs: 3_600_000, relabelMs: 3_600_000, log: { warn() {} }, ...extra.opts });
	await records.init();
	return { dir, meeting, records, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const say = (m, text, off, o = {}) => m.add(SID, { src: 'mic', who: 'Me', text, at: base + off, ...o });
const E = (v) => [v, v === 1 ? 0 : 1].map((x, i) => (i === 0 ? 1 : 0.0 * x));

test('names and tokens: a merged speaker maps both tokens to one name', () => {
	const st = { lines: [{ spk: 1, who: 'Ana' }, { spk: 2, who: 'Speaker 2' }], names: { 1: 'Ana' }, alias: { 3: 1 }, auto: { 2: { name: 'Bo', sure: false } } };
	const f = nameTable(st);
	assert.equal(f(1), 'Ana'); assert.equal(f(3), 'Ana', 'merged token follows its root');
	assert.equal(f(2), 'Bo?', 'a likely voice match shows with a ?');
	assert.equal(f(9), 'Speaker 9', 'a speaker never seen');
	assert.equal(applyTokens('- {S1} and {S3} agreed; {S9} too', f), '- Ana and Ana agreed; Speaker 9 too');
	assert.equal(nameTable({ lines: [], names: {}, alias: {}, auto: { 4: { name: 'Cy', sure: false } } })(4), 'Cy?');
});

test('project and title checks', () => {
	for (const bad of ['', '  ', 'a'.repeat(81), 'a/b', '..', 'x..y', '.hidden', SID, `${SID}.shots`, 5, null, 'a\u0001b']) assert.ok(checkProject(bad).error, `refused ${JSON.stringify(bad)}`);
	assert.equal(checkProject('  quartz-engine ').value, 'quartz-engine');
	assert.equal(projectFor('Home'), 'unfiled'); assert.equal(projectFor('Scratch'), 'unfiled'); assert.equal(projectFor(''), 'unfiled');
	assert.equal(projectFor('.x/y'), 'x-y'); assert.equal(projectFor(SID), 'unfiled');
	assert.equal(slug('Acme Pricing -- Sync!'), 'acme-pricing-sync'); assert.equal(slug('???'), 'meeting');
	assert.equal(openActionsOf('# Min\n## Action items\n- [ ] a\n- [x] b\n  * [ ] c\n## Open questions\n- [ ] not an action\n'), 2);
	assert.equal(openActionsOf('## Decisions\n- [ ] x'), 0);
});

test('boundaries: first line opens, a gap closes and opens, End closes, mode off closes', async () => {
	const { meeting, records, dir, cleanup } = await setup();
	try {
		say(meeting, 'one', 0); say(meeting, 'two', 2000);
		await records.idle();
		let list = await records.list();
		assert.equal(list.length, 1);
		const a = list[0];
		assert.deepEqual([a.session, a.title, a.project, a.from, a.to, a.end, a.live], [SID, 'Acme sync', 'quartz-engine', 0, 2, null, true]);
		assert.match(a.paths.folder, /quartz-engine\/\d{4}-\d{2}-\d{2}-acme-sync$/);
		assert.ok(existsSync(path.join(a.paths.folder, 'meeting.json')));
		assert.equal(records.folderOfSession(SID), a.paths.folder);
		assert.match(meeting.brief(SID, true), new RegExp(`This meeting's folder: ${a.paths.folder.replace(/[/.]/g, '\\$&')}`));
		// a gap longer than gapMs: the old meeting closes at its last line, a new one starts at this line
		say(meeting, 'three', 30_000);
		await records.idle();
		list = await records.list();
		assert.equal(list.length, 2);
		const [b, old] = list;
		assert.deepEqual([old.from, old.to, old.live, old.end], [0, 2, false, base + 2000]);
		assert.deepEqual([b.from, b.to, b.live, b.end], [2, 3, true, null]);
		assert.notEqual(b.paths.folder, old.paths.folder, 'same title and day: the second folder gets -2');
		assert.match(b.paths.folder, /-2$/);
		// End & summarize closes it
		await meeting.end(SID); await records.idle();
		assert.equal((await records.list())[0].live, false);
		assert.ok((await records.list())[0].end > 0);
		// meeting mode off closes (the route calls records.close)
		say(meeting, 'four', 31_000); await records.idle();
		assert.equal((await records.list())[0].live, true);
		assert.equal(records.close(SID), true); await records.idle();
		assert.equal((await records.list())[0].live, false);
		assert.equal(records.close(SID), false, 'nothing open');
		// a fresh meeting after an End
		say(meeting, 'five', 32_000); await records.idle();
		assert.equal((await records.list()).length, 4);
		// the existing per-chat files are only appended to by Meeting, never replaced by records
		assert.ok(existsSync(path.join(dir, `${SID}.jsonl`)));
	} finally { cleanup(); }
});

test('Home and Scratch chats are unfiled; the title falls back to the date', async () => {
	const { meeting, records, cleanup } = await setup({ info: () => ({ title: '', project: 'Scratch' }) });
	try {
		say(meeting, 'x', 0); await records.idle();
		const [r] = await records.list();
		assert.equal(r.project, 'unfiled'); assert.match(r.title, /^Meeting \d{4}-\d{2}-\d{2}$/);
	} finally { cleanup(); }
});

test('transcript.md is the jsonl stretch with current names; screenshots; a rename and a merge regenerate it', async () => {
	const { meeting, records, dir, cleanup } = await setup({ opts: { relabelMs: 10 } });
	try {
		const emb = [1, 0, 0];
		meeting.add(SID, { src: 'mic', text: 'hello there', at: base, spk: 1, emb, dur: 5 });
		meeting.add(SID, { src: 'tab', text: 'hi Ben', at: base + 1000, spk: 2, emb: [0, 1, 0], dur: 5 });
		meeting.add(SID, { src: 'screen', who: 'Screen 1', text: 'Screenshot of the shared screen: /x/y.png', at: base + 2000, img: '1-a.png' });
		meeting.add(SID, { src: 'note', who: 'Note', text: 'a typed note', at: base + 3000 });
		await records.idle();
		const [r] = await records.list();
		const tfile = r.paths.transcript;
		const lines = rd(tfile).split('\n');
		assert.match(rd(tfile), /Generated from the chat's transcript; edit by asking in the chat/);
		assert.ok(lines.includes('- Project: quartz-engine') && lines.some((l) => l === '- Speakers: Speaker 1, Speaker 2, Note'));
		await records.render(r.mid);
		const body = rd(tfile).split('---\n')[1].trim().split('\n');
		const fmt = (t) => new Date(t).toLocaleTimeString('en-GB', { hour12: false });
		assert.deepEqual(body, [`[${fmt(base)}] Speaker 1: hello there`, `[${fmt(base + 1000)}] Speaker 2: hi Ben`, `[${fmt(base + 2000)}] [screenshot of Screen 1]`, `[${fmt(base + 3000)}] Note: a typed note`]);
		// the line count matches the jsonl stretch
		assert.equal(body.length, rd(dir, `${SID}.jsonl`).split('\n').filter(Boolean).length);
		// a rename reaches transcript.md by itself (relabel -> debounce)
		meeting.rename(SID, 1, 'Ana');
		await waitFor(async () => { await records.idle(); return /\] Ana: hello there/.test(rd(tfile)); });
		// merging speaker 2 into Ana: both lines read Ana, a source token for 2 resolves to Ana
		meeting.rename(SID, 2, 'Ana');
		await waitFor(async () => { await records.idle(); return /\] Ana: hi Ben/.test(rd(tfile)); });
		assert.match(rd(tfile), /- Speakers: Ana, Note/);
		// minutes.md: tokens swapped from .minutes.src.md, with the generated note on top
		await records.withDir(r.mid, (d) => import('node:fs').then((f) => f.promises.writeFile(path.join(d, '.minutes.src.md'), '## Action items\n- [ ] {S1} sends the quote\n- [x] {S2} done\n- [ ] {S2} also\n')));
		const view = await records.render(r.mid);
		const md = rd(r.paths.minutes);
		assert.match(md, /^<!-- generated from \.minutes\.src\.md/);
		assert.match(md, /- \[ \] Ana sends the quote/); assert.match(md, /- \[x\] Ana done/); assert.ok(!md.includes('{S'));
		const d = await records.detail(r.mid);
		assert.ok(!d.minutes.startsWith('<!--'), 'the API text has no generated comment');
		assert.equal(d.transcript.length, 4); assert.equal(d.transcript[0].who, 'Ana'); assert.equal(d.hasMinutes, true); assert.equal(d.openActions, 2);
		assert.equal(view.lines, 4);
	} finally { cleanup(); }
});

test('boot: records are read back, an open meeting carries on or is closed when stale', async () => {
	const { meeting, records, dir, cleanup } = await setup();
	try {
		say(meeting, 'x', 0); await records.idle();
		const [r] = await records.list();
		// restart soon: still open, the next line continues it
		const m2 = new Meeting({ dir }), r2 = new MeetingRecords({ dir, meeting: m2, info: () => ({}), gapMs: 10_000, renderMs: 3_600_000, now: () => base + 5000, log: { warn() {} } });
		await r2.init();
		assert.equal((await r2.list()).length, 1);
		assert.equal(r2.view(r.mid).live, true);
		m2.add(SID, { src: 'mic', text: 'y', at: base + 1000 }); await r2.idle();
		assert.equal((await r2.list()).length, 1); assert.equal(r2.view(r.mid).to, 2);
		// restart long after: closed at boot
		const r3 = new MeetingRecords({ dir, meeting: new Meeting({ dir }), info: () => ({}), gapMs: 10_000, now: () => base + 999_000, log: { warn() {} } });
		await r3.init(); await r3.idle();
		assert.equal(r3.view(r.mid).live, false); assert.equal(rd(r.paths.folder, 'meeting.json').includes('"end":null'), false);
	} finally { cleanup(); }
});

test('move and rename: folder follows, collisions, invalid names, undo', async () => {
	const { meeting, records, dir, cleanup } = await setup();
	try {
		say(meeting, 'x', 0); await records.idle();
		say(meeting, 'y', 30_000); await records.idle(); // a second meeting, same title
		const [b, a] = await records.list();
		const oldFolder = a.paths.folder;
		const r = await records.update(a.mid, { project: 'acme' });
		assert.deepEqual(r.previous, { title: 'Acme sync', project: 'quartz-engine' });
		assert.equal(r.record.project, 'acme');
		assert.match(r.record.paths.folder, /acme\/\d{4}-\d{2}-\d{2}-acme-sync$/);
		assert.ok(!existsSync(oldFolder) && existsSync(r.record.paths.folder));
		assert.ok(existsSync(r.record.paths.transcript) && /- Project: acme/.test(rd(r.record.paths.transcript)));
		assert.equal(JSON.parse(rd(r.record.paths.folder, 'meeting.json')).project, 'acme');
		// the other meeting joins the same project and title: the folder name gets -2
		const r2 = await records.update(b.mid, { project: 'acme' });
		assert.match(r2.record.paths.folder, /acme-sync-2$/);
		// rename keeps the date prefix; collision -2, -3
		const r3 = await records.update(a.mid, { title: 'Pricing review' });
		assert.match(path.basename(r3.record.paths.folder), /^\d{4}-\d{2}-\d{2}-pricing-review$/);
		assert.equal(path.basename(r3.record.paths.folder).slice(0, 10), path.basename(r.record.paths.folder).slice(0, 10));
		const r4 = await records.update(b.mid, { title: 'Pricing review' });
		assert.match(r4.record.paths.folder, /pricing-review-2$/);
		const r5 = await records.update(b.mid, { title: 'pricing REVIEW!', project: 'zeta' }); // same slug, other project: no suffix
		assert.match(r5.record.paths.folder, /zeta\/\d{4}-\d{2}-\d{2}-pricing-review$/);
		// undo = post the previous values back
		const u = await records.update(b.mid, r5.previous);
		assert.equal(u.record.title, 'Pricing review'); assert.equal(u.record.project, 'acme');
		// invalid input: 400, nothing changes
		for (const bad of [{ project: '' }, { project: 'a/b' }, { project: '..' }, { project: '.x' }, { project: SID }, { project: 'x'.repeat(81) }, { title: '   ' }, { title: 7 }]) await assert.rejects(() => records.update(a.mid, bad), (e) => e.status === 400, JSON.stringify(bad));
		await assert.rejects(() => records.update('00000000', { title: 'x' }), (e) => e.status === 404);
		assert.equal(records.view(a.mid).title, 'Pricing review');
		// the emptied project folder is removed; nothing but project folders and the chat's files sit in meetings/
		assert.ok(!existsSync(path.join(dir, 'quartz-engine')));
		// a write by mid lands in the moved folder, in order with the move
		const p = records.update(a.mid, { project: 'late' });
		const w = records.withDir(a.mid, async (d) => { await import('node:fs').then((f) => f.promises.writeFile(path.join(d, 'probe.txt'), 'x')); return d; });
		await Promise.all([p, w]);
		assert.match(records.dirOf(a.mid), /\/late\//); assert.ok(existsSync(path.join(records.dirOf(a.mid), 'probe.txt')));
		// a server-side event for the panel
		const evs = []; records.onEvent = (id, ev) => evs.push([id, ev]);
		await records.update(a.mid, { title: 'Closed one' });
		assert.deepEqual(evs, [], 'a closed meeting is not the stream\'s current one: no event');
		await records.update(b.mid, { title: 'Live one' }); // b is the chat's open meeting
		assert.deepEqual(evs.map(([id, ev]) => [id, ev.t, ev.mid, ev.title]), [[SID, 'meeting', b.mid, 'Live one']]);
		assert.ok(evs[0][1].paths.folder.includes('Live one'.toLowerCase().replace(' ', '-')));
		const cur = meeting.current(SID);
		assert.deepEqual([cur.t, cur.mid, cur.live], ['meeting', b.mid, true]);
		// a new meeting (after a gap) announces itself
		evs.length = 0; say(meeting, 'z', 90_000); await records.idle();
		assert.equal(evs.length, 1); assert.notEqual(evs[0][1].mid, b.mid); assert.equal(evs[0][1].title, 'Acme sync');
	} finally { cleanup(); }
});

test('list: filter by project/session, search, open actions, limit', async () => {
	const { meeting, records, cleanup } = await setup();
	try {
		say(meeting, 'we talked about hydraulic pumps', 0); await records.idle();
		meeting.add(SID2, { src: 'mic', text: 'other chat words', at: base + 1000 }); await records.idle();
		const all = await records.list();
		assert.equal(all.length, 2); assert.ok(all[0].start >= all[1].start);
		assert.equal((await records.list({ session: SID })).length, 1);
		assert.equal((await records.list({ project: 'nope' })).length, 0);
		assert.deepEqual((await records.list({ q: 'HYDRAULIC pumps' })).map((r) => r.session), [SID]);
		assert.equal((await records.list({ q: 'zebra' })).length, 0);
		assert.equal((await records.list({ limit: 1 })).length, 1);
		assert.equal(all[0].hasMinutes, false); assert.equal(all[0].openActions, 0);
		// a render updates the index: minutes text becomes searchable, actions counted
		const r = all.find((x) => x.session === SID);
		await records.withDir(r.mid, (d) => import('node:fs').then((f) => f.promises.writeFile(path.join(d, '.minutes.src.md'), '# M\n## Action items\n- [ ] ship the {S1} thing\n- [ ] zebra crossing\n')));
		await records.render(r.mid);
		assert.deepEqual((await records.list({ q: 'zebra' })).map((x) => x.mid), [r.mid]);
		const row = (await records.list({ session: SID }))[0];
		assert.deepEqual([row.hasMinutes, row.openActions], [true, 2]);
		assert.ok(row.speakers.length >= 0 && typeof row.durationMs === 'number' && row.lines === 1);
	} finally { cleanup(); }
});

test('migration: stored chat files become records, split at gaps, originals untouched, idempotent', async () => {
	const dir = tmp();
	try {
		const ln = (n, at, extra = {}) => JSON.stringify({ n, at, src: 'mic', who: 'Speaker 1', text: `line ${n}`, spk: 1, ...extra }) + '\n';
		const t0 = 1_795_000_000_000, GAP = 10_000;
		writeFileSync(path.join(dir, `${SID}.jsonl`), ln(0, t0) + ln(1, t0 + 1000) + ln(2, t0 + 50_000) + ln(3, t0 + 51_000, { who: 'Ana' }) + ln(4, t0 + 52_000));
		writeFileSync(path.join(dir, `${SID}.json`), JSON.stringify({ names: { 1: 'Ana' }, alias: {}, next: 2 }));
		writeFileSync(path.join(dir, `${SID}.emb.jsonl`), '{"n":0,"dur":3,"emb":[1]}\n');
		writeFileSync(path.join(dir, `${SID2}.jsonl`), ln(0, t0));
		writeFileSync(path.join(dir, 'empty.jsonl'), '');
		mkdirSync(path.join(dir, `${SID}.shots`));
		const sum = () => readdirSync(dir).filter((f) => !statSync(path.join(dir, f)).isDirectory()).sort().map((f) => `${f}:${createHash('sha1').update(readFileSync(path.join(dir, f))).digest('hex')}`);
		const before = sum().filter((x) => !x.startsWith('.records-v'));
		const infos = { [SID]: { title: 'Old chat', project: 'birch-agent' } };
		const mk = () => new MeetingRecords({ dir, meeting: new Meeting({ dir }), info: (id) => infos[id] || {}, gapMs: GAP, log: { warn() {} } });
		const records = mk();
		const t = Date.now(); await records.init(); await records.idle();
		assert.ok(Date.now() - t < 2000);
		assert.ok(existsSync(path.join(dir, MARKER)));
		const list = await records.list();
		assert.equal(list.length, 3);
		const mine = list.filter((r) => r.session === SID).sort((a, b) => a.from - b.from);
		assert.deepEqual(mine.map((r) => [r.from, r.to, r.project, r.title, r.live]), [[0, 2, 'birch-agent', 'Old chat', false], [2, 5, 'birch-agent', 'Old chat', false]]);
		assert.equal(mine[0].end, t0 + 1000);
		assert.equal(list.find((r) => r.session === SID2).project, 'unfiled');
		assert.match(rd(mine[1].paths.transcript), /\] Ana: line 2\n.*\] Ana: line 3\n/, 'current names from the speaker file');
		assert.ok(!existsSync(mine[0].paths.minutes), 'no minutes yet');
		assert.deepEqual(sum().filter((x) => !x.startsWith('.records-v')), before, 'the old files are not touched');
		// a second boot (marker present) and one with the marker removed both add nothing
		const again = mk(); await again.init(); assert.equal((await again.list()).length, 3);
		rmSync(path.join(dir, MARKER));
		const third = mk(); await third.init(); await third.idle(); assert.equal((await third.list()).length, 3);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration after a crash mid-chat: the remaining stretches are made, none twice', async () => {
	const dir = tmp();
	try {
		const t0 = 1_795_000_000_000, ln = (n, at) => JSON.stringify({ n, at, src: 'mic', who: 'Speaker 1', text: `l${n}`, spk: 1 }) + '\n';
		writeFileSync(path.join(dir, `${SID}.jsonl`), ln(0, t0) + ln(1, t0 + 50_000) + ln(2, t0 + 100_000) + ln(3, t0 + 101_000));
		const mk = () => new MeetingRecords({ dir, meeting: new Meeting({ dir }), info: () => ({ title: 'C', project: 'p' }), gapMs: 10_000, log: { warn() {} } });
		const first = mk(); await first.init(); await first.idle();
		const spans = async (r) => (await r.list()).map((x) => [x.from, x.to]).sort((a, b) => a[0] - b[0]);
		assert.deepEqual(await spans(first), [[0, 1], [1, 2], [2, 4]]);
		// the crash: the later records and the marker are gone, only stretch 1 survives
		for (const r of (await first.list()).filter((x) => x.from > 0)) rmSync(r.paths.folder, { recursive: true });
		rmSync(path.join(dir, MARKER));
		const again = mk(); await again.init(); await again.idle();
		assert.deepEqual(await spans(again), [[0, 1], [1, 2], [2, 4]]);
		const third = mk(); rmSync(path.join(dir, MARKER)); await third.init(); await third.idle();
		assert.deepEqual(await spans(third), [[0, 1], [1, 2], [2, 4]], 'a second run adds nothing');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a line before boot finishes waits: it joins the restored open meeting, not a second one', async () => {
	const { meeting, records, dir, cleanup } = await setup();
	try {
		say(meeting, 'x', 0); await records.idle();
		const m2 = new Meeting({ dir }), r2 = new MeetingRecords({ dir, meeting: m2, info: () => ({}), gapMs: 10_000, renderMs: 3_600_000, now: () => base + 5000, log: { warn() {} } });
		const booting = r2.init();
		m2.add(SID, { src: 'mic', text: 'early', at: base + 1000 });
		await booting; await r2.idle();
		assert.equal((await r2.list()).length, 1); assert.equal((await r2.list())[0].to, 2);
	} finally { cleanup(); }
});

test('brief names only the open meeting\'s folder; last follows the latest line; concurrent move and open do not lose a folder', async () => {
	const { meeting, records, cleanup } = await setup();
	try {
		say(meeting, 'x', 5000); say(meeting, 'older', 1000); await records.idle();
		assert.equal(records.view((await records.list())[0].mid).last, base + 5000, 'last is the maximum');
		await meeting.end(SID); await records.idle();
		assert.ok(!/meeting's folder/.test(meeting.brief(SID, true) || ''), 'no open meeting: no folder line');
		// moves racing new meetings in the project being emptied
		const [first] = await records.list();
		const lines = []; for (let i = 0; i < 6; i++) lines.push(say(meeting, `n${i}`, 30_000 * (i + 1)));
		await Promise.all([records.update(first.mid, { project: 'elsewhere' }), ...(await records.list()).map((r) => records.update(r.mid, { project: 'elsewhere' }))]);
		await records.idle();
		for (const r of await records.list()) assert.ok(r.paths && existsSync(r.paths.folder), `folder of ${r.mid}`);
		assert.equal(new Set((await records.list()).map((r) => r.mid)).size, (await records.list()).length);
	} finally { cleanup(); }
});

test('a failed boot read still releases waiting lines; a failed chat keeps the migration marker away until it works', async () => {
	const dir = tmp();
	try {
		// N1: the records folder cannot be made (its parent is a file)
		writeFileSync(path.join(dir, 'blocker'), 'x');
		const meeting = new Meeting({ dir });
		const bad = new MeetingRecords({ dir: path.join(dir, 'blocker', 'm'), meeting, info: () => ({}), log: { warn() {} } });
		const booting = bad.init();
		meeting.add(SID, { src: 'mic', text: 'x', at: base });
		await booting; await bad.idle();
		assert.equal(bad.loaded, true); assert.equal(bad.waiting.length, 0);
		// N2: one chat whose migration throws leaves no marker; the next boot retries it
		const t0 = 1_795_000_000_000, ln = (n, at) => JSON.stringify({ n, at, src: 'mic', who: 'S', text: `l${n}`, spk: 1 }) + '\n';
		const mdir = path.join(dir, 'mm'); mkdirSync(mdir);
		writeFileSync(path.join(mdir, `${SID}.jsonl`), ln(0, t0)); writeFileSync(path.join(mdir, `${SID2}.jsonl`), ln(0, t0));
		let fail = true;
		const mk = () => new MeetingRecords({ dir: mdir, meeting: new Meeting({ dir: mdir }), info: (id) => { if (fail && id === SID2) throw new Error('boom'); return {}; }, gapMs: 10_000, log: { warn() {} } });
		const a = mk(); await a.init(); await a.idle();
		assert.equal((await a.list()).length, 1); assert.ok(!existsSync(path.join(mdir, MARKER)));
		fail = false;
		const b = mk(); await b.init(); await b.idle();
		assert.equal((await b.list()).length, 2); assert.ok(existsSync(path.join(mdir, MARKER)));
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a live meeting\'s transcript text is searchable after a render, without closing it', async () => {
	const { meeting, records, cleanup } = await setup();
	try {
		say(meeting, 'first', 0); await records.idle();
		await records.list({ q: 'first' }); // builds the index
		say(meeting, 'zebra crossing ahead', 1000); await records.idle();
		assert.equal((await records.list({ q: 'zebra' })).length, 0, 'not rendered yet');
		await records.render((await records.list())[0].mid);
		assert.equal((await records.list({ q: 'zebra' })).length, 1);
		assert.equal(records.view((await records.list())[0].mid).live, true);
	} finally { cleanup(); }
});
