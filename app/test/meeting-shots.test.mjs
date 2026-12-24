// Screenshots belong to the meeting (Ben, 2026-12-01: "make sure we are preserving screenshots as well"): hard links in the meeting folder's
// shots/, picture links in transcript.md, carried by a move, the v2 migration, and the keeper never sees them. Notes: docs/features/meeting.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';
import { MeetingRecords, MARKER2, shotNamesOf } from '../lib/meeting-records.mjs';
import { lineTexts } from '../lib/meeting-minutes.mjs';

const SID = '11111111-2222-4333-8444-555555555555', SID2 = '99999999-2222-4333-8444-555555555555';
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake jpeg body')]);
const base = Date.now() - 400_000;
const tmp = () => mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'mshot-'));
const rd = (...p) => readFileSync(path.join(...p), 'utf8');
async function setup(opts = {}) {
	const dir = tmp(), meeting = new Meeting({ dir });
	const records = new MeetingRecords({ dir, meeting, info: () => ({ title: 'Acme sync', project: 'quartz-engine' }), gapMs: 10_000, renderMs: 3_600_000, relabelMs: 3_600_000, log: { warn() {} }, ...opts });
	await records.init();
	return { dir, meeting, records, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const hhmm = (t) => new Date(t).toLocaleTimeString('en-GB', { hour12: false }).slice(0, 5);

test('a screenshot is hard-linked into the meeting folder as it arrives; transcript.md links it relatively', async () => {
	const { meeting, records, dir, cleanup } = await setup();
	try {
		meeting.add(SID, { src: 'note', who: 'Note', text: 'hello', at: base });
		const line = meeting.shot(SID, JPG, { label: 'Screen 1', at: base + 2000 });
		await records.idle();
		const [r] = await records.list(), mine = path.join(r.paths.folder, 'shots', line.img), orig = path.join(dir, `${SID}.shots`, line.img);
		assert.ok(existsSync(mine), 'linked before any render');
		assert.equal(statSync(mine).ino, statSync(orig).ino, 'same file: no extra space');
		assert.equal(statSync(orig).nlink, 2);
		await records.render(r.mid);
		const tr = rd(r.paths.transcript);
		assert.ok(tr.includes(`Screen 1: ![Screen 1 ${hhmm(base + 2000)}](shots/${line.img})`), tr);
		assert.ok(!tr.includes(dir), 'no absolute path in transcript.md');
		await records.render(r.mid); await records.render(r.mid); // idempotent
		assert.equal(statSync(orig).nlink, 2); assert.deepEqual(readdirSync(path.join(r.paths.folder, 'shots')), [line.img]);
		assert.ok(existsSync(orig), 'the original stays');
		assert.equal(await records.shotFile(r.mid, line.img), mine);
		assert.equal(await records.shotFile(r.mid, '123-zzzz.jpg'), null);
		assert.equal(await records.shotFile(r.mid, '../x.jpg'), null);
		assert.deepEqual((await records.detail(r.mid)).transcript.filter((l) => l.img).map((l) => l.img), [line.img]);
		// the keeper's text has no picture markdown and no paths
		const st = await records.stretch(r.mid), t = lineTexts(st.lines).join('\n');
		assert.ok(!/!\[|shots\/|screenshot/i.test(t), t);
	} finally { cleanup(); }
});

test('a missing original keeps the plain marker; linking falls back to a copy when a link fails', async () => {
	const { meeting, records, dir, cleanup } = await setup();
	const real = fsp.link;
	try {
		meeting.add(SID, { src: 'note', who: 'Note', text: 'hello', at: base });
		meeting.add(SID, { src: 'screen', who: 'Screen 1', text: 'x', at: base + 1000, img: '1-gone.jpg' });
		fsp.link = async () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); };
		const line = meeting.shot(SID, JPG, { label: 'Screen 2', at: base + 2000 });
		await records.idle();
		const [r] = await records.list();
		await records.render(r.mid);
		const mine = path.join(r.paths.folder, 'shots', line.img), orig = path.join(dir, `${SID}.shots`, line.img);
		assert.ok(existsSync(mine)); assert.notEqual(statSync(mine).ino, statSync(orig).ino); assert.deepEqual(readFileSync(mine), JPG);
		const tr = rd(r.paths.transcript);
		assert.match(tr, /\[screenshot of Screen 1\]/); assert.ok(tr.includes(`](shots/${line.img})`));
		assert.ok(!existsSync(path.join(r.paths.folder, 'shots', '1-gone.jpg')));
	} finally { fsp.link = real; cleanup(); }
});

test('move and rename carry shots/ with the folder; the transcript still points at them', async () => {
	const { meeting, records, cleanup } = await setup();
	try {
		meeting.add(SID, { src: 'note', who: 'Note', text: 'hello', at: base });
		const line = meeting.shot(SID, JPG, { label: 'Screen 1', at: base + 1000 });
		await records.idle();
		const [r] = await records.list();
		const { record } = await records.update(r.mid, { project: 'ops', title: 'Moved meeting' });
		assert.notEqual(record.paths.folder, r.paths.folder); assert.ok(!existsSync(r.paths.folder));
		assert.ok(existsSync(path.join(record.paths.folder, 'shots', line.img)));
		assert.ok(rd(record.paths.transcript).includes(`](shots/${line.img})`));
		assert.equal(await records.shotFile(r.mid, line.img), path.join(record.paths.folder, 'shots', line.img));
	} finally { cleanup(); }
});

test('shotNamesOf only takes the names Meeting.shot() makes', () => {
	assert.deepEqual(shotNamesOf([{ src: 'screen', img: '1-ab.jpg' }, { src: 'screen', img: '1-ab.jpg' }, { src: 'screen', img: '../x.jpg' }, { src: 'note', img: '2-a.png' }, { src: 'screen', img: '3-a.png' }]), ['1-ab.jpg', '3-a.png']);
});

test('v2 migration: old meetings get their shots; resumes after a failure; originals untouched', async () => {
	const dir = tmp();
	try {
		const t0 = 1_795_000_000_000;
		const ln = (n, at, extra) => JSON.stringify({ n, at, src: 'note', who: 'Note', text: `l${n}`, ...extra }) + '\n';
		for (const [sid, name] of [[SID, '1-aaaaa.jpg'], [SID2, '2-bbbbb.png']]) {
			mkdirSync(path.join(dir, `${sid}.shots`));
			writeFileSync(path.join(dir, `${sid}.shots`, name), JPG);
			writeFileSync(path.join(dir, `${sid}.jsonl`), ln(0, t0) + ln(1, t0 + 1000, { src: 'screen', who: 'Screen 1', img: name, text: 'shot' }));
		}
		const mk = () => new MeetingRecords({ dir, meeting: new Meeting({ dir }), info: () => ({ title: 'T', project: 'p' }), gapMs: 10_000, log: { warn() {} } });
		// the "before v2" state: v1 done, records exist with no shots/
		const first = mk(); await first.init(); await first.idle();
		for (const r of await first.list()) rmSync(path.join(r.paths.folder, 'shots'), { recursive: true, force: true });
		rmSync(path.join(dir, MARKER2));
		// a failing second chat: neither link nor copy works for it
		const real = fsp.link, realCopy = fsp.copyFile;
		fsp.link = async (a, b) => { if (a.includes(SID2)) throw new Error('boom'); return real(a, b); };
		fsp.copyFile = async (a, b, f) => { if (a.includes(SID2)) throw new Error('boom'); return realCopy(a, b, f); };
		const second = mk();
		try { await second.init(); await second.idle(); } finally { fsp.link = real; fsp.copyFile = realCopy; }
		const byS = async (r, s) => (await r.list()).find((x) => x.session === s);
		assert.ok(existsSync(path.join((await byS(second, SID)).paths.folder, 'shots', '1-aaaaa.jpg')), 'the first chat is done');
		assert.ok(!existsSync(path.join((await byS(second, SID2)).paths.folder, 'shots', '2-bbbbb.png')), 'the second failed');
		assert.ok(!existsSync(path.join(dir, MARKER2)), 'no marker while a meeting failed');
		const third = mk(); await third.init(); await third.idle();
		assert.ok(existsSync(path.join(dir, MARKER2)));
		for (const [s, n] of [[SID, '1-aaaaa.jpg'], [SID2, '2-bbbbb.png']]) {
			const r = await byS(third, s);
			assert.equal(statSync(path.join(r.paths.folder, 'shots', n)).ino, statSync(path.join(dir, `${s}.shots`, n)).ino);
			assert.ok(rd(r.paths.transcript).includes(`](shots/${n})`));
			assert.deepEqual(readFileSync(path.join(dir, `${s}.shots`, n)), JPG);
		}
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
