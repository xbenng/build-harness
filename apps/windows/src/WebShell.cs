using System.Text.Json.Nodes;
using BuildApp.Core;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace BuildApp;

/// What every build window shares (the Mac's WebShell.swift): one WebView2 environment (one profile: cookies, the page processes), the
/// script that tells the page it is in the Windows app, the navigation rules, window.open → a tabless pop-up, the microphone for build's
/// own page only, and the bridge.
/// - build's own pages stay in the app; other sites, mailto:, vscode: go to their app; the sign-in gate shows the app's sign-in screen.
///   What may leave the app is LinkPolicy.OpensOutside (a short list of schemes; a frame inside the page only a web link that was
///   clicked). window.open opens a pop-up in the app only for build's own page.
/// - The app's own screens (first run, sign-in, settings) are small local pages at https://app.build.example/ served from the exe.
/// - Browser accelerator keys are off, so every Ctrl key reaches build (Chrome and Edge keep Ctrl+N, Ctrl+Shift+N, Ctrl+1–9 for
///   themselves); the app's own keys are handled by WebWindow.ProcessCmdKey.
static class WebShell
{
	public const string UiOrigin = "https://app.build.example";
	static Task<CoreWebView2Environment>? env;
	public static CoreWebView2CookieManager? Cookies { get; private set; }
	public static CoreWebView2Environment? Env { get; private set; }

	public static Task<CoreWebView2Environment> Environment() => env ??= Create();
	static async Task<CoreWebView2Environment> Create()
	{
		Directory.CreateDirectory(Paths.WebData);
		var e = await CoreWebView2Environment.CreateAsync(null, Paths.WebData, new CoreWebView2EnvironmentOptions { AreBrowserExtensionsEnabled = false });
		Env = e;
		e.BrowserProcessExited += (_, a) => { Log.Write($"web engine exited: {a.BrowserProcessExitKind}"); if (a.BrowserProcessExitKind == CoreWebView2BrowserProcessExitKind.Failed) Ui.Post(() => AppMain.Current?.WebEngineDied()); };
		return e;
	}

	/// Runs before the page's own scripts (top frame only): the platform, the app's version, the iPhone-style bridge name over WebView2's
	/// postMessage (so the page's bridge code is the same everywhere), and html.win-app for the chrome CSS.
	static string Boot => $$"""
		(() => {
			if (window.top !== window) return;
			window.buildNative = Object.assign(window.buildNative || {}, { platform: 'windows', app: {{Js.Str(Paths.Version)}}, zoom: {{Math.Clamp(Prefs.Now.Zoom, 0.5, 3).ToString(System.Globalization.CultureInfo.InvariantCulture)}} }); // zoom: right from the first frame (SyncPage keeps it current)
			const wv = window.chrome && window.chrome.webview;
			if (wv && location.origin !== {{Js.Str(UiOrigin)}}) {
				const handlers = Object.assign({}, window.webkit && window.webkit.messageHandlers, { build: { postMessage: (o) => wv.postMessage(o) } });
				window.webkit = Object.assign({}, window.webkit, { messageHandlers: handlers });
			}
			try { document.documentElement.classList.add('win-app'); } catch (e) {}
		})();
		""";

	static bool Devtools => System.Environment.GetEnvironmentVariable("BUILD_DEVTOOLS") == "1";

	public static string Host => Prefs.ServerUri?.Host.ToLowerInvariant() ?? "";
	public static bool Ours(Uri? u) => u != null && Prefs.ServerUri is { } b && u.Scheme == b.Scheme && u.Host.Equals(b.Host, StringComparison.OrdinalIgnoreCase) && u.Port == b.Port;
	public static bool OursUi(Uri? u) => u != null && u.Scheme == "https" && u.Host == "app.build.example";

	/// Set up a window's web view. Nothing is loaded here (a pop-up's view must be fresh when it is handed to window.open).
	public static async Task Attach(WebView2 view, WebWindow owner)
	{
		view.DefaultBackgroundColor = owner.Bg;
		await view.EnsureCoreWebView2Async(await Environment());
		var c = view.CoreWebView2;
		Cookies ??= c.CookieManager;
		var s = c.Settings;
		s.AreBrowserAcceleratorKeysEnabled = false;
		s.IsStatusBarEnabled = false;
		s.AreDevToolsEnabled = Devtools;
		s.IsZoomControlEnabled = false; // zoom is the app's keys only (it remembers the zoom and tells the page: SyncPage)
		s.IsSwipeNavigationEnabled = false;
		s.UserAgent = s.UserAgent + $" BuildWindows/{Paths.Version}";
		try { s.IsNonClientRegionSupportEnabled = true; } catch (Exception e) { Log.Write($"app-region drag needs a newer WebView2 runtime: {e.Message}"); }
		await c.AddScriptToExecuteOnDocumentCreatedAsync(Boot);
		c.AddWebResourceRequestedFilter(UiOrigin + "/*", CoreWebView2WebResourceContext.All);
		c.WebResourceRequested += (_, e) => ServeUi(e);
		// which address each navigation was for: a failure is that navigation's, not whatever the view shows now (a screen being replaced
		// by the next navigation reports "aborted" while the new one is already under way)
		var navs = new Dictionary<ulong, Uri?>();
		c.NavigationStarting += (_, e) => { Navigating(owner, c, e); if (!e.Cancel) { Uri.TryCreate(e.Uri, UriKind.Absolute, out var nu); navs[e.NavigationId] = nu; if (navs.Count > 64) navs.Clear(); } };
		c.NewWindowRequested += (_, e) => NewWindow(owner, e);
		// a frame inside the page sending itself to another app's scheme (NavigationStarting is the top frame's only): WebView2 would ask
		// on its own; refuse it here instead (an iframe is never build's own page, and http(s) never comes this way)
		try
		{
			c.LaunchingExternalUriScheme += (_, e) =>
			{
				e.Cancel = true;
				Log.Write($"refused to open {(e.Uri.Length > 200 ? e.Uri[..200] : e.Uri)}: a frame's own navigation (from {e.InitiatingOrigin}, clicked {e.IsUserInitiated})");
			};
		}
		catch (Exception x) { Log.Write($"external scheme launches not watched (WebView2 runtime too old): {x.Message}"); }
		c.PermissionRequested += (_, e) => Permission(e);
		c.WebMessageReceived += (_, e) => Message(owner, e);
		c.ProcessFailed += (_, e) =>
		{
			Log.Write($"page process failed: {e.ProcessFailedKind} {e.Reason}");
			if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive) c.Reload();
		};
		c.DocumentTitleChanged += (_, _) => owner.TitleChanged(c.DocumentTitle);
		c.NavigationCompleted += (_, e) =>
		{
			if (!navs.Remove(e.NavigationId, out var u)) Uri.TryCreate(c.Source, UriKind.Absolute, out u);
			if (e.IsSuccess) owner.Loaded(u);
			else if (e.WebErrorStatus is not (CoreWebView2WebErrorStatus.OperationCanceled or CoreWebView2WebErrorStatus.ConnectionAborted) || !OursUi(u))
			{
				if (e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) { Log.Write($"load failed: {u} {e.WebErrorStatus} {e.HttpStatusCode}"); owner.LoadFailed(u, Describe(e.WebErrorStatus)); }
			}
		};
		c.ContainsFullScreenElementChanged += (_, _) => owner.ElementFullScreen(c.ContainsFullScreenElement);
		c.DownloadStarting += (_, e) => e.DownloadOperation.StateChanged += (_, _) =>
		{
			if (e.DownloadOperation.State == CoreWebView2DownloadState.Interrupted) Log.Write($"download interrupted: {e.DownloadOperation.InterruptReason}");
		};
		view.ZoomFactor = Math.Clamp(Prefs.Now.Zoom, 0.5, 3);
	}

	static string Describe(CoreWebView2WebErrorStatus s) => s switch
	{
		CoreWebView2WebErrorStatus.HostNameNotResolved => "The server's name could not be found.",
		CoreWebView2WebErrorStatus.ConnectionAborted or CoreWebView2WebErrorStatus.ConnectionReset => "The connection was cut.",
		CoreWebView2WebErrorStatus.CannotConnect => "Nothing answered at that address.",
		CoreWebView2WebErrorStatus.Timeout => "The server took too long to answer.",
		CoreWebView2WebErrorStatus.Disconnected => "This PC is offline.",
		CoreWebView2WebErrorStatus.CertificateCommonNameIsIncorrect or CoreWebView2WebErrorStatus.CertificateExpired or CoreWebView2WebErrorStatus.ClientCertificateContainsErrors
			or CoreWebView2WebErrorStatus.CertificateRevoked or CoreWebView2WebErrorStatus.CertificateIsInvalid => "The server's certificate is not valid.",
		_ => $"The page did not load ({s}).",
	};

	/// The top frame's navigations (NavigationStarting is not raised for frames inside the page). Leaving the app is asked as the page
	/// the view shows now: build's own page, or something else (a pop-up a frame inside the page opened).
	static void Navigating(WebWindow owner, CoreWebView2 c, CoreWebView2NavigationStartingEventArgs e)
	{
		// an address .NET cannot parse is refused, not let through (fail closed): nothing build shows needs one
		if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var u)) { e.Cancel = true; Log.Write($"refused a navigation to an address that does not parse ({Short(e.Uri)})"); return; }
		var scheme = u.Scheme.ToLowerInvariant();
		if (scheme is "about" or "data" or "blob" or "javascript") return;
		if (OursUi(u)) return;
		if (scheme is not "buildapp" && LinkPolicy.IsSignInGate(u, Host, mainFrame: true, tapped: e.IsUserInitiated))
		{
			e.Cancel = true;
			owner.NeedsSignIn();
			return;
		}
		if (Ours(u)) return;
		e.Cancel = true;
		Uri.TryCreate(c.Source, UriKind.Absolute, out var shown);
		Outside(u, e.Uri, shown, mainFrame: true, e.IsUserInitiated);
	}

	/// Hand a link to its app (buildapp: to this one) if LinkPolicy allows it; otherwise log it and do nothing.
	static void Outside(Uri u, string raw, Uri? frame, bool mainFrame, bool gesture)
	{
		// the check reads the parsed address; the raw one is what is opened, so its scheme must be the same
		if (!raw.StartsWith(u.Scheme + ":", StringComparison.OrdinalIgnoreCase) || !LinkPolicy.OpensOutside(u, frame, mainFrame, gesture, Prefs.ServerUri, new Uri(UiOrigin)))
		{
			Log.Write($"refused to open {u.Scheme}: from {(mainFrame ? "a top frame" : "a frame")} {(frame == null ? "(unknown)" : frame.GetLeftPart(UriPartial.Authority))}, clicked {gesture} ({(raw.Length > 200 ? raw[..200] : raw)})");
			return;
		}
		// what the system is given is the escaped form (LinkPolicy.HandOff), never the raw text: a handler gets it on its command line
		var open = LinkPolicy.HandOff(u, raw);
		if (open == null) { Log.Write($"refused to open {u.Scheme}: the address has characters that are not safe to hand on ({Short(raw)})"); return; }
		if (u.Scheme.Equals("buildapp", StringComparison.OrdinalIgnoreCase)) AppMain.Current?.Main.Open(open); else Shell.Open(open);
	}

	static string Short(string? s) => s == null ? "" : s.Length > 200 ? s[..200] : s;

	static async void NewWindow(WebWindow owner, CoreWebView2NewWindowRequestedEventArgs e)
	{
		// an address that does not parse is refused (fail closed); an empty one is build's own pop-out, filled in by the page (js/shell.js)
		if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var u) && !string.IsNullOrEmpty(e.Uri))
		{
			e.Handled = true;
			Log.Write($"refused a new window for an address that does not parse ({Short(e.Uri)})");
			return;
		}
		// who asked: a pop-up in the app only for build's own page (its top frame); anything else gets at most a web link it was clicked
		// on, in the browser (OriginalSourceFrameInfo needs a 2024 or newer WebView2 runtime: without it, nothing counts as build's page)
		Uri? src = null; var srcMain = false;
		try
		{
			if (e.OriginalSourceFrameInfo is { } fi) { Uri.TryCreate(fi.Source, UriKind.Absolute, out src); srcMain = fi.FrameKind == CoreWebView2FrameKind.MainFrame; }
		}
		catch (Exception x) { Log.Write($"new window: no source frame ({x.Message})"); }
		var fromPage = LinkPolicy.IsApp(src, srcMain, Prefs.ServerUri);
		if (!fromPage || (u != null && u.Scheme != "about" && !Ours(u)))
		{
			e.Handled = true;
			if (u != null && u.Scheme != "about") Outside(u, e.Uri, src, srcMain, e.IsUserInitiated);
			else Log.Write($"refused a new window ({(u == null ? "no address" : u.Scheme)}) from a frame that is not build's page");
			return;
		}
		var d = e.GetDeferral();
		try
		{
			var f = e.WindowFeatures;
			var size = f.HasSize ? new Size((int)f.Width, (int)f.Height) : Size.Empty;
			// from the Quick thought panel (Ctrl+Enter on a chat: its own window): the panel goes
			var fromPanel = owner is QuickThought;
			if (fromPanel) ((QuickThought)owner).HidePanel();
			var pop = new PopupWindow(size, fromPanel ? null : owner);
			await pop.Ready;
			e.NewWindow = pop.View.CoreWebView2;
			e.Handled = true;
			pop.Show();
			pop.Activate();
		}
		catch (Exception x) { Log.Write($"pop-up failed: {x.Message}"); }
		finally { d.Complete(); }
	}

	static void Permission(CoreWebView2PermissionRequestedEventArgs e)
	{
		Uri.TryCreate(e.Uri, UriKind.Absolute, out var u);
		switch (e.PermissionKind)
		{
			case CoreWebView2PermissionKind.Microphone: // conversation mode and meetings: build's own page only
			case CoreWebView2PermissionKind.ClipboardRead:
			case CoreWebView2PermissionKind.Autoplay:
			case CoreWebView2PermissionKind.WindowManagement:
				e.State = Ours(u) ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny; break;
			case CoreWebView2PermissionKind.Notifications: // the app shows build's notifications itself (Push.cs)
			case CoreWebView2PermissionKind.Geolocation:
			case CoreWebView2PermissionKind.Camera:
				e.State = CoreWebView2PermissionState.Deny; break;
		}
	}

	static void Message(WebWindow owner, CoreWebView2WebMessageReceivedEventArgs e)
	{
		if (!Uri.TryCreate(e.Source, UriKind.Absolute, out var src)) return;
		JsonNode? o;
		try { o = JsonNode.Parse(e.WebMessageAsJson); } catch { return; }
		if (o is not JsonObject obj || obj["t"]?.GetValueKind() != System.Text.Json.JsonValueKind.String) return;
		if (Ours(src)) owner.Bridge(obj);
		else if (OursUi(src)) owner.UiMessage(obj);
	}

	/// The app's own screens, from the exe's resources (apps/windows/ui).
	static void ServeUi(CoreWebView2WebResourceRequestedEventArgs e)
	{
		if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var u) || !OursUi(u) || Env == null) return;
		var name = u.AbsolutePath.TrimStart('/');
		if (name.Length == 0) name = "gate.html";
		var s = name.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is '.' or '-' or '_') ? typeof(WebShell).Assembly.GetManifestResourceStream("ui/" + name) : null;
		if (s == null) { e.Response = Env.CreateWebResourceResponse(null, 404, "Not Found", "Content-Type: text/plain"); return; }
		var type = Path.GetExtension(name) switch { ".html" => "text/html; charset=utf-8", ".css" => "text/css", ".js" => "text/javascript", ".png" => "image/png", ".svg" => "image/svg+xml", _ => "application/octet-stream" };
		e.Response = Env.CreateWebResourceResponse(s, 200, "OK", $"Content-Type: {type}\nCache-Control: no-store\nContent-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:");
	}
}

/// A window showing build's page (the main window, the pop-ups, the Quick thought panel, Settings): title from the page, the app's keys,
/// zoom, the bridge.
class WebWindow : ChromeForm
{
	public readonly WebView2 View = new();
	public readonly Task Ready;

	public WebWindow()
	{
		View.Location = new Point(0, 0);
		View.KeyDown += (_, e) => { if (AppKey(e.KeyData)) { e.Handled = true; e.SuppressKeyPress = true; } };
		Controls.Add(View);
		Ready = WebShell.Attach(View, this);
		Ready.ContinueWith(t => Log.Write($"web view did not start: {t.Exception?.GetBaseException().Message}"), TaskContinuationOptions.OnlyOnFaulted);
	}

	protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); SysMenu.Add(this); }
	// a hidden window's page must know it is hidden (document.visibilityState: build's presence, so notifications are not held back
	// for a page nobody sees); hiding the form alone leaves the web view "visible"
	// (WinForms reports a child as hidden with its form, so the control never tells WebView2; its controller is not public: found by name,
	// and without it nothing changes but presence)
	protected override void OnVisibleChanged(EventArgs e)
	{
		base.OnVisibleChanged(e);
		try { if (ControllerField?.GetValue(View) is Microsoft.Web.WebView2.Core.CoreWebView2Controller c && c.IsVisible != Visible) c.IsVisible = Visible; }
		catch (Exception x) { Log.Write($"web view visibility: {x.Message}"); }
	}
	static readonly System.Reflection.FieldInfo? ControllerField = typeof(WebView2).GetField("_coreWebView2Controller", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance);

	protected override void LayoutChrome()
	{
		var inset = TopInset;
		View.Bounds = new Rectangle(0, inset, ClientSize.Width, Math.Max(0, ClientSize.Height - inset));
		base.LayoutChrome();
	}

	public virtual void TitleChanged(string t) => Text = string.IsNullOrWhiteSpace(t) ? "Build" : t;
	public virtual void NeedsSignIn() { }
	public virtual void Loaded(Uri? u) { if (WebShell.Ours(u)) SyncPage(); }
	public virtual void LoadFailed(Uri? u, string why) { }
	public virtual void UiMessage(JsonObject o) { }
	public virtual void ElementFullScreen(bool on) { if (on != FullScreen) ToggleFullScreen(); }

	/// The page → app messages, only from build's own origin (WebShell.Message).
	public virtual void Bridge(JsonObject o)
	{
		switch ((string?)o["t"])
		{
			case "push": AppMain.Current?.Push.FromPage(this, (string?)o["action"]); break;
			case "ready": AppMain.Current?.Push.FromPage(this, "state"); break;
			case "chrome": Adopt((string?)o["bg"] ?? "", o["cap"] is JsonValue v && v.TryGetValue<double>(out var cap) && cap is > 0 and < 120 ? cap * View.ZoomFactor : null); break; // bounds in page px; then page px → window px
		}
	}

	/// The page forgets html.win-fullscreen on a reload: say it again.
	/// ...and the zoom (js/win-chrome.js leaves room for the caption buttons in page px, which shrink and grow with it).
	protected void SyncPage() => _ = Run($"document.documentElement.classList.toggle('win-fullscreen', {(FullScreen ? "true" : "false")}); if (window.buildNative) buildNative.zoom = {View.ZoomFactor.ToString(System.Globalization.CultureInfo.InvariantCulture)}; dispatchEvent(new Event('build-native-zoom'))");
	protected override void FullScreenChanged() => SyncPage();

	public Task<string> Run(string js) => View.CoreWebView2 is { } c ? c.ExecuteScriptAsync(js) : Task.FromResult("null");

	public void ReloadPage() => View.CoreWebView2?.Reload();
	public void Zoom(int dir)
	{
		var z = dir == 0 ? 1 : Math.Clamp(Math.Round((View.ZoomFactor + dir * 0.1) * 10) / 10, 0.5, 3);
		View.ZoomFactor = z;
		Prefs.Now.Zoom = z; Prefs.Now.Save();
		SyncPage();
	}

	/// The app's own keys (everything else is the page's): F5 reload, F11 full screen, Ctrl+= / Ctrl+- / Ctrl+0 zoom. Alt+F4 closes (the
	/// main window only hides). While the page has the keyboard they arrive as the WebView2 control's KeyDown (its accelerator-key
	/// event; nothing reaches the form's ProcessCmdKey then); ProcessCmdKey covers the rest (focus on the window itself).
	protected virtual bool AppKey(Keys keyData)
	{
		switch (keyData)
		{
			case Keys.F5: ReloadPage(); return true;
			case Keys.F11: ToggleFullScreen(); return true;
			case Keys.Control | Keys.Oemplus: case Keys.Control | Keys.Add: case Keys.Control | Keys.Shift | Keys.Oemplus: Zoom(+1); return true;
			case Keys.Control | Keys.OemMinus: case Keys.Control | Keys.Subtract: Zoom(-1); return true;
			case Keys.Control | Keys.D0: case Keys.Control | Keys.NumPad0: Zoom(0); return true;
		}
		return false;
	}
	protected override bool ProcessCmdKey(ref Message msg, Keys keyData) => AppKey(keyData) || base.ProcessCmdKey(ref msg, keyData);
}

/// A tabless pop-up window for build's own window.open (the viewer's pop-out, Ctrl-click on a file, a chat's ↗, Ctrl+Shift+N). Its web
/// view is handed to the page as the new window; closing it frees the view at once.
sealed class PopupWindow : WebWindow
{
	public PopupWindow(Size css, Form? parent)
	{
		var w = css.Width > 0 ? Scale(Math.Max(420, css.Width)) : Scale(1180);
		var h = css.Height > 0 ? Scale(Math.Max(320, css.Height)) : Scale(860);
		var scr = Screen.FromPoint(parent != null ? parent.Location : Cursor.Position).WorkingArea;
		Size = new Size(Math.Min(w, scr.Width), Math.Min(h, scr.Height));
		Location = parent != null ? new Point(Math.Min(parent.Left + Scale(40), scr.Right - Width), Math.Min(parent.Top + Scale(40), scr.Bottom - Height))
			: new Point(scr.Left + (scr.Width - Width) / 2, scr.Top + (scr.Height - Height) / 3);
		MinimumSize = new Size(Scale(420), Scale(320));
		if (parent is ChromeForm p && p.Bg != Bg) Adopt($"rgb({p.Bg.R},{p.Bg.G},{p.Bg.B})", null);
	}
	public override void NeedsSignIn() { AppMain.Current?.Main.NeedsSignIn(); Close(); }
	protected override void OnFormClosed(FormClosedEventArgs e) { base.OnFormClosed(e); View.Dispose(); }
}
