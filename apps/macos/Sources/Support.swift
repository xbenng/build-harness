import AppKit
import Security
import WebKit

/// An error with a sentence for the user. `signIn`: the server sent the sign-in gate (a redirect or 401), so the app must sign in again.
struct AppError: Error, LocalizedError {
	let message: String
	var signIn = false
	init(_ m: String, signIn: Bool = false) { message = m; self.signIn = signIn }
	var errorDescription: String? { message }
}

/// The app's settings (UserDefaults). The server address follows docs/features/native-apps-server.md: the default comes from the
/// build (Info.plist BuildDefaultServer, from Config/*.xcconfig); changing it happens only through Settings → Switch to this server.
enum Prefs {
	private static let d = UserDefaults.standard
	static var defaultServer: String { ((Bundle.main.object(forInfoDictionaryKey: "BuildDefaultServer") as? String) ?? "").trimmingCharacters(in: .whitespaces) }
	static var server: String {
		get { d.string(forKey: "server") ?? defaultServer }
		set { d.set(newValue, forKey: "server") }
	}
	static var serverURL: URL? { ServerAddress.normalize(server) }
	static var serverLabel: String { serverURL?.host ?? server }

	/// the system-wide Quick thought key (Carbon key code + Carbon modifiers); default ⌃⌥Space (Ben, 2026-12-17)
	static var hotKey: HotKey.Combo {
		get {
			guard let o = d.dictionary(forKey: "hotKey"), let k = o["key"] as? Int, let m = o["mods"] as? Int else { return .defaultCombo }
			return HotKey.Combo(keyCode: UInt32(k), mods: UInt32(m), label: (o["label"] as? String) ?? "")
		}
		set { d.set(["key": Int(newValue.keyCode), "mods": Int(newValue.mods), "label": newValue.label], forKey: "hotKey") }
	}
	static var hotKeyOn: Bool { get { d.object(forKey: "hotKeyOn") as? Bool ?? true } set { d.set(newValue, forKey: "hotKeyOn") } }
	/// the Dock badge counts chats that need you, or those plus unread ones
	static var badgeUnread: Bool { get { d.object(forKey: "badgeUnread") as? Bool ?? true } set { d.set(newValue, forKey: "badgeUnread") } }
	/// reload the page while its window is hidden once its process passes the limit (off by default)
	static var memoryReload: Bool { get { d.bool(forKey: "memoryReload") } set { d.set(newValue, forKey: "memoryReload") } }
	static var memoryLimitGB: Double { get { let v = d.double(forKey: "memoryLimitGB"); return v > 0 ? v : 3 } set { d.set(newValue, forKey: "memoryLimitGB") } }
	/// the Quick thought panel's top-left corner where it was last dragged to (QuickThought.swift); nil = the first place
	static var qtTopLeft: NSPoint? {
		get { (d.array(forKey: "qtPanelTopLeft") as? [Double]).flatMap { $0.count == 2 ? NSPoint(x: $0[0], y: $0[1]) : nil } }
		set { if let v = newValue { d.set([Double(v.x), Double(v.y)], forKey: "qtPanelTopLeft") } else { d.removeObject(forKey: "qtPanelTopLeft") } }
	}
	/// a Quick thought typed but not sent, kept until it is
	static var draft: String { get { d.string(forKey: "thoughtDraft") ?? "" } set { d.set(newValue, forKey: "thoughtDraft") } }

	static var version: String {
		let i = Bundle.main.infoDictionary ?? [:]
		return "\(i["CFBundleShortVersionString"] as? String ?? "?") (\(i["CFBundleVersion"] as? String ?? "?"))"
	}
}

/// The sign-in cookie per server, in the login Keychain (so it outlives the web view's own store being cleared).
enum Keychain {
	private static let service = "build-mac-signin"
	static func get(_ account: String) -> String? {
		let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
			kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
		var out: CFTypeRef?
		guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
		return String(data: d, encoding: .utf8)
	}
	static func set(_ value: String, for account: String) {
		delete(account)
		let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
			kSecValueData as String: Data(value.utf8), kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock]
		SecItemAdd(q as CFDictionary, nil)
	}
	static func delete(_ account: String) {
		let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
		SecItemDelete(q as CFDictionary)
	}
}

/// The web view's cookie store is the one place cookies live: the gate cookie the sign-in put there, or the `build_device` cookie the
/// page's own pairing set (remote port). Native requests (menu-bar list, Quick thought, Sparkle) send whatever it holds for the server.
@MainActor
enum Cookies {
	static var store: WKHTTPCookieStore { WKWebsiteDataStore.default().httpCookieStore }
	private static func matches(_ c: HTTPCookie, _ host: String) -> Bool {
		let d = c.domain.hasPrefix(".") ? String(c.domain.dropFirst()) : c.domain
		return host == d.lowercased() || host.hasSuffix("." + d.lowercased())
	}
	static func header(for base: URL) async -> String? {
		let host = base.host?.lowercased() ?? ""
		let mine = await store.allCookies().filter { matches($0, host) && (!$0.isSecure || base.scheme == "https") }
		return mine.isEmpty ? nil : mine.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
	}
	/// put "name=value" (the sign-in's cookie) into the store for the server's host
	static func put(_ pair: String, base: URL) async {
		guard let i = pair.firstIndex(of: "="), let host = base.host else { return }
		var p: [HTTPCookiePropertyKey: Any] = [.domain: host, .path: "/", .name: String(pair[..<i]), .value: String(pair[pair.index(after: i)...]),
			.expires: Date().addingTimeInterval(90 * 86400)]
		if base.scheme == "https" { p[.secure] = "TRUE" }
		if let c = HTTPCookie(properties: p) { await store.setCookie(c) }
	}
	static func clear(base: URL) async {
		let host = base.host?.lowercased() ?? ""
		for c in await store.allCookies() where matches(c, host) { await store.deleteCookie(c) }
	}
}

/// Requests the app makes itself, signed in the same way as the page (its cookies, build's Origin). Never follows a redirect: a
/// redirect or a 401 is the sign-in gate, so the caller learns the sign-in expired.
@MainActor
enum API {
	private final class NoRedirect: NSObject, URLSessionTaskDelegate {
		func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
	}
	private static let session: URLSession = {
		let cfg = URLSessionConfiguration.ephemeral
		cfg.httpShouldSetCookies = false; cfg.httpCookieAcceptPolicy = .never; cfg.httpCookieStorage = nil
		cfg.timeoutIntervalForRequest = 15; cfg.timeoutIntervalForResource = 30; cfg.waitsForConnectivity = false
		return URLSession(configuration: cfg, delegate: NoRedirect(), delegateQueue: nil)
	}()

	static func request(_ path: String, method: String = "GET", json: [String: Any]? = nil) async throws -> Data {
		guard let base = Prefs.serverURL, let url = URL(string: base.absoluteString + path) else { throw AppError("No server address is set: open Settings.") }
		var r = URLRequest(url: url)
		r.httpMethod = method
		r.httpShouldHandleCookies = false
		r.setValue(base.absoluteString, forHTTPHeaderField: "Origin")
		r.setValue("application/json", forHTTPHeaderField: "Accept")
		if let c = await Cookies.header(for: base) { r.setValue(c, forHTTPHeaderField: "Cookie") }
		if let json {
			r.setValue("application/json", forHTTPHeaderField: "Content-Type")
			r.httpBody = try JSONSerialization.data(withJSONObject: json)
		}
		let (d, resp): (Data, URLResponse)
		do { (d, resp) = try await session.data(for: r) } catch { throw AppError("\(base.host ?? "build") did not answer: \(error.localizedDescription)") }
		let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
		if (300..<400).contains(status) || status == 401 { throw AppError("Sign in to \(base.host ?? "build") first.", signIn: true) }
		guard (200..<300).contains(status) else {
			let msg = (try? JSONSerialization.jsonObject(with: d) as? [String: Any])?["error"] as? String
			throw AppError(msg ?? "\(base.host ?? "build") answered \(status).")
		}
		return d
	}
	static func get(_ path: String) async throws -> [String: Any] {
		let d = try await request(path)
		return (try? JSONSerialization.jsonObject(with: d) as? [String: Any]) ?? [:]
	}
	static func post(_ path: String, _ body: [String: Any]) async throws -> [String: Any] {
		let d = try await request(path, method: "POST", json: body)
		return (try? JSONSerialization.jsonObject(with: d) as? [String: Any]) ?? [:]
	}
}

/// The memory a web view's page process uses, as Activity Monitor's "Memory" (phys_footprint). The process id comes from a WebKit
/// property that is not public API (fine for a Developer ID app; it is nil if WebKit renames it).
enum Footprint {
	static func pid(of web: WKWebView) -> pid_t? {
		guard web.responds(to: NSSelectorFromString("_webProcessIdentifier")) else { return nil }
		return (web.value(forKey: "_webProcessIdentifier") as? NSNumber)?.int32Value
	}
	static func bytes(_ pid: pid_t) -> UInt64? {
		var info = rusage_info_v4()
		let r = withUnsafeMutablePointer(to: &info) { p in
			p.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
		}
		return r == 0 ? info.ri_phys_footprint : nil
	}
	static func text(_ b: UInt64?) -> String {
		guard let b else { return "unknown" }
		let mb = Double(b) / 1_048_576
		return mb >= 1024 ? String(format: "%.1f GB", mb / 1024) : String(format: "%.0f MB", mb)
	}
}
