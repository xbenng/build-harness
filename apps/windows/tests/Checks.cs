// Table tests for apps/windows/src/Core (ServerAddress: the same cases as apps/macos Tests/ServerAddressCheck; LinkPolicy: the case file both apps read),
// plus the hot-key parser, the update manifest's signature check and the sign-in decryption against build's own lib/app-login.mjs.
// Run: apps/windows/build.sh check
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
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

// ---- LinkPolicy: the case table both apps read (apps/shared/link-policy-cases.json, embedded by Checks.csproj; the Mac's
// Tests/LinkPolicyCheck reads the same file). Rows marked "only": "mac" are skipped here.
JsonObject table;
using (var ts = typeof(LinkPolicy).Assembly.GetManifestResourceStream("link-policy-cases.json") ?? System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("link-policy-cases.json"))
	table = (JsonObject)JsonNode.Parse(ts ?? throw new Exception("no case table embedded"))!;
IEnumerable<JsonObject> Rows(JsonNode? n) => (n as JsonArray ?? []).OfType<JsonObject>().Where(r => (string?)r["only"] is null or "windows");
const string app = "build.example.net";
foreach (var r in Rows(table["gate"]))
{
	string what = (string)r["what"]!, url = (string)r["url"]!; bool main = (bool)r["main"]!, tapped = (bool)r["tapped"]!, want = (bool)r["want"]!;
	Check(LinkPolicy.IsSignInGate(new Uri(url), app, main, tapped) == want, $"gate {what}: {url} main={main} tapped={tapped} want {want}");
}
foreach (var p in (JsonArray)table["site"]!)
{
	string h = (string)p![0]!, want = (string)p[1]!;
	Check(LinkPolicy.Site(h) == want, $"site({h}) = {LinkPolicy.Site(h)}, want {want}");
}
Check(LinkPolicy.Site(null) == null, "site(null)");

// ---- LinkPolicy.OpensOutside: the table's frame names as WebView2 reports them (only the frame's address)
var server = new Uri("https://build.example.net");
var ui = new Uri("https://app.build.example");
var page = new Uri("https://build.example.net/#/s/abc");               // build's own page
var preview = new Uri("https://build.example.net/api/file?path=/tmp/x.html&render=1"); // the HTML preview frame (an iframe)
var frames = new Dictionary<string, Uri?>
{
	["page"] = page, ["preview"] = preview, ["previewTop"] = preview, ["publicTop"] = new Uri("https://build.example.net/s/tok123"),
	["popup"] = new Uri("about:blank"), ["other"] = new Uri("https://evil.example/"), ["desktopFrame"] = new Uri("https://build.example.net/desktop/?embed=1"),
	["appUi"] = new Uri("https://app.build.example/settings.html"), ["none"] = null,
};
void Out(string what, string url, string from, bool main, bool gesture, bool want, bool noServer = false)
{
	if (!frames.TryGetValue(from, out var frame)) { Check(false, $"outside {what}: no frame named {from}"); return; }
	Check(LinkPolicy.OpensOutside(new Uri(url), frame, main, gesture, noServer ? null : server, ui) == want, $"outside {what}: {url} from {from} main={main} gesture={gesture} want {want}");
}
foreach (var r in Rows(table["outside"]))
	Out((string)r["what"]!, (string)r["url"]!, (string)r["from"]!, (bool)r["main"]!, (bool)r["gesture"]!, (bool)r["want"]!, noServer: r["server"] is JsonValue v && !(bool)v);
foreach (var r in Rows(table["refused"]))
{
	Out("refused scheme", (string)r["url"]!, "page", true, true, false);
	Out("refused scheme from the preview", (string)r["url"]!, "preview", false, true, false);
}
Check(LinkPolicy.IsApp(page, true, server, ui) && !LinkPolicy.IsApp(preview, true, server, ui) && !LinkPolicy.IsApp(page, false, server, ui)
	&& !LinkPolicy.IsApp(new Uri("https://BUILD.example.net/API/file?x"), true, server) && LinkPolicy.IsApp(new Uri("https://build.example.net/?win=1#/s/x"), true, server)
	&& !LinkPolicy.IsApp(null, true, server) && !LinkPolicy.IsApp(page, true) && !LinkPolicy.IsApp(frames["desktopFrame"], false, server, ui),
	"IsApp: build's page yes; /api/, a subframe (the Desktop view's too), nothing, no server no");
// HandOff: what ShellExecute is given (the escaped form, never the raw text)
foreach (var r in Rows(table["handoff"]?["rows"]))
{
	string what = (string)r["what"]!, url = (string)r["url"]!; var want = (string?)r["want"];
	var ok = Uri.TryCreate(url, UriKind.Absolute, out var u);
	var got = ok ? LinkPolicy.HandOff(u!, url) : null;
	Check(got == want, $"hand-off {what}: {url} -> {got ?? "null"}, want {want ?? "null"}");
}
Check(LinkPolicy.HandOff(new Uri("tel:1"), "tel:1\"x") == "tel:1", "hand-off: the raw text is never what is opened");
// SameOrigin: scheme, host and port must all match (Uri fills in the default port)
foreach (var (a, b, want) in new (string, string, bool)[] {
	("https://build.example.net/x", "https://build.example.net", true), ("https://BUILD.example.net:443/", "https://build.example.net", true),
	("http://build.example.net/", "https://build.example.net", false), ("https://build.example.net:8443/", "https://build.example.net", false),
	("http://192.168.1.142:3009/#/", "http://192.168.1.142:3009", true), ("http://192.168.1.142/", "http://192.168.1.142:3009", false),
	("https://build.example.net.evil.example/", "https://build.example.net", false), ("about:blank", "https://build.example.net", false) })
	Check(LinkPolicy.SameOrigin(new Uri(a), new Uri(b)) == want, $"same origin {a} {b} want {want}");

// ---- WaitPid: the restart hand-over waits for, and ends, only the very process that asked (Windows reuses process ids)
{
	var t0 = new DateTime(2026, 12, 23, 10, 0, 0, DateTimeKind.Utc);
	Check(WaitPid.Arg(4242, t0) == $"--wait-pid 4242 {t0.Ticks}", "wait-pid: id and start time");
	var p1 = WaitPid.Parse(["--updated", "--wait-pid", "4242", t0.Ticks.ToString(), "--show"]);
	Check(p1 is { Pid: 4242 } && p1.Value.Start == t0.Ticks && p1.Value.Others.SequenceEqual(["--updated", "--show"]), "wait-pid: parsed, the rest kept in order");
	var p2 = WaitPid.Parse(["--wait-pid", "4242", "--background"]); // an older copy: the id only
	Check(p2 is { Pid: 4242, Start: null } && p2.Value.Others.SequenceEqual(["--background"]), "wait-pid: an older copy's id alone");
	Check(WaitPid.Parse(["--show"]) == null && WaitPid.Parse(["--wait-pid"]) == null && WaitPid.Parse(["--wait-pid", "x"]) == null, "wait-pid: none, or no id");
	Check(WaitPid.Same(t0.Ticks, t0) && WaitPid.Same(t0.Ticks, t0.ToLocalTime()), "wait-pid: the same process (UTC or local time)");
	Check(!WaitPid.Same(t0.Ticks, t0.AddSeconds(5)) && !WaitPid.Same(t0.Ticks, t0.AddMilliseconds(-2)), "wait-pid: another process under a reused id is never ended");
	Check(!WaitPid.Same(null, t0), "wait-pid: no start time passed: never ended");
}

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
