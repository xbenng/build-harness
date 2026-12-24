import test from 'node:test';
import assert from 'node:assert/strict';
import { sawApp, chatLink, appInUse, _reset } from '../lib/applink.mjs';

const O = 'https://build.example.test', T = 1_800_000_000_000;
test('https until the app is seen', () => { _reset(); assert.equal(chatLink(O, 'abc', T), `${O}/#/s/abc`); });
test('a Safari request does not count', () => { _reset(); assert.equal(sawApp('Mozilla/5.0 (iPhone) Safari/604.1', T), false); assert.equal(appInUse(T), false); });
test('app seen: buildapp:// for 8 days, then https again', () => {
	_reset(); assert.equal(sawApp('Mozilla/5.0 (iPhone) AppleWebKit Mobile/15E148 BuildApp/1', T), true);
	assert.equal(chatLink(O, 'abc', T + 86400_000), 'buildapp://s/abc');
	assert.equal(chatLink(O, 'abc', T + 9 * 86400_000), `${O}/#/s/abc`);
});
test('APP_LINKS=0 turns it off', () => { _reset(); sawApp('BuildApp/1', T); process.env.APP_LINKS = '0'; try { assert.equal(chatLink(O, 'x', T), `${O}/#/s/x`); } finally { delete process.env.APP_LINKS; } });
