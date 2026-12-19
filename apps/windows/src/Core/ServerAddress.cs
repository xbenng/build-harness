using System.Net;
using System.Text.Json;

namespace BuildApp.Core;

/// The build server the app talks to, as typed on the first-run screen or in Settings. The contract every native app follows is
/// build-harness docs/features/native-apps-server.md (a C# copy of apps/macos Sources/ServerAddress.swift: keep them in step; the
/// same case table is tests/Checks.cs).
/// - Normalize turns what was typed into scheme://host[:port] (https unless http is typed; no path, query or trailing slash).
/// - Probe asks GET /api/app/info WITHOUT the sign-in cookie and never follows a redirect; Classify says what answered.
public static class ServerAddress
{
	/// The address, or null when it cannot be one (empty, a scheme other than http/https, no host, spaces, a user or password in it).
	public static Uri? Normalize(string? typed)
	{
		var s = (typed ?? "").Trim();
		if (s.Length == 0) return null;
		if (!s.Contains("://")) s = "https://" + s;
		if (!Uri.TryCreate(s, UriKind.Absolute, out var u)) return null;
		var scheme = u.Scheme.ToLowerInvariant();
		if (scheme != "https" && scheme != "http") return null;
		var host = u.Host.ToLowerInvariant();
		if (host.Length == 0 || host.Contains(' ') || u.UserInfo.Length > 0) return null;
		var port = u.IsDefaultPort ? "" : ":" + u.Port;
		return new Uri($"{scheme}://{host}{port}");
	}

	/// "scheme://host[:port]" without the trailing slash Uri adds.
	public static string Origin(Uri u) => u.GetLeftPart(UriPartial.Authority).ToLowerInvariant();

	/// Same server? (scheme, host and port after normalizing)
	public static bool Same(string a, string b)
	{
		var x = Normalize(a); var y = Normalize(b);
		if (x == null || y == null) return a.Trim() == b.Trim();
		return Origin(x) == Origin(y);
	}

	public enum Kind { Open, Locked, Gate, Refused, Unknown }
	public readonly record struct Result(Kind Kind, string Name = "", int Status = 0);

	public static Result Classify(int status, string body)
	{
		if (status == 200)
		{
			try
			{
				using var d = JsonDocument.Parse(body);
				var o = d.RootElement;
				if (o.ValueKind == JsonValueKind.Object && o.TryGetProperty("app", out var app) && app.ValueKind == JsonValueKind.String && app.GetString() == "build")
				{
					var name = o.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() ?? "" : "";
					var locked = o.TryGetProperty("locked", out var l) && l.ValueKind == JsonValueKind.True;
					return new Result(locked ? Kind.Locked : Kind.Open, name, status);
				}
			}
			catch (JsonException) { }
		}
		if (status is >= 300 and < 400 or 401) return new Result(Kind.Gate, "", status);
		if (status == 403) return new Result(Kind.Refused, "", status);
		return new Result(Kind.Unknown, "", status);
	}

	/// One line for the user about a probe's result.
	public static string Describe(Result r, string host) => r.Kind switch
	{
		Kind.Open => $"Build{(r.Name.Length > 0 ? " on " + r.Name : "")} answers at {host} with no sign-in gate: no Google sign-in needed.",
		Kind.Locked => $"Build answers at {host}, but its Face ID lock is on. The app cannot get past that lock: turn it off in build's Settings, or put the server behind a sign-in gate.",
		Kind.Gate => $"{host} has a sign-in gate: sign in with Google.",
		Kind.Refused => $"{host} refused this PC (403). Is it on the home network or the VPN?",
		_ => $"{host} answered {r.Status}, which is not a build server (or a build too old to say). Sign-in may still work.",
	};

	static readonly HttpClient probeClient = new(new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, ConnectTimeout = TimeSpan.FromSeconds(8) })
	{ Timeout = TimeSpan.FromSeconds(10) };

	/// Ask the server. Throws AppError (a message for the user) when nothing answers.
	public static async Task<Result> Probe(Uri b)
	{
		try
		{
			using var r = await probeClient.GetAsync(Origin(b) + "/api/app/info");
			var body = await r.Content.ReadAsStringAsync();
			return Classify((int)r.StatusCode, body);
		}
		catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
		{
			throw new AppError($"Nothing answered at {b.Host}: {e.Message}");
		}
	}

	/// Plain http is only for addresses on this PC or the local network (the other apps allow the same).
	public static bool LocalNetwork(Uri u)
	{
		var h = u.Host.Trim('[', ']');
		if (h == "localhost" || h.EndsWith(".local") || h.EndsWith(".lan") || h.EndsWith(".home.arpa") || !h.Contains('.')) return true;
		if (!IPAddress.TryParse(h, out var ip)) return false;
		if (IPAddress.IsLoopback(ip)) return true;
		var b = ip.GetAddressBytes();
		if (b.Length == 4) return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] < 32) || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254) || (b[0] == 100 && b[1] >= 64 && b[1] < 128);
		return ip.IsIPv6LinkLocal || ip.IsIPv6UniqueLocal;
	}
}

public sealed class AppError(string message) : Exception(message);
