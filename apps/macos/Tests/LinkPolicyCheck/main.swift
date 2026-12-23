// Table test for Sources/LinkPolicy.swift (not part of any Xcode target). The cases are apps/shared/link-policy-cases.json, the same
// file apps/windows/tests/Checks.cs reads, so the two apps cannot drift apart. Run on the Mac (build.sh check does this):
//   swiftc -o /tmp/linkpolicy Sources/LinkPolicy.swift Tests/LinkPolicyCheck/main.swift && /tmp/linkpolicy [path/to/link-policy-cases.json]
import Foundation

let app = "build.example.net"
var failed = 0, ran = 0

// the table: the path given, else beside this checkout's apps/ folder, else the copy deploy/macos-app/remote.sh puts in Tests/
let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let tablePaths = (CommandLine.arguments.count > 1 ? [CommandLine.arguments[1]] : []) + [
	here.appendingPathComponent("../../../shared/link-policy-cases.json").path, here.appendingPathComponent("../link-policy-cases.json").path]
guard let tablePath = tablePaths.first(where: { FileManager.default.fileExists(atPath: $0) }),
	let data = FileManager.default.contents(atPath: tablePath),
	let table = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { print("FAIL no case table (looked in \(tablePaths))"); exit(1) }
func rows(_ k: String) -> [[String: Any]] { (table[k] as? [[String: Any]] ?? []).filter { ($0["only"] as? String ?? "mac") == "mac" } }

for r in rows("gate") {
	ran += 1
	let what = r["what"] as! String, url = r["url"] as! String, main = r["main"] as! Bool, tapped = r["tapped"] as! Bool, want = r["want"] as! Bool
	let got = LinkPolicy.isSignInGate(URL(string: url)!, appHost: app, mainFrame: main, tapped: tapped)
	if got != want { failed += 1; print("FAIL \(what): \(url) main=\(main) tapped=\(tapped) -> gate=\(got), want \(want)") }
}
for p in table["site"] as? [[String]] ?? [] {
	ran += 1
	if LinkPolicy.site(of: p[0]) != p[1] { failed += 1; print("FAIL site(of: \(p[0])) = \(LinkPolicy.site(of: p[0]) ?? "nil"), want \(p[1])") }
}
ran += 1; if LinkPolicy.site(of: nil) != nil { failed += 1; print("FAIL site(of: nil)") }

// opensOutside: the table's frame names as WebKit reports them (an origin and the frame's path)
let server = URL(string: "https://build.example.net")!
let page = LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0)   // build's own page
let preview = LinkPolicy.Origin(scheme: "", host: "", port: 0)                      // the sandboxed HTML preview (opaque origin)
let frames: [String: LinkPolicy.Origin?] = [
	"page": page, "preview": preview, "popup": preview, "none": nil,
	"previewTop": LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0, path: "/api/file"),
	"publicTop": LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0, path: "/s/tok123"),
	"other": LinkPolicy.Origin(scheme: "https", host: "evil.example", port: 0),
	"desktopFrame": LinkPolicy.Origin(scheme: "https", host: "build.example.net", port: 0, path: "/desktop/")]
func outside(_ what: String, _ url: String, from name: String, main: Bool, gesture: Bool, _ want: Bool, server s: URL? = server) {
	ran += 1
	guard let from = frames[name] else { failed += 1; print("FAIL outside \(what): no frame named \(name)"); return }
	guard let u = URL(string: url) else { failed += 1; print("FAIL outside \(what): \(url) does not parse"); return }
	let got = LinkPolicy.opensOutside(u, from: from, mainFrame: main, server: s, gesture: gesture)
	if got != want { failed += 1; print("FAIL outside \(what): \(url) from \(name) main=\(main) gesture=\(gesture) -> \(got), want \(want)") }
}
for r in rows("outside") {
	outside(r["what"] as! String, r["url"] as! String, from: r["from"] as! String, main: r["main"] as! Bool, gesture: r["gesture"] as! Bool,
		r["want"] as! Bool, server: (r["server"] as? Bool) == false ? nil : server)
}
// never, from anywhere
for r in rows("refused") {
	let u = r["url"] as! String
	outside("refused scheme", u, from: "page", main: true, gesture: true, false)
	outside("refused scheme from the preview", u, from: "preview", main: false, gesture: true, false)
}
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
