namespace BuildApp.Core;

/// Which navigations in the app's web view are build's sign-in gate, and which links may leave the app (a C# copy of apps/macos Sources/LinkPolicy.swift and
/// workspace/ios-voice: keep them in step; both apps' tests read the one case table, apps/shared/link-policy-cases.json).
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

	/// The schemes the app hands to another app (the browser, Mail, VS Code, the app's own buildapp: links, and tel:/sms: links a chat
	/// shows). Any other scheme is refused.
	public static readonly string[] OutsideSchemes = ["http", "https", "mailto", "vscode", "buildapp", "tel", "sms"];

	/// Paths on build's server that show a page in a CSP sandbox (an HTML file previewed: /api/file?…&render=1; a public view link:
	/// /s/…). WebView2 tells a frame only by its address, so a window showing one of these is never build's own page.
	static readonly string[] SandboxedPaths = ["/api/", "/s/"];

	/// The frame is build's own page (or one of the app's own screens): a top frame on that origin, not one of the sandboxed paths.
	public static bool IsApp(Uri? frame, bool mainFrame, params Uri?[] app) =>
		mainFrame && frame != null && app.Any(a => SameOrigin(frame, a))
		&& !SandboxedPaths.Any(p => frame.AbsolutePath.StartsWith(p, StringComparison.OrdinalIgnoreCase));

	/// Whether a request to leave the app (a link to another site, a new window, mailto:, vscode:) may be handed to the system
	/// (apps/macos LinkPolicy.opensOutside; the case table is apps/shared/link-policy-cases.json).
	/// frame: the address of the frame that asked; mainFrame: that frame is its window's top frame; gesture: the user clicked
	/// (IsUserInitiated); app: the origins that are the app itself (build's server, the app's own screens).
	/// Build's own page may open any scheme on the list, with or without a click: its pop-outs and its VS Code button open after an
	/// await. Anything else (a frame inside the page, such as the HTML file preview, or a window it opened) may only open a web link
	/// the user clicked. Everything else is refused.
	public static bool OpensOutside(Uri url, Uri? frame, bool mainFrame, bool gesture, params Uri?[] app)
	{
		var s = url.Scheme.ToLowerInvariant();
		if (!OutsideSchemes.Contains(s)) return false;
		if (IsApp(frame, mainFrame, app)) return true;
		return gesture && (s is "http" or "https");
	}

	/// The string handed to the system (ShellExecute) for an address OpensOutside allowed: the parsed, escaped form (Uri.AbsoluteUri:
	/// a quote, space or control character becomes %22, %20 …), never the raw text the page wrote. A classic program registered for
	/// tel: or sms: gets that string on its command line, where an unescaped quote would end its argument. buildapp: stays as written
	/// (the app handles it itself). Null (refuse) if even the escaped form has a quote, a space or a control character.
	public static string? HandOff(Uri u, string raw)
	{
		if (u.Scheme.Equals("buildapp", StringComparison.OrdinalIgnoreCase)) return raw;
		var s = u.AbsoluteUri;
		return s.Any(c => c <= ' ' || c == '"' || c == '\x7f') ? null : s;
	}

	/// Same scheme, host and port (Uri fills in the scheme's default port).
	public static bool SameOrigin(Uri? a, Uri? b) =>
		a != null && b != null && a.IsAbsoluteUri && b.IsAbsoluteUri && a.Host.Length > 0
		&& a.Scheme.Equals(b.Scheme, StringComparison.OrdinalIgnoreCase) && a.Host.Equals(b.Host, StringComparison.OrdinalIgnoreCase) && a.Port == b.Port;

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
