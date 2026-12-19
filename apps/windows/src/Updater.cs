using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using BuildApp.Core;

namespace BuildApp;

/// Updates (the Mac's Sparkle, without a framework): the feed is `<server>/app/windows/latest.json`, behind the same sign-in as the page
/// (build-harness routes/app.mjs serves DATA_DIR/windows-app; apps/windows/build.sh release writes it). The manifest is signed with the
/// update key (ECDSA P-256; the public half is built into the exe with -p:UpdateKey=…, the private half stays on the machine that builds releases), and the
/// downloaded exe must match its SHA-256. Checked at launch and every 6 hours. A newer exe is put next to the running one; it replaces it
/// (Windows lets a running exe be renamed) when no build window is in use, or straight away from "Restart to update". With Settings'
/// automatic updates off it only says one is ready. A build without a key never updates itself.
sealed class Updater : IDisposable
{
	public static string Key => typeof(Updater).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == "UpdateKey")?.Value ?? "";
	public bool Enabled => Key.Length > 0;
	public string Status { get; private set; } = "Not checked yet.";
	/// A verified newer exe is waiting next to the running one.
	public bool Ready => staged != null;
	string? staged;
	string? stagedVersion;
	string? stagedSha;
	const long MaxSize = 400L << 20; // a sane cap on what the feed can make us download
	static readonly TimeSpan Stall = TimeSpan.FromSeconds(90);
	readonly System.Windows.Forms.Timer timer = new() { Interval = 6 * 3600_000 };
	bool busy;

	public Updater()
	{
		timer.Tick += async (_, _) => await Check(false);
		// the exe this one replaced, and downloads a quit cut short
		try { foreach (var f in Directory.GetFiles(Path.GetDirectoryName(Paths.Exe)!, "Build.exe.old*").Concat(Directory.GetFiles(Path.GetDirectoryName(Paths.Exe)!, "Build.exe.new*"))) File.Delete(f); } catch { }
	}

	public void Start() { timer.Start(); _ = Check(false); }

	public async Task Check(bool byHand)
	{
		if (busy) return;
		if (!Enabled) { Status = "This build has no update key, so it does not update itself."; return; }
		if (Prefs.ServerUri == null) { Status = "No server set."; return; }
		busy = true;
		try
		{
			var json = await Api.GetJson("/app/windows/latest.json", 20);
			var m = UpdateManifest.Parse(json?.ToJsonString() ?? "");
			if (!m.Verify(Key)) throw new AppError("The update feed's signature is not good: ignored.");
			if (UpdateManifest.Compare(m.Version, Paths.Version) <= 0) { Status = $"Up to date ({Paths.Version}), checked {DateTime.Now:t}."; return; }
			if (stagedVersion == m.Version && staged != null) { Status = $"Version {m.Version} is ready: restart to update."; return; }
			Status = $"Downloading {m.Version}…";
			if (m.Size <= 0 || m.Size > MaxSize) throw new AppError("The update feed gives no sane size: ignored.");
			var dir = Path.GetDirectoryName(Paths.Exe)!;
			// a name of its own each time: a staged copy (still to be applied) is never written over while it is checked or swapped in
			var tmp = Path.Combine(dir, $"Build.exe.new{DateTime.UtcNow.Ticks}");
			try
			{
				using var cts = new CancellationTokenSource(Stall); // reset at every read: a slow link is fine, a stalled one is not
				using var res = await Api.Send(await Api.Request(HttpMethod.Get, "/app/windows/" + m.File), cts.Token, stream: true);
				if (!res.IsSuccessStatusCode) throw new AppError($"The update download answered {(int)res.StatusCode}.");
				if (res.Content.Headers.ContentLength is long n && n != m.Size) throw new AppError("The update download is not the size the feed says: discarded.");
				await using var src = await res.Content.ReadAsStreamAsync(cts.Token);
				await using var dst = File.Create(tmp);
				var buf = new byte[1 << 16];
				long got = 0;
				for (int r; (r = await src.ReadAsync(buf, cts.Token)) > 0;)
				{
					if ((got += r) > m.Size) throw new AppError("The update download is bigger than the feed says: discarded.");
					cts.CancelAfter(Stall);
					await dst.WriteAsync(buf.AsMemory(0, r), cts.Token);
				}
			}
			catch { try { File.Delete(tmp); } catch { } throw; }
			var hash = await Hash(tmp);
			if (hash != m.Sha256) { File.Delete(tmp); throw new AppError("The downloaded update does not match the feed: discarded."); }
			if (staged != null && staged != tmp) try { File.Delete(staged); } catch { }
			staged = tmp; stagedVersion = m.Version; stagedSha = hash;
			Status = $"Version {m.Version} is ready.";
			if (Prefs.Now.AutoUpdate && AppMain.Current?.Idle == true) Apply();
			else if (byHand) Apply();
		}
		catch (Api.SignedOut) { Status = "Signed out: sign in to check for updates."; }
		catch (Exception e) { Status = e is AppError ? e.Message : $"Update check failed: {e.Message}"; Log.Write($"update: {e.Message}"); }
		finally { busy = false; }
	}

	/// Swap the exe and start the new one (it reopens the main window when this one had it open).
	public void Apply()
	{
		if (staged == null || !File.Exists(staged) || AppMain.Current?.Main.Quitting == true) return;
		// checked again now (the file sat in a folder anything running as this user can write to), and held open without write sharing
		// until it is in place, so nothing can change it between the check and the swap
		FileStream hold;
		try { hold = new FileStream(staged, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete); }
		catch (Exception e) { Log.Write($"update: staged exe: {e.Message}"); staged = null; Status = "The downloaded update is gone: it will download again."; return; }
		using var _hold = hold;
		if (Convert.ToHexString(SHA256.HashData(hold)).ToLowerInvariant() != stagedSha) { Log.Write("update: the staged exe changed after it was checked: discarded"); try { File.Delete(staged); } catch { } staged = null; Status = "The downloaded update changed on disk: discarded."; return; }
		var exe = Paths.Exe;
		var old = exe + ".old" + DateTime.Now.Ticks;
		try
		{
			File.Move(exe, old);
			File.Move(staged, exe);
		}
		catch (Exception e)
		{
			Log.Write($"update swap failed: {e.Message}");
			try { if (!File.Exists(exe) && File.Exists(old)) File.Move(old, exe); } catch { }
			Status = $"Could not replace the app: {e.Message}";
			return;
		}
		staged = null;
		var show = AppMain.Current?.Main.Visible == true;
		AppMain.Current?.Quit(restart: AppMain.Restart(exe, show ? "--updated" : "--updated --background"));
	}

	static async Task<string> Hash(string path) { await using var f = File.OpenRead(path); return Convert.ToHexString(await SHA256.HashDataAsync(f)).ToLowerInvariant(); }

	public void Dispose() => timer.Dispose();
}
