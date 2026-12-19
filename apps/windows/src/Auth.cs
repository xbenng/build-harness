using BuildApp.Core;
using Microsoft.Web.WebView2.Core;

namespace BuildApp;

/// Signing in (docs/features/native-apps-server.md; the Mac's Auth.swift). The server is probed first (/api/app/info, no cookie):
/// - no gate (build answers directly, e.g. the Docker install on this PC, or a remote port that pairs in the page): nothing to sign in to;
/// - a gate (a Google login in front of build): the default browser opens `<server>/api/app/login?state=&platform=windows&key=`, so an
///   existing Google sign-in is reused (Google refuses embedded web views). build shows a confirmation page, then redirects to
///   buildvoice://auth?state=&name=&enc= with the cookie encrypted to this sign-in's one-off key (LoginCrypto): any program can claim a
///   URL scheme on Windows, so the cookie never travels in the clear. Windows starts Build.exe with that link; Program hands it to the
///   running app (Callback).
static class Auth
{
	static LoginCrypto? pending;
	static TaskCompletionSource<Uri>? waiting;

	/// The stored copy back into the web view's profile (a cleared profile, the first launch after an update).
	public static async Task Restore(Uri b)
	{
		var origin = ServerAddress.Origin(b);
		if (SignInStore.Get(origin) is { } pair) await Put(pair, b);
	}

	public static async Task SignIn(Uri b)
	{
		var k = await ServerAddress.Probe(b);
		switch (k.Kind)
		{
			case ServerAddress.Kind.Open: return;
			case ServerAddress.Kind.Locked or ServerAddress.Kind.Refused: throw new AppError(ServerAddress.Describe(k, b.Host));
		}
		Cancel();
		pending = new LoginCrypto();
		waiting = new TaskCompletionSource<Uri>(TaskCreationOptions.RunContinuationsAsynchronously);
		var origin = ServerAddress.Origin(b);
		Install.RegisterSchemes(); // the browser must be able to hand the result back to this exe
		Shell.Open($"{origin}/api/app/login?state={pending.State}&platform=windows&key={pending.PublicKey}");
		var done = await Task.WhenAny(waiting.Task, Task.Delay(TimeSpan.FromMinutes(10)));
		if (done != waiting.Task) { Cancel(); throw new AppError("Sign-in timed out. Try again."); }
		var back = await waiting.Task; // throws when cancelled
		var q = System.Web.HttpUtility.ParseQueryString(back.Query);
		var crypto = pending!;
		pending = null; waiting = null;
		try
		{
			var value = crypto.Open(q["enc"] ?? "", q["state"] ?? "");
			if (value.Length < 20) throw new AppError("Sign-in came back without a cookie.");
			// the gate's cookie name varies with its version: send it back exactly as build saw it
			var raw = q["name"] ?? "access_token";
			var name = raw.Length > 0 && raw.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-' or '.') ? raw : "access_token";
			var pair = $"{name}={value}";
			SignInStore.Set(origin, pair);
			await Put(pair, b);
		}
		finally { crypto.Dispose(); }
	}

	/// buildvoice://auth?... from Windows (a second Build.exe started by the browser, handed over by Program).
	public static bool Callback(string link)
	{
		if (!Uri.TryCreate(link, UriKind.Absolute, out var u) || u.Scheme != "buildvoice" || u.Host != "auth") return false;
		if (waiting == null) { Log.Write("a sign-in result arrived but no sign-in was waiting"); return true; }
		waiting.TrySetResult(u);
		AppMain.Current?.Main.ShowMain(); // the browser had the focus
		return true;
	}

	public static void Cancel()
	{
		waiting?.TrySetException(new AppError("Sign-in was cancelled."));
		waiting = null;
		pending?.Dispose(); pending = null;
	}

	static async Task Put(string pair, Uri b)
	{
		var cm = WebShell.Cookies;
		var i = pair.IndexOf('=');
		if (cm == null || i <= 0) return;
		var c = cm.CreateCookie(pair[..i], pair[(i + 1)..], b.Host, "/");
		c.IsSecure = b.Scheme == "https";
		c.IsHttpOnly = true;
		c.Expires = DateTime.Now.AddDays(400);
		cm.AddOrUpdateCookie(c);
		await Task.CompletedTask;
	}

	public static async Task SignOut(Uri b)
	{
		var origin = ServerAddress.Origin(b);
		SignInStore.Delete(origin);
		if (WebShell.Cookies is { } cm)
		{
			foreach (var c in await cm.GetCookiesAsync(origin + "/")) cm.DeleteCookie(c);
		}
	}
}
