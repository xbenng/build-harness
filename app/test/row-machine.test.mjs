// the sidebar row's machine tag (public/js/row-parts.js): offline says so in words and an icon, and the row cache sees the change
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(new URL('../public/js/' + f, import.meta.url), 'utf8');
const src = read('row-parts.js').replace(/^import .*$/m, "const h = (tag, a, ...kids) => ({ tag, ...a, kids }), ago = () => '', iconSvg = (n) => `<svg ${n}>`;");
const { machineTag, machineSig } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const s = { machine: 'm1', machineName: 'Lab PC' };
const text = (n) => (typeof n === 'string' ? n : (n?.kids || []).map(text).join('|'));
test('no tag on this computer; a machine shows its name; offline adds the icon and the word, apart from the name', () => {
	assert.equal(machineTag({}), null);
	const on = machineTag(s); assert.equal(text(on), 'Lab PC'); assert.doesNotMatch(on.class + on.title, /off/);
	const off = machineTag({ ...s, offline: true }); assert.match(off.class, /\boff\b/); assert.match(off.title, /Lab PC, which is offline/); assert.equal(text(off), '|Lab PC|offline'); assert.match(off.kids[0].html, /desktopOff/);
});
test('going offline, coming back or a rename redraws the row', () => {
	assert.notEqual(machineSig(s), machineSig({ ...s, offline: true })); assert.equal(machineSig(s), machineSig({ ...s, offline: false }));
	assert.notEqual(machineSig(s), machineSig({ ...s, machineName: 'Shop PC' }));
	assert.match(read('sidebar.js'), /const sig = \[[^\n]*machineSig\(s\)/, "in rowFor's signature");
});
