namespace BuildApp.Core;

/// Which navigations in the app's web view are build's sign-in gate (a C# copy of apps/macos Sources/LinkPolicy.swift and
/// workspace/ios-voice: keep them in step; the same case table is tests/Checks.cs).
/// The gate is what the proxy in front of build does when a page load has no good cookie: it redirects the page to the login portal
/// (https://artifacts.example.net/auth/…) and from there to Google. The app never shows that in its web view (Google refuses embedded
/// web views); it shows its own sign-in screen instead. A link the user opens is never the gate: it goes to the browser.
public static class LinkPolicy
{
	/// mainFrame: the navigation replaces the app's page. tapped: the user opened a link (not a redirect or the page's own script).
	public static bool IsSignInGate(Uri url, string? appHost, bool mainFrame, bool tapped)
	{
		if (!mainFrame) return false;
		var h = url.Host.ToLowerInvariant();
		if (h.Length == 0) return false;
		if (h == "accounts.google.com") return !tapped;
		var site = Site(appHost);
		if (site == null || !(h == site || h.EndsWith("." + site))) return false;
		var p = url.AbsolutePath.ToLowerInvariant();
		return p == "/auth" || p.StartsWith("/auth/") || p == "/oauth" || p.StartsWith("/oauth2") || p.StartsWith("/oauth/");
	}

	/// build.example.net -> example.net. A host with two labels or fewer, or an IP address, is its own site.
	public static string? Site(string? host)
	{
		var h = host?.ToLowerInvariant();
		if (string.IsNullOrEmpty(h)) return null;
		var labels = h.Split('.');
		if (labels.Length <= 2 || h.Contains(':') || labels.All(l => l.Length > 0 && l.All(char.IsAsciiDigit))) return h;
		return string.Join('.', labels.Skip(1));
	}
}
