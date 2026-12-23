// Preload for feed-wire.test.mjs (node --import): marks each call of the three feed-ping listeners on stdout, so the test can see
// that server.mjs still registers board.syncSoon, bgReplies.soon and follows.soon with chat.feed.onPing. It also marks each debounced
// {"t":"changed"} the feed sends, so the test can wait for the one every boot sends (resumeAfterRestart -> releaseRestart -> pingFeed)
// before it subscribes: a page connecting within that ping's 150 ms got it as an extra line (flaky "first.length 3", 2026-12-23).
import { Board } from '../../lib/board.mjs';
import { BgReplies } from '../../lib/bgreply.mjs';
import { Follows } from '../../lib/follows.mjs';
import { Feed } from '../../lib/feed.mjs';
for (const [C, name, tag] of [[Board, 'syncSoon', 'board'], [BgReplies, 'soon', 'bgreplies'], [Follows, 'soon', 'follows']]) {
	const orig = C.prototype[name];
	C.prototype[name] = function (...a) { console.log(`[feed-spy] ${tag}`); return orig.apply(this, a); };
}
const send = Feed.prototype.send;
Feed.prototype.send = function (ev) { if (ev?.t === 'changed') console.log('[feed-spy] sent changed'); return send.call(this, ev); };
