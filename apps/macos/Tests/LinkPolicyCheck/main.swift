// Table test for Sources/LinkPolicy.swift (not part of any Xcode target). Run on the Mac:
//   swiftc -o /tmp/linkpolicy Sources/LinkPolicy.swift Tests/LinkPolicyCheck/main.swift && /tmp/linkpolicy
import Foundation

let app = "build.example.net"
var failed = 0, ran = 0

func check(_ what: String, _ url: String, main: Bool, tapped: Bool, gate want: Bool) {
	ran += 1
	let got = LinkPolicy.isSignInGate(URL(string: url)!, appHost: app, mainFrame: main, tapped: tapped)
	if got != want { failed += 1; print("FAIL \(what): \(url) main=\(main) tapped=\(tapped) -> gate=\(got), want \(want)") }
}

// Links Ben taps in a chat or on the board. build gives every outside link target=_blank, so WebKit asks with no target frame.
check("Gmail link from the board", "https://mail.google.com/mail/?authuser=someone@example.com#all/1a1cbdca1d33d88a", main: false, tapped: true, gate: false)
check("Gmail link, same window", "https://mail.google.com/mail/u/0/#inbox", main: true, tapped: true, gate: false)
check("Google Doc", "https://docs.google.com/document/d/abc/edit", main: false, tapped: true, gate: false)
check("Drive", "https://drive.google.com/drive/my-drive", main: false, tapped: true, gate: false)
check("Calendar", "https://calendar.google.com/calendar/r", main: false, tapped: true, gate: false)
check("google.com search", "https://www.google.com/search?q=x", main: false, tapped: true, gate: false)
check("Google account page, tapped", "https://accounts.google.com/SignOutOptions", main: true, tapped: true, gate: false)
check("Google account page, new tab", "https://accounts.google.com/", main: false, tapped: true, gate: false)
check("an artifacts page", "https://artifacts.example.net/calcutta/", main: false, tapped: true, gate: false)
check("portal opened in a new tab", "https://artifacts.example.net/auth/", main: false, tapped: true, gate: false)
check("another site's /auth", "https://example.com/auth/login", main: true, tapped: true, gate: false)
check("GitHub OAuth redirect", "https://github.com/login/oauth/authorize?client_id=x", main: true, tapped: false, gate: false)
check("look-alike host", "https://evilexample.net/auth/", main: true, tapped: false, gate: false)
check("look-alike Google", "https://accounts.google.com.evil.example/", main: true, tapped: false, gate: false)
check("/authority is not /auth", "https://artifacts.example.net/authority", main: true, tapped: false, gate: false)

// The real gate: Caddy redirects the app's page to the portal, which goes on to Google
check("portal redirect", "https://artifacts.example.net/auth/?redirect_url=https%3A%2F%2Fbuild.example.net%2F", main: true, tapped: false, gate: true)
check("portal login step", "https://artifacts.example.net/auth/login", main: true, tapped: false, gate: true)
check("portal Google callback", "https://artifacts.example.net/auth/oauth2/google/authorization-code-callback", main: true, tapped: false, gate: true)
check("portal /oauth2", "https://artifacts.example.net/oauth2/google", main: true, tapped: false, gate: true)
check("bare /auth", "https://artifacts.example.net/auth", main: true, tapped: false, gate: true)
check("Google sign-in after a redirect", "https://accounts.google.com/o/oauth2/v2/auth?client_id=x", main: true, tapped: false, gate: true)
check("portal link tapped in the page", "https://artifacts.example.net/auth/", main: true, tapped: true, gate: true)

// site(of:)
for (h, want) in [("build.example.net", "example.net"), ("example.net", "example.net"), ("localhost", "localhost"),
                  ("192.168.1.142", "192.168.1.142"), ("a.b.example.net", "b.example.net")] {
	ran += 1
	if LinkPolicy.site(of: h) != want { failed += 1; print("FAIL site(of: \(h)) = \(LinkPolicy.site(of: h) ?? "nil"), want \(want)") }
}
ran += 1; if LinkPolicy.site(of: nil) != nil { failed += 1; print("FAIL site(of: nil)") }

// opensOutside: what may leave the app. The same table is apps/windows/tests/Checks.cs.
let server = URL(string: "https://build.example.net")!
let page = LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0)   // build's own page
let preview = LinkPolicy.Origin(scheme: "", host: "", port: 0)                      // the sandboxed HTML preview (opaque origin)
let other = LinkPolicy.Origin(scheme: "https", host: "evil.example", port: 0)
func outside(_ what: String, _ url: String, from: LinkPolicy.Origin?, main: Bool, gesture: Bool, _ want: Bool, server s: URL? = server) {
	ran += 1
	let got = LinkPolicy.opensOutside(URL(string: url)!, from: from, mainFrame: main, server: s, gesture: gesture)
	if got != want { failed += 1; print("FAIL outside \(what): \(url) main=\(main) gesture=\(gesture) -> \(got), want \(want)") }
}
// build's own page: links, its VS Code button and pop-outs (after an await: no gesture)
outside("chat link", "https://example.com/a", from: page, main: true, gesture: true, true)
outside("link opened after an await", "https://example.com/a", from: page, main: true, gesture: false, true)
outside("mailto", "mailto:someone@example.com", from: page, main: true, gesture: true, true)
outside("VS Code after a fetch", "vscode://vscode-remote/tunnel+vm/home/x.txt:1", from: page, main: true, gesture: false, true)
outside("buildapp", "buildapp://s/abc", from: page, main: true, gesture: true, true)
outside("http", "http://192.168.1.5:8080/", from: page, main: true, gesture: true, true)
outside("scheme in capitals", "HTTPS://example.com/", from: page, main: true, gesture: true, true)
outside("tel link in a chat", "tel:+15555550100", from: page, main: true, gesture: true, true)
outside("sms link in a chat", "sms:+15555550100", from: page, main: true, gesture: true, true)
outside("preview tel clicked", "tel:+15555550100", from: preview, main: false, gesture: true, false)
let previewTop = LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0, path: "/api/file")
outside("preview as a top window, vscode", "vscode://vscode.git/clone?url=x", from: previewTop, main: true, gesture: false, false)
outside("preview as a top window, web clicked", "https://example.com/", from: previewTop, main: true, gesture: true, true)
// never, from anywhere
for u in ["file:///etc/passwd", "smb://host/share", "afp://host/x", "ftp://host/x", "callto:x", "ssh://host", "x-apple.systempreferences:com.apple.preference.security",
          "itms-services://?action=download-manifest&url=https://x", "someapp://do?x=1", "vnc://host", "javascript:alert(1)", "data:text/html,x", "about:blank"] {
	outside("refused scheme", u, from: page, main: true, gesture: true, false)
	outside("refused scheme from the preview", u, from: preview, main: false, gesture: true, false)
}
// a frame inside the page (the HTML preview): only a web link the user clicked
outside("preview link clicked", "https://example.com/", from: preview, main: false, gesture: true, true)
outside("preview window.open, no click", "https://example.com/", from: preview, main: false, gesture: false, false)
outside("preview mailto clicked", "mailto:a@example.com", from: preview, main: false, gesture: true, false)
outside("preview vscode clicked", "vscode://file/etc/passwd", from: preview, main: false, gesture: true, false)
outside("preview buildapp", "buildapp://s/abc", from: preview, main: false, gesture: true, false)
// a window the preview opened (its top frame, not build's origin), another site, nothing known
outside("pop-up of the preview, vscode", "vscode://x", from: preview, main: true, gesture: true, false)
outside("pop-up of the preview, web clicked", "https://example.com/", from: preview, main: true, gesture: true, true)
outside("another site's top frame, mailto", "mailto:a@example.com", from: other, main: true, gesture: true, false)
outside("server's origin but a subframe", "vscode://x", from: page, main: false, gesture: true, false)
outside("no source frame", "vscode://x", from: nil, main: false, gesture: false, false)
outside("no server set", "vscode://x", from: page, main: true, gesture: true, false, server: nil)
outside("no server set, web clicked", "https://example.com/", from: page, main: true, gesture: true, true, server: nil)
// isServer: scheme, host and port must all match (0 = the default port)
for (o, s, want) in [(page, "https://build.example.net", true), (LinkPolicy.Origin(scheme: "https", host: "BUILD.example.net", port: 443), "https://build.example.net", true),
                     (LinkPolicy.Origin(scheme: "http", host: "build.example.net", port: 0), "https://build.example.net", false),
                     (LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 8443), "https://build.example.net", false),
                     (LinkPolicy.Origin(scheme: "http", host: "192.168.1.142", port: 3009), "http://192.168.1.142:3009", true),
                     (LinkPolicy.Origin(scheme: "http", host: "192.168.1.142", port: 0), "http://192.168.1.142:3009", false),
                     (LinkPolicy.Origin(scheme: "https", host: "build.example.net.evil.example", port: 0), "https://build.example.net", false),
                     (preview, "https://build.example.net", false),
                     (LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0, path: "/api/file"), "https://build.example.net", false),
                     (LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0, path: "/s/tok123"), "https://build.example.net", false),
                     (LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0, path: "/"), "https://build.example.net", true),
                     (LinkPolicy.Origin(scheme: "http", host: "[fd00::5]", port: 3009), "http://[fd00::5]:3009", true),
                     (LinkPolicy.Origin(scheme: "http", host: "fd00::5", port: 3009), "http://[fd00::5]:3009", true),
                     (LinkPolicy.Origin(scheme: "http", host: "fd00::6", port: 3009), "http://[fd00::5]:3009", false)] {
	ran += 1
	if LinkPolicy.isServer(o, URL(string: s)!) != want { failed += 1; print("FAIL isServer(\(o), \(s)), want \(want)") }
}

// Before/after for the report: the old rule (WebShell.isGate until 2026-11-24) on the links that broke
func oldIsGate(_ u: URL) -> Bool { let h = u.host?.lowercased() ?? ""; return h.hasSuffix("google.com") || u.path.hasPrefix("/auth") || u.path.hasPrefix("/oauth") }
for s in ["https://mail.google.com/mail/?authuser=someone@example.com#all/1a1cbdca1d33d88a", "https://docs.google.com/document/d/abc/edit"] {
	let u = URL(string: s)!
	print("\(u.host!): old rule gate=\(oldIsGate(u)), new rule gate=\(LinkPolicy.isSignInGate(u, appHost: app, mainFrame: false, tapped: true))")
}

print(failed == 0 ? "OK \(ran) checks" : "\(failed) of \(ran) checks FAILED")
exit(failed == 0 ? 0 : 1)
