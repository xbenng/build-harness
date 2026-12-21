// Table test for Sources/PanelPlace.swift (not part of any Xcode target). Run on the Mac:
//   swiftc -o /tmp/panelplace Sources/PanelPlace.swift Tests/PanelPlaceCheck/main.swift && /tmp/panelplace
import CoreGraphics
import Foundation

var failed = 0, ran = 0
func same(_ name: String, _ got: CGRect, _ want: CGRect) {
	ran += 1
	if abs(got.minX - want.minX) > 0.01 || abs(got.minY - want.minY) > 0.01 || got.size != want.size { failed += 1; print("FAIL \(name): \(got), want \(want)") }
}
let size = CGSize(width: 900, height: 780)
let laptop = CGRect(x: 0, y: 0, width: 1512, height: 944) // visible frame: menu bar and Dock taken off
let right = CGRect(x: 1512, y: 0, width: 2560, height: 1415)
let at = { (x: CGFloat, top: CGFloat) in CGRect(x: x, y: top - 780, width: 900, height: 780) }

// the sheet inside the panel: 600 x 620, centred, 12% down
same("sheet", PanelPlace.sheet(in: size), CGRect(x: 150, y: 686.4 - 620, width: 600, height: 620))
same("centred", PanelPlace.centred(size, on: laptop), at(306, 944))
// a saved place wholly on a screen stays put
same("kept", PanelPlace.restore(topLeft: CGPoint(x: 200, y: 900), size: size, screens: [laptop], fallback: laptop), at(200, 900))
// the transparent margin may hang off the edge: only the sheet must be inside (sheet x 150...750 from the panel's left)
same("margin off left", PanelPlace.restore(topLeft: CGPoint(x: -120, y: 944), size: size, screens: [laptop], fallback: laptop), at(-120, 944))
// the sheet partly off the right edge: moved back in
same("off right", PanelPlace.restore(topLeft: CGPoint(x: 800, y: 944), size: size, screens: [laptop], fallback: laptop), at(762, 944))
// the sheet's top above the visible frame (under the menu bar): moved down so the sheet's top is at the frame's top
// panel top 1000: sheet top = 1000 - 93.6 = 906.4 (inside 944): kept; panel top 1100: sheet top 1006.4 -> down 62.4
same("under the menu bar", PanelPlace.restore(topLeft: CGPoint(x: 300, y: 1100), size: size, screens: [laptop], fallback: laptop), at(300, 1037.6))
// on the second display, then that display is gone: back to the first place on the mouse's screen
same("display gone", PanelPlace.restore(topLeft: CGPoint(x: 2400, y: 1300), size: size, screens: [laptop], fallback: laptop), at(306, 944))
// still there: kept
same("display there", PanelPlace.restore(topLeft: CGPoint(x: 2400, y: 1300), size: size, screens: [laptop, right], fallback: laptop), at(2400, 1300))
// straddling two screens: on the one showing most of the sheet, nudged wholly onto it (sheet 1350...1950: mostly on the right one)
same("straddle", PanelPlace.restore(topLeft: CGPoint(x: 1200, y: 1300), size: size, screens: [laptop, right], fallback: laptop), at(1362, 1300))
// a screen too short for the whole sheet: centred on it vertically
let tiny = CGRect(x: 0, y: 0, width: 1024, height: 500)
let r = PanelPlace.restore(topLeft: CGPoint(x: 100, y: 500), size: size, screens: [tiny], fallback: tiny)
ran += 1; let s = PanelPlace.sheet(in: size).offsetBy(dx: r.minX, dy: r.minY)
if abs(s.midY - tiny.midY) > 0.01 { failed += 1; print("FAIL tiny: sheet mid \(s.midY), want \(tiny.midY)") }
// the page zoomed to 150%: the sheet grows with it (900 wide, capped by the panel; 930 tall, capped at 80% = 624)
same("zoom 1.5", PanelPlace.sheet(in: size, zoom: 1.5), CGRect(x: 0, y: 686.4 - 624, width: 900, height: 624))
// …and a place that kept a 600 px sheet inside now nudges the wider one in (sheet 300...1200 at x 300: past 1512? no; at x 700: 700...1600 -> -88)
same("zoom 1.5 nudged", PanelPlace.restore(topLeft: CGPoint(x: 700, y: 944), size: size, screens: [laptop], fallback: laptop, zoom: 1.5), at(612, 944))
// nudge
ran += 1; if PanelPlace.nudge(10, 20, into: 0, 100) != 0 || PanelPlace.nudge(-5, 5, into: 0, 100) != 5 || PanelPlace.nudge(95, 105, into: 0, 100) != -5 { failed += 1; print("FAIL nudge") }

print(failed == 0 ? "ok \(ran) checks" : "\(failed) of \(ran) FAILED")
exit(failed == 0 ? 0 : 1)
