using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using BuildApp.Core;

namespace BuildApp;

/// Quick thought from anywhere (the global hot key, the tray, the window menu): the page's own Quick thought sheet (search, chat previews,
/// Tab through actions, attachments, Ctrl+Enter for a chat's own window, Undo …), as on the Mac (QuickThought.swift; build-harness
/// docs/features/macos-app.md "Quick thought: native vs page"). The window holds a web view of `<server>/?pop=1&panel=thought`, which
/// js/qt-panel.js turns into "only the sheet". The window is 900 × 780 like the Mac's panel (wide enough for the page's desktop layout,
/// so the sheet is exactly the in-window one), but WebView2 cannot be see-through to the desktop, so the window is clipped to the sheet
/// instead: the page reports where the sheet and its toast are (`{t:'panel', a:'rect', s:[x,y,w,h], toast:[…]}`) and a window region keeps
/// only those. The page says when to hide (`idle`), what to open in the main window (`open`), and when to show again without taking
/// the keyboard (`open-sheet`).
/// It is loaded a few seconds after the main page and kept (hidden, with whatever was typed), so the key shows it at once: a second page
/// process, as on the Mac.
sealed class QuickThought : WebWindow
{
	static readonly Size Full = new(900, 780); // logical px, as the Mac's
	bool pageReady, loading, wantShow, failed;

	public QuickThought()
	{
		// no frame and nothing drawn around it by Windows: the window is clipped to the sheet (Clip), and any border, corner or shadow Windows
		// drew would trace the whole 900 × 780 window instead, a ghost rectangle around the sheet (Ben's photo, 2026-12-21)
		FormBorderStyle = FormBorderStyle.None;
		ShowInTaskbar = false;
		TopMost = true;
		Text = "Quick thought";
		Size = new Size(Scale(Full.Width), Scale(Full.Height));
		Caption.Visible = false;
		View.DefaultBackgroundColor = Color.Transparent;
	}

	protected override CreateParams CreateParams
	{
		get { var p = base.CreateParams; p.ExStyle |= 0x80 /* WS_EX_TOOLWINDOW: not in Alt+Tab */; return p; }
	}

	// no frame at all: the whole window is the sheet; nothing resizes it but the page
	protected override void WndProc(ref Message m)
	{
		if (m.Msg == Native.WM_NCCALCSIZE && m.WParam != IntPtr.Zero) { m.Result = IntPtr.Zero; return; }
		if (m.Msg == Native.WM_NCHITTEST) { m.Result = Native.HTCLIENT; return; }
		base.WndProc(ref m);
	}
	protected override void LayoutChrome() { View.Bounds = new Rectangle(0, 0, ClientSize.Width, ClientSize.Height); Caption.Visible = false; }
	protected override void OnHandleCreated(EventArgs e)
	{
		base.OnHandleCreated(e); // ChromeForm asks for a border colour, rounded corners and the frame shadow: undo all three here
		Native.Dwm(Handle, Native.DWMWA_BORDER_COLOR, Native.DWMWA_COLOR_NONE);
		Native.Dwm(Handle, Native.DWMWA_WINDOW_CORNER_PREFERENCE, Native.DWMWCP_DONOTROUND);
		var none = new Native.MARGINS();
		try { Native.DwmExtendFrameIntoClientArea(Handle, ref none); } catch { }
		Native.Dwm(Handle, Native.DWMWA_NCRENDERING_POLICY, Native.DWMNCRP_DISABLED);
	}

	// no full screen here (F11 is blocked in AppKey): leaving it would put a sizable frame, and its border and shadow, back on
	public override void ElementFullScreen(bool on) { }

	public bool Showing => Visible;

	/// Load the page (once; again after a failure). `after`: seconds to wait, so the main page gets the start-up first.
	public async void Preload(double after = 0)
	{
		if (pageReady || loading || Prefs.ServerUri == null) return;
		loading = true;
		if (after > 0) await Task.Delay(TimeSpan.FromSeconds(after));
		await Ready;
		if (Prefs.ServerUri is not { } b) { loading = false; return; }
		View.CoreWebView2.Navigate(ServerAddress.Origin(b) + "/?pop=1&panel=thought");
	}

	/// A server change or sign-out: the old page goes.
	public void Reset()
	{
		pageReady = loading = wantShow = failed = false;
		HidePanel();
		View.CoreWebView2?.Navigate("about:blank");
	}

	public override void Loaded(Uri? u)
	{
		if (!WebShell.Ours(u)) return;
		pageReady = true; loading = false; failed = false;
		if (wantShow) { wantShow = false; TellPage(); }
	}
	public override void LoadFailed(Uri? u, string why)
	{
		pageReady = false; loading = false; failed = true;
		if (Visible) Note($"Quick thought could not load: {why} It tries again the next time you open it.");
	}
	public override void NeedsSignIn()
	{
		pageReady = loading = wantShow = false;
		HidePanel();
		AppMain.Current?.Main.NeedsSignIn();
	}

	public void Toggle() { if (Visible && ContainsFocus) HidePanel(); else ShowPanel(); }

	public void ShowPanel()
	{
		if (Prefs.ServerUri == null || !(AppMain.Current?.Main.PageReady ?? false))
		{
			// nothing to send to yet: the main window says why (first run, signed out)
			AppMain.Current?.Main.ShowMain();
			return;
		}
		if (failed || (!pageReady && !loading)) { failed = false; Preload(); }
		Place();
		if (!pageReady) Clip(null, null);
		Show();
		Activate();
		Native.SetForegroundWindow(Handle);
		View.Focus();
		if (pageReady) TellPage(); else wantShow = true;
	}

	public void HidePanel() { wantShow = false; if (Visible) Hide(); }

	static double[]? Nums(JsonNode? n) => n is JsonArray a && a.Count == 4 && a.All(x => x is JsonValue v && v.TryGetValue<double>(out _)) ? a.Select(x => (double)x!).ToArray() : null;

	/// Open or refocus the sheet (the page keeps any unsent text).
	async void TellPage(int tries = 0)
	{
		var r = await Run("window.buildQtPanel ? window.buildQtPanel.show('') : false");
		if (r == "true" || tries >= 20) return;
		await Task.Delay(250);
		TellPage(tries + 1);
	}

	/// Centred at the top of the screen the mouse is on (the sheet sits 12% down the window, as in the page).
	void Place()
	{
		var wa = Screen.FromPoint(Cursor.Position).WorkingArea;
		var w = Math.Min(Scale(Full.Width), wa.Width);
		var h = Math.Min(Scale(Full.Height), wa.Height);
		SetBounds(wa.Left + (wa.Width - w) / 2, wa.Top, w, h);
	}

	/// Clip the window to what the page shows: the sheet (rounded) and the toast. Nothing reported yet: nothing shown (the keyboard
	/// still goes to the page, which reports as soon as the sheet opens).
	void Clip(double[]? sheet, double[]? toast)
	{
		var k = View.ZoomFactor * DeviceDpi / 96.0;
		IntPtr rgn = Native.CreateRectRgn(0, 0, 0, 0);
		void Add(double[]? r, int radius)
		{
			if (r is not { Length: 4 } || r[2] <= 0 || r[3] <= 0) return;
			var part = Native.CreateRoundRectRgn((int)Math.Floor(r[0] * k), (int)Math.Floor(r[1] * k), (int)Math.Ceiling((r[0] + r[2]) * k) + 1, (int)Math.Ceiling((r[1] + r[3]) * k) + 1, (int)(radius * k), (int)(radius * k));
			Native.CombineRgn(rgn, rgn, part, 2 /* RGN_OR */);
			Native.DeleteObject(part);
		}
		Add(sheet, 32);
		Add(toast, 24);
		Native.SetWindowRgn(Handle, rgn, true); // the window owns rgn from here
	}

	/// The panel's page asks (js/qt-panel.js through the bridge; only this window's page is believed for `panel`).
	public override void Bridge(JsonObject o)
	{
		if ((string?)o["t"] != "panel") { base.Bridge(o); return; }
		switch ((string?)o["a"])
		{
			case "open":
				var h = (string?)o["hash"];
				if (h == null || !h.StartsWith("#/") || h.Length > 4000) return;
				HidePanel();
				AppMain.Current?.Main.Open(h);
				break;
			case "idle": HidePanel(); break;
			case "rect": Clip(Nums(o["s"]), Nums(o["toast"])); break;
			case "toast": break; // the region follows the toast (`rect`)
			case "open-sheet":
				// a failed send brings the sheet back: show it, but leave the keyboard where it is
				if (!Visible) { Place(); Native.ShowWindow(Handle, Native.SW_SHOWNOACTIVATE); }
				break;
		}
	}

	/// The panel stays up only while it (or something it opened: the file chooser, a dialog) has the keyboard.
	protected override void OnDeactivate(EventArgs e)
	{
		base.OnDeactivate(e);
		BeginInvoke(() =>
		{
			if (!Visible) return;
			var fg = Native.GetForegroundWindow();
			if (fg == Handle || Native.OwnedBy(fg, Handle)) return;
			HidePanel();
		});
	}
	protected override void OnFormClosing(FormClosingEventArgs e)
	{
		if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; HidePanel(); }
		base.OnFormClosing(e);
	}
	protected override bool AppKey(Keys keyData)
	{
		if (keyData == (Keys.Control | Keys.W)) { HidePanel(); return true; }
		return keyData is not (Keys.F11) && base.AppKey(keyData);
	}

	Label? note;
	void Note(string text)
	{
		note?.Dispose();
		var w = Scale(600);
		note = new Label { Text = text, ForeColor = Color.Gainsboro, BackColor = Color.FromArgb(0x26, 0x25, 0x22), Padding = new Padding(Scale(16)), AutoSize = false, Bounds = new Rectangle((Width - w) / 2, (int)(Height * 0.12), w, Scale(90)) };
		Controls.Add(note);
		note.BringToFront();
		Native.SetWindowRgn(Handle, Native.CreateRectRgn(note.Left, note.Top, note.Right, note.Bottom), true);
		VisibleChanged += (_, _) => { if (!Visible) { note?.Dispose(); note = null; } };
	}
}
