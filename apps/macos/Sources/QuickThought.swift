import AppKit
import WebKit

/// Quick thought from anywhere (the global hot key, the menus): the page's own Quick thought sheet (js/chat-sheets.js thoughtSheet and
/// js/quick-find.js: search, chat previews, Tab through actions, attachments, ⌥↩ new line, ⌘↩ new window, Undo …) floating over whatever
/// app is in front, like Spotlight (docs/features/macos-app.md, "Quick thought: native vs page"). Nothing of it is native but the window:
/// a transparent, borderless, non-activating panel holding a web view of `<server>/?pop=1&panel=thought`, which js/qt-panel.js turns
/// into "only the sheet". The page tells the app when to hide, when to show again (a failed send) and what to open in the main window
/// (`{t:'panel', a: 'open' | 'idle' | 'toast' | 'open-sheet'}`, WebShell's bridge → `handle(_:)`); the app tells the page to open or
/// refocus the sheet each time the key is pressed (`window.buildQtPanel.show(text)`).
/// The page is loaded a few seconds after the main one and kept (hidden, with whatever was typed), so the key shows it at once. That is
/// a second page process: about the main page's footprint while idle (see Settings' memory line for the main one).
/// It can be dragged anywhere (Ben, 2026-12-21: "make the mac quick thought pop-up draggable around screen. it should remember last
/// position"): by the sheet's title row (QTPanel, at once, from the rectangle the page reports) or by any empty part of the sheet (the
/// page's `drag`); a double-click on the title row puts it back in the first place. The last place is kept across launches
/// (Prefs.qtTopLeft) and checked against the screens on every show and every display change (PanelPlace).
@MainActor
final class QuickThought: WebWindow {
	static let shared = QuickThought()

	private static let full = NSSize(width: 900, height: 780) // wide enough for the page's desktop layout: the sheet is 600 px, centred
	private static let strip: CGFloat = 130 // a toast alone (Undo for Send here)
	private var pageReady = false, loading = false, wantShow = false, failed = false
	private var fullFrame = NSRect.zero
	private var note: NSView?
	private var placing = false // our own setFrame: not a move to remember
	private var panel: QTPanel? { window as? QTPanel }

	private init() {
		let web = WebShell.shared.makeWebView()
		let p = QTPanel(contentRect: NSRect(origin: .zero, size: Self.full), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
		p.isOpaque = false
		p.backgroundColor = .clear
		p.hasShadow = false // the page draws the sheet's own shadow
		p.level = .floating
		p.isFloatingPanel = true
		p.hidesOnDeactivate = false
		p.becomesKeyOnlyIfNeeded = false
		p.isMovable = true // performDrag needs it; a borderless panel has no title bar for the system to drag by
		p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
		p.isReleasedWhenClosed = false
		p.contentView = web
		super.init(web: web, window: p)
		p.onGrip = { [weak self] e in self?.grabbed(e) }
		NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
			MainActor.assumeIsolated { guard let self, self.visible, let p = self.window, p.frame.height > Self.strip else { return }; self.place(full: true) }
		}
	}
	required init?(coder: NSCoder) { fatalError() }

	var visible: Bool { window?.isVisible ?? false }

	// MARK: loading

	/// Load the page (once; again after a failure). `after`: seconds to wait, so the main page gets the start-up first.
	func preload(after: TimeInterval = 0) {
		guard !pageReady, !loading, Prefs.serverURL != nil else { return }
		loading = true
		DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak self] in self?.load() }
	}
	private func load() {
		guard let base = Prefs.serverURL else { loading = false; return }
		var r = URLRequest(url: URL(string: base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/?pop=1&panel=thought") ?? base)
		r.cachePolicy = .useProtocolCachePolicy
		web.load(r)
	}
	override func loaded() {
		guard web.url?.host?.lowercased() == Prefs.serverURL?.host?.lowercased() else { return }
		pageReady = true; loading = false; failed = false
		note?.removeFromSuperview(); note = nil
		if wantShow { wantShow = false; tellPage() }
	}
	override func loadFailed(_ why: String) {
		pageReady = false; loading = false; failed = true
		guard visible else { return }
		say("Quick thought could not load: \(why). It tries again the next time you open it.")
	}
	override func needsSignIn() {
		pageReady = false; loading = false; wantShow = false
		hide()
		(NSApp.delegate as? AppDelegate)?.main.needsSignIn()
	}

	/// A small native message in the panel when the page is not there (a server that is down, a sign-in that ran out).
	private func say(_ text: String) {
		note?.removeFromSuperview()
		let label = NSTextField(wrappingLabelWithString: text)
		label.font = .systemFont(ofSize: 13); label.textColor = .labelColor
		let bg = NSVisualEffectView()
		bg.material = .popover; bg.blendingMode = .behindWindow; bg.state = .active
		bg.wantsLayer = true; bg.layer?.cornerRadius = 12; bg.layer?.masksToBounds = true
		label.translatesAutoresizingMaskIntoConstraints = false; bg.translatesAutoresizingMaskIntoConstraints = false
		bg.addSubview(label)
		web.addSubview(bg)
		NSLayoutConstraint.activate([
			bg.topAnchor.constraint(equalTo: web.topAnchor, constant: 96), bg.centerXAnchor.constraint(equalTo: web.centerXAnchor), bg.widthAnchor.constraint(equalToConstant: 480),
			label.leadingAnchor.constraint(equalTo: bg.leadingAnchor, constant: 16), label.trailingAnchor.constraint(equalTo: bg.trailingAnchor, constant: -16),
			label.topAnchor.constraint(equalTo: bg.topAnchor, constant: 14), label.bottomAnchor.constraint(equalTo: bg.bottomAnchor, constant: -14),
		])
		note = bg
	}

	// MARK: showing

	func toggle() { if visible, window?.isKeyWindow == true { hide() } else { show() } }

	func show() {
		guard let p = window else { return }
		if failed || (!pageReady && !loading) { pageReady = false; loading = false; failed = false; note?.removeFromSuperview(); note = nil; preload() }
		place(full: true)
		p.makeKeyAndOrderFront(nil)
		p.makeFirstResponder(web)
		if pageReady { tellPage() } else { wantShow = true }
	}
	func hide() { wantShow = false; window?.orderOut(nil) }

	/// Open or refocus the sheet; the unsent text an older version kept natively goes in once.
	private func tellPage(_ tries: Int = 0) {
		let draft = Prefs.draft
		let arg = String(data: try! JSONSerialization.data(withJSONObject: [draft]), encoding: .utf8)!.dropFirst().dropLast()
		web.evaluateJavaScript("window.buildQtPanel ? window.buildQtPanel.show(\(arg)) : false") { [weak self] r, _ in
			MainActor.assumeIsolated {
				if (r as? Bool) == true { Prefs.draft = ""; return }
				if tries < 20 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self?.tellPage(tries + 1) } }
			}
		}
	}

	/// The panel's place: where it was last dragged to (kept on a screen that still exists), else centred at the top of the screen the
	/// mouse is on (the sheet sits 12% down the window, as in the page); a toast alone shrinks it to a strip at the window's bottom edge,
	/// where the toast is.
	private func place(full: Bool) {
		guard let p = window else { return }
		placing = true; defer { placing = false }
		if full {
			let scr = NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main
			let f = scr?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
			let fit = { (s: NSRect) in NSSize(width: min(Self.full.width, s.width), height: min(Self.full.height, s.height)) }
			let screens = NSScreen.screens.map(\.visibleFrame), z = web.pageZoom
			if let tl = Prefs.qtTopLeft {
				// the remembered place (on whichever screen it is), sized for the screen it lands on
				var r = PanelPlace.restore(topLeft: tl, size: fit(f), screens: screens, fallback: f, zoom: z)
				if let on = screens.max(by: { $0.intersection(r).width * $0.intersection(r).height < $1.intersection(r).width * $1.intersection(r).height }), fit(on) != r.size {
					r = PanelPlace.restore(topLeft: tl, size: fit(on), screens: screens, fallback: f, zoom: z)
				}
				fullFrame = r
			} else {
				fullFrame = PanelPlace.centred(fit(f), on: f)
			}
			p.setFrame(fullFrame, display: true)
		} else if fullFrame != .zero {
			p.setFrame(NSRect(x: fullFrame.minX, y: fullFrame.minY, width: fullFrame.width, height: Self.strip), display: true)
		}
	}

	// MARK: dragging

	/// A press on the title row (QTPanel) or on an empty part of the sheet (the page's `drag`): the system moves the panel while the
	/// button is down; a double-click puts it back in the first place.
	private func grabbed(_ e: NSEvent) {
		guard let p = window, p.frame.height > Self.strip else { return }
		if e.clickCount >= 2 { Prefs.qtTopLeft = nil; place(full: true); return }
		p.makeKey() // a press on the title row never reaches AppKit's own click handling
		p.performDrag(with: e) // returns once the button is up
		if p.frame.height > Self.strip, p.frame != fullFrame { remember(p.frame) } // the last step, in case it moved after the release
	}
	func windowDidMove(_ n: Notification) {
		// only the user's own drags (the button is down): not our setFrame, nor AppKit moving it off a display that went away
		guard !placing, NSEvent.pressedMouseButtons & 1 != 0, let p = window, p.isVisible, p.frame.height > Self.strip else { return }
		remember(p.frame)
	}
	private func remember(_ f: NSRect) { fullFrame = f; Prefs.qtTopLeft = NSPoint(x: f.minX, y: f.maxY) }
	/// The page's rectangles (CSS pixels from the top left) in the window's own coordinates.
	private func rect(_ v: Any?) -> NSRect? {
		guard let a = v as? [Double], a.count == 4 else { return nil }
		let z = web.pageZoom, h = web.bounds.height
		return NSRect(x: a[0] * z, y: h - (a[1] + a[3]) * z, width: a[2] * z, height: a[3] * z)
	}

	// MARK: the panel's page asks (WebShell's bridge)

	func handle(_ o: [String: Any]) {
		switch o["a"] as? String {
		case "open":
			guard let h = o["hash"] as? String, h.hasPrefix("#/"), h.count < 4000 else { return }
			hide()
			(NSApp.delegate as? AppDelegate)?.main.open(link: h)
		case "idle": hide()
		case "toast": if visible { place(full: false) }
		case "rect": // the title row to drag by and the ✕ inside it (js/qt-panel.js; the Windows app clips its window to the same report)
			panel?.grip = rect(o["g"]) ?? .zero
			panel?.closeBox = rect(o["c"])?.insetBy(dx: -4, dy: -4) ?? .zero
		case "drag": // a press on an empty part of the sheet; it arrives after the press, so only while the button is still down
			if let e = panel?.lastDown, e.clickCount >= 2 || NSEvent.pressedMouseButtons & 1 != 0 { grabbed(e) }
		case "open-sheet":
			// a failed send brings the sheet back: show it, but leave the keyboard where it is
			guard let p = window else { return }
			if !visible || p.frame.height < Self.full.height { place(full: true); p.orderFrontRegardless() }
		default: break
		}
	}

	// MARK: the panel stays up only while it has the keyboard

	func windowDidResignKey(_ n: Notification) {
		DispatchQueue.main.async { [weak self] in // a sheet (Attach's file chooser, an alert) takes the key for a moment: not a reason to go
			guard let self, let p = self.window, p.isVisible, !p.isKeyWindow, p.attachedSheet == nil, NSApp.modalWindow == nil else { return }
			self.hide()
		}
	}
	func windowShouldClose(_ sender: NSWindow) -> Bool { hide(); return false }
}

/// A transparent panel that still takes the keyboard (the app behind keeps its place in front). The app is not active while it is up, so
/// the main menu's ⌘C ⌘V ⌘X ⌘A ⌘Z may never see their keys: they go to the page's web view here (paste keeps the page's own paste event,
/// with its files).
private final class QTPanel: NSPanel {
	override var canBecomeKey: Bool { true }
	override var canBecomeMain: Bool { false }
	var grip = NSRect.zero, closeBox = NSRect.zero // window coordinates, from the page (QuickThought.handle "rect")
	var onGrip: ((NSEvent) -> Void)?
	private(set) var lastDown: NSEvent?
	override func sendEvent(_ e: NSEvent) {
		if e.type == .leftMouseDown {
			lastDown = e
			let p = e.locationInWindow
			if grip.contains(p), !closeBox.contains(p) { onGrip?(e); return } // the title row drags at once: the page never sees the press
		}
		if e.type == .keyDown, e.modifierFlags.intersection([.command, .option, .control]) == .command, let k = e.charactersIgnoringModifiers?.lowercased() {
			let shift = e.modifierFlags.contains(.shift)
			var sel: Selector?
			switch k {
			case "c" where !shift: sel = #selector(NSText.copy(_:))
			case "v" where !shift: sel = #selector(NSText.paste(_:))
			case "x" where !shift: sel = #selector(NSText.cut(_:))
			case "a" where !shift: sel = #selector(NSText.selectAll(_:))
			case "z": sel = shift ? Selector(("redo:")) : Selector(("undo:"))
			case "w" where !shift: orderOut(nil); return
			default: break
			}
			if let sel, let r = firstResponder, r.tryToPerform(sel, with: nil) { return }
		}
		super.sendEvent(e)
	}
}
