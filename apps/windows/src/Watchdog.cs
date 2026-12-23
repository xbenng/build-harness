using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace BuildApp;

/// Catches the app's own hangs (build-harness issue #60: Windows closed Build as "not responding" several times on one PC, mostly after
/// it woke from sleep, with nothing in the log and no dump to say where it was stuck). A background thread posts a ping to the UI thread
/// every second and notes how long it goes unanswered:
/// - a stall of 3 s or more is logged when it ends ("ui stalled 4.2 s");
/// - at 12 s a dump of the process is written to %LOCALAPPDATA%\BuildApp\dumps (once per run; the newest two are kept) by a second copy
///   of the exe (`Build.exe --dump <pid> <file>`: a process should not dump itself), so the next hang says where it was stuck;
/// - at 45 s the app restarts itself (a new copy waits for this one to end, then this one is killed), at most once in 10 minutes, so a
///   hung window does not stay on screen until someone closes it.
/// Time the whole PC spent asleep is not a stall: the clock is Windows' "unbiased" interrupt time, which stops while the PC sleeps (and,
/// unlike a check on the watchdog's own sleep, is not fooled by the dump itself, which freezes every thread of the process for seconds).
/// Power, display and session changes are logged too, so a hang can be lined up with what Windows was doing.
static class Watchdog
{
	const int DumpAfterMs = 12_000, RestartAfterMs = 45_000, LogFromMs = 3_000;
	static long pingAt, pongAt; // Now(); pingAt > pongAt while a ping is unanswered
	static bool dumped, restarted;
	static volatile bool stopped, dumping, rebase; // stopped: the app is quitting; dumping: a dump is freezing the process; rebase: the PC woke
	static readonly string Dumps = Path.Combine(Paths.Data, "dumps");
	static string RestartMark => Path.Combine(Paths.Data, "last-hang-restart");

	public static void Start()
	{
		if (Ui.Context == null) return;
		Log.Write($"start {Paths.Version} pid {Environment.ProcessId}");
		SystemEvents.PowerModeChanged += (_, e) => { Log.Write($"power: {e.Mode}"); if (e.Mode == PowerModes.Resume) rebase = true; };
		SystemEvents.DisplaySettingsChanged += (_, _) => Log.Write($"display: {string.Join("; ", Screen.AllScreens.Select(s => $"{s.Bounds.Width}x{s.Bounds.Height}{(s.Primary ? " primary" : "")}"))}");
		SystemEvents.SessionSwitch += (_, e) => Log.Write($"session: {e.Reason}");
		new Thread(Run) { IsBackground = true, Name = "ui watchdog", Priority = ThreadPriority.AboveNormal }.Start();
	}

	/// The app is quitting: a slow exit is not a hang (and must never bring the app back).
	public static void Stop() => stopped = true;

	static void Run()
	{
		pongAt = pingAt = Now();
		var tick = Environment.TickCount64;
		while (!stopped)
		{
			Thread.Sleep(1000);
			try { Step(ref tick); }
			catch (Exception e) { Log.Write($"watchdog: {e.Message}"); }
		}
	}

	static void Step(ref long tick)
	{
		var now = Now();
		var t = Environment.TickCount64;
		// belt and braces for sleep: the PC woke, or this whole process was frozen (one 1 s sleep took over 5 s) without a dump to explain
		// it: start counting afresh rather than blame the UI thread
		if (rebase || (t - tick > 5_000 && !dumping)) { rebase = false; Volatile.Write(ref pongAt, now); pingAt = now; }
		tick = t;
		if (stopped) return;
		if (Volatile.Read(ref pongAt) >= pingAt)
		{
			// answered: start the next ping
			pingAt = now;
			Ui.Context!.Post(_ => Answered(), null);
			return;
		}
		var stuck = now - pingAt;
		if (stuck >= DumpAfterMs && !dumped) { dumped = true; dumping = true; Log.Write($"ui stuck {stuck / 1000} s: writing a dump"); new Thread(Dump) { IsBackground = true, Name = "hang dump" }.Start(); }
		if (stuck >= RestartAfterMs && !restarted && !stopped) Restart(stuck);
	}

	/// Milliseconds of time the PC was awake (QueryUnbiasedInterruptTime: 100 ns units, not counting sleep or hibernation).
	static long Now() => QueryUnbiasedInterruptTime(out var t) ? (long)(t / 10_000) : Environment.TickCount64;

	static void Answered()
	{
		var now = Now();
		var took = now - pingAt;
		if (took >= LogFromMs) Log.Write($"ui stalled {took / 1000.0:0.0} s");
		if (took >= DumpAfterMs) dumped = restarted = false; // it came back: a later, separate hang gets its own dump (and restart)
		Volatile.Write(ref pongAt, now);
	}

	static void Dump()
	{
		try
		{
			Directory.CreateDirectory(Dumps);
			foreach (var old in new DirectoryInfo(Dumps).GetFiles("*.dmp").OrderByDescending(f => f.LastWriteTimeUtc).Skip(1)) try { old.Delete(); } catch { }
			var file = Path.Combine(Dumps, $"hang-{DateTime.Now:yyyyMMdd-HHmmss}-{Environment.ProcessId}.dmp");
			using var p = Process.Start(new ProcessStartInfo(Paths.Exe, $"--dump {Environment.ProcessId} \"{file}\"") { UseShellExecute = false, CreateNoWindow = true });
			if (p != null && p.WaitForExit(60_000)) Log.Write(p.ExitCode == 0 ? $"dump written: {file}" : $"dump failed ({p.ExitCode})");
			if (p == null || !p.HasExited || p.ExitCode != 0) try { File.Delete(file); } catch { } // a part-written dump would push out a good one
		}
		catch (Exception e) { Log.Write($"dump: {e.Message}"); }
		finally { dumping = false; }
	}

	static void Restart(long stuck)
	{
		restarted = true;
		try
		{
			// at most once in 10 minutes: a hang that comes back at every start must not become a restart loop
			if (stopped) return;
			if (File.Exists(RestartMark) && DateTime.UtcNow - File.GetLastWriteTimeUtc(RestartMark) < TimeSpan.FromMinutes(10)) { Log.Write($"ui stuck {stuck / 1000} s: restarted less than 10 minutes ago, leaving it"); return; }
			File.WriteAllText(RestartMark, DateTime.UtcNow.ToString("o"));
			Log.Write($"ui stuck {stuck / 1000} s: restarting");
			Process.Start(new ProcessStartInfo(Paths.Exe, $"--updated --wait-pid {Environment.ProcessId}") { UseShellExecute = false });
			Process.GetCurrentProcess().Kill(); // the UI thread is stuck: no orderly quit is possible
		}
		catch (Exception e) { Log.Write($"restart after hang: {e.Message}"); }
	}

	/// `Build.exe --dump <pid> <file>`: write a dump of another process (the hung app) with what a managed debugger needs.
	public static int WriteDump(string[] args)
	{
		var i = Array.IndexOf(args, "--dump");
		if (i < 0 || i + 2 >= args.Length || !int.TryParse(args[i + 1], out var pid)) return 2;
		try
		{
			using var p = Process.GetProcessById(pid);
			using var f = new FileStream(args[i + 2], FileMode.Create, FileAccess.ReadWrite, FileShare.None);
			// as createdump's "heap" dumps: enough for SOS to show every thread's managed stack, far smaller than a full dump
			const uint type = 0x1 /* DataSegs */ | 0x4 /* HandleData */ | 0x20 /* UnloadedModules */ | 0x100 /* ProcessThreadData */
				| 0x200 /* PrivateReadWriteMemory */ | 0x800 /* FullMemoryInfo */ | 0x1000 /* ThreadInfo */ | 0x20000 /* IgnoreInaccessibleMemory */
				| 0x40000 /* TokenInformation */;
			return MiniDumpWriteDump(p.Handle, (uint)pid, f.SafeFileHandle.DangerousGetHandle(), type, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero) ? 0 : 1;
		}
		catch { return 1; }
	}

	[DllImport("kernel32.dll")] static extern bool QueryUnbiasedInterruptTime(out ulong t);
	[DllImport("dbghelp.dll", SetLastError = true)]
	static extern bool MiniDumpWriteDump(IntPtr process, uint pid, IntPtr file, uint type, IntPtr exception, IntPtr userStream, IntPtr callback);
}
