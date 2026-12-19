using System.Security.Cryptography;
using System.Text;

namespace BuildApp.Core;

/// The sign-in callback where the cookie never travels in the clear (the Android flow, used on Windows too because any program can
/// claim the buildvoice:// scheme; build-harness docs/features/native-apps-server.md and network-and-signin.md, lib/app-login.mjs):
/// the app sends an ephemeral P-256 public key, build shows a confirmation page, then redirects to buildvoice://auth?state=&name=&enc=
/// enc = serverPublicKey(65) || iv(12) || ciphertext || tag(16), AES-256-GCM of the cookie value;
/// key = HKDF-SHA256(ikm = ECDH x coordinate, salt = empty, info = "build-app-login", 32 bytes); AAD = state.
public sealed class LoginCrypto : IDisposable
{
	readonly ECDiffieHellman ecdh = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
	public string State { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();

	/// The 65-byte uncompressed public key, base64url.
	public string PublicKey
	{
		get
		{
			var q = ecdh.ExportParameters(false).Q;
			var raw = new byte[65]; raw[0] = 4; q.X!.CopyTo(raw, 1); q.Y!.CopyTo(raw, 33);
			return B64Url.Encode(raw);
		}
	}

	/// The cookie value from `enc`, or an AppError.
	public string Open(string enc, string state)
	{
		if (state != State) throw new AppError("Sign-in came back for another request (state does not match).");
		byte[] all;
		try { all = B64Url.Decode(enc); } catch (FormatException) { throw new AppError("Sign-in came back garbled."); }
		if (all.Length < 65 + 12 + 1 + 16 || all[0] != 4) throw new AppError("Sign-in came back garbled.");
		using var peer = ECDiffieHellman.Create(new ECParameters
		{
			Curve = ECCurve.NamedCurves.nistP256,
			Q = new ECPoint { X = all[1..33], Y = all[33..65] },
		});
		var secret = ecdh.DeriveRawSecretAgreement(peer.PublicKey);
		var key = HKDF.DeriveKey(HashAlgorithmName.SHA256, secret, 32, Array.Empty<byte>(), Encoding.UTF8.GetBytes("build-app-login"));
		var iv = all[65..77]; var ct = all[77..^16]; var tag = all[^16..];
		var plain = new byte[ct.Length];
		try
		{
			using var gcm = new AesGcm(key, 16);
			gcm.Decrypt(iv, ct, tag, plain, Encoding.UTF8.GetBytes(state));
		}
		catch (CryptographicException) { throw new AppError("Sign-in came back but could not be read (wrong key)."); }
		return Encoding.UTF8.GetString(plain);
	}

	public void Dispose() => ecdh.Dispose();
}

public static class B64Url
{
	public static string Encode(byte[] b) => Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');
	public static byte[] Decode(string s)
	{
		s = s.Replace('-', '+').Replace('_', '/');
		return Convert.FromBase64String(s + new string('=', (4 - s.Length % 4) % 4));
	}
}
