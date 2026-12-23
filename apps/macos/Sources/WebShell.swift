import AppKit
import WebKit

/// What every build window shares: one web view configuration (cookies, the page process), the page bridge, and the navigation and UI
/// rules (docs/features/macos-app.md):
/// - build's own pages stay in the app; other sites, mailto: and vscode: go to their app; the sign-in gate shows the app's sign-in;
///   what may leave the app is LinkPolicy.opensOutside (a short list of schemes; a frame inside the page only a web link that was clicked);
/// - window.open from build's own page (the viewer's pop-out, ⌘-click on a file, the chat's ↗, ⌃⇧N's new window) opens a plain window
///   with no tabs; from anything else it opens no window (build's own framed pages, the Desktop, terminal, meeting and Agents views,
///   ask build's page to open theirs: app/public/js/frame-open.js);
/// - downloads go to ~/Downloads; alert/confirm/prompt are sheets; the microphone is allowed for build's own pages only.
/// Back/forward swipe gestures stay off (the macOS default): Safari keeps a full-window snapshot per history entry for them, which
/// was 3.5 GB of the 5.66 GB tab measured on 2026-12-14.
@MainActor
final class WebShell: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
	static let shared = WebShell()

	/// Runs before the page's own scripts: tells the page it is in the Mac app (js/convo.js, js/notices.js read buildNative.platform).
	private static var boot: String {
		let v = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "").replacingOccurrences(of: "'", with: "")
		return "window.buildNative = Object.assign(window.buildNative || {}, { platform: 'mac', app: '\(v)' }); try { document.documentElement.classList.add('mac-app'); } catch (e) {}"
	}

	lazy var configuration: WKWebViewConfiguration = {
		let c = WKWebViewConfiguration()
		c.websiteDataStore = .default()
		c.userContentController.addUserScript(WKUserScript(source: Self.boot, injectionTime: .atDocumentStart, forMainFrameOnly: true))
		c.userContentController.add(WeakBridge(), name: "build")
		c.preferences.javaScriptCanOpenWindowsAutomatically = true // a pop-out opened after an await is not a "user gesture" any more (createWebViewWith checks who asked)
		c.preferences.isElementFullscreenEnabled = true
		c.mediaTypesRequiringUserActionForPlayback = [] // the conversation and activity sounds
		c.applicationNameForUserAgent = "BuildMac/\((Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0") Version/26.0 Safari/605.1.15"
		return c
	}()

	func makeWebView(_ cfg: WKWebViewConfiguration? = nil) -> WKWebView {
		let w = WKWebView(frame: .zero, configuration: cfg ?? configuration)
		w.navigationDelegate = self
		w.uiDelegate = self
		w.allowsBackForwardNavigationGestures = false
		w.allowsMagnification = false
		w.setValue(false, forKey: "drawsBackground") // no white flash before the page paints its dark theme
		#if DEBUG
		if #available(macOS 13.3, *) { w.isInspectable = true }
		#endif
		return w
	}

	var host: String? { Prefs.serverURL?.host?.lowercased() }
	private func ours(_ u: URL?) -> Bool {
		guard let u, let base = Prefs.serverURL else { return false }
		return u.scheme == base.scheme && u.host?.lowercased() == base.host?.lowercased() && (u.port ?? -1) == (base.port ?? -1)
	}
	private func origin(_ f: WKFrameInfo?) -> LinkPolicy.Origin? {
		guard let o = f?.securityOrigin else { return nil }
		return LinkPolicy.Origin(scheme: o.protocol, host: o.host, port: o.port, path: f?.request.url?.path ?? "/")
	}
	/// A real click: a link activation WebKit counts as user-initiated. navigationType alone is .linkActivated for a script's own
	/// a.click() too. _isUserInitiated is WebKit SPI (there since macOS 10.13); without it nothing counts as a click.
	private static let userInitiated = NSSelectorFromString("_isUserInitiated")
	private func clicked(_ action: WKNavigationAction) -> Bool {
		guard action.navigationType == .linkActivated, action.responds(to: Self.userInitiated) else { return false }
		return (action.value(forKey: "_isUserInitiated") as? Bool) ?? false
	}
	/// Hand a link to the system if LinkPolicy allows it; otherwise log it and do nothing.
	@discardableResult private func openOutside(_ url: URL, _ action: WKNavigationAction) -> Bool {
		let src = action.sourceFrame as WKFrameInfo? // nil for a load the app started itself
		let gesture = clicked(action)
		let ok = LinkPolicy.opensOutside(url, from: origin(src), mainFrame: src?.isMainFrame ?? false, server: Prefs.serverURL, gesture: gesture)
		if ok { NSWorkspace.shared.open(url) } else { NSLog("%@", "build: refused to open \(url.scheme ?? "?"): from \(src.map { $0.isMainFrame ? "a top frame" : "a frame" } ?? "nowhere"), clicked \(gesture) (\(url.absoluteString.prefix(200)))") }
		return ok
	}
	// by the web view, not its window: the main window shows its own screen (not the web view) until the page has loaded
	private func windowFor(_ w: WKWebView) -> WebWindow? { WebWindow.owners.object(forKey: w) }

	// MARK: navigation

	func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
		guard let url = action.request.url else { return .cancel }
		let scheme = url.scheme?.lowercased() ?? ""
		if ["about", "blob", "data", "javascript"].contains(scheme) { return .allow }
		let main = action.targetFrame?.isMainFrame ?? false
		if LinkPolicy.isSignInGate(url, appHost: host, mainFrame: main, tapped: action.navigationType == .linkActivated) {
			windowFor(webView)?.needsSignIn()
			return .cancel
		}
		if ours(url) { return action.shouldPerformDownload ? .download : .allow }
		// frames inside build's page (the sandboxed HTML preview, a video embed) load where they are
		if !main, action.targetFrame != nil, scheme == "http" || scheme == "https" { return .allow }
		openOutside(url, action) // another site, mailto:, vscode:, buildapp: … if LinkPolicy allows it
		return .cancel
	}

	func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
		if !response.canShowMIMEType { return .download }
		if let h = response.response as? HTTPURLResponse, (h.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased().hasPrefix("attachment") { return .download }
		return .allow
	}

	func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
	func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
		let e = error as NSError
		if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return } // our own cancel, or a download
		windowFor(webView)?.loadFailed(e.localizedDescription)
	}
	func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { (webView.window as? ChromeWindow)?.pageChanged() } // a new document: its strip is unknown until it reports
	func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { windowFor(webView)?.syncChrome(); windowFor(webView)?.loaded() }
	func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() } // memory pressure or a crash: start again

	// MARK: windows

	func webView(_ webView: WKWebView, createWebViewWith cfg: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
		let url = action.request.url
		let src = action.sourceFrame as WKFrameInfo?
		// a window in the app only for build's own page; anything else asking (a frame inside it, a window it opened) gets no window,
		// and at most a web link the user clicked, in the browser
		guard let src, src.isMainFrame, LinkPolicy.isServer(origin(src), Prefs.serverURL) else {
			if let url, !url.absoluteString.isEmpty, url.scheme != "about" { openOutside(url, action) }
			else { NSLog("%@", "build: refused a new window from a frame that is not build's page") }
			return nil
		}
		if let url, !url.absoluteString.isEmpty, url.scheme != "about", !ours(url) { openOutside(url, action); return nil }
		let size = NSSize(width: f.width?.doubleValue ?? 1180, height: f.height?.doubleValue ?? 860)
		// from the Quick thought panel (⌘↩ on a chat: its own window): the panel goes, the app comes forward (the panel's app is not active)
		let fromPanel = windowFor(webView) is QuickThought
		if fromPanel { QuickThought.shared.hide(); NSApp.activate(ignoringOtherApps: true) }
		return PopupWindow.open(configuration: cfg, size: size, from: fromPanel ? nil : webView.window).web
	}
	func webViewDidClose(_ webView: WKWebView) { webView.window?.close() }

	// MARK: panels

	func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
		let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK")
		_ = await sheet(a, webView)
	}
	func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
		let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
		return await sheet(a, webView) == .alertFirstButtonReturn
	}
	func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo) async -> String? {
		let a = NSAlert(); a.messageText = prompt; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
		let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24)); f.stringValue = defaultText ?? ""; a.accessoryView = f
		a.window.initialFirstResponder = f
		return await sheet(a, webView) == .alertFirstButtonReturn ? f.stringValue : nil
	}
	private func sheet(_ a: NSAlert, _ w: WKWebView) async -> NSApplication.ModalResponse {
		guard let win = w.window else { return a.runModal() }
		return await withCheckedContinuation { c in a.beginSheetModal(for: win) { c.resume(returning: $0) } }
	}
	func webView(_ webView: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
		let o = NSOpenPanel()
		o.allowsMultipleSelection = p.allowsMultipleSelection; o.canChooseDirectories = p.allowsDirectories; o.canChooseFiles = true
		guard let win = webView.window else { return o.runModal() == .OK ? o.urls : nil }
		let r = await withCheckedContinuation { c in o.beginSheetModal(for: win) { c.resume(returning: $0) } }
		return r == .OK ? o.urls : nil
	}
	func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
		// only build's own page, on its own scheme and port, in the main frame
		guard let base = Prefs.serverURL, frame.isMainFrame, origin.host.lowercased() == host, origin.protocol == base.scheme,
			origin.port == (base.port ?? 0) || (base.port == nil && (origin.port == 443 || origin.port == 80)) else { return .deny }
		return .grant
	}

	// MARK: downloads

	func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
		let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
		let name = (suggestedFilename as NSString).lastPathComponent.isEmpty ? "download" : (suggestedFilename as NSString).lastPathComponent
		var url = dir.appendingPathComponent(name), n = 1
		let stem = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
		while FileManager.default.fileExists(atPath: url.path) { n += 1; url = dir.appendingPathComponent(ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)") }
		return url
	}
	func downloadDidFinish(_ download: WKDownload) {
		// bounce the Downloads stack in the Dock, as Safari does
		if let p = download.progress.fileURL?.path { DistributedNotificationCenter.default().post(name: .init("com.apple.DownloadFileFinished"), object: p) }
	}
	func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
		let a = NSAlert(); a.messageText = "Download failed"; a.informativeText = error.localizedDescription
		if let w = NSApp.keyWindow { a.beginSheetModal(for: w) } else { a.runModal() }
	}
}

/// The page → app messages (`webkit.messageHandlers.build.postMessage({t, …})`), only from the main frame of build's own server.
/// The Mac app takes: `push` (the page's notification button, Push.swift), `drag` (a press on an empty part of a top bar: ChromeWindow), `chrome` (the page's background colour and top-left strip) and `panel` (the Quick thought panel's page, QuickThought.swift). Conversation mode stays the page's own (browser) voice.
private final class WeakBridge: NSObject, WKScriptMessageHandler {
	func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
		MainActor.assumeIsolated {
			guard m.frameInfo.isMainFrame, let host = Prefs.serverURL?.host?.lowercased(), m.frameInfo.securityOrigin.host.lowercased() == host,
				let o = m.body as? [String: Any], let t = o["t"] as? String else { return }
			switch t {
			case "push":
				if (o["action"] as? String) == "enable" { Task { await Push.shared.enable() } } else { Task { await Push.shared.refresh(register: false) } }
			case "drag": (m.webView?.window as? ChromeWindow)?.dragFromPage()
			case "chrome":
				if let bg = o["bg"] as? String {
					let l = (o["lead"] as? Double).map { CGFloat($0) * (m.webView?.pageZoom ?? 1) }
					(m.webView?.window as? ChromeWindow)?.adopt(background: bg, lead: l)
				}
			case "ready": Task { await Push.shared.refresh(register: false) }
			case "panel": // only the Quick thought panel's own page (QuickThought.swift)
				if let q = m.webView.flatMap({ WebWindow.owners.object(forKey: $0) }) as? QuickThought { q.handle(o) }
			default: break
			}
		}
	}
}

/// A window showing build's page: the main window and the pop-ups share this (title follows the page, page keys from the menu).
@MainActor
class WebWindow: NSWindowController, NSWindowDelegate {
	let web: WKWebView
	private var titleWatch: NSKeyValueObservation?

	static let owners = NSMapTable<WKWebView, WebWindow>.weakToWeakObjects()

	init(web: WKWebView, window: NSWindow) {
		self.web = web
		super.init(window: window)
		WebWindow.owners.setObject(self, forKey: web)
		window.delegate = self
		window.tabbingMode = .disallowed
		titleWatch = web.observe(\.title, options: [.new]) { [weak self] w, _ in
			MainActor.assumeIsolated { let t = w.title ?? ""; self?.window?.title = t.isEmpty ? "Build" : t }
		}
	}
	required init?(coder: NSCoder) { fatalError() }

	/// The page hides the traffic-light inset in full screen (html.mac-fullscreen); a reload starts without the class, so say it again.
	func syncChrome() {
		let fs = window?.styleMask.contains(.fullScreen) ?? false
		web.evaluateJavaScript("document.documentElement.classList.toggle('mac-fullscreen', \(fs))", completionHandler: nil)
		(window as? ChromeWindow)?.positionLights()
	}
	func windowDidEnterFullScreen(_ n: Notification) { syncChrome() }
	func windowDidExitFullScreen(_ n: Notification) { syncChrome() }
	func windowDidResize(_ n: Notification) { (window as? ChromeWindow)?.positionLights() }
	func windowDidBecomeKey(_ n: Notification) { (window as? ChromeWindow)?.positionLights() }

	func needsSignIn() {}
	func loadFailed(_ why: String) {}
	func loaded() {}

	// MARK: menu actions (MainMenu.swift)

	/// A build page key from the menu bar (MainMenu.pageKeys). Pressed on the keyboard, the page has already had it (WKWebView offers key
	/// equivalents to the page before the menu), so nothing more happens; chosen with the mouse, the same key is typed into the page.
	@objc func pageKey(_ sender: NSMenuItem) {
		guard NSApp.currentEvent?.type != .keyDown, let k = sender.representedObject as? PageKey else { return }
		window?.makeFirstResponder(web)
		for type in [NSEvent.EventType.keyDown, .keyUp] {
			if let e = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: k.flags, timestamp: ProcessInfo.processInfo.systemUptime,
				windowNumber: window?.windowNumber ?? 0, context: nil, characters: k.chars, charactersIgnoringModifiers: k.plain, isARepeat: false, keyCode: k.code) {
				if type == .keyDown { web.keyDown(with: e) } else { web.keyUp(with: e) }
			}
		}
	}
	@objc func reloadPage(_ sender: Any?) { web.reload() }
	@objc func zoomIn(_ sender: Any?) { web.pageZoom = min(3, web.pageZoom + 0.1) }
	@objc func zoomOut(_ sender: Any?) { web.pageZoom = max(0.5, web.pageZoom - 0.1) }
	@objc func zoomReset(_ sender: Any?) { web.pageZoom = 1 }
}

/// One page key: what the page's handler sees (js/keys.js matches the character typed, or the key's position: `code`).
final class PageKey: NSObject {
	let code: UInt16, chars: String, plain: String, flags: NSEvent.ModifierFlags
	init(code: UInt16, chars: String, plain: String, flags: NSEvent.ModifierFlags) { self.code = code; self.chars = chars; self.plain = plain; self.flags = flags }
}

/// A tabless pop-up window for build's own `window.open` (Ben, 2026-12-15: the viewer's pop-out is "a tabless pop-up window"). Closing
/// it releases its web view at once.
@MainActor
final class PopupWindow: WebWindow {
	private static var live = Set<PopupWindow>()

	static func open(configuration: WKWebViewConfiguration, size: NSSize, from parent: NSWindow?) -> PopupWindow {
		let web = WebShell.shared.makeWebView(configuration)
		let w = ChromeWindow(size: NSSize(width: max(420, size.width), height: max(320, size.height)))
		w.contentView = web
		w.isReleasedWhenClosed = false
		w.title = "Build"
		if let p = parent { w.setFrameTopLeftPoint(NSPoint(x: p.frame.minX + 40, y: p.frame.maxY - 40)) } else { w.center() }
		let c = PopupWindow(web: web, window: w)
		live.insert(c)
		c.showWindow(nil)
		return c
	}
	func windowWillClose(_ notification: Notification) {
		web.stopLoading()
		web.loadHTMLString("", baseURL: nil)
		window?.contentView = nil
		Self.live.remove(self)
	}
	override func needsSignIn() { (NSApp.delegate as? AppDelegate)?.main.needsSignIn(); window?.close() }
}
