import CoreGraphics

/// Where the Quick thought panel goes (QuickThought.swift; Ben, 2026-12-21: "make the mac quick thought pop-up draggable around screen. it
/// should remember last position"). Pure geometry in AppKit's screen coordinates (origin bottom left), checked by Tests/PanelPlaceCheck.
enum PanelPlace {
	/// The sheet inside a panel of this size, in window coordinates, as app.css draws the Quick thought sheet on a desktop
	/// (`.sheet:has(.thoughtsheet.qf)`: 600 px wide, centred, 12% from the top, min(620 px, 80%) tall); `zoom` = the web view's pageZoom.
	static func sheet(in size: CGSize, zoom: CGFloat = 1) -> CGRect {
		let w = min(600 * zoom, size.width), h = min(620 * zoom, size.height * 0.8)
		return CGRect(x: (size.width - w) / 2, y: size.height * 0.88 - h, width: w, height: h)
	}

	/// The first place: centred at the top of a screen's visible frame.
	static func centred(_ size: CGSize, on screen: CGRect) -> CGRect {
		CGRect(x: screen.midX - size.width / 2, y: screen.maxY - size.height, width: size.width, height: size.height)
	}

	/// The panel at the saved top-left corner, moved so the sheet (the only part that is drawn) is wholly inside one screen's visible
	/// frame: the screen showing most of it. When none shows at least half of it (its display is gone, or a smaller one replaced it),
	/// the first place on `fallback` (the screen the mouse is on).
	static func restore(topLeft: CGPoint, size: CGSize, screens: [CGRect], fallback: CGRect, zoom: CGFloat = 1) -> CGRect {
		var f = CGRect(x: topLeft.x, y: topLeft.y - size.height, width: size.width, height: size.height)
		let s = sheet(in: size, zoom: zoom).offsetBy(dx: f.minX, dy: f.minY)
		func area(_ r: CGRect) -> CGFloat { r.isNull || r.isEmpty ? 0 : r.width * r.height }
		guard let best = screens.max(by: { area($0.intersection(s)) < area($1.intersection(s)) }), area(best.intersection(s)) >= area(s) / 2 else {
			return centred(size, on: fallback)
		}
		f.origin.x += nudge(s.minX, s.maxX, into: best.minX, best.maxX)
		f.origin.y += nudge(s.minY, s.maxY, into: best.minY, best.maxY)
		return f
	}

	/// How far to move a span so it lies inside another (centred on it when it is longer).
	static func nudge(_ lo: CGFloat, _ hi: CGFloat, into a: CGFloat, _ b: CGFloat) -> CGFloat {
		if hi - lo > b - a { return (a + b) / 2 - (lo + hi) / 2 }
		if lo < a { return a - lo }
		if hi > b { return b - hi }
		return 0
	}
}
