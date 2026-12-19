using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Text.Json.Nodes;

namespace BuildApp;

/// The tray icon and the taskbar badge (the Mac's StatusMenu.swift: menu-bar item + Dock badge). Both come from build's widget snapshot
/// (GET /api/widget?n=12, lib/widget.mjs: the sidebar's own list, pinned then recent, each chat need | run | unread | idle, and `all`
/// counts over every chat), read every 20 s while signed in, on opening the menu, and pushed over the app's stream when the list changes.
/// - The icon: build's icon with a mark: needs you (the count, in a red badge), working (a blue dot), unread (a white dot); signed out
///   shows a grey mark.
/// - Left click: open Build. Right click: chats that need you, then pinned, then recent; Quick thought; Open Build; Settings; updates; Quit.
/// - The taskbar button's overlay: chats that need you (plus unread ones, a Settings choice), the number build's own badge uses.
sealed class Tray : IDisposable
{
	sealed record Row(string Id, string Title, string Project, string State, bool Pinned);
	readonly NotifyIcon icon = new() { Text = "Build", Visible = false };
	readonly ContextMenuStrip menu = new() { ShowImageMargin = false, Renderer = new DarkRenderer() };
	readonly System.Windows.Forms.Timer timer = new() { Interval = 20_000 };
	List<Row> rows = [];
	Dictionary<string, int> counts = [];
	bool signedOut;
	Icon? drawn;
	string lastKey = "";
	Native.ITaskbarList3? taskbar;

	public Tray()
	{
		menu.Opening += (_, e) => { Fill(); _ = Poll(); e.Cancel = false; };
		icon.ContextMenuStrip = menu;
		icon.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) AppMain.Current?.Main.ShowMain(); };
		icon.BalloonTipClicked += (_, _) => AppMain.Current?.Main.ShowMain();
		timer.Tick += async (_, _) => await Poll();
	}

	public void Install()
	{
		Paint();
		icon.Visible = true;
		timer.Start();
		_ = Poll();
	}

	public async Task Poll()
	{
		if (Prefs.ServerUri == null) { rows = []; counts = []; Paint(); return; }
		try { Apply(await Api.GetJson("/api/widget?n=12")); signedOut = false; }
		catch (Api.SignedOut) { signedOut = true; rows = []; counts = []; Paint(); }
		catch (Exception e) { Log.Write($"tray poll: {e.Message}"); }
	}

	/// A snapshot from /api/widget or the stream's `widget` event.
	public void Apply(JsonNode? o)
	{
		if (o is not JsonObject obj) return;
		var list = obj["rows"] as JsonArray ?? [];
		rows = list.OfType<JsonObject>().Where(r => r["id"] is JsonValue).Select(r => new Row(
			(string?)r["id"] ?? "", (string?)r["title"] ?? "Chat", (string?)r["project"] ?? "", (string?)r["state"] ?? "idle", r["pinned"] is JsonValue p && p.TryGetValue<bool>(out var b) && b)).ToList();
		// `all` (every chat) is newer than the rest of the snapshot; an older build only has the listed rows to count
		if (obj["all"] is JsonObject all) counts = all.Where(kv => kv.Value is JsonValue v && v.TryGetValue<int>(out _)).ToDictionary(kv => kv.Key, kv => (int)kv.Value!);
		else counts = rows.GroupBy(r => r.State).ToDictionary(g => g.Key, g => g.Count());
		Paint();
	}

	/// A one-line message from the tray (update results asked for by hand).
	public void Notify(string text) { icon.BalloonTipTitle = "Build"; icon.BalloonTipText = text; icon.ShowBalloonTip(5000); }

	public void SignedOutNow() { signedOut = true; rows = []; counts = []; Paint(); }

	int C(string k) => counts.TryGetValue(k, out var n) ? n : 0;
	public int Badge => C("need") + (Prefs.Now.BadgeUnread ? C("unread") : 0);

	void Paint()
	{
		var need = C("need"); var run = C("run"); var unread = C("unread");
		var tip = signedOut ? "Build: sign in" : Prefs.ServerUri == null ? "Build: no server set"
			: need > 0 ? $"Build: {need} chat{(need == 1 ? "" : "s")} need{(need == 1 ? "s" : "")} you"
			: run > 0 ? $"Build: {run} working" : unread > 0 ? $"Build: {unread} unread" : "Build";
		icon.Text = tip.Length > 63 ? tip[..63] : tip;
		var mark = signedOut ? "out" : need > 0 ? "need" : run > 0 ? "run" : unread > 0 ? "unread" : "idle";
		var key = $"{mark}|{need}|{SystemInformation.SmallIconSize.Width}";
		if (key != lastKey)
		{
			lastKey = key;
			var old = drawn;
			drawn = Draw(SystemInformation.SmallIconSize.Width, mark, need);
			icon.Icon = drawn;
			old?.Dispose();
		}
		PaintBadge();
	}

	/// The taskbar button's overlay (the Dock badge's counterpart). Only a visible window has a button.
	public void PaintBadge()
	{
		var main = AppMain.Current?.Main;
		if (main == null || !main.IsHandleCreated) return;
		try
		{
			if (taskbar == null) { var t = (Native.ITaskbarList3)new Native.TaskbarList(); t.HrInit(); taskbar = t; }
			var n = Badge;
			if (n <= 0) { taskbar.SetOverlayIcon(main.Handle, IntPtr.Zero, null); return; }
			using var bmp = BadgeBitmap(16, n);
			var h = bmp.GetHicon();
			taskbar.SetOverlayIcon(main.Handle, h, $"{n} waiting");
			Native.DestroyIcon(h);
		}
		catch (Exception e) { Log.Write($"taskbar badge: {e.Message}"); }
	}

	static Icon Draw(int size, string mark, int need)
	{
		using var bmp = new Bitmap(size, size);
		using (var g = Graphics.FromImage(bmp))
		{
			g.SmoothingMode = SmoothingMode.AntiAlias;
			g.InterpolationMode = InterpolationMode.HighQualityBicubic;
			using var baseIcon = AppIcon.Sized(size);
			g.DrawIcon(baseIcon, new Rectangle(0, 0, size, size));
			if (mark == "out")
			{
				using var veil = new SolidBrush(Color.FromArgb(150, 40, 40, 40));
				g.FillRectangle(veil, 0, 0, size, size);
			}
			else if (mark == "need") DrawBadge(g, size, need);
			else if (mark is "run" or "unread")
			{
				var d = size * 0.42f;
				using var ring = new SolidBrush(Color.FromArgb(30, 30, 30));
				using var dot = new SolidBrush(mark == "run" ? Color.FromArgb(0x4c, 0xa3, 0xff) : Color.White);
				g.FillEllipse(ring, size - d - 0.5f, size - d - 0.5f, d + 1, d + 1);
				g.FillEllipse(dot, size - d + 1, size - d + 1, d - 2, d - 2);
			}
		}
		var h = bmp.GetHicon();
		var ic = (Icon)Icon.FromHandle(h).Clone();
		Native.DestroyIcon(h);
		return ic;
	}

	static Bitmap BadgeBitmap(int size, int n)
	{
		var bmp = new Bitmap(size, size);
		using var g = Graphics.FromImage(bmp);
		g.SmoothingMode = SmoothingMode.AntiAlias;
		DrawBadge(g, size, n, full: true);
		return bmp;
	}

	static void DrawBadge(Graphics g, int size, int n, bool full = false)
	{
		var d = full ? size : size * 0.62f;
		var r = new RectangleF(size - d, size - d, d, d);
		using var red = new SolidBrush(Color.FromArgb(0xE5, 0x48, 0x4D));
		using var edge = new Pen(Color.FromArgb(30, 30, 30), Math.Max(1, size / 16f));
		g.FillEllipse(red, r);
		if (!full) g.DrawEllipse(edge, r);
		g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
		var text = n > 9 ? "9+" : n.ToString();
		using var f = new Font("Segoe UI", d * (text.Length > 1 ? 0.42f : 0.58f), FontStyle.Bold, GraphicsUnit.Pixel);
		using var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
		g.DrawString(text, f, Brushes.White, new RectangleF(r.X, r.Y + d * 0.04f, r.Width, r.Height), sf);
	}

	void Fill()
	{
		menu.Items.Clear();
		void Disabled(string t) => menu.Items.Add(new ToolStripMenuItem(t) { Enabled = false });
		if (signedOut) Disabled($"Signed out of {Prefs.ServerLabel}");
		else if (rows.Count == 0) Disabled(Prefs.ServerUri == null ? "No server set" : "No chats yet");
		var need = rows.Where(r => r.State == "need").ToList();
		var pinned = rows.Where(r => r.Pinned && r.State != "need").ToList();
		var recent = rows.Where(r => !r.Pinned && r.State != "need").Take(8).ToList();
		foreach (var (title, group) in new[] { ("Needs you", need), ("Pinned", pinned), ("Recent", recent) })
		{
			if (group.Count == 0) continue;
			if (menu.Items.Count > 0) menu.Items.Add(new ToolStripSeparator());
			menu.Items.Add(new ToolStripMenuItem(title) { Enabled = false, Font = new Font(menu.Font, FontStyle.Bold) });
			foreach (var r in group) menu.Items.Add(ChatItem(r));
		}
		menu.Items.Add(new ToolStripSeparator());
		var hk = AppMain.Current?.HotKey.Active;
		menu.Items.Add(new ToolStripMenuItem("Quick thought…", null, (_, _) => AppMain.Current?.QuickThought()) { ShortcutKeyDisplayString = hk });
		menu.Items.Add(new ToolStripMenuItem("Open Build", null, (_, _) => AppMain.Current?.Main.ShowMain()));
		menu.Items.Add(new ToolStripSeparator());
		menu.Items.Add(new ToolStripMenuItem("Settings…", null, (_, _) => AppMain.Current?.ShowSettings()));
		menu.Items.Add(new ToolStripMenuItem(AppMain.Current?.Updater.Ready == true ? "Restart to update" : "Check for updates…", null, (_, _) => AppMain.Current?.CheckForUpdates(true)));
		menu.Items.Add(new ToolStripMenuItem("Quit Build", null, (_, _) => AppMain.Current?.Quit()));
	}

	ToolStripMenuItem ChatItem(Row r)
	{
		var dot = r.State switch { "need" => "●", "run" => "◐", "unread" => "•", _ => "  " };
		var title = r.Title.Length > 56 ? r.Title[..55] + "…" : r.Title;
		var i = new ToolStripMenuItem($"{dot}  {title}".Replace("&", "&&"), null, (_, _) => AppMain.Current?.Main.Open($"#/s/{r.Id}"));
		var state = r.State switch { "need" => "needs you", "run" => "working", "unread" => "unread", _ => "" };
		i.ToolTipText = string.Join(" · ", new[] { r.Project, state }.Where(x => x.Length > 0));
		return i;
	}

	public void Dispose() { timer.Dispose(); icon.Visible = false; icon.Dispose(); menu.Dispose(); drawn?.Dispose(); }

	/// A dark menu in build's colours.
	sealed class DarkRenderer() : ToolStripProfessionalRenderer(new DarkColors())
	{
		protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) { e.TextColor = e.Item.Enabled ? Color.FromArgb(0xEC, 0xEA, 0xE6) : Color.FromArgb(0x9A, 0x97, 0x90); base.OnRenderItemText(e); }
	}
	sealed class DarkColors : ProfessionalColorTable
	{
		static readonly Color bg = Color.FromArgb(0x26, 0x25, 0x22), hot = Color.FromArgb(0x3a, 0x38, 0x34), line = Color.FromArgb(0x44, 0x42, 0x3d);
		public override Color ToolStripDropDownBackground => bg;
		public override Color MenuItemSelected => hot;
		public override Color MenuItemBorder => hot;
		public override Color MenuBorder => line;
		public override Color SeparatorDark => line;
		public override Color SeparatorLight => bg;
		public override Color ImageMarginGradientBegin => bg;
		public override Color ImageMarginGradientMiddle => bg;
		public override Color ImageMarginGradientEnd => bg;
	}
}
