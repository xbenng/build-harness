using System.Text.Json.Nodes;
using BuildApp.Core;

namespace BuildApp;

/// The main window (the Mac's MainWindow.swift): build's page, or, when there is nothing to show yet, the app's own screen to set the
/// server and sign in (ui/gate.html, in the same web view). Closing it only hides it, so the page stays warm and opens at once from the
/// tray, a notification or a buildapp:// link.
sealed class MainWindow : WebWindow
{
	/// Sent when the window's taskbar button is made (first shown, or Explorer restarted): the badge overlay has to be set again.
	static readonly int TaskbarButtonCreated = (int)Native.RegisterWindowMessageW("TaskbarButtonCreated");
	protected override void WndProc(ref Message m)
	{
		base.WndProc(ref m);
		if (m.Msg == TaskbarButtonCreated && TaskbarButtonCreated != 0) AppMain.Current?.Tray.PaintBadge();
	}

	string? pendingHash;
	bool pageReady;
	public bool Quitting;
	public bool PageReady => pageReady;
	/// What the gate page shows: setup | loading | signin | error, with a message and the address being opened.
	JsonObject gate = new() { ["screen"] = "loading" };

	public MainWindow()
	{
		MinimumSize = new Size(Scale(420), Scale(360));
		var b = Prefs.Now.MainBounds;
		var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1440, 900);
		if (b is { Length: 4 } && Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(new Rectangle(b[0], b[1], b[2], b[3])))) Bounds = new Rectangle(b[0], b[1], b[2], b[3]);
		else { Size = new Size(Math.Min(Scale(1320), area.Width), Math.Min(Scale(880), area.Height)); Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2); }
		if (Prefs.Now.MainMaximized) WindowState = FormWindowState.Maximized;
	}

	public void ShowMain()
	{
		if (!Visible) Show();
		if (WindowState == FormWindowState.Minimized) WindowState = Prefs.Now.MainMaximized ? FormWindowState.Maximized : FormWindowState.Normal;
		Activate();
		Native.SetForegroundWindow(Handle);
		View.Focus();
	}

	protected override void OnFormClosing(FormClosingEventArgs e)
	{
		Remember();
		if (!Quitting && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
		base.OnFormClosing(e);
	}
	protected override void OnVisibleChanged(EventArgs e)
	{
		base.OnVisibleChanged(e);
		// a hidden page gives memory back (WebView2 trims its caches); shown again it is normal
		if (View.CoreWebView2 is { } c) c.MemoryUsageTargetLevel = Visible ? Microsoft.Web.WebView2.Core.CoreWebView2MemoryUsageTargetLevel.Normal : Microsoft.Web.WebView2.Core.CoreWebView2MemoryUsageTargetLevel.Low;
		if (Visible) AppMain.Current?.Tray.PaintBadge();
		else AppMain.Current?.HiddenNow();
	}
	void Remember()
	{
		if (FullScreen) return;
		var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
		Prefs.Now.MainBounds = [r.X, r.Y, r.Width, r.Height];
		Prefs.Now.MainMaximized = WindowState == FormWindowState.Maximized;
		Prefs.Now.Save();
	}

	/// First launch, a server change, or Try again.
	public async void Start()
	{
		pageReady = false;
		await Ready;
		if (Prefs.ServerUri is not { } b) { Gate("setup"); return; }
		Gate("loading");
		await Auth.Restore(b);
		var url = ServerAddress.Origin(b) + "/" + (pendingHash ?? "");
		pendingHash = null;
		View.CoreWebView2.Navigate(url);
	}

	/// The app's own screen (ui/gate.html): it asks for its state with {t:'ui', a:'state'} and gets window.gate(state).
	void Gate(string screen, string? why = null)
	{
		gate = new JsonObject { ["screen"] = screen, ["why"] = why, ["server"] = Prefs.Now.Server, ["label"] = Prefs.ServerLabel, ["version"] = Paths.Version };
		var c = View.CoreWebView2;
		if (c == null) return;
		if (Uri.TryCreate(c.Source, UriKind.Absolute, out var u) && WebShell.OursUi(u) && u.AbsolutePath == "/gate.html") PushGate();
		else c.Navigate(WebShell.UiOrigin + "/gate.html");
	}
	void PushGate() => _ = Run($"window.gate && window.gate({gate.ToJsonString()})");

	public override void UiMessage(JsonObject o)
	{
		switch ((string?)o["a"])
		{
			case "state": PushGate(); LookForLocal(); break;
			case "use": UseTyped((string?)o["server"] ?? ""); break;
			case "signin": SignIn(); break;
			case "cancel": Auth.Cancel(); break;
			case "retry": Start(); break;
		}
	}

	/// First run: a build on this PC (the Docker install answers at localhost:3009) is offered as a one-tap choice.
	async void LookForLocal()
	{
		if (Prefs.ServerUri != null || (string?)gate["screen"] != "setup") return;
		// a few tries: right after sign-in to Windows (or a Docker start) the first connection can fail or be slow
		for (var i = 0; i < 3 && Prefs.ServerUri == null && (string?)gate["screen"] == "setup"; i++)
		{
			try
			{
				var r = await ServerAddress.Probe(new Uri("http://localhost:3009"));
				if (r.Kind is ServerAddress.Kind.Open or ServerAddress.Kind.Locked) { _ = Run($"window.gateLocal && window.gateLocal({Js.Str("http://localhost:3009")}, {Js.Str(r.Name)})"); return; }
				return; // something else answers there
			}
			catch (Exception e) { Log.Write($"local build probe: {e.Message}"); }
			await Task.Delay(2000);
		}
	}

	async void UseTyped(string typed)
	{
		var u = ServerAddress.Normalize(typed);
		if (u == null) { Gate((string?)gate["screen"] ?? "setup", "That is not a server address."); return; }
		if (u.Scheme == "http" && !ServerAddress.LocalNetwork(u)) { Gate((string?)gate["screen"] ?? "setup", "Plain http is only for addresses on this PC or the local network: use https."); return; }
		_ = Run("window.gateBusy && window.gateBusy(true)");
		try
		{
			var k = await ServerAddress.Probe(u);
			if (k.Kind is ServerAddress.Kind.Locked or ServerAddress.Kind.Refused) { Gate("setup", ServerAddress.Describe(k, u.Host)); return; }
			await SwitchServer(u.ToString());
		}
		catch (AppError e) { Gate((string?)gate["screen"] ?? "setup", e.Message); }
	}

	async void SignIn()
	{
		if (Prefs.ServerUri is not { } b) { Gate("setup"); return; }
		_ = Run("window.gateBusy && window.gateBusy(true)");
		try { await Auth.SignIn(b); Start(); }
		catch (AppError e) { Gate("signin", e.Message); }
		catch (Exception e) { Gate("signin", e.Message); }
	}

	public override void Loaded(Uri? u)
	{
		if (!WebShell.Ours(u)) return;
		base.Loaded(u);
		pageReady = true;
		if (pendingHash is { } h) { pendingHash = null; Go(h); }
		AppMain.Current?.SignedInChanged();
	}

	public override void LoadFailed(Uri? u, string why)
	{
		if (pageReady || WebShell.OursUi(u) || !WebShell.Ours(u)) return; // a later navigation failing leaves the page as it is; only build's own page counts
		Gate("error", why);
	}

	public override void NeedsSignIn()
	{
		pageReady = false;
		Gate("signin");
		ShowMain();
		AppMain.Current?.SignedInChanged();
	}

	/// Open a link from a notification, the tray list or buildapp://: /#/s/<id>, #/s/<id> or buildapp://s/<id>.
	public void Open(string link)
	{
		var h = link;
		if (Uri.TryCreate(link, UriKind.Absolute, out var u) && u.Scheme == "buildapp")
			h = "#/" + string.Join('/', new[] { u.Host, u.AbsolutePath.Trim('/') }.Where(x => x.Length > 0));
		var i = h.IndexOf('#');
		if (i < 0) { ShowMain(); return; } // a notification with no chat ("/"): just the window
		h = h[i..];
		ShowMain();
		if (pageReady) Go(h); else { pendingHash = h; if ((string?)gate["screen"] != "loading") Start(); }
	}

	void Go(string h)
	{
		var id = h.StartsWith("#/s/") ? h[4..].Split('/', '?')[0] : "";
		var js = System.Text.RegularExpressions.Regex.IsMatch(id, "^[0-9a-fA-F-]{36}$")
			? $"window.buildNative && window.buildNative.open ? window.buildNative.open({{id: {Js.Str(id)}}}) : (location.hash = {Js.Str("#/s/" + id)})"
			: $"location.hash = {Js.Str(h)}";
		_ = Run(js);
	}

	/// Settings or the first-run screen: forget the old server (its cookies and stored sign-in) and start on the new one.
	public async Task SwitchServer(string typed)
	{
		if (Prefs.ServerUri is { } old && !ServerAddress.Same(old.ToString(), typed)) await Auth.SignOut(old);
		Prefs.Now.Server = ServerAddress.Normalize(typed)?.ToString().TrimEnd('/') ?? typed;
		Prefs.Now.Save();
		AppMain.Current?.ServerChanged();
		Start();
		ShowMain();
	}

	public async Task SignOut()
	{
		if (Prefs.ServerUri is not { } b) return;
		await AppMain.Current!.Push.Unregister();
		await Auth.SignOut(b);
		AppMain.Current?.ServerChanged();
		Start();
	}
}
