using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;

namespace BuildApp;

/// A window whose title bar is the page's own top bar (Ben, 2026-12-18: "native window with dark chrome (no separate bar)"; the Mac's
/// Chrome.swift). The caption is taken away in WM_NCCALCSIZE but the window keeps its frame styles, so it is still an ordinary Windows
/// window: Aero Snap, Win+arrows, the resize edges, the shadow, Windows 11's rounded corners. The page fills it to the top edge; its top
/// bars are marked `app-region: drag` (js/win-chrome.js), which WebView2 turns into real title-bar behaviour (drag, double-click to
/// maximise, right-click for the window menu). Minimise / maximise / close are drawn here (CaptionButtons) over the page's top bar in
/// the page's own colour. A thin strip above the page (TopInset) is left for the top resize edge, which the page's own child window
/// would otherwise swallow.
class ChromeForm : Form
{
	public Color Bg { get; private set; } = Ui.Dark;
	protected readonly CaptionButtons Caption;
	public bool FullScreen { get; private set; }
	FormWindowState wasState;

	public ChromeForm()
	{
		AutoScaleMode = AutoScaleMode.Dpi;
		BackColor = Bg;
		ForeColor = Color.Gainsboro;
		Text = "Build";
		Icon = AppIcon.Main;
		StartPosition = FormStartPosition.Manual;
		Caption = new CaptionButtons(this);
		Controls.Add(Caption);
	}

	protected int Scale(int px) => (int)Math.Round(px * DeviceDpi / 96.0);
	/// The strip left at the top for the resize edge (none when maximised or full screen: nothing to resize from there).
	public int TopInset => FullScreen || WindowState == FormWindowState.Maximized ? 0 : Scale(2);

	protected override void OnHandleCreated(EventArgs e)
	{
		base.OnHandleCreated(e);
		Native.Dwm(Handle, Native.DWMWA_USE_IMMERSIVE_DARK_MODE, Ui.IsDark(Bg) ? 1 : 0);
		Native.Dwm(Handle, Native.DWMWA_WINDOW_CORNER_PREFERENCE, Native.DWMWCP_ROUND);
		Native.Dwm(Handle, Native.DWMWA_BORDER_COLOR, Native.ColorRef(ControlPaint.Light(Bg, 0.15f)));
		// keeps the DWM shadow on a window whose caption is gone
		var m = new Native.MARGINS { top = 1 };
		try { Native.DwmExtendFrameIntoClientArea(Handle, ref m); } catch { }
		Native.SetWindowPos(Handle); // re-run WM_NCCALCSIZE now that we take the caption away
	}

	protected override void WndProc(ref Message m)
	{
		if (m.Msg == Native.WM_NCCALCSIZE && m.WParam != IntPtr.Zero && !FullScreen && FormBorderStyle != FormBorderStyle.None)
		{
			var p = Marshal.PtrToStructure<Native.NCCALCSIZE_PARAMS>(m.LParam);
			var top = p.rgrc0.top;
			base.WndProc(ref m); // the default frame: left, right and bottom edges stay
			p = Marshal.PtrToStructure<Native.NCCALCSIZE_PARAMS>(m.LParam);
			// no caption, no top border; maximised windows hang their frame off the screen, so keep that much off the top
			p.rgrc0.top = top + (WindowState == FormWindowState.Maximized ? FrameY() : 0);
			Marshal.StructureToPtr(p, m.LParam, false);
			m.Result = IntPtr.Zero;
			return;
		}
		if (m.Msg == Native.WM_NCHITTEST && !FullScreen && FormBorderStyle != FormBorderStyle.None)
		{
			base.WndProc(ref m);
			if ((int)m.Result == Native.HTCLIENT && WindowState != FormWindowState.Maximized)
			{
				var pt = PointToClient(new Point((short)(m.LParam.ToInt64() & 0xFFFF), (short)((m.LParam.ToInt64() >> 16) & 0xFFFF)));
				var edge = Scale(6);
				if (pt.Y < Math.Max(TopInset, 1) + Scale(1)) m.Result = pt.X < edge ? Native.HTTOPLEFT : pt.X > ClientSize.Width - edge ? Native.HTTOPRIGHT : Native.HTTOP;
			}
			return;
		}
		if (m.Msg == Native.WM_SYSCOMMAND && SysMenu.Handle(this, (int)(m.WParam.ToInt64() & 0xFFF0))) return;
		base.WndProc(ref m);
	}

	int FrameY()
	{
		var dpi = (uint)DeviceDpi;
		try { return Native.GetSystemMetricsForDpi(Native.SM_CYSIZEFRAME, dpi) + Native.GetSystemMetricsForDpi(Native.SM_CXPADDEDBORDER, dpi); }
		catch { return Scale(8); }
	}

	protected override void OnResize(EventArgs e) { base.OnResize(e); LayoutChrome(); }
	protected override void OnActivated(EventArgs e) { base.OnActivated(e); Caption.Invalidate(); }
	protected override void OnDeactivate(EventArgs e) { base.OnDeactivate(e); Caption.Invalidate(); }

	/// Place the page and the caption buttons. Subclasses with a page override PageBounds.
	protected virtual void LayoutChrome()
	{
		Caption.Visible = !FullScreen;
		Caption.Height = Math.Clamp(Scale(CaptionHeight), Scale(28), Scale(56));
		Caption.Width = Scale(46) * 3;
		Caption.Location = new Point(ClientSize.Width - Caption.Width, 0);
		Caption.BringToFront();
		Caption.Invalidate(); // maximise ⇄ restore glyph
	}
	/// Logical px: the page's top bar height when it says (js/win-chrome.js), else a usual caption.
	public int CaptionHeight { get; private set; } = 38;

	/// The page's background colour and top bar height (`{t:'chrome', bg, cap}` from js/win-chrome.js).
	public void Adopt(string css, double? cap)
	{
		if (cap is > 0 and < 400) CaptionHeight = (int)Math.Round(cap.Value);
		if (Ui.ParseCss(css) is { } c && c != Bg)
		{
			Bg = c; BackColor = c;
			if (IsHandleCreated)
			{
				Native.Dwm(Handle, Native.DWMWA_USE_IMMERSIVE_DARK_MODE, Ui.IsDark(c) ? 1 : 0);
				Native.Dwm(Handle, Native.DWMWA_BORDER_COLOR, Native.ColorRef(Ui.IsDark(c) ? ControlPaint.Light(c, 0.15f) : ControlPaint.Dark(c, 0.08f)));
			}
		}
		LayoutChrome();
		Caption.Invalidate();
	}

	public void ToggleMaximize() => WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;

	/// F11: the page takes the whole screen; the caption buttons go (Esc or F11 again comes back).
	public virtual void ToggleFullScreen()
	{
		if (!FullScreen) { wasState = WindowState; FullScreen = true; FormBorderStyle = FormBorderStyle.None; WindowState = FormWindowState.Normal; WindowState = FormWindowState.Maximized; }
		else { FullScreen = false; FormBorderStyle = FormBorderStyle.Sizable; WindowState = wasState; }
		LayoutChrome();
		FullScreenChanged();
	}
	protected virtual void FullScreenChanged() { }
}

/// Minimise / maximise (restore) / close, drawn in the page's colour like Windows 11's own caption buttons (46 px wide each, Segoe
/// Fluent Icons or MDL2 glyphs, close turns red under the mouse).
sealed class CaptionButtons : Control
{
	readonly ChromeForm owner;
	int hot = -1, down = -1;
	static readonly string GlyphFont = FontFamily.Families.Any(f => f.Name == "Segoe Fluent Icons") ? "Segoe Fluent Icons" : "Segoe MDL2 Assets";

	public CaptionButtons(ChromeForm owner)
	{
		this.owner = owner;
		SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
		TabStop = false;
		AccessibleRole = AccessibleRole.TitleBar;
	}

	int At(Point p) => p.X < 0 || p.Y < 0 || p.Y >= Height ? -1 : Math.Min(2, p.X * 3 / Math.Max(1, Width));
	protected override void OnMouseMove(MouseEventArgs e) { var h = At(e.Location); if (h != hot) { hot = h; Invalidate(); } }
	protected override void OnMouseLeave(EventArgs e) { hot = -1; Invalidate(); }
	protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { down = At(e.Location); Invalidate(); } }
	protected override void OnMouseUp(MouseEventArgs e)
	{
		var was = down; down = -1; Invalidate();
		if (e.Button != MouseButtons.Left || was < 0 || was != At(e.Location)) return;
		switch (was)
		{
			case 0: owner.WindowState = FormWindowState.Minimized; break;
			case 1: owner.ToggleMaximize(); break;
			case 2: owner.Close(); break;
		}
	}

	protected override void OnPaint(PaintEventArgs e)
	{
		var g = e.Graphics;
		var bg = owner.Bg;
		var dark = Ui.IsDark(bg);
		g.Clear(bg);
		var w = Width / 3;
		var fg = dark ? Color.FromArgb(owner.ContainsFocus ? 235 : 130, 255, 255, 255) : Color.FromArgb(owner.ContainsFocus ? 230 : 120, 0, 0, 0);
		string[] glyph = ["\uE921", owner.WindowState == FormWindowState.Maximized ? "\uE923" : "\uE922", "\uE8BB"];
		g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
		using var font = new Font(GlyphFont, 7.5f, FontStyle.Regular, GraphicsUnit.Point);
		for (var i = 0; i < 3; i++)
		{
			var r = new Rectangle(i * w, 0, i == 2 ? Width - 2 * w : w, Height);
			var c = fg;
			if (i == hot || i == down)
			{
				Color fill = i == 2 ? Color.FromArgb(down == 2 ? 0x94 : 0xC4, down == 2 ? 0x1B : 0x2B, down == 2 ? 0x0F : 0x1C)
					: dark ? Color.FromArgb(down == i ? 22 : 15, 255, 255, 255) : Color.FromArgb(down == i ? 18 : 10, 0, 0, 0);
				using var b = new SolidBrush(fill);
				g.FillRectangle(b, r);
				if (i == 2) c = Color.White;
			}
			TextRenderer.DrawText(g, glyph[i], font, r, c, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
		}
	}
}

/// The window menu (Alt+Space, or a right-click on the page's top bar): Windows' own items plus the app's.
static class SysMenu
{
	public const int Reload = 0x1110, ZoomIn = 0x1120, ZoomOut = 0x1130, ZoomReset = 0x1140, QuickThought = 0x1150, Settings = 0x1160, Updates = 0x1170, Quit = 0x1180, FullScreen = 0x1190;

	public static void Add(Form f)
	{
		var m = Native.GetSystemMenu(f.Handle, false);
		if (m == IntPtr.Zero) return;
		Native.AppendMenuW(m, Native.MF_SEPARATOR, 0, null);
		Native.AppendMenuW(m, Native.MF_STRING, Reload, "Reload page\tF5");
		Native.AppendMenuW(m, Native.MF_STRING, ZoomIn, "Zoom in\tCtrl+=");
		Native.AppendMenuW(m, Native.MF_STRING, ZoomOut, "Zoom out\tCtrl+-");
		Native.AppendMenuW(m, Native.MF_STRING, ZoomReset, "Actual size\tCtrl+0");
		Native.AppendMenuW(m, Native.MF_STRING, FullScreen, "Full screen\tF11");
		Native.AppendMenuW(m, Native.MF_SEPARATOR, 0, null);
		Native.AppendMenuW(m, Native.MF_STRING, QuickThought, "Quick thought…");
		Native.AppendMenuW(m, Native.MF_STRING, Settings, "Build app settings…");
		Native.AppendMenuW(m, Native.MF_STRING, Updates, "Check for updates…");
		Native.AppendMenuW(m, Native.MF_STRING, Quit, "Quit Build");
	}

	public static bool Handle(ChromeForm f, int cmd)
	{
		var w = f as WebWindow;
		switch (cmd)
		{
			case Reload: w?.ReloadPage(); return true;
			case ZoomIn: w?.Zoom(+1); return true;
			case ZoomOut: w?.Zoom(-1); return true;
			case ZoomReset: w?.Zoom(0); return true;
			case FullScreen: f.ToggleFullScreen(); return true;
			case QuickThought: AppMain.Current?.QuickThought(); return true;
			case Settings: AppMain.Current?.ShowSettings(); return true;
			case Updates: AppMain.Current?.CheckForUpdates(true); return true;
			case Quit: AppMain.Current?.Quit(); return true;
		}
		return false;
	}
}

static class AppIcon
{
	public static readonly Icon Main = Load();
	static Icon Load()
	{
		using var s = typeof(AppIcon).Assembly.GetManifestResourceStream("build.ico");
		return s != null ? new Icon(s) : SystemIcons.Application;
	}
	public static Icon Sized(int px) => new(Main, new Size(px, px));
}
