using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using BuildApp.Core;
using Microsoft.Web.WebView2.Core;

namespace BuildApp;

/// Where the app keeps things: %LOCALAPPDATA%\BuildApp (prefs.json, the sign-in cookie under DPAPI, the WebView2 profile).
static class Paths
{
	public static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BuildApp"); // not plain "Build": too common a name to own
	public static readonly string WebData = Path.Combine(Data, "WebView2");
	public static readonly string Prefs = Path.Combine(Data, "prefs.json");
	public static readonly string Log = Path.Combine(Data, "app.log");
	public static readonly string InstallDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "BuildApp");
	public static readonly string InstalledExe = Path.Combine(InstallDir, "Build.exe");
	public static string Exe => Environment.ProcessPath ?? Application.ExecutablePath;
	public static string Version => typeof(Paths).Assembly.GetName().Version is { } v ? $"{v.Major}.{v.Minor}.{v.Build}{(v.Revision > 0 ? "." + v.Revision : "")}" : "0";
}

/// A small log for what went wrong where nobody sees it (the stream, updates, the hot key). Kept under 512 KB.
static class Log
{
	static readonly object gate = new();
	public static void Write(string line)
	{
		try
		{
			lock (gate)
			{
				Directory.CreateDirectory(Paths.Data);
				var f = new FileInfo(Paths.Log);
				if (f.Exists && f.Length > 512 * 1024) File.Move(Paths.Log, Paths.Log + ".1", true);
				File.AppendAllText(Paths.Log, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {line}{Environment.NewLine}");
			}
		}
		catch { }
		Debug.WriteLine(line);
	}
}

/// The app's settings (the Mac app's Prefs). One JSON file; written on every change (they are rare).
sealed class Prefs
{
	public string Server { get; set; } = "";
	public string HotKey { get; set; } = HotKeySpec.Default;
	public bool HotKeyOn { get; set; } = true;
	public bool BadgeUnread { get; set; } = true;
	public bool AutoUpdate { get; set; } = true;
	public bool ReloadHidden { get; set; }
	public string Install { get; set; } = "";
	public string PushToken { get; set; } = "";
	public int[]? MainBounds { get; set; }
	public bool MainMaximized { get; set; }
	public double Zoom { get; set; } = 1;
	public string DeclinedInstall { get; set; } = "";

	public static Prefs Now { get; private set; } = Load();
	public static Uri? ServerUri => ServerAddress.Normalize(Now.Server);
	public static string ServerOrigin => ServerUri is { } u ? ServerAddress.Origin(u) : "";
	public static string ServerLabel => ServerUri?.Host is { Length: > 0 } h ? (ServerUri.IsDefaultPort ? h : $"{h}:{ServerUri.Port}") : "no server";

	static Prefs Load()
	{
		Prefs p;
		try { p = File.Exists(Paths.Prefs) ? JsonSerializer.Deserialize<Prefs>(File.ReadAllText(Paths.Prefs)) ?? new() : new(); }
		catch (Exception e) { Log.Write($"prefs unreadable, starting fresh: {e.Message}"); p = new(); }
		var changed = false;
		if (p.Install.Length == 0) { p.Install = "win-" + B64Url.Encode(RandomNumberGenerator.GetBytes(12)); changed = true; }
		if (p.PushToken.Length == 0) { p.PushToken = B64Url.Encode(RandomNumberGenerator.GetBytes(32)); changed = true; }
		if (changed) { Now = p; p.Save(); }
		return p;
	}

	public void Save()
	{
		try
		{
			Directory.CreateDirectory(Paths.Data);
			var tmp = Paths.Prefs + ".tmp";
			File.WriteAllText(tmp, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
			File.Move(tmp, Paths.Prefs, true);
		}
		catch (Exception e) { Log.Write($"prefs not saved: {e.Message}"); }
	}
}

/// The sign-in cookie for each server, kept with DPAPI (only this Windows user can read it): put back into the web view's profile at
/// launch, as the Mac app does from its Keychain.
static class SignInStore
{
	static string FileFor(string origin) => Path.Combine(Paths.Data, "signin-" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(origin)))[..16].ToLowerInvariant() + ".bin");
	public static void Set(string origin, string pair)
	{
		Directory.CreateDirectory(Paths.Data);
		File.WriteAllBytes(FileFor(origin), ProtectedData.Protect(Encoding.UTF8.GetBytes(pair), null, DataProtectionScope.CurrentUser));
	}
	public static string? Get(string origin)
	{
		try { var f = FileFor(origin); return File.Exists(f) ? Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(f), null, DataProtectionScope.CurrentUser)) : null; }
		catch (Exception e) { Log.Write($"sign-in store unreadable: {e.Message}"); return null; }
	}
	public static void Delete(string origin) { try { File.Delete(FileFor(origin)); } catch { } }
}

/// Native requests to build (the tray list, push registration, the stream, updates): whatever cookies the web view's profile holds for
/// the server, build's Origin, and never a redirect (a redirect or 401 means signed out).
static class Api
{
	public sealed class SignedOut() : Exception("signed out");
	static readonly HttpClient http = new(new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, PooledConnectionLifetime = TimeSpan.FromMinutes(5) })
	{ Timeout = Timeout.InfiniteTimeSpan };

	/// WebView2 objects live on the UI thread: the cookie list is read there, whoever asks.
	public static Task<string> CookieHeader() => Ui.Run(async () =>
	{
		var origin = Prefs.ServerOrigin;
		if (origin.Length == 0) return "";
		// the cookie manager belongs to a web view, but every view on this environment shares the same profile's store
		var cm = WebShell.Cookies;
		if (cm != null)
		{
			var list = await cm.GetCookiesAsync(origin + "/");
			if (list.Count > 0) return string.Join("; ", list.Select(c => $"{c.Name}={c.Value}"));
		}
		return SignInStore.Get(origin) ?? "";
	});

	public static async Task<HttpRequestMessage> Request(HttpMethod m, string path)
	{
		var origin = Prefs.ServerOrigin;
		if (origin.Length == 0) throw new AppError("No server is set.");
		var r = new HttpRequestMessage(m, origin + path);
		var c = await CookieHeader();
		if (c.Length > 0) r.Headers.TryAddWithoutValidation("Cookie", c);
		r.Headers.TryAddWithoutValidation("Origin", origin);
		r.Headers.UserAgent.ParseAdd($"BuildWindows/{Paths.Version}");
		return r;
	}

	public static async Task<HttpResponseMessage> Send(HttpRequestMessage r, CancellationToken ct = default, bool stream = false)
	{
		var res = await http.SendAsync(r, stream ? HttpCompletionOption.ResponseHeadersRead : HttpCompletionOption.ResponseContentRead, ct);
		var s = (int)res.StatusCode;
		if (s is >= 300 and < 400 or 401) { res.Dispose(); throw new SignedOut(); }
		return res;
	}

	public static async Task<JsonNode?> GetJson(string path, int timeoutS = 15)
	{
		using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutS));
		using var res = await Send(await Request(HttpMethod.Get, path), cts.Token);
		if (!res.IsSuccessStatusCode) throw new AppError($"{path} answered {(int)res.StatusCode}");
		return JsonNode.Parse(await res.Content.ReadAsStringAsync(cts.Token));
	}

	public static async Task<(int status, string body)> PostJson(string path, object body, int timeoutS = 15)
	{
		using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutS));
		var r = await Request(HttpMethod.Post, path);
		r.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
		using var res = await Send(r, cts.Token);
		return ((int)res.StatusCode, await res.Content.ReadAsStringAsync(cts.Token));
	}

	public static HttpClient Client => http;
}

static class Js
{
	/// A JS string literal for any text.
	public static string Str(string s) => JsonSerializer.Serialize(s);
}

static class Shell
{
	/// Another site, mailto:, vscode: …: the default browser or app.
	public static void Open(string url)
	{
		try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
		catch (Exception e) { Log.Write($"could not open {url}: {e.Message}"); }
	}
}

static class Ui
{
	public static SynchronizationContext? Context;
	public static int Thread;
	public static void Post(Action a) { if (Context != null) Context.Post(_ => a(), null); else a(); }
	/// Run on the UI thread and hand the result back to whichever thread asked.
	public static Task<T> Run<T>(Func<Task<T>> f)
	{
		if (Environment.CurrentManagedThreadId == Thread || Context == null) return f();
		var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
		Context.Post(async _ => { try { tcs.SetResult(await f()); } catch (Exception e) { tcs.SetException(e); } }, null);
		return tcs.Task;
	}
	public static readonly Color Dark = Color.FromArgb(0x1a, 0x19, 0x17); // the Obsidian --bg until the page says

	/// "rgb(26, 25, 23)" / "rgba(…)" → a colour, or null (transparent, unreadable)
	public static Color? ParseCss(string css)
	{
		var n = System.Text.RegularExpressions.Regex.Matches(css, @"[0-9.]+").Select(m => double.TryParse(m.Value, System.Globalization.CultureInfo.InvariantCulture, out var d) ? d : -1).ToArray();
		if (n.Length < 3 || n.Take(3).Any(x => x < 0 || x > 255)) return null;
		if (n.Length >= 4 && n[3] < 0.5) return null;
		return Color.FromArgb((int)n[0], (int)n[1], (int)n[2]);
	}
	public static bool IsDark(Color c) => 0.2126 * c.R + 0.7152 * c.G + 0.0722 * c.B < 140;
}
