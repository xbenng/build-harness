using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Toolkit.Uwp.Notifications;

namespace BuildApp;

/// build's notifications on Windows (Ben, 2026-12-18, question card: "Stream from build"). WebView2 has no Web Push and Windows has no
/// APNs, so the app is a `stream` push device (build-harness docs/features/notifications.md, "The native Windows app: stream push"):
/// - it registers itself: POST /api/push/app {token, env:'stream', device:'Windows app', install} (token: random, kept in prefs);
/// - it holds GET /api/push/stream open (the token in an X-Build-Stream header) (server-sent events: hello, notify, widget; a ping every 25 s), reconnecting with backoff;
///   build counts a push as delivered only while the stream is open, so its own rules (hold, levels, quiet hours, caps, "he is reading
///   it", the toast fallback) apply unchanged;
/// - `notify` becomes a Windows toast (one per chat: the tag), a click opens the chat; `widget` updates the tray at once.
/// The page's notification box talks to the app the iPhone way ({t:'push', action:'state'|'enable'} → window.buildNative.push(...)),
/// so App Settings → Notifications shows "On for this Windows app".
sealed class Push : IDisposable
{
	CancellationTokenSource? run;
	public bool Connected { get; private set; }
	public string? LastError { get; private set; }
	bool registered;

	public Push()
	{
		ToastNotificationManagerCompat.OnActivated += e =>
		{
			var args = ToastArguments.Parse(e.Argument);
			Log.Write($"toast opened: {e.Argument}");
			Ui.Post(() =>
			{
				// the link travels escaped: Windows cuts a toast argument at '#'
				if (args.TryGetValue("url", out var url) && url.Length > 0) AppMain.Current?.Main.Open(Uri.UnescapeDataString(url));
				else AppMain.Current?.Main.ShowMain();
			});
		};
	}

	/// Windows can turn the app's toasts off (Settings → System → Notifications): the page is told "denied".
	static string Status()
	{
		try { return ToastNotificationManagerCompat.CreateToastNotifier().Setting == Windows.UI.Notifications.NotificationSetting.Enabled ? "granted" : "denied"; }
		catch { return "granted"; }
	}

	/// Start (or restart after a server change / sign-in): register, then hold the stream.
	public void Start()
	{
		Stop();
		if (Prefs.ServerUri == null) return;
		run = new CancellationTokenSource();
		var ct = run.Token;
		_ = Task.Run(() => Loop(ct));
	}
	public void Stop() { run?.Cancel(); run = null; Connected = false; registered = false; }

	async Task Register()
	{
		var (status, body) = await Api.PostJson("/api/push/app", new { token = Prefs.Now.PushToken, env = "stream", device = "Windows app", install = Prefs.Now.Install });
		if (status is 200 or 201) { registered = true; LastError = null; }
		else throw new Exception($"registration answered {status}: {(body.Length > 200 ? body[..200] : body)}");
	}

	public async Task Unregister()
	{
		try { await Api.PostJson("/api/push/app/remove", new { token = Prefs.Now.PushToken }); } catch { }
		Stop();
	}

	async Task Loop(CancellationToken ct)
	{
		var wait = 2;
		while (!ct.IsCancellationRequested)
		{
			try
			{
				if (!registered) await Register();
				var r = await Api.Request(HttpMethod.Get, "/api/push/stream");
				r.Headers.Accept.ParseAdd("text/event-stream");
				r.Headers.Add("X-Build-Stream", Prefs.Now.PushToken); // a header, so the token is in no URL or access log
				using var res = await Api.Send(r, ct, stream: true);
				if ((int)res.StatusCode == 404) { registered = false; throw new Exception("stream: not registered"); }
				if (!res.IsSuccessStatusCode) throw new Exception($"stream answered {(int)res.StatusCode}");
				Connected = true; wait = 2; LastError = null;
				await using var s = await res.Content.ReadAsStreamAsync(ct);
				using var reader = new StreamReader(s, Encoding.UTF8);
				string ev = "message"; var data = new StringBuilder();
				// a ping every 25 s: 70 s of silence means the connection is gone without saying so
				while (!ct.IsCancellationRequested)
				{
					var lineTask = reader.ReadLineAsync(ct).AsTask();
					if (await Task.WhenAny(lineTask, Task.Delay(TimeSpan.FromSeconds(70), ct)) != lineTask)
					{
						ct.ThrowIfCancellationRequested(); // stopping (quit, sign-out), not a dead stream
						throw new Exception("stream went quiet");
					}
					var line = await lineTask;
					if (line == null) break;
					if (line.Length == 0) { if (data.Length > 0) Dispatch(ev, data.ToString()); ev = "message"; data.Clear(); continue; }
					if (line.StartsWith(':')) continue;
					if (line.StartsWith("event:")) ev = line[6..].Trim();
					else if (line.StartsWith("data:")) { if (data.Length > 0) data.Append('\n'); data.Append(line[5..].TrimStart()); }
				}
			}
			catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
			catch (Api.SignedOut) { Connected = false; LastError = "signed out"; Ui.Post(() => AppMain.Current?.Tray.SignedOutNow()); wait = 60; }
			catch (Exception e) { Connected = false; LastError = e.Message; Log.Write($"push stream: {e.Message}"); }
			Connected = false;
			try { await Task.Delay(TimeSpan.FromSeconds(wait), ct); } catch (OperationCanceledException) { break; }
			wait = Math.Min(wait * 2, 60);
		}
		Connected = false;
	}

	void Dispatch(string ev, string data)
	{
		JsonNode? o;
		try { o = JsonNode.Parse(data); } catch { return; }
		switch (ev)
		{
			case "notify": Ui.Post(() => Toast(o)); break;
			case "widget": Ui.Post(() => AppMain.Current?.Tray.Apply(o)); break;
		}
	}

	static void Toast(JsonNode? o)
	{
		if (o is not JsonObject n) return;
		var title = (string?)n["title"] ?? "Build";
		var body = (string?)n["body"] ?? "";
		var url = (string?)n["url"] ?? "";
		var tag = (string?)n["tag"] ?? "";
		try
		{
			var b = new ToastContentBuilder().AddArgument("url", Uri.EscapeDataString(url)).AddText(title).AddText(body.Length > 300 ? body[..300] + "…" : body);
			if ((string?)n["kind"] == "ask") b.SetToastScenario(ToastScenario.Reminder).AddButton(new ToastButton().SetContent("Open").AddArgument("url", Uri.EscapeDataString(url))).AddButton(new ToastButtonDismiss());
			b.Show(t =>
			{
				t.Group = "build";
				if (tag.Length > 0) t.Tag = tag.Length > 64 ? tag[..64] : tag; // one entry per chat, as on the phone
			});
		}
		catch (Exception e) { Log.Write($"toast: {e.Message}"); }
		AppMain.Current?.Tray.Poll();
	}

	/// The page's notification box ({t:'push', action:'state'|'enable'}): tell it this app's device, so it shows "On for this Windows app"
	/// (the page also posts the token; the same token again is a no-op on the server).
	public void FromPage(WebWindow w, string? action)
	{
		if (action == "enable" && !registered) Start();
		var o = new JsonObject { ["status"] = Status(), ["token"] = Prefs.Now.PushToken, ["env"] = "stream", ["install"] = Prefs.Now.Install, ["tries"] = 1 };
		if (LastError != null && !Connected) o["error"] = LastError;
		_ = w.Run($"window.buildNative && window.buildNative.push && window.buildNative.push({o.ToJsonString()})");
	}

	public void Dispose() => Stop();
}
