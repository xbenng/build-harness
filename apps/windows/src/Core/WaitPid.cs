namespace BuildApp.Core;

/// The restart hand-over (Program.Main's --wait-pid): a copy of Build that restarts (an update, the web engine going away, the hang
/// watchdog, the first install) starts the new copy with its own process id AND its start time. The new copy waits for that process
/// and, if it is still there after a minute, ends it, but only when the process with that id started at that time: Windows reuses
/// process ids, so once the old copy is gone the id alone could name any other program of the user's. Tests: tests/Checks.cs.
public static class WaitPid
{
	/// The arguments the old copy passes: --wait-pid <pid> <start time, UTC ticks>.
	public static string Arg(int pid, DateTime startUtc) => $"--wait-pid {pid} {startUtc.ToUniversalTime().Ticks}";

	/// The id and start time to wait for (Start is null from a copy older than this check, which passed the id only), and the
	/// arguments without them; null when there is no --wait-pid.
	public static (int Pid, long? Start, string[] Others)? Parse(string[] args)
	{
		var i = Array.IndexOf(args, "--wait-pid");
		if (i < 0 || i + 1 >= args.Length || !int.TryParse(args[i + 1], out var pid)) return null;
		long? start = i + 2 < args.Length && long.TryParse(args[i + 2], out var t) && t > 0 ? t : null;
		var skip = start == null ? 2 : 3;
		return (pid, start, args.Where((_, k) => k < i || k >= i + skip).ToArray());
	}

	/// The process found under that id is the old copy: it started when the old copy said it did (both read the same kernel time;
	/// a millisecond of slack). With no start time passed, never: such a process is waited for but not ended.
	public static bool Same(long? start, DateTime actualStartUtc) =>
		start is { } t && Math.Abs(actualStartUtc.ToUniversalTime().Ticks - t) < TimeSpan.TicksPerMillisecond;
}
