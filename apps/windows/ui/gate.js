// The main window's own screen before build's page can show (src/MainWindow.cs Gate): first run (no built-in server), loading, sign-in,
// an error. The app sends its state with window.gate({screen, why, server, label, version}); this page sends {t:'ui', a: ...} back.
const $ = (id) => document.getElementById(id);
const post = (o) => window.chrome.webview.postMessage({ t: 'ui', ...o });
let busy = false, last = {};

window.gate = (s) => {
	busy = false; last = s;
	for (const id of ['loading', 'setup', 'signin', 'error']) $(id).hidden = id !== s.screen;
	$('loading-text').textContent = `Opening ${s.label || 'build'}…`;
	$('signin-title').textContent = `Sign in to ${s.label || 'build'}`;
	$('why').hidden = !s.why; $('why').textContent = s.why || '';
	$('actions-signin').hidden = s.screen !== 'signin';
	$('actions-error').hidden = s.screen !== 'error';
	$('signin-btn').disabled = false; $('signin-btn').textContent = 'Sign in with Google'; $('cancel-btn').hidden = true;
	$('use-btn').disabled = false;
	$('server-form').hidden = s.screen === 'loading';
	if (!$('server').value) $('server').value = s.server || '';
	if (s.screen !== 'setup') $('local').hidden = true;
	$('use-btn').textContent = s.screen === 'setup' ? 'Use this server' : 'Switch to this server';
	$('foot').textContent = s.screen === 'setup' ? '' : `Server: ${s.label}. Build for Windows ${s.version}.`;
	if (s.screen === 'setup') $('server').focus();
	else if (s.screen === 'signin') $('signin-btn').focus();
};
window.gateBusy = (on) => {
	busy = on;
	$('use-btn').disabled = on;
	if (!$('actions-signin').hidden) { $('signin-btn').disabled = on; $('signin-btn').textContent = on ? 'Waiting for the browser…' : 'Sign in with Google'; $('cancel-btn').hidden = !on; }
};
// a build answering at localhost (the Docker install on this PC)
window.gateLocal = (url, name) => {
	$('local').hidden = false;
	$('local-btn').textContent = `Use this PC's build${name ? ` (${name})` : ''}: ${url}`;
	$('local-btn').onclick = () => { window.gateBusy(true); post({ a: 'use', server: url }); };
};

$('server-form').addEventListener('submit', (e) => { e.preventDefault(); if (busy || !$('server').value.trim()) return; window.gateBusy(true); post({ a: 'use', server: $('server').value }); });
$('signin-btn').addEventListener('click', () => { window.gateBusy(true); post({ a: 'signin' }); });
$('cancel-btn').addEventListener('click', () => { post({ a: 'cancel' }); window.gateBusy(false); });
$('retry-btn').addEventListener('click', () => post({ a: 'retry' }));
$('to-signin').addEventListener('click', () => window.gate({ ...last, screen: 'signin', why: '' }));
post({ a: 'state' });
