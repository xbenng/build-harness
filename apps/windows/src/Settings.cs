using System.Diagnostics;
using System.Text.Json.Nodes;
using BuildApp.Core;
using Microsoft.Web.WebView2.Core;

namespace BuildApp;

/// The app's Settings (the Mac's Settings.swift; tray → Settings, or the window menu): server (check, switch), sign out, the Quick thought
/// key, the badge, start with Windows, notifications, memory, updates, install/uninstall. A local page (ui/settings.html) in build's look;
/// build's own App Settings stay in the page.
sealed class SettingsWindow : WebWindow
{
	public SettingsWindow()
	{
		Text = "Build app settings";
		Size = new Size(Scale(600), Scale(720));
		MinimumSize = new Size(Scale(480), Scale(420));
		var wa = Screen.FromPoint(Cursor.Position).WorkingArea;
		Location = new Point(wa.Left + (wa.Width - Width) / 2, wa.Top + (wa.Height - Height) / 3);
		MaximizeBox = false;
		Ready.ContinueWith(t => Ui.Post(() => { if (t.IsCompletedSuccessfully && !IsDisposed && View.CoreWebView2 != null) View.CoreWebView2.Navigate(WebShell.UiOrigin + "/settings.html"); }));
	}

	protected override void OnFormClosing(FormClosingEventArgs e)
	{
		if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
		base.OnFormClosing(e);
	}

	public async void RefreshState()
	{
		if (!Visible || View.CoreWebView2 == null) return;
		var a = AppMain.Current!;
		var s = new JsonObject
		{
			["server"] = Prefs.Now.Server, ["label"] = Prefs.ServerLabel, ["signedIn"] = a.Main.PageReady,
			["hotKeyOn"] = Prefs.Now.HotKeyOn, ["hotKey"] = Prefs.Now.HotKey, ["hotKeyActive"] = a.HotKey.Active, ["hotKeyNote"] = a.HotKey.Note,
			["badgeUnread"] = Prefs.Now.BadgeUnread, ["autoUpdate"] = Prefs.Now.AutoUpdate, ["startWithWindows"] = Install.StartsWithWindows,
			["updatesEnabled"] = a.Updater.Enabled, ["updateStatus"] = a.Updater.Status, ["updateReady"] = a.Updater.Ready,
			["installed"] = Install.IsInstalled, ["exe"] = Paths.Exe, ["version"] = Paths.Version,
			["pushConnected"] = a.Push.Connected, ["pushError"] = a.Push.LastError, ["memory"] = await Memory(),
		};
		_ = Run($"window.settings && window.settings({s.ToJsonString()})");
	}

	/// The page processes' memory (private bytes), as the Mac's Settings shows the WebContent footprint.
	static async Task<string> Memory()
	{
		try
		{
			if (WebShell.Env is not { } env) return "";
			var list = env.GetProcessInfos(); await Task.CompletedTask;
			long page = 0, all = 0;
			foreach (var p in list)
			{
				try
				{
					using var pr = Process.GetProcessById(p.ProcessId);
					all += pr.PrivateMemorySize64;
					if (p.Kind == CoreWebView2ProcessKind.Renderer) page += pr.PrivateMemorySize64;
				}
				catch { }
			}
			return $"Pages {page / 1048576} MB, all of WebView2 {all / 1048576} MB, this app {Process.GetCurrentProcess().PrivateMemorySize64 / 1048576} MB";
		}
		catch { return ""; }
	}

	public override void UiMessage(JsonObject o)
	{
		var a = AppMain.Current!;
		switch ((string?)o["a"])
		{
			case "state": RefreshState(); break;
			case "check": Check((string?)o["server"] ?? ""); break;
			case "switch":
				var typed = (string?)o["server"] ?? "";
				if (ServerAddress.Normalize(typed) is { } u) { _ = a.Main.SwitchServer(u.ToString()); Hide(); }
				else Say("That is not a server address.");
				break;
			case "signout": _ = a.Main.SignOut().ContinueWith(_ => Ui.Post(RefreshState)); break;
			case "set": Set((string?)o["key"] ?? "", o["value"]); break;
			case "testKey":
				var k = HotKeySpec.Parse((string?)o["key"]);
				_ = Run($"window.keyResult && window.keyResult({Js.Str(k?.ToString() ?? "")}, {(k != null && a.HotKey.Test(k.ToString()!) ? "true" : "false")})");
				break;
			case "updates": a.CheckForUpdates(true); RefreshState(); break;
			case "install": if (!Install.IsInstalled && Install.OfferAtLaunch() == Install.Offer.Started) a.Quit(); break;
			case "uninstall": Process.Start(new ProcessStartInfo(Paths.Exe, "--uninstall") { UseShellExecute = false }); break;
			case "log": Shell.Open(Paths.Log); break;
		}
	}

	async void Check(string typed)
	{
		var u = ServerAddress.Normalize(typed);
		if (u == null) { Say("That is not a server address."); return; }
		try { Say(ServerAddress.Describe(await ServerAddress.Probe(u), u.Host)); }
		catch (AppError e) { Say(e.Message); }
	}
	void Say(string text) => _ = Run($"window.say && window.say({Js.Str(text)})");

	void Set(string key, JsonNode? v)
	{
		var a = AppMain.Current!;
		bool B() => v is JsonValue j && j.TryGetValue<bool>(out var b) && b;
		switch (key)
		{
			case "hotKeyOn": Prefs.Now.HotKeyOn = B(); Prefs.Now.Save(); a.HotKey.Apply(); break;
			case "hotKey":
				if (HotKeySpec.Parse((string?)v) is { } k) { Prefs.Now.HotKey = k.ToString(); Prefs.Now.HotKeyOn = true; Prefs.Now.Save(); a.HotKey.Apply(); }
				break;
			case "badgeUnread": Prefs.Now.BadgeUnread = B(); Prefs.Now.Save(); _ = a.Tray.Poll(); break;
			case "autoUpdate": Prefs.Now.AutoUpdate = B(); Prefs.Now.Save(); break;
			case "startWithWindows": Install.StartWithWindows(B()); break;
		}
		RefreshState();
	}
}
