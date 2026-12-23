// Table tests for apps/windows/src/Core (the same cases as apps/macos Tests/ServerAddressCheck and LinkPolicyCheck, so the apps agree),
// plus the hot-key parser, the update manifest's signature check and the sign-in decryption against build's own lib/app-login.mjs.
// Run: apps/windows/build.sh check
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using BuildApp.Core;

int failed = 0, ran = 0;
void Check(bool ok, string what) { ran++; if (!ok) { failed++; Console.WriteLine("FAIL " + what); } }

// ---- ServerAddress.Normalize (ServerAddressCheck's table, and a few more)
void Norm(string typed, string? want)
{
	var got = ServerAddress.Normalize(typed) is { } u ? ServerAddress.Origin(u) : null;
	Check(got == want, $"normalize {typed} -> {got ?? "null"}, want {want ?? "null"}");
}
Norm("build.example.net", "https://build.example.net");
Norm("  https://build.example.net/  ", "https://build.example.net");
Norm("HTTPS://Build.Example.COM//", "https://build.example.com");
Norm("https://build.example.com:443", "https://build.example.com");
Norm("https://build.example.com:8443/x/y?z=1#f", "https://build.example.com:8443");
Norm("http://192.168.1.5:3009", "http://192.168.1.5:3009");
Norm("http://192.168.1.5:80/", "http://192.168.1.5");
Norm("192.168.1.5:3009", "https://192.168.1.5:3009");
Norm("http://[fd00::5]:3009", "http://[fd00::5]:3009");
Norm("http://localhost:3009", "http://localhost:3009");
Norm("", null);
Norm("   ", null);
Norm("ftp://build.example.com", null);
Norm("javascript:alert(1)", null);
Norm("https://", null);
Norm("https://user:pw@build.example.com", null);
Norm("https://build example.com", null);

Check(ServerAddress.Same("build.example.net", "https://build.example.net/"), "same: typed differently");
Check(!ServerAddress.Same("build.example.net", "http://build.example.net"), "same: scheme differs");
Check(!ServerAddress.Same("https://a.example.com", "https://b.example.com"), "same: host differs");
Check(!ServerAddress.Same("https://a.example.com:8443", "https://a.example.com"), "same: port differs");

// ---- ServerAddress.Classify
void Kind(int status, string body, ServerAddress.Kind want, string name = "")
{
	var r = ServerAddress.Classify(status, body);
	Check(r.Kind == want && (want is not (ServerAddress.Kind.Open or ServerAddress.Kind.Locked) || r.Name == name), $"classify {status} {body} -> {r.Kind} {r.Name}, want {want} {name}");
}
Kind(200, """{"app":"build","api":1,"name":"homebox","locked":false}""", ServerAddress.Kind.Open, "homebox");
Kind(200, """{"app":"build","api":1,"locked":true}""", ServerAddress.Kind.Locked);
Kind(302, "", ServerAddress.Kind.Gate);
Kind(303, "", ServerAddress.Kind.Gate);
Kind(401, """{"error":"locked"}""", ServerAddress.Kind.Gate);
Kind(403, "", ServerAddress.Kind.Refused);
Kind(404, """{"error":"no such endpoint"}""", ServerAddress.Kind.Unknown);
Kind(200, "<html>login</html>", ServerAddress.Kind.Unknown);
Kind(200, """{"app":"other"}""", ServerAddress.Kind.Unknown);
Kind(502, "", ServerAddress.Kind.Unknown);

// ---- plain http only on the local network
foreach (var (u, want) in new[] { ("http://localhost:3009", true), ("http://192.168.1.20:3009", true), ("http://10.1.2.3:3009", true), ("http://nas.lan", true),
	("http://[fd00::5]:3009", true), ("http://build.example.com", false), ("http://8.8.8.8", false), ("http://100.101.1.2", true) })
	Check(ServerAddress.LocalNetwork(new Uri(u)) == want, $"local network {u} want {want}");

// ---- LinkPolicy (LinkPolicyCheck's table)
const string app = "build.example.net";
void Gate(string what, string url, bool main, bool tapped, bool want) =>
	Check(LinkPolicy.IsSignInGate(new Uri(url), app, main, tapped) == want, $"gate {what}: {url} main={main} tapped={tapped} want {want}");
Gate("Gmail link from the board", "https://mail.google.com/mail/?authuser=someone@example.com#all/1a1cbdca1d33d88a", false, true, false);
Gate("Gmail link, same window", "https://mail.google.com/mail/u/0/#inbox", true, true, false);
Gate("Google Doc", "https://docs.google.com/document/d/abc/edit", false, true, false);
Gate("Drive", "https://drive.google.com/drive/my-drive", false, true, false);
Gate("Calendar", "https://calendar.google.com/calendar/r", false, true, false);
Gate("google.com search", "https://www.google.com/search?q=x", false, true, false);
Gate("Google account page, tapped", "https://accounts.google.com/SignOutOptions", true, true, false);
Gate("Google account page, new tab", "https://accounts.google.com/", false, true, false);
Gate("an artifacts page", "https://artifacts.example.net/calcutta/", false, true, false);
Gate("portal opened in a new tab", "https://artifacts.example.net/auth/", false, true, false);
Gate("another site's /auth", "https://example.com/auth/login", true, true, false);
Gate("GitHub OAuth redirect", "https://github.com/login/oauth/authorize?client_id=x", true, false, false);
Gate("look-alike host", "https://evilexample.net/auth/", true, false, false);
Gate("look-alike Google", "https://accounts.google.com.evil.example/", true, false, false);
Gate("/authority is not /auth", "https://artifacts.example.net/authority", true, false, false);
Gate("portal redirect", "https://artifacts.example.net/auth/?redirect_url=https%3A%2F%2Fbuild.example.net%2F", true, false, true);
Gate("portal login step", "https://artifacts.example.net/auth/login", true, false, true);
Gate("portal Google callback", "https://artifacts.example.net/auth/oauth2/google/authorization-code-callback", true, false, true);
Gate("portal /oauth2", "https://artifacts.example.net/oauth2/google", true, false, true);
Gate("bare /auth", "https://artifacts.example.net/auth", true, false, true);
Gate("Google sign-in after a redirect", "https://accounts.google.com/o/oauth2/v2/auth?client_id=x", true, false, true);
Gate("portal link tapped in the page", "https://artifacts.example.net/auth/", true, true, true);
foreach (var (h, want) in new[] { ("build.example.net", "example.net"), ("example.net", "example.net"), ("localhost", "localhost"), ("192.168.1.142", "192.168.1.142"), ("a.b.example.net", "b.example.net") })
	Check(LinkPolicy.Site(h) == want, $"site({h}) = {LinkPolicy.Site(h)}, want {want}");
Check(LinkPolicy.Site(null) == null, "site(null)");

// ---- LinkPolicy.OpensOutside (LinkPolicyCheck's opensOutside table)
var server = new Uri("https://build.example.net");
var ui = new Uri("https://app.build.example");
var page = new Uri("https://build.example.net/#/s/abc");               // build's own page
var preview = new Uri("https://build.example.net/api/file?path=/tmp/x.html&render=1"); // the HTML preview frame (an iframe)
var blank = new Uri("about:blank");                                     // a pop-up the preview opened
var otherSite = new Uri("https://evil.example/");
void Out(string what, string url, Uri? frame, bool main, bool gesture, bool want, Uri? srv = null, bool noServer = false) =>
	Check(LinkPolicy.OpensOutside(new Uri(url), frame, main, gesture, noServer ? null : srv ?? server, ui) == want, $"outside {what}: {url} main={main} gesture={gesture} want {want}");
// build's own page: links, its VS Code button and pop-outs (after an await: no gesture)
Out("chat link", "https://example.com/a", page, true, true, true);
Out("link opened after an await", "https://example.com/a", page, true, false, true);
Out("mailto", "mailto:someone@example.com", page, true, true, true);
Out("VS Code after a fetch", "vscode://vscode-remote/tunnel+vm/home/x.txt:1", page, true, false, true);
Out("buildapp", "buildapp://s/abc", page, true, true, true);
Out("http", "http://192.168.1.5:8080/", page, true, true, true);
Out("scheme in capitals", "HTTPS://example.com/", page, true, true, true);
Out("tel link in a chat", "tel:+15555550100", page, true, true, true);
Out("sms link in a chat", "sms:+15555550100", page, true, true, true);
Out("preview tel clicked", "tel:+15555550100", preview, false, true, false);
// the preview or a public view link shown as a window's top document: its address is the server's, but it is never build's page
Out("preview as a top window, vscode", "vscode://vscode.git/clone?url=x", preview, true, false, false);
Out("preview as a top window, mailto clicked", "mailto:a@example.com", preview, true, true, false);
Out("preview as a top window, web clicked", "https://example.com/", preview, true, true, true);
Out("preview as a top window, web not clicked", "https://example.com/", preview, true, false, false);
Out("public view link as a top window, buildapp", "buildapp://s/x", new Uri("https://build.example.net/s/tok123"), true, false, false);
Check(LinkPolicy.IsApp(page, true, server, ui) && !LinkPolicy.IsApp(preview, true, server, ui) && !LinkPolicy.IsApp(page, false, server, ui)
	&& !LinkPolicy.IsApp(new Uri("https://BUILD.example.net/API/file?x"), true, server) && LinkPolicy.IsApp(new Uri("https://build.example.net/?win=1#/s/x"), true, server)
	&& !LinkPolicy.IsApp(null, true, server) && !LinkPolicy.IsApp(page, true), "IsApp: build's page yes; /api/, a subframe, nothing, no server no");
Out("the app's own screens", "https://example.com/help", new Uri("https://app.build.example/settings.html"), true, false, true);
// never, from anywhere
foreach (var u in new[] { "file:///etc/passwd", "smb://host/share", "afp://host/x", "ftp://host/x", "callto:x", "ssh://host", "ms-settings:privacy",
	"search-ms:query=x", "ms-msdt:/id x", "someapp://do?x=1", "vnc://host", "javascript:alert(1)", "data:text/html,x", "about:blank", "\\\\host\\share\\x.exe" })
{
	Out("refused scheme", u, page, true, true, false);
	Out("refused scheme from the preview", u, preview, false, true, false);
}
// a frame inside the page (the HTML preview): only a web link the user clicked. Its address is the server's, but it is not the top frame.
Out("preview link clicked", "https://example.com/", preview, false, true, true);
Out("preview window.open, no click", "https://example.com/", preview, false, false, false);
Out("preview mailto clicked", "mailto:a@example.com", preview, false, true, false);
Out("preview vscode clicked", "vscode://file/etc/passwd", preview, false, true, false);
Out("preview buildapp", "buildapp://s/abc", preview, false, true, false);
// a window the preview opened, another site, nothing known
Out("pop-up of the preview, vscode", "vscode://x", blank, true, true, false);
Out("pop-up of the preview, web clicked", "https://example.com/", blank, true, true, true);
Out("another site's top frame, mailto", "mailto:a@example.com", otherSite, true, true, false);
Out("server's origin but a subframe", "vscode://x", page, false, true, false);
Out("no source frame", "vscode://x", null, false, false, false);
Out("no server set", "vscode://x", page, true, true, false, noServer: true);
Out("no server set, web clicked", "https://example.com/", page, true, true, true, noServer: true);
// SameOrigin: scheme, host and port must all match (Uri fills in the default port)
foreach (var (a, b, want) in new (string, string, bool)[] {
	("https://build.example.net/x", "https://build.example.net", true), ("https://BUILD.example.net:443/", "https://build.example.net", true),
	("http://build.example.net/", "https://build.example.net", false), ("https://build.example.net:8443/", "https://build.example.net", false),
	("http://192.168.1.142:3009/#/", "http://192.168.1.142:3009", true), ("http://192.168.1.142/", "http://192.168.1.142:3009", false),
	("https://build.example.net.evil.example/", "https://build.example.net", false), ("about:blank", "https://build.example.net", false) })
	Check(LinkPolicy.SameOrigin(new Uri(a), new Uri(b)) == want, $"same origin {a} {b} want {want}");

// ---- HotKeySpec
void Key(string s, string? want) { var k = HotKeySpec.Parse(s); Check((k?.ToString()) == want, $"hot key {s} -> {k?.ToString() ?? "null"}, want {want ?? "null"}"); }
Key("Win+Space", "Win+Space");
Key("Ctrl+Alt+Space", "Ctrl+Alt+Space");
Key("alt+ctrl+space", "Ctrl+Alt+Space");
Key("Ctrl+Shift+K", "Ctrl+Shift+K");
Key("Ctrl+Alt+F12", "Ctrl+Alt+F12");
Key("Ctrl+7", "Ctrl+7");
Key("Space", null);          // no modifier
Key("Shift+K", null);        // still typing
Key("Ctrl+", null);
Key("Ctrl+Alt", null);       // no key
Key("Ctrl+Banana", null);
Key("", null);
Check(HotKeySpec.Parse("Win+Space") == new HotKeySpec(HotKeySpec.Win, 0x20), "Win+Space flags");
Check(HotKeySpec.Parse(HotKeySpec.Default) != null && HotKeySpec.Parse(HotKeySpec.Fallback) != null, "default and fallback parse");

// ---- UpdateManifest: a manifest signed like build.sh release (openssl DER signature) verifies; anything changed does not
using (var key = ECDsa.Create(ECCurve.NamedCurves.nistP256))
{
	var pub = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());
	string Sign(string v, string f, string h) => Convert.ToBase64String(key.SignData(Encoding.UTF8.GetBytes(UpdateManifest.Signed(v, f, h)), HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence));
	var sha = new string('a', 64);
	string Json(string v, string f, string h, string sig) => $$"""{"version":"{{v}}","file":"{{f}}","size":5,"sha256":"{{h}}","sig":"{{sig}}"}""";
	var good = UpdateManifest.Parse(Json("2026.12.18.2", "Build-2026.12.18.2.exe", sha, Sign("2026.12.18.2", "Build-2026.12.18.2.exe", sha)));
	Check(good.Verify(pub), "manifest: good signature verifies");
	Check(!UpdateManifest.Parse(Json("2026.12.18.3", "Build-2026.12.18.2.exe", sha, Sign("2026.12.18.2", "Build-2026.12.18.2.exe", sha))).Verify(pub), "manifest: another version fails");
	Check(!UpdateManifest.Parse(Json("2026.12.18.2", "Build-2026.12.18.2.exe", new string('b', 64), Sign("2026.12.18.2", "Build-2026.12.18.2.exe", sha))).Verify(pub), "manifest: another hash fails");
	using var other = ECDsa.Create(ECCurve.NamedCurves.nistP256);
	Check(!good.Verify(Convert.ToBase64String(other.ExportSubjectPublicKeyInfo())), "manifest: another key fails");
	Check(!good.Verify(""), "manifest: no key never verifies");
	bool Throws(Action a) { try { a(); return false; } catch (AppError) { return true; } }
	Check(Throws(() => UpdateManifest.Parse(Json("1.0", "../evil.exe", sha, "x"))), "manifest: a path in file is refused");
	Check(Throws(() => UpdateManifest.Parse(Json("1.0", ".hidden", sha, "x"))), "manifest: a dot file is refused");
	Check(Throws(() => UpdateManifest.Parse(Json("1.0", "Build.exe", "abc", "x"))), "manifest: a short hash is refused");

	// openssl's signature (what build.sh release does), when openssl is here
	try
	{
		var dir = Directory.CreateTempSubdirectory("wincheck").FullName;
		File.WriteAllText(Path.Combine(dir, "k.pem"), key.ExportECPrivateKeyPem());
		var msg = UpdateManifest.Signed("1.2.3", "Build-1.2.3.exe", sha);
		File.WriteAllText(Path.Combine(dir, "m.txt"), msg);
		var p = Process.Start(new ProcessStartInfo("openssl", $"dgst -sha256 -sign {dir}/k.pem {dir}/m.txt") { RedirectStandardOutput = true })!;
		using var ms = new MemoryStream(); p.StandardOutput.BaseStream.CopyTo(ms); p.WaitForExit();
		Directory.Delete(dir, true);
		if (p.ExitCode == 0) Check(UpdateManifest.Parse(Json("1.2.3", "Build-1.2.3.exe", sha, Convert.ToBase64String(ms.ToArray()))).Verify(pub), "manifest: openssl's signature verifies");
	}
	catch (System.ComponentModel.Win32Exception) { Console.WriteLine("(no openssl here: its signature not checked)"); }
}
Check(UpdateManifest.Compare("2026.12.18.2", "2026.12.18.1") > 0, "version: later build");
Check(UpdateManifest.Compare("2026.12.18-1", "2026.12.18.1") == 0, "version: dash and dot the same");
Check(UpdateManifest.Compare("2026.12.9", "2026.12.18") < 0, "version: numbers, not text");
Check(UpdateManifest.Compare("2027.1.1", "2026.12.31.9") > 0, "version: next year");
Check(UpdateManifest.Compare("1.0", "1.0.0.0") == 0, "version: missing parts are 0");

// ---- LoginCrypto against build's own encryptCookie (app/lib/app-login.mjs)
using (var c = new LoginCrypto())
{
	var lib = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../../app/lib/app-login.mjs"));
	if (!File.Exists(lib)) lib = Path.GetFullPath("../../app/lib/app-login.mjs");
	string? enc = null;
	try
	{
		var js = $"import('{new Uri(lib).AbsoluteUri}').then(async (m) => {{ const k = m.parseKey(process.argv[1]); if (!k) {{ console.log('BADKEY'); return; }} console.log(await m.encryptCookie('cookie-value-123', process.argv[2], k)); }})";
		var psi = new ProcessStartInfo("node", ["-e", js, c.PublicKey, c.State]) { RedirectStandardOutput = true, RedirectStandardError = true };
		var p = Process.Start(psi)!;
		enc = p.StandardOutput.ReadToEnd().Trim(); p.WaitForExit();
		if (p.ExitCode != 0) { Console.WriteLine("(node failed: " + p.StandardError.ReadToEnd().Trim() + ")"); enc = null; }
	}
	catch (System.ComponentModel.Win32Exception) { Console.WriteLine("(no node here: sign-in decryption not checked against the server)"); }
	if (enc != null)
	{
		Check(enc != "BADKEY", "login: build accepts the app's public key");
		if (enc != "BADKEY")
		{
			Check(c.Open(enc, c.State) == "cookie-value-123", "login: the cookie comes back");
			bool Refused(Action a) { try { a(); return false; } catch (AppError) { return true; } }
			Check(Refused(() => c.Open(enc, "another-state")), "login: another state is refused");
			var bad = B64Url.Decode(enc); bad[^1] ^= 1;
			Check(Refused(() => c.Open(B64Url.Encode(bad), c.State)), "login: a changed tag is refused");
			using var other = new LoginCrypto();
			Check(Refused(() => other.Open(enc, other.State)), "login: another key cannot read it");
		}
	}
}

Console.WriteLine(failed == 0 ? $"ok {ran} checks" : $"{failed} of {ran} checks FAILED");
return failed == 0 ? 0 : 1;
