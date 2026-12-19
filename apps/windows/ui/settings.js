// The Windows app's Settings page (src/Settings.cs). The app sends its state with window.settings(state); this page sends
// {t:'ui', a: ...} back. Nothing here talks to the build server.
const $ = (id) => document.getElementById(id);
const post = (o) => window.chrome.webview.postMessage({ t: 'ui', ...o });
let st = {}, recording = false;

window.settings = (s) => {
	st = s;
	$('srv-now').textContent = s.server ? `${s.signedIn ? 'Signed in to' : 'Using'} ${s.label}.` : 'No server set yet.';
	if (document.activeElement !== $('srv')) $('srv').value = s.server || '';
	$('signout').hidden = !s.server;
	$('hk-on').checked = s.hotKeyOn;
	if (!recording) $('hk').textContent = s.hotKeyActive || s.hotKey || 'None';
	$('hk-note').hidden = !s.hotKeyNote; $('hk-note').textContent = s.hotKeyNote || '';
	$('badge').checked = s.badgeUnread;
	$('startup').checked = s.startWithWindows;
	$('auto').checked = s.autoUpdate; $('auto').disabled = !s.updatesEnabled;
	$('upd').textContent = s.updateStatus || '';
	$('upd-btn').textContent = s.updateReady ? 'Restart to update' : 'Check for updates';
	$('upd-btn').disabled = !s.updatesEnabled;
	$('push').textContent = !s.server ? 'No server set.' : s.pushConnected ? 'On: build sends this PC its notifications.' : `Not connected${s.pushError ? ` (${s.pushError})` : ''}. It keeps trying.`;
	$('ver').textContent = `Build for Windows ${s.version}${s.installed ? '' : ' (not installed: running from ' + s.exe + ')'}`;
	$('mem').textContent = s.memory ? `Memory: ${s.memory}.` : '';
	$('install').hidden = s.installed;
};
window.say = (t) => { $('srv-say').hidden = false; $('srv-say').textContent = t; };
window.keyResult = (key, ok) => {
	if (!key) { $('hk-say').textContent = 'Use at least Ctrl, Alt or Win with a key.'; return; }
	if (!ok) { $('hk-say').textContent = `${key} is taken by Windows or another app.`; return; }
	$('hk-say').textContent = '';
	post({ a: 'set', key: 'hotKey', value: key });
};

$('srv-check').addEventListener('click', () => post({ a: 'check', server: $('srv').value }));
$('srv-form').addEventListener('submit', (e) => { e.preventDefault(); post({ a: 'switch', server: $('srv').value }); });
$('signout').addEventListener('click', () => { if (confirm(`Sign out of ${st.label}?`)) post({ a: 'signout' }); });
$('hk-on').addEventListener('change', (e) => post({ a: 'set', key: 'hotKeyOn', value: e.target.checked }));
$('badge').addEventListener('change', (e) => post({ a: 'set', key: 'badgeUnread', value: e.target.checked }));
$('startup').addEventListener('change', (e) => post({ a: 'set', key: 'startWithWindows', value: e.target.checked }));
$('auto').addEventListener('change', (e) => post({ a: 'set', key: 'autoUpdate', value: e.target.checked }));
$('upd-btn').addEventListener('click', () => post({ a: 'updates' }));
$('install').addEventListener('click', () => post({ a: 'install' }));
$('uninstall').addEventListener('click', () => post({ a: 'uninstall' }));
$('log').addEventListener('click', () => post({ a: 'log' }));

// the key recorder: click, then press the new combination (Esc cancels)
$('hk').addEventListener('click', () => { recording = true; $('hk').classList.add('rec'); $('hk').textContent = 'Press keys…'; $('hk-say').textContent = ''; });
$('hk').addEventListener('blur', () => { recording = false; $('hk').classList.remove('rec'); window.settings(st); });
$('hk').addEventListener('keydown', (e) => {
	if (!recording) return;
	e.preventDefault();
	if (e.key === 'Escape') { $('hk').blur(); return; }
	if (['Control', 'Alt', 'Shift', 'Meta', 'OS'].includes(e.key)) return;
	const name = e.code === 'Space' ? 'Space' : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : /^F\d{1,2}$/.test(e.code) ? e.code : null;
	if (!name) { $('hk-say').textContent = 'Pick a letter, digit, F-key or Space.'; return; }
	const key = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Win', name].filter(Boolean).join('+');
	recording = false; $('hk').classList.remove('rec'); $('hk').textContent = key;
	post({ a: 'testKey', key });
});
post({ a: 'state' });
setInterval(() => post({ a: 'state' }), 5000);
