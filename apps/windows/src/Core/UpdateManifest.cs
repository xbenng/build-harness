using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace BuildApp.Core;

/// The update feed (docs/features/windows-app.md "Updates"): `<server>/app/windows/latest.json`, behind the same sign-in as the page,
/// written by apps/windows/build.sh release:
///   {"version": "2026.12.18.1", "file": "Build-2026.12.18.1.exe", "size": 123, "sha256": "<hex>", "sig": "<base64 DER ECDSA P-256>"}
/// sig signs the UTF-8 text "build-windows-update\n<version>\n<file>\n<sha256>" with the update key; the app has the public key built in
/// (msbuild -p:UpdateKey=<base64 SubjectPublicKeyInfo>). A build without a key never updates itself.
public sealed record UpdateManifest(string Version, string File, long Size, string Sha256, string Sig)
{
	public static string Signed(string version, string file, string sha256) => $"build-windows-update\n{version}\n{file}\n{sha256.ToLowerInvariant()}";

	public static UpdateManifest Parse(string json)
	{
		using var d = JsonDocument.Parse(json);
		var o = d.RootElement;
		string S(string k) => o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
		var m = new UpdateManifest(S("version"), S("file"), o.TryGetProperty("size", out var z) && z.TryGetInt64(out var n) ? n : 0, S("sha256").ToLowerInvariant(), S("sig"));
		if (m.Version.Length == 0 || m.Sha256.Length != 64 || m.Sig.Length == 0) throw new AppError("The update feed is incomplete.");
		// a plain file name in the same folder, nothing that walks out of it
		if (m.File.Length == 0 || m.File.Length > 120 || m.File.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '.' or '-' or '_')) || m.File.StartsWith('.'))
			throw new AppError("The update feed names a file the app will not fetch.");
		return m;
	}

	/// True when the signature is good for this public key (base64 SubjectPublicKeyInfo).
	public bool Verify(string publicKey)
	{
		if (string.IsNullOrWhiteSpace(publicKey)) return false;
		try
		{
			using var k = ECDsa.Create();
			k.ImportSubjectPublicKeyInfo(Convert.FromBase64String(publicKey), out _);
			return k.VerifyData(Encoding.UTF8.GetBytes(Signed(Version, File, Sha256)), Convert.FromBase64String(Sig), HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
		}
		catch (Exception e) when (e is FormatException or CryptographicException) { return false; }
	}

	/// Compare release versions ("2026.12.18.1", "2026.12.18-1"): numbers left to right, a missing part counts as 0.
	public static int Compare(string a, string b)
	{
		static long[] P(string s) => s.Split('.', '-', '+').Select(x => long.TryParse(x, out var n) ? n : 0).ToArray();
		var x = P(a); var y = P(b);
		for (var i = 0; i < Math.Max(x.Length, y.Length); i++)
		{
			var c = (i < x.Length ? x[i] : 0).CompareTo(i < y.Length ? y[i] : 0);
			if (c != 0) return c;
		}
		return 0;
	}
}
