// public/js/frame-open.js: build's page in the Mac/Windows apps opens the windows its own framed pages (Desktop, terminal, meeting,
// Agents) ask for, and nothing for anyone else. A stub window: the module reads addEventListener, location, document and window.open.
import test from 'node:test';
import assert from 'node:assert/strict';

const listeners = [];
const opened = [];
const frameWin = { name: 'desk frame' };
const otherWin = { name: 'a window this page opened' };
globalThis.window = globalThis;
globalThis.addEventListener = (t, f) => { if (t === 'message') listeners.push(f); };
globalThis.location = { origin: 'https://build.example.net', href: 'https://build.example.net/#/desk' };
globalThis.document = { querySelectorAll: (s) => (s === 'iframe' ? [{ contentWindow: frameWin }] : []) };
globalThis.open = (url, name, features) => { opened.push({ url, name, features }); return {}; };

const { initFrameOpen } = await import('../public/js/frame-open.js');
initFrameOpen();
initFrameOpen(); // twice: still one listener

const send = (data, { origin = 'https://build.example.net', source = frameWin } = {}) => {
	opened.length = 0;
	for (const f of listeners) f({ data, origin, source });
	return opened.slice();
};

test('one listener however often it is started', () => assert.equal(listeners.length, 1));

test("the Desktop frame's pop-out opens as build's page, with its name and size", () => {
	const o = send({ t: 'frame-open', url: '/desktop/?pop=1&id=201', name: 'build-desk-201', features: 'popup=yes,width=1280,height=846' });
	assert.deepEqual(o, [{ url: 'https://build.example.net/desktop/?pop=1&id=201', name: 'build-desk-201', features: 'popup=yes,width=1280,height=846' }]);
});

test("a terminal link opens (the app hands an outside address from build's page to the browser)", () => {
	assert.deepEqual(send({ t: 'frame-open', url: 'https://example.com/x', name: '_blank', features: 'noopener' }), [{ url: 'https://example.com/x', name: '_blank', features: '' }]);
});

test('noopener and noreferrer are dropped (WebKit gives a noopener window no source frame, which the Mac app refuses), other features kept', () => {
	assert.equal(send({ t: 'frame-open', url: 'https://example.com/', features: 'noopener,noreferrer' })[0].features, '');
	assert.equal(send({ t: 'frame-open', url: '/#/s/x', features: 'popup=yes, NoOpener ,width=800' })[0].features, 'popup=yes,width=800');
	assert.equal(send({ t: 'frame-open', url: '/desktop/?pop=1', features: 'popup=yes,width=1280,height=846' })[0].features, 'popup=yes,width=1280,height=846');
});

test('refused: another origin (the sandboxed preview is "null"), a window that is not a frame here, this page itself', () => {
	const m = { t: 'frame-open', url: 'https://example.com/' };
	assert.deepEqual(send(m, { origin: 'null' }), []);
	assert.deepEqual(send(m, { origin: 'https://evil.example' }), []);
	assert.deepEqual(send(m, { source: otherWin }), []);
	assert.deepEqual(send(m, { source: globalThis }), []);
	assert.deepEqual(send(m, { source: null }), []);
});

test('refused: any scheme but http(s), and junk', () => {
	for (const url of ['vscode://file/etc/passwd', 'javascript:alert(1)', 'mailto:a@example.com', 'buildapp://s/x', 'file:///etc/passwd', 'data:text/html,x', 'http://[bad'])
		assert.deepEqual(send({ t: 'frame-open', url }), [], url);
	assert.deepEqual(send({ t: 'desk', a: 'close' }), []);
	assert.deepEqual(send(null), []);
});

test('a strange window name or overlong features fall back to a plain new window', () => {
	assert.equal(send({ t: 'frame-open', url: '/desktop/?pop=1&id=t-my.host', name: 'build-desk-t-my.host' })[0].name, 'build-desk-t-my.host'); // a tunnel desktop's id keeps its window
	for (const name of ['_top', '_self', '_parent']) assert.equal(send({ t: 'frame-open', url: 'https://example.com/', name })[0].name, '_blank', name); // never navigates build's page itself
	assert.deepEqual(send({ t: 'frame-open', url: 'https://example.com/', name: 'a b"c', features: 'x'.repeat(400) }), [{ url: 'https://example.com/', name: '_blank', features: '' }]);
});

// The four framed pages carry the same one-line sender, and open no window any other way (a new window.open there would be refused
// in the apps again: send it through nativeOpen).
test('the framed pages send through one identical nativeOpen and call window.open nowhere else', async () => {
	const { readFile } = await import('node:fs/promises');
	const pages = ['desktop/desk.js', 'terminal/term.js', 'meeting/meeting.js', 'viz/viz.js'];
	const helpers = new Set();
	for (const p of pages) {
		const src = await readFile(new URL(`../public/${p}`, import.meta.url), 'utf8');
		const lines = src.split('\n').filter((l) => /\bnativeOpen = \(/.test(l));
		assert.equal(lines.length, 1, `${p}: one nativeOpen`);
		helpers.add(lines[0].trim());
		const rest = src.split('\n').filter((l) => !/\bnativeOpen = \(/.test(l) && !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
		assert.doesNotMatch(rest.replace(/\/\/.*$/gm, ''), /window\.open\(/, `${p}: window.open outside nativeOpen`);
	}
	assert.equal(helpers.size, 1, 'the same helper in every page');
});
