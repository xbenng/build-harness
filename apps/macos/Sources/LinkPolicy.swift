import Foundation

/// (Copied from workspace/ios-voice Sources/LinkPolicy.swift: keep them in step.)
/// Which navigations in the app's web view are build's sign-in gate (WebShell's decidePolicyFor), and which links may leave the
/// app (opensOutside; the Windows copy is apps/windows/src/Core/LinkPolicy.cs). Foundation only, so
/// Tests/LinkPolicyCheck can run the rules on the Mac without a phone; its cases are apps/shared/link-policy-cases.json, which the
/// Windows tests read too.
///
/// The gate is what Caddy on the Pi does when build.example.net gets a page load without a good cookie: it redirects the page
/// to the login portal, https://artifacts.example.net/auth/…, and from there to Google. The app never shows that in the web
/// view (Google refuses embedded web views); it shows its own sign-in screen instead (Auth.swift).
///
/// Until 2026-11-24 any host ending in google.com counted as the gate, so a Gmail, Docs or Drive link Ben tapped put the app
/// on its sign-in screen instead of opening (Ben: "Google and Gmail links don't open in build, and they force the build app to
/// its login page"). Now a link the user opens is never the gate: it goes to the browser like every other site.
enum LinkPolicy {
	/// - Parameters:
	///   - appHost: build's own host (build.example.net).
	///   - mainFrame: the navigation replaces the app's page (WKNavigationAction.targetFrame is the main frame). False for a new
	///     tab (target=_blank, window.open: targetFrame is nil), which is always a link being opened, never the gate.
	///   - tapped: the user tapped a link (navigationType .linkActivated), as opposed to a redirect or the page's own script.
	static func isSignInGate(_ url: URL, appHost: String?, mainFrame: Bool, tapped: Bool) -> Bool {
		guard mainFrame, let h = url.host?.lowercased(), !h.isEmpty else { return false }
		// Google's own sign-in, only when a redirect brought the page there (the portal sends it on to Google)
		if h == "accounts.google.com" { return !tapped }
		// the login portal: /auth or /oauth on build's own site (artifacts.example.net for build.example.net)
		guard let site = site(of: appHost), h == site || h.hasSuffix("." + site) else { return false }
		let p = url.path.lowercased()
		return p == "/auth" || p.hasPrefix("/auth/") || p == "/oauth" || p.hasPrefix("/oauth2") || p.hasPrefix("/oauth/")
	}

	/// The schemes the app hands to another app (the browser, Mail, VS Code, the app's own buildapp: links, and tel:/sms: links a chat
	/// shows). Any other scheme is refused.
	static let outsideSchemes: Set<String> = ["http", "https", "mailto", "vscode", "buildapp", "tel", "sms"]

	/// A frame's origin as the web view reports it (WKSecurityOrigin: protocol, host, port; port 0 = the scheme's default), and the path
	/// of the frame's address (WKFrameInfo.request).
	struct Origin: Equatable { var scheme: String; var host: String; var port: Int; var path: String = "/" }

	/// Paths on build's server that show a page in a CSP sandbox (an HTML file previewed: /api/file?…&render=1; a public view link:
	/// /s/…). WebKit gives such a page an opaque origin anyway; the path is a second check (the Windows app has only the address).
	static let sandboxedPaths = ["/api/", "/s/"]

	/// Whether a request to leave the app (a link to another site, a new window, mailto:, vscode:) may be handed to the system.
	/// - from: the origin of the frame that asked; mainFrame: that frame is its window's top frame.
	/// - gesture: the user really clicked (WebShell: a link activation WebKit counts as user-initiated; a script's own a.click() is not).
	/// Build's own page (the server's origin, in a top frame) may open any scheme on the list, with or without a click: its pop-outs and
	/// its VS Code button open after an await. Anything else (a frame inside the page, such as the HTML file preview, or a window it
	/// opened) may only open a web link the user clicked. Everything else is refused.
	static func opensOutside(_ url: URL, from: Origin?, mainFrame: Bool, server: URL?, gesture: Bool) -> Bool {
		let s = url.scheme?.lowercased() ?? ""
		guard outsideSchemes.contains(s) else { return false }
		if mainFrame && isServer(from, server) { return true }
		return gesture && (s == "http" || s == "https")
	}

	/// The frame is build's own server: same scheme, host and port (0 or none = 443 for https, 80 for http).
	static func isServer(_ o: Origin?, _ server: URL?) -> Bool {
		guard let o, let server, let scheme = server.scheme?.lowercased(), let host = server.host?.lowercased(), !host.isEmpty else { return false }
		func port(_ s: String, _ p: Int?) -> Int { if let p, p != 0 { return p }; return s == "https" ? 443 : s == "http" ? 80 : -1 }
		func bare(_ h: String) -> String { h.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]")) } // IPv6: [::1] and ::1
		let os = o.scheme.lowercased()
		return os == scheme && !o.host.isEmpty && bare(o.host) == bare(host) && port(os, o.port) == port(scheme, server.port)
			&& !sandboxedPaths.contains { o.path.lowercased().hasPrefix($0) }
	}

	/// build.example.net -> example.net. A host with two labels or fewer, or an IP address, is its own site.
	static func site(of host: String?) -> String? {
		guard let h = host?.lowercased(), !h.isEmpty else { return nil }
		let labels = h.split(separator: ".")
		if labels.count <= 2 || h.contains(":") || labels.allSatisfy({ $0.allSatisfy(\.isNumber) }) { return h }
		return labels.dropFirst().joined(separator: ".")
	}
}
